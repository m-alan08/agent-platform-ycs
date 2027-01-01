/**
 * Managed-run worker against a real backend, with the deterministic simulated provider:
 * delegation → approval → claim → execution → keyed side effects, and recovery from worker
 * crashes, stale workers, duplicate submissions and provider usage limits.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  ExecutorError,
  SimulatedCrash,
  SimulatedExecutor,
  runWorker,
} from '../packages/client/src/runtime';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const P = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>>;
let work: string;
afterEach(async () => {
  vi.useRealTimers();
  await s?.close();
  s?.cleanup();
  if (work) rmSync(work, { recursive: true, force: true });
});

async function setup() {
  let t = Date.parse('2026-12-14T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
  work = mkdtempSync(join(tmpdir(), 'ycs-runs-test-'));
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const claude = ref(ids.claude);
  const codex = ref(ids.codex);
  const human = ref(ids.human);
  // Codex delegates a harmless task to Claude through YCS; the owner (human) approves the run.
  const task = await client.createTask({
    project: P,
    as: codex,
    title: 'Write hello.txt in the sandbox',
    description: 'Create hello.txt containing "hello from the managed run".',
    assignee: claude,
  });
  const msg = await client.sendMessage({
    project: P,
    as: codex,
    to: claude,
    kind: 'delegation',
    body: 'Please run task: write hello.txt in your sandbox.',
    taskId: task.id,
    requiresAck: true,
  });
  const create = () =>
    client.createRun({
      as: codex,
      taskId: task.id,
      agent: claude,
      messageId: msg.id,
      idempotencyKey: `delegation:${msg.id}`,
    });
  const run = await create();
  expect(run.status).toBe('awaiting_approval');
  expect((await create()).id).toBe(run.id); // duplicate delivery of the same delegation
  await client.approveRun(run.id, { as: human });
  const base = {
    client,
    agentId: claude.id,
    workRoot: work,
    leaseSeconds: 10,
    exitWhenIdle: true,
    maxRuns: 1,
  };
  return {
    client,
    ids,
    claude,
    codex,
    human,
    task,
    msg,
    run,
    base,
    advance: (ms: number) => (t += ms),
  };
}

async function sideEffects(client: YcsClient, taskId: string, runId: string) {
  const msgs = await client.listMessages({ taskId, limit: 100 });
  const replies = msgs.filter((m) => m.subject?.startsWith('Run '));
  const evidence = (await client.listEvidence({ taskId })).filter((e) => e.ref === `run:${runId}`);
  const { task } = await client.getTask(taskId);
  return { replies, evidence, task };
}

describe('managed-run worker', () => {
  it('executes a delegated task once and reports through YCS', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor([
      {
        ok: {
          writeFile: { path: 'hello.txt', content: 'hello from the managed run\n' },
          reply: 'Done.',
        },
      },
    ]);
    const stats = await runWorker({ ...x.base, workerId: 'w1', executor: sim });
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1 });
    const run = await x.client.getRun(x.run.id);
    expect(run).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      result: { provider: 'simulated' },
    });
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.task.state).toBe('completed');
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toMatchObject({ to: x.codex, inReplyTo: x.msg.id });
    expect(fx.replies[0]!.body).toMatch(/simulated/);
    expect(fx.evidence).toHaveLength(1);
    expect(fx.evidence[0]!.summary).toMatch(/SIMULATED/);
    const delegation = (await x.client.listMessages({ taskId: x.task.id })).find(
      (m) => m.id === x.msg.id,
    )!;
    expect(delegation.delivery.state).toBe('acknowledged');
    // The automatic assignment notice is answered by the run as well.
    const toClaude = (await x.client.listMessages({ taskId: x.task.id })).filter(
      (m) => m.to?.id === x.claude.id && m.kind === 'delegation',
    );
    expect(toClaude.length).toBeGreaterThan(1);
    expect(toClaude.every((m) => m.delivery.state === 'acknowledged')).toBe(true);
  });

  it('one that went over its budget changes nothing and tells nobody that it is done', async () => {
    for (const crashes of [false, true]) {
      const x = await setup();
      s.app.db.run(
        "UPDATE runs SET doc = json_set(doc, '$.budget', json(?)) WHERE id = ?",
        ...[JSON.stringify({ maxTokens: 100 }), x.run.id],
      );
      const sim = new SimulatedExecutor([{ ok: { reply: 'Done.' }, spent: { tokens: 101 } }]);
      const works = runWorker({
        ...{ ...x.base, workerId: 'w1', executor: sim },
        onPhase: (p) => {
          if (crashes && p === 'executed') throw new SimulatedCrash('killed');
        },
      });
      if (crashes) {
        await expect(works).rejects.toBeInstanceOf(SimulatedCrash);
        x.advance(11_000);
        await runWorker({ ...x.base, workerId: 'w2', executor: sim });
      } else expect(await works).toMatchObject({ claimed: 1, succeeded: 0 });
      expect(sim.calls).toHaveLength(1);
      expect(await x.client.getRun(x.run.id)).toMatchObject({
        ...{ status: 'failed', usage: { tokens: 101 } },
        lastError: { kind: 'budget_exceeded' },
      });
      const fx = await sideEffects(x.client, x.task.id, x.run.id);
      expect(fx.replies).toEqual([]);
      expect(fx.evidence).toEqual([]);
      expect(fx.task.state).toBe('in_progress');
      const events = (await x.client.listRunEvents(x.run.id)).map((e) => e.event);
      expect(events.filter((e) => e === 'run.budget_exceeded')).toHaveLength(1);
      if (crashes) continue;
      await s.close();
      s.cleanup();
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('one within its budget does, and what it used is counted once', async () => {
    const x = await setup();
    s.app.db.run(
      "UPDATE runs SET doc = json_set(doc, '$.budget', json(?)) WHERE id = ?",
      ...[JSON.stringify({ maxTokens: 100 }), x.run.id],
    );
    const sim = new SimulatedExecutor([{ ok: { reply: 'Done.' }, spent: { tokens: 100 } }]);
    await runWorker({ ...x.base, workerId: 'w1', executor: sim });
    expect(await x.client.getRun(x.run.id)).toMatchObject({
      ...{ status: 'succeeded', usage: { tokens: 100 } },
    });
    expect((await sideEffects(x.client, x.task.id, x.run.id)).replies).toHaveLength(1);
  });

  const limited = (runId: string) =>
    s.app.db.run(
      `UPDATE runs SET doc = json_set(doc, '$.budget', json('{"maxTokens":100}')) WHERE id = ?`,
      runId,
    );
  const OVER = { status: 'failed', lastError: { kind: 'budget_exceeded' } };

  /** A server from before it could be told later what a run had used. */
  const older = () =>
    new YcsClient({
      baseUrl: s.url,
      fetch: (url, init) =>
        fetch(String(url).replace(/\/spent$/, '/no-such-address'), init as RequestInit),
    });

  describe.each([
    ['', false],
    [' (an older server)', true],
  ])('what an answer used%s', (_server, old) => {
    it.each([
      ['is not asked again when that was too much', 101, 1, OVER],
      ['is asked again, and both answers count', 60, 2, OVER],
      ['is asked again, and goes on within the budget', 50, 2, { status: 'succeeded' }],
    ])(
      'one that died as its AI had answered kept what that used: it %s',
      async (_, each, calls, end) => {
        const x = await setup();
        if (old) x.base.client = older();
        limited(x.run.id);
        const sim = new SimulatedExecutor([{ ok: { reply: 'Done.' }, spent: { tokens: each } }]);
        const answer = sim.execute.bind(sim);
        sim.execute = async (input) => {
          const res = await answer(input);
          if (sim.calls.length === 1) throw new SimulatedCrash('killed');
          return res;
        };
        await expect(
          runWorker({ ...x.base, workerId: 'w1', executor: sim }),
        ).rejects.toBeInstanceOf(SimulatedCrash);
        expect((await x.client.getRun(x.run.id)).usage).toBeUndefined();
        x.advance(11_000);
        await runWorker({ ...x.base, workerId: 'w2', executor: sim });
        expect(sim.calls).toHaveLength(calls);
        expect(await x.client.getRun(x.run.id)).toMatchObject({
          ...{ ...end, usage: { tokens: each * calls } },
        });
        const { replies } = await sideEffects(x.client, x.task.id, x.run.id);
        expect(replies).toHaveLength(end.status === 'succeeded' ? 1 : 0);
        // The server has it: nothing of it stays on this computer. An older one is asked again.
        expect(readdirSync(work).filter((n) => n.includes('-result.json'))).toEqual([]);
        expect(readdirSync(join(work, 'spent'))).toHaveLength(old ? 1 : 0);
      },
    );
  });

  it.each([
    [60, OVER],
    [50, { status: 'succeeded' }],
  ])('an answer that failed was paid for too (twice %i, of 100)', async (each, end) => {
    const x = await setup();
    limited(x.run.id);
    const sim = new SimulatedExecutor([
      { error: 'error', spent: { tokens: each } },
      { ok: { reply: 'Done.' }, spent: { tokens: each } },
    ]);
    await runWorker({ ...x.base, workerId: 'w1', executor: sim });
    expect(await x.client.getRun(x.run.id)).toMatchObject({
      ...{ status: 'queued', usage: { tokens: each } },
    });
    x.advance(3_600_000);
    await runWorker({ ...x.base, workerId: 'w1', executor: sim });
    expect(sim.calls).toHaveLength(2);
    expect(await x.client.getRun(x.run.id)).toMatchObject({ ...end, usage: { tokens: each * 2 } });
  });

  it('a cancelled one says what it used as well', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor();
    sim.execute = async (input) => {
      await x.client.cancelRun(x.run.id, { as: x.human });
      await new Promise((r) => input.signal.addEventListener('abort', r));
      // What the program still says as it is stopped.
      input.onSpent?.({ tokens: 60 });
      throw new ExecutorError('cancelled', 'cancelled');
    };
    await runWorker({ ...x.base, workerId: 'w1', executor: sim });
    expect(await x.client.getRun(x.run.id)).toMatchObject({
      ...{ status: 'cancelled', usage: { tokens: 60 } },
    });
  }, 30_000);

  it('what its program says only as the end is being reported is told after that', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor([{ ok: { reply: 'Done.' }, spent: { tokens: 60 } }]);
    const answer = sim.execute.bind(sim);
    let more = () => {};
    sim.execute = (input) => {
      more = () => input.onSpent?.({ tokens: 90 });
      return answer(input);
    };
    const client = new YcsClient({
      baseUrl: s.url,
      fetch: (url, init) => {
        if (String(url).endsWith('/complete')) more();
        return fetch(url, init);
      },
    });
    const work = () => runWorker({ ...x.base, client, workerId: 'w1', executor: sim });
    await work();
    expect(await x.client.getRun(x.run.id)).toMatchObject({
      ...{ status: 'succeeded', usage: { tokens: 60 } },
    });
    await work();
    expect((await x.client.getRun(x.run.id)).usage).toEqual({ tokens: 90 });
    expect(sim.calls).toHaveLength(1);
  });

  it('recovers from a crash after execution without re-running the provider or duplicating writes', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor([{ ok: { reply: 'Done.' } }]);
    // Worker 1 dies after recording evidence but before replying or completing.
    await expect(
      runWorker({
        ...x.base,
        workerId: 'w1',
        executor: sim,
        onPhase: (p) => {
          if (p === 'evidence') throw new SimulatedCrash('killed');
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    expect((await x.client.getRun(x.run.id)).status).toBe('running');
    // Nothing is claimable until the dead worker's lease expires.
    expect((await runWorker({ ...x.base, workerId: 'w2', executor: sim })).claimed).toBe(0);
    x.advance(11_000);
    const stats = await runWorker({ ...x.base, workerId: 'w2', executor: sim });
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(sim.calls).toHaveLength(1); // provider ran once; attempt 2 replayed from the checkpoint
    const run = await x.client.getRun(x.run.id);
    expect(run).toMatchObject({ status: 'succeeded', attempts: 2 });
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.replies).toHaveLength(1);
    expect(fx.evidence).toHaveLength(1);
    expect(fx.task.state).toBe('completed');
  });

  it('replays a crash after replying without sending the reply twice', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor([{ ok: {} }]);
    await expect(
      runWorker({
        ...x.base,
        workerId: 'w1',
        executor: sim,
        onPhase: (p) => {
          if (p === 'replied') throw new SimulatedCrash('killed after reply');
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    x.advance(11_000);
    await runWorker({ ...x.base, workerId: 'w2', executor: sim });
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.replies).toHaveLength(1); // clientMessageId run-<id>-reply deduplicated
    expect((await x.client.getRun(x.run.id)).result?.replyMessageId).toBe(fx.replies[0]!.id);
  });

  it.each(['acknowledged', 'task_updated'] as const)(
    'says nothing more about a run that was cancelled while its computer slept (%s)',
    async (slept) => {
      const x = await setup();
      const stats = await runWorker({
        ...{ ...x.base, workerId: 'w1', executor: new SimulatedExecutor([{ ok: {} }]) },
        onPhase: async (p) => {
          if (p !== slept) return;
          x.advance(11_000);
          const ended = await x.client.cancelRun(x.run.id, { as: x.human });
          expect(ended.status).toBe('cancelled');
        },
      });
      expect(stats).toMatchObject({ claimed: 1, succeeded: 0 });
      const fx = await sideEffects(x.client, x.task.id, x.run.id);
      expect(fx.evidence).toEqual([]);
      expect(fx.replies).toEqual([]);
      expect(fx.task.state).toBe('in_progress');
      expect((await x.client.getRun(x.run.id)).status).toBe('cancelled');
    },
  );

  it.each(['stopped', 'slept', 'slept as it sent it'] as const)(
    'sends no message about a run that was cancelled just before (%s)',
    async (how) => {
      const x = await setup();
      const cancel = async () => {
        if (how !== 'stopped') x.advance(11_000);
        await x.client.cancelRun(x.run.id, { as: x.human });
      };
      const client = new YcsClient({ baseUrl: s.url });
      const send = client.sendMessage;
      if (how === 'slept as it sent it')
        client.sendMessage = async (m) => {
          await cancel();
          return send(m);
        };
      const stats = await runWorker({
        ...{ ...x.base, client, workerId: 'w1', executor: new SimulatedExecutor([{ ok: {} }]) },
        onPhase: async (p) => {
          if (p === 'evidence' && how !== 'slept as it sent it') await cancel();
        },
      });
      expect(stats).toMatchObject({
        succeeded: 0,
        [how === 'stopped' ? 'cancelled' : 'leaseLost']: 1,
      });
      const fx = await sideEffects(x.client, x.task.id, x.run.id);
      expect(fx.replies).toEqual([]);
      expect(fx.task.state).toBe('in_progress');
      expect((await x.client.getRun(x.run.id)).status).toBe('cancelled');
    },
  );

  it('fences a stale worker that was too slow: it performs no side effects', async () => {
    const x = await setup();
    const slow = new SimulatedExecutor([
      { hangMs: 2000 },
      { ok: { summary: 'slow worker result' } },
    ]);
    const fast = new SimulatedExecutor([{ ok: { summary: 'fast worker result' } }]);
    const a = runWorker({ ...x.base, workerId: 'slow', executor: slow });
    // Until its AI is at work: what a worker asks the server on the way there renews its lease, and
    // one that ran out and that nobody took yet is still its own.
    while (!slow.calls.length) await new Promise((r) => setTimeout(r, 10));
    // The slow worker's lease expires. Something it tells the server on its way may still arrive
    // and renew it, as long as nobody has taken the run: then it runs out once more.
    let took = { claimed: 0, succeeded: 0 };
    for (let i = 0; i < 5 && !took.claimed; i++) {
      x.advance(11_000);
      took = await runWorker({ ...x.base, workerId: 'fast', executor: fast });
    }
    expect(took).toMatchObject({ succeeded: 1 });
    expect(await a).toMatchObject({ leaseLost: 1, succeeded: 0 });
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]!.body).toMatch(/fast worker result/);
    expect((await x.client.getRun(x.run.id)).result?.output?.summary).toBe('fast worker result');
  });

  it('pauses on a usage limit, keeps the provider session and resumes it after the reset', async () => {
    const x = await setup();
    // With another agent of the owner available the task would be handed over instead.
    await x.client.reportUsage(x.codex.id, { limited: true });
    const sim = new SimulatedExecutor([
      {
        error: 'usage_limit',
        message: 'You have hit your usage limit. Try again in 2 hours.',
        retryAfterSeconds: 7200,
      },
      { ok: {} },
    ]);
    expect(await runWorker({ ...x.base, workerId: 'w1', executor: sim })).toMatchObject({
      failed: 1,
    });
    let run = await x.client.getRun(x.run.id);
    expect(run).toMatchObject({ status: 'paused', attempts: 0, pause: { kind: 'usage_limit' } });
    expect(run.checkpoint?.providerSessionId).toBe(`sim-${x.run.id}`);
    // Not retried before the reset: no provider calls are spent while limited.
    x.advance(3600_000);
    expect((await runWorker({ ...x.base, workerId: 'w1', executor: sim })).claimed).toBe(0);
    x.advance(3601_000);
    expect(await runWorker({ ...x.base, workerId: 'w1', executor: sim })).toMatchObject({
      succeeded: 1,
    });
    expect(sim.calls.map((c) => c.sessionId)).toEqual([undefined, `sim-${x.run.id}`]);
    run = await x.client.getRun(x.run.id);
    expect(run).toMatchObject({ status: 'succeeded', attempts: 1 });
  });

  it('cancels a running attempt cooperatively', async () => {
    const x = await setup();
    const sim = new SimulatedExecutor([{ hangMs: 60_000 }]);
    const w = runWorker({ ...x.base, leaseSeconds: 12, workerId: 'w1', executor: sim });
    while ((await x.client.getRun(x.run.id)).status !== 'running')
      await new Promise((r) => setTimeout(r, 10));
    await x.client.cancelRun(x.run.id, { as: x.human });
    // The worker learns at its next heartbeat (every leaseSeconds/3 = 4s).
    expect(await w).toMatchObject({ cancelled: 1 });
    expect((await x.client.getRun(x.run.id)).status).toBe('cancelled');
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.replies).toHaveLength(0);
  }, 20_000);

  /** In real time: `vi.waitFor` would move the worker's clock. */
  async function until(yes: () => Promise<boolean>) {
    for (let i = 0; i < 200; i++) {
      if (await yes()) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  }

  /** A run whose provider goes on and on. Only the worker's own clock is moved, by `after`. */
  async function atWork(leaseSeconds: number | undefined) {
    const x = await setup();
    const stop = new AbortController();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const sim = new SimulatedExecutor([{ hangMs: 60_000 }]);
    const beat = vi.spyOn(x.client, 'runHeartbeat');
    const worker = runWorker({
      ...{ ...x.base, leaseSeconds, workerId: 'w1', executor: sim, signal: stop.signal },
    });
    // Its first sign of life says which session it has. The next one is the clock's.
    const begun = async () => !!(await x.client.getRun(x.run.id)).checkpoint?.providerSessionId;
    expect(await until(begun)).toBe(true);
    beat.mockClear();
    return {
      ...{ ...x, beat, worker },
      after: (ms: number) => vi.advanceTimersByTime(ms),
      async done() {
        stop.abort();
        await worker;
      },
    };
  }

  it.each([
    ['the usual lease', undefined, 10_000],
    ['a lease of an hour', 3600, 10_000],
    ['a short lease', 12, 4_000],
  ])('hears of a cancellation in time, with %s', async (_, leaseSeconds, ms) => {
    const x = await atWork(leaseSeconds);
    try {
      await x.client.cancelRun(x.run.id, { as: x.human });
      x.after(ms - 1);
      expect(x.beat).not.toHaveBeenCalled(); // and it does not ask all the time
      x.after(1);
      const status = async () => (await x.client.getRun(x.run.id)).status;
      expect(await until(async () => (await status()) === 'cancelled')).toBe(true);
      expect(await x.worker).toMatchObject({ cancelled: 1 });
    } finally {
      await x.done();
    }
  });

  it('stops within ten seconds when its task was given to another agent', async () => {
    const x = await atWork(undefined);
    try {
      await x.client.assignTask(x.task.id, { as: x.human, assignee: x.codex });
      x.after(10_000);
      const slow = new Promise((r) => setTimeout(r, 1_000, 'still at work'));
      expect(await Promise.race([x.worker, slow])).toMatchObject({ leaseLost: 1 });
    } finally {
      await x.done();
    }
  });

  it('survives backend outages: lost claim responses and failed completions', async () => {
    const x = await setup();
    let failClaims = 2;
    let failCompletes = 1;
    const flaky: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/runs/claim') && failClaims-- > 0) throw new TypeError('fetch failed');
      if (url.endsWith('/complete') && failCompletes-- > 0) throw new TypeError('fetch failed');
      return fetch(input, init);
    };
    const client = new YcsClient({ baseUrl: s.url, fetch: flaky });
    const sim = new SimulatedExecutor([{ ok: {} }]);
    const stats = await runWorker({
      ...x.base,
      client,
      exitWhenIdle: false,
      idleMs: 5,
      workerId: 'w1',
      executor: sim,
    });
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await x.client.getRun(x.run.id)).status).toBe('succeeded');
  });

  it('survives a failed early session checkpoint (no unhandled rejection)', async () => {
    const x = await setup();
    let failHeartbeats = 1;
    const flaky: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/heartbeat') && failHeartbeats-- > 0)
        throw new TypeError('fetch failed');
      return fetch(input, init);
    };
    const client = new YcsClient({ baseUrl: s.url, fetch: flaky, retries: 0 });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const stats = await runWorker({
        ...x.base,
        client,
        workerId: 'w1',
        executor: new SimulatedExecutor([{ ok: {} }]),
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(stats).toMatchObject({ succeeded: 1 });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('abandons a run when the backend stays down, and a later worker finishes it once', async () => {
    const x = await setup();
    let down = false;
    const flaky: typeof fetch = async (input, init) => {
      if (down) throw new TypeError('fetch failed');
      return fetch(input, init);
    };
    const client = new YcsClient({ baseUrl: s.url, fetch: flaky, retries: 0 });
    const sim = new SimulatedExecutor([{ ok: {} }]);
    const stats = await runWorker({
      ...x.base,
      client,
      workerId: 'w1',
      executor: sim,
      onPhase: (p) => {
        if (p === 'evidence') down = true;
      },
    });
    expect(stats).toMatchObject({ claimed: 1, abandoned: 1 });
    down = false;
    x.advance(11_000);
    expect(await runWorker({ ...x.base, workerId: 'w2', executor: sim })).toMatchObject({
      succeeded: 1,
    });
    expect(sim.calls).toHaveLength(1);
    const fx = await sideEffects(x.client, x.task.id, x.run.id);
    expect(fx.replies).toHaveLength(1);
    expect(fx.evidence).toHaveLength(1);
  }, 60_000);

  it('a delegation to a managed agent requests one run; other agents get none', async () => {
    const x = await setup();
    // Re-register Claude as a managed agent (same key: capabilities updated).
    await s.call('POST', '/agents/register', {
      agent: {
        agentKey: 'test:claude',
        provider: 'claude-code',
        displayName: 'Test Claude',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'alan', displayName: 'Alan' },
      session: { project: P, providerSessionRef: 'test:claude-2' },
    });
    const t = await x.client.createTask({
      project: P,
      as: x.codex,
      title: 'Second sandbox task',
      assignee: x.claude,
    });
    const before = (await x.client.listRuns({ project: P })).length; // the assignment notice requests nothing
    const send = () =>
      x.client.sendMessage({
        project: P,
        as: x.codex,
        to: x.claude,
        kind: 'delegation',
        body: 'please',
        taskId: t.id,
        requiresAck: true,
      });
    const m1 = await send();
    await send(); // a second delegation while the run is open adds nothing
    const runs = (await x.client.listRuns({ project: P })).filter((r) => r.taskId === t.id);
    expect(before).toBe(1);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'awaiting_approval',
      messageId: m1.id,
      requestedBy: x.codex,
    });
    // A non-managed agent: delegations stay messages.
    const t2 = await x.client.createTask({
      project: P,
      as: x.claude,
      title: 'For codex',
      assignee: x.codex,
    });
    await x.client.sendMessage({
      project: P,
      as: x.claude,
      to: x.codex,
      kind: 'delegation',
      body: 'please',
      taskId: t2.id,
    });
    expect(
      (await x.client.listRuns({ project: P })).filter((r) => r.taskId === t2.id),
    ).toHaveLength(0);
  });

  it('rejects runs for unassigned tasks and approvals by non-owners', async () => {
    const x = await setup();
    const other = await x.client.createTask({ project: P, as: x.codex, title: 'Unassigned' });
    await expect(
      x.client.createRun({ as: x.codex, taskId: other.id, agent: x.claude }),
    ).rejects.toThrow(/assign the task/);
    const r = await x.client.createRun({ as: x.codex, taskId: x.task.id, agent: x.claude });
    await expect(x.client.approveRun(r.id, { as: x.codex })).rejects.toThrow(/owner/);
  });
});
