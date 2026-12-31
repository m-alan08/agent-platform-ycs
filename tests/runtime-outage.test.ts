/**
 * The server cannot be reached at a bad moment: when the model has just finished, or for longer
 * than a lease lasts. A real backend and the real worker, with the simulated provider.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedCrash,
  SimulatedExecutor,
  type WorkerOptions,
  runWorker,
} from '../packages/client/src/runtime';
import { startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A chat that waits for its answer, and a client whose requests fail while `net.down`. */
async function setup() {
  let t = Date.parse('2026-12-30T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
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
  const net = { down: false, failed: [] as string[] };
  const client = new YcsClient({
    baseUrl: s.url,
    retries: 0,
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (net.down) {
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
  const sim = new SimulatedExecutor([{ ok: { reply: 'Shoes.' } }]);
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
  return { direct, chat, net, sim, worker, last, advance: (ms: number) => (t += ms) };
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
});
