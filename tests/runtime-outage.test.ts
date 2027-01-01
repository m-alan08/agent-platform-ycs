/**
 * The server cannot be reached at a bad moment: when the model has just finished, or for longer
 * than a lease lasts. A real backend and the real worker, with the simulated provider.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Run, RunUsage } from '../packages/protocol/src';
import { YcsApiError, YcsClient } from '../packages/client/src';
import {
  type OwnInput,
  type OwnProgram,
  SimulatedCrash,
  SimulatedExecutor,
  type WorkerOptions,
  runWorker,
} from '../packages/client/src/runtime';
import { reapExpiredRuns } from '../packages/backend/src/services/runs';
import { startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  vi.restoreAllMocks();
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A chat that waits for its answer, and a client whose requests fail while `net.down`. */
async function setup(now?: () => Date, spent?: RunUsage) {
  let t = Date.parse('2026-12-30T09:00:00Z');
  s = await startServer(undefined, now ?? (() => new Date(t)));
  dir = mkdtempSync(join(tmpdir(), 'ycs-outage-'));
  const direct = new YcsClient({ baseUrl: s.url });
  await direct.createProject({ slug: 'shop', name: 'Shop' });
  const { agent } = await direct.register({
    agent: {
      agentKey: 'Claude',
      provider: 'other',
      displayName: 'Claude',
      origin: 'test_client',
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'adam', displayName: 'adam' },
    session: { project: 'shop', providerSessionRef: 'Claude' },
  });
  const adam = { kind: 'human' as const, id: agent.developerId };
  const net = { down: false, silent: '', failed: [] as string[] };
  const client = new YcsClient({
    baseUrl: s.url,
    retries: 0,
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (net.down || (net.silent && path.endsWith(net.silent))) {
        net.failed.push(path);
        throw new TypeError('fetch failed');
      }
      return fetch(input, init);
    },
  });
  const { chat } = await direct.startChat({
    as: adam,
    project: 'shop',
    text: 'What does the shop sell?',
    agentId: agent.id,
  });
  const sim = new SimulatedExecutor([{ ok: { reply: 'Shoes.' }, ...(spent ? { spent } : {}) }]);
  const answered = sim.execute.bind(sim);
  /** The server goes away at the moment the model has finished. */
  sim.execute = async (input) => {
    const res = await answered(input);
    net.down = true;
    return res;
  };
  const worker = (over: Partial<WorkerOptions> = {}) =>
    runWorker({
      client,
      agentId: agent.id,
      workerId: 'w',
      executor: sim,
      workRoot: join(dir, 'runs'),
      leaseSeconds: 10,
      exitWhenIdle: true,
      maxRuns: 1,
      idleMs: 5,
      idleMaxMs: 20,
      ...over,
    });
  const last = async () => (await direct.getChat(chat.id)).entries.at(-1);
  /** Its worker dies with an answer that the server has not heard of. */
  const dies = async () => {
    await expect(
      worker({
        onPhase: (p) => {
          if (p === 'executed') throw new SimulatedCrash('killed');
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    net.down = false;
    const [run] = await direct.listRuns({ project: 'shop' });
    expect(run).toMatchObject({ status: 'running' });
    expect(run!.usage).toBeUndefined();
    return run!;
  };
  return {
    ...{ direct, chat, agent, adam, net, sim, worker, dies, last },
    advance: (ms: number) => (t += ms),
  };
}
const keptHere = () => readdirSync(join(dir, 'runs', 'spent'));

const until = async (look: () => unknown) => {
  for (let i = 0; i < 1000 && !(await look()); i++) await new Promise((r) => setTimeout(r, 20));
  expect(await look()).toBeTruthy();
};

/** An AI's own program, whose answer waits for its person until the test lets it end. */
class Waits extends SimulatedExecutor {
  asked: OwnInput[] = [];
  ends = () => {};
  own: OwnProgram = {
    setup: () => Promise.resolve({ own: true, modes: [], commands: [] }),
    close: () => Promise.resolve(),
    answer: async (i) => {
      this.asked.push(i);
      i.onSession('ses-1');
      await new Promise<void>((done) => {
        i.signal.addEventListener('abort', () => done());
        this.ends = done;
      });
      i.signal.throwIfAborted();
      i.book.set({ id: 'said', kind: 'text', text: 'Shoes.' });
      return { provider: 'scripted', session: 'ses-1' };
    },
  };
}

describe('the server is away when the model finishes', () => {
  it('reports the answer when the server is back, however many tries that takes', async () => {
    const x = await setup();
    // More failed tries than a worker used to make before it gave the answer up.
    const back = setInterval(() => {
      if (x.net.failed.filter((p) => !p.endsWith('/heartbeat')).length >= 8) x.net.down = false;
    }, 5);
    try {
      expect(await x.worker()).toMatchObject({ claimed: 1, succeeded: 1, abandoned: 0 });
    } finally {
      clearInterval(back);
    }
    expect(x.sim.calls).toHaveLength(1);
    expect(await x.last()).toMatchObject({ type: 'answer', text: 'Shoes.' });
  }, 60_000);

  it('a worker that died then reports the answer it had, without asking the model again', async () => {
    const x = await setup();
    await expect(
      x.worker({
        onPhase: (p) => {
          if (p === 'executed') throw new SimulatedCrash('killed');
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect(x.sim.calls).toHaveLength(1);
    x.net.down = false;
    // A sign of life that was on its way when it died has arrived by then.
    await new Promise((r) => setTimeout(r, 200));
    x.advance(11_000);
    const stats = await x.worker();
    expect(x.sim.calls).toHaveLength(1);
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await x.last()).toMatchObject({ type: 'answer', text: 'Shoes.' });
    // Reported: the copy on this computer is gone.
    const left = readdirSync(join(dir, 'runs')).filter((n) => n.endsWith('-result.json'));
    expect(left).toEqual([]);
  }, 60_000);

  type World = Awaited<ReturnType<typeof setup>>;
  const change = (run: Run, path: string, value: unknown) =>
    s.app.db.run(
      `UPDATE runs SET doc = json_set(doc, '${path}', json(?)) WHERE id = ?`,
      ...[JSON.stringify(value), run.id],
    );
  const reaped = (x: World) => {
    x.advance(11_000);
    expect(reapExpiredRuns(s.app.ctx)).toHaveLength(1);
  };
  it.each<[string, (x: World, run: Run) => unknown, object]>([
    [
      'its person cancelled it',
      (x, run) => x.direct.cancelRun(run.id, { as: x.adam }),
      { status: 'cancelled' },
    ],
    [
      'its person cancelled it, and its lease ran out',
      async (x, run) => {
        await x.direct.cancelRun(run.id, { as: x.adam });
        reaped(x);
      },
      { status: 'cancelled' },
    ],
    [
      'its lease ran out, and its person cancelled it',
      (x, run) => {
        x.advance(11_000);
        return x.direct.cancelRun(run.id, { as: x.adam });
      },
      { status: 'cancelled' },
    ],
    [
      'its person paused it',
      (x, run) => x.direct.pauseRun(run.id, { as: x.adam }),
      { status: 'paused' },
    ],
    [
      'that was its last attempt',
      (x, run) => {
        change(run, '$.maxAttempts', 1);
        reaped(x);
      },
      { status: 'failed', lastError: { kind: 'worker_lost' } },
    ],
    [
      'its time was up',
      (x, run) => {
        change(run, '$.deadlineAt', '2026-12-30T09:00:05.000Z');
        reaped(x);
      },
      { status: 'failed', lastError: { kind: 'timeout' } },
    ],
  ])(
    'what the answer of a worker that died used counts also when %s',
    async (_, ends, end) => {
      const x = await setup(undefined, { tokens: 101 });
      const run = await x.dies();
      await ends(x, run);
      const before = await x.direct.getRun(run.id);
      x.advance(11_000);
      await x.worker();
      const now = await x.direct.getRun(run.id);
      expect(now).toMatchObject({ ...end, usage: { tokens: 101 } });
      // Nobody was given it again, and what had happened to it stays as it was.
      expect(now.attempts).toBe(1);
      expect(now.history.slice(0, before.history.length)).toEqual(before.history);
      expect(x.sim.calls).toHaveLength(1);
      expect(keptHere()).toEqual([]);
    },
    60_000,
  );

  it('and when the next message of that chat is answered first', async () => {
    const x = await setup(undefined, { tokens: 101 });
    const run = await x.dies();
    await x.direct.cancelRun(run.id, { as: x.adam });
    await x.direct.sendToChat(x.chat.id, { as: x.adam, text: 'And boots?' });
    x.advance(11_000);
    const next = new SimulatedExecutor([{ ok: { reply: 'Boots too.' }, spent: { tokens: 7 } }]);
    // Nothing that is told later gets through yet.
    x.net.silent = '/spent';
    await x.worker({ executor: next });
    expect(await x.last()).toMatchObject({ type: 'answer', text: 'Boots too.' });
    expect(keptHere()).toHaveLength(1);
    x.net.silent = '';
    await x.worker({ executor: next });
    const runs = await x.direct.listRuns({ project: 'shop' });
    expect(runs.find((r) => r.id === run.id)!.usage).toEqual({ tokens: 101 });
    expect(runs.find((r) => r.id !== run.id)!.usage).toEqual({ tokens: 7 });
    expect(keptHere()).toEqual([]);
  }, 60_000);

  it('a worker whose run was taken from it says what it used, and need not start again for that', async () => {
    const x = await setup();
    const [run] = await x.direct.listRuns({ project: 'shop' });
    const sim = new SimulatedExecutor([{ ok: { reply: 'Shoes.' }, spent: { tokens: 60 } }]);
    const answered = sim.execute.bind(sim);
    sim.execute = async (input) => {
      await x.direct.pauseRun(run!.id, { as: x.adam });
      return answered(input);
    };
    const stats = await x.worker({ executor: sim, maxRuns: undefined as never });
    expect(stats).toMatchObject({ claimed: 1, leaseLost: 1 });
    expect(await x.direct.getRun(run!.id)).toMatchObject({
      ...{ status: 'paused', usage: { tokens: 60 } },
    });
    expect(keptHere()).toEqual([]);
  }, 60_000);

  it.each([
    [101, { status: 'failed', lastError: { kind: 'budget_exceeded' } }],
    [100, { status: 'succeeded' }],
  ])(
    'a worker that died had kept what its answer used as well (%i of 100)',
    async (tokens, end) => {
      const x = await setup(undefined, { tokens });
      s.app.db.run(`UPDATE runs SET doc = json_set(doc, '$.budget', json('{"maxTokens":100}'))`);
      await expect(
        x.worker({
          onPhase: (p) => {
            if (p === 'executed') throw new SimulatedCrash('killed');
          },
        }),
      ).rejects.toBeInstanceOf(SimulatedCrash);
      const run = async () => (await x.direct.listRuns({ project: 'shop' }))[0]!;
      // The server heard of neither.
      expect((await run()).usage).toBeUndefined();
      x.net.down = false;
      x.advance(11_000);
      await x.worker();
      expect(x.sim.calls).toHaveLength(1);
      expect(await run()).toMatchObject({ ...end, usage: { tokens } });
      const shown = (await x.last()) as { text?: string };
      expect(shown.text === 'Shoes.').toBe(end.status === 'succeeded');
    },
    60_000,
  );
});

describe('the computer slept for longer than a lease lasts', () => {
  it('goes on with the answer that waits for its person, and does not take it a second time', async () => {
    // One clock for this computer and the server, which the test moves.
    const real = Date.now.bind(Date);
    let slept = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + slept);
    const x = await setup(() => new Date(Date.now()));
    const own = new Waits();
    const stop = new AbortController();
    const lines: string[] = [];
    const work = x.worker({
      executor: own,
      exitWhenIdle: false,
      maxRuns: undefined as never,
      signal: stop.signal,
      own: { agreed: (r) => r === 'setup' || undefined, ask: () => Promise.resolve(false) },
      log: (l) => lines.push(l),
    });
    try {
      await until(() => own.asked.length);
      // Nothing gets through, and when it does again the lease of 10 s is long over.
      x.net.down = true;
      await new Promise((r) => setTimeout(r, 200));
      slept = 11_000;
      x.net.down = false;
      // It asks for work every few milliseconds, and gives a sign of life every few seconds.
      await new Promise((r) => setTimeout(r, 1_500));
      expect(own.asked).toHaveLength(1);
      own.ends();
      await until(async () => (await x.last())?.type === 'answer');
    } finally {
      stop.abort();
      own.ends();
    }
    const stats = await work;
    expect(lines.filter((l) => /lease lost/.test(l))).toEqual([]);
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1, leaseLost: 0 });
    expect((await x.direct.listRuns({ project: 'shop' }))[0]).toMatchObject({ attempts: 1 });
  }, 60_000);
});

describe('the network goes silent without closing anything', () => {
  /** Like `fetch` on such a network: it ends only when it is given up, or after `ms`. */
  const silent =
    (ms?: number): typeof fetch =>
    (_url, init) =>
      new Promise((resolve, reject) => {
        const answer = () => resolve(new Response(JSON.stringify({ data: { run: null } })));
        const t = ms === undefined ? undefined : setTimeout(answer, ms);
        const gaveUp = () => {
          clearTimeout(t);
          reject(init!.signal!.reason as Error);
        };
        if (init?.signal?.aborted) gaveUp();
        else init?.signal?.addEventListener('abort', gaveUp);
      });
  const as = { kind: 'agent' as const, id: 'agt_x' };
  const within = <T>(ms: number, p: Promise<T>) =>
    Promise.race([
      p.catch((e: unknown) => e),
      new Promise<string>((r) => setTimeout(() => r('still waiting'), ms)),
    ]);
  const beat = (c: YcsClient) => c.runHeartbeat('run_x', { as, leaseToken: 't', leaseSeconds: 10 });

  it('a sign of life fails after the limit, as when the server cannot be reached', async () => {
    const e = await within(2_000, beat(new YcsClient({ fetch: silent(), timeoutMs: 100 })));
    expect(e).toBeInstanceOf(YcsApiError);
    expect(e).toMatchObject({ code: 'network_error' });
  });

  it('a request that the server holds, and a file, have longer', async () => {
    const c = new YcsClient({ fetch: silent(400), timeoutMs: 100 });
    // Held for up to a second by the server, which is no silence.
    expect(await c.claimRun({ as, workerId: 'w', waitSeconds: 1 })).toEqual({ run: null });
    const run = { id: 'run_x', agent: as };
    expect(await c.keepMadeFile(run, 'a.txt', new Uint8Array(3), 't')).toEqual({ run: null });
    expect(await within(2_000, beat(c))).toMatchObject({ code: 'network_error' });
  });

  it('whoever asked can still give it up sooner', async () => {
    const stop = new AbortController();
    const c = new YcsClient({ fetch: silent(), timeoutMs: 60_000 });
    const asked = within(2_000, c.claimRun({ as, workerId: 'w', waitSeconds: 25 }, stop.signal));
    stop.abort();
    expect(await asked).toMatchObject({ code: 'network_error' });
  });
});
