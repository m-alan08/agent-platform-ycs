/**
 * A run's own time and budget hold at every point at which it could go on: when it is given out, when
 * its worker reports the end, and in between. The worker need not have asked shortly before.
 */
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import type { CompleteRunRequest, CreateRunRequest } from '../packages/protocol/src';
import { reapExpiredRuns } from '../packages/backend/src/services/runs';
import { YcsClient } from '../packages/client/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

async function setup() {
  let t = Date.parse('2026-12-30T09:00:00Z');
  const now = () => new Date((t += 1));
  s = await startServer(undefined, now);
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const [ai, person] = [ref(ids.claude), ref(ids.human)];
  /** The person asks for a run, and its worker has it for ten minutes. */
  const running = async (more: Partial<CreateRunRequest>) => {
    const task = await client.createTask({
      ...{ project: 'agent-platform-ycs', as: person, title: 'Sandbox', assignee: ai },
    });
    const { id } = await client.createRun({ as: person, taskId: task.id, agent: ai, ...more });
    return { id, taskId: task.id, token: (await claim())!.lease!.token! };
  };
  const claim = async () =>
    (await client.claimRun({ as: ai, workerId: 'w', leaseSeconds: 600 })).run;
  const ends = (r: { id: string; token: string }, how: Partial<CompleteRunRequest>) =>
    client.completeRun(r.id, {
      ...{ as: { kind: 'agent', id: ai.id }, leaseToken: r.token, outcome: 'succeeded' },
      ...how,
    });
  const events = async (id: string) => (await client.listRunEvents(id)).map((e) => e.event);
  return {
    client,
    ai,
    person,
    running,
    claim,
    ends,
    events,
    now,
    later: (ms: number) => void (t += ms),
  };
}
type X = Awaited<ReturnType<typeof setup>>;

/** Each goes past its limit; `spent` is what the worker says about it with the end only. */
const LIMITS = {
  timeout: { asked: { timeoutSeconds: 60 }, pass: (x: X) => x.later(61_000), spent: {} },
  budget_exceeded: {
    asked: { budget: { maxTokens: 100 } },
    pass: () => {},
    spent: { usage: { tokens: 101 } },
  },
};
const kinds = Object.keys(LIMITS) as Array<keyof typeof LIMITS>;

describe.each(kinds)('a run past its limit (%s)', (kind) => {
  const { asked, pass, spent } = LIMITS[kind];

  it.each(['succeeded', 'failed', 'cancelled'] as const)(
    'ends as that, and is not tried again, when its worker reports: %s',
    async (outcome) => {
      const x = await setup();
      const run = await x.running({ ...asked, maxAttempts: 3 });
      pass(x);
      const done = await x.ends(run, { outcome, ...spent });
      expect(done).toMatchObject({ status: 'failed', lastError: { kind } });
      expect(done.lease).toBeUndefined();
      expect(await x.events(run.id)).toContain(
        kind === 'timeout' ? 'run.timeout' : 'run.budget_exceeded',
      );
      x.later(3_600_000);
      expect(await x.claim()).toBeNull();
    },
  );

  it('stays ended when its worker never heard so and says it again', async () => {
    const x = await setup();
    const run = await x.running({ ...asked, maxAttempts: 3 });
    pass(x);
    const first = await x.ends(run, spent);
    expect(first).toMatchObject({ status: 'failed', lastError: { kind } });
    expect(await x.ends(run, spent)).toEqual(first);
    expect((await x.events(run.id)).filter((e) => /timeout|budget/.test(e))).toHaveLength(1);
  });

  it('completes no task and records nothing that counts', async () => {
    const x = await setup();
    const run = await x.running(asked);
    const lease = { as: x.ai, via: 'worker' as const, leaseToken: run.token };
    await x.client.updateTask(run.taskId, { ...lease, state: 'in_progress' });
    await x.client.recordEvidence({
      ...{ ...lease, project: 'agent-platform-ycs', taskId: run.taskId, source: 'observed' },
      ...{ kind: 'commit', ref: 'a'.repeat(40), summary: 'made it' },
    });
    await x.client.updateTask(run.taskId, { ...lease, state: 'completed' });
    pass(x);
    await x.ends(run, spent);
    const { task } = await x.client.getTask(run.taskId);
    expect(task.state).toBe('in_progress');
    expect(task.verification.latestCommit ?? null).toBeNull();
  });

  it('was cancelled all the same when a person had said so', async () => {
    const x = await setup();
    const run = await x.running(asked);
    await x.client.cancelRun(run.id, { as: x.person });
    pass(x);
    expect((await x.ends(run, spent)).status).toBe('cancelled');
  });

  it('was cancelled with its task, also when that was opened again since', async () => {
    const x = await setup();
    const run = await x.running(asked);
    const task = (state: 'cancelled' | 'unassigned') =>
      x.client.updateTask(run.taskId, { as: x.person, state });
    await task('cancelled');
    await task('unassigned');
    pass(x);
    expect((await x.ends(run, spent)).status).toBe('cancelled');
  });

  it('was cancelled with its task, also when the server had asked it to stop before', async () => {
    const x = await setup();
    const run = await x.running(asked);
    pass(x);
    await x.client.runHeartbeat(run.id, {
      ...{ as: { kind: 'agent', id: x.ai.id }, leaseToken: run.token, ...spent },
    });
    await x.client.updateTask(run.taskId, { as: x.person, state: 'cancelled' });
    expect((await x.ends(run, { outcome: 'cancelled' })).status).toBe('cancelled');
  });

  it('ends as that too when its worker had asked and stopped', async () => {
    const x = await setup();
    const run = await x.running(asked);
    pass(x);
    const beat = await x.client.runHeartbeat(run.id, {
      ...{ as: { kind: 'agent', id: x.ai.id }, leaseToken: run.token, ...spent },
    });
    expect(beat.cancelRequested).toBe(true);
    expect(await x.ends(run, { outcome: 'cancelled' })).toMatchObject({
      ...{ status: 'failed', lastError: { kind } },
    });
    expect((await x.events(run.id)).filter((e) => /timeout|budget/.test(e))).toHaveLength(1);
  });

  it('nor is it cancelled when that worker is lost', async () => {
    for (const by of ['the server', 'the next worker']) {
      const x = await setup();
      const run = await x.running(asked);
      pass(x);
      await x.client.runHeartbeat(run.id, {
        ...{ as: { kind: 'agent', id: x.ai.id }, leaseToken: run.token, ...spent },
      });
      x.later(3_600_000);
      if (by === 'the server') expect(reapExpiredRuns(s.app.ctx)).toEqual([run.id]);
      else expect(await x.claim()).toBeNull();
      expect(await x.client.getRun(run.id)).toMatchObject({
        status: 'failed',
        lastError: { kind },
      });
      await s.close();
      s.cleanup();
    }
  });

  it('is not given out again after a pause', async () => {
    const x = await setup();
    const run = await x.running(asked);
    if (kind === 'budget_exceeded') {
      // Another worker reported it before the server looked at budgets.
      s.app.db.run(
        "UPDATE runs SET doc = json_set(doc, '$.usage', json(?)) WHERE id = ?",
        ...['{"tokens":101}', run.id],
      );
    }
    await x.client.pauseRun(run.id, { as: x.person });
    pass(x);
    await x.client.resumeRun(run.id, { as: x.person });
    expect(await x.claim()).toBeNull();
    expect(await x.client.getRun(run.id)).toMatchObject({
      ...{ status: 'failed', attempts: 1, lastError: { kind } },
    });
  });
});

it('a run within its time and budget succeeds', async () => {
  const x = await setup();
  const run = await x.running({ timeoutSeconds: 60, budget: { maxTokens: 100 } });
  x.later(50_000);
  expect((await x.ends(run, { usage: { tokens: 100 } })).status).toBe('succeeded');
});

it('a time that ran out while the server was off is over once it is back', async () => {
  const x = await setup();
  const run = await x.running({ timeoutSeconds: 60 });
  onTestFinished(s.cleanup);
  await s.close();
  x.later(3_600_000);
  s = await startServer(s.dbPath, x.now);
  const client = new YcsClient({ baseUrl: s.url });
  // Its lease was renewed, so that its worker can be heard. That gives it no more time.
  expect((await client.getRun(run.id)).status).toBe('running');
  const as = { kind: 'agent' as const, id: x.ai.id };
  await expect(
    client.sendMessage({
      ...{ project: 'agent-platform-ycs', as, to: x.person, taskId: run.taskId, body: 'Done' },
      ...{ via: 'worker', leaseToken: run.token },
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    await client.completeRun(run.id, { as, leaseToken: run.token, outcome: 'succeeded' }),
  ).toMatchObject({ status: 'failed', lastError: { kind: 'timeout' } });
});
