/**
 * A lease that ran out while the server was off says nothing about its worker: nobody could reach
 * the server to renew it. Such a run is not ended when the server starts.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Run, Task } from '@ycs/protocol';
import { reapExpiredRuns } from '../src/services/runs';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let first: typeof s;
let who: Awaited<ReturnType<typeof bootstrap>>;
let clock: number;
const on = { managedRuns: 'on' } as const;
beforeEach(async () => {
  clock = Date.parse('2026-12-01T12:00:00.000Z');
  s = first = await startServer(undefined, () => new Date(clock), on);
  who = await bootstrap(s);
});
afterEach(async () => {
  await s.close();
  first.cleanup();
});

/** A run on its only attempt, held by a worker with a lease of two minutes. */
async function held() {
  const project = 'agent-platform-ycs';
  const task = (
    await s.call<Task>('POST', '/tasks', {
      ...{ project, as: ref(who.human), title: 'T', assignee: ref(who.claude) },
    })
  ).data;
  const agent = ref(who.claude);
  const asked = await s.call<Run>('POST', '/runs', {
    ...{ as: ref(who.human), taskId: task.id, agent, maxAttempts: 1 },
  });
  if (asked.data.status === 'awaiting_approval')
    await s.call('POST', `/runs/${asked.data.id}/approve`, {
      as: { kind: 'human', id: asked.data.ownerId },
    });
  const { run } = (
    await s.call<{ run: Run }>('POST', '/runs/claim', {
      ...{ as: agent, workerId: 'w', leaseSeconds: 120 },
    })
  ).data;
  expect(run.id).toBe(asked.data.id);
  return run;
}
const beat = (run: Run) =>
  s.call('POST', `/runs/${run.id}/heartbeat`, {
    ...{ as: ref(who.claude), leaseToken: run.lease!.token, leaseSeconds: 120 },
  });
const status = async (run: Run) => (await s.call<Run>('GET', `/runs/${run.id}`)).data.status;

/** The server is off for ten minutes; the worker lives and keeps trying to reach it. */
async function tenMinutesOff() {
  const { dbPath } = s;
  await s.close();
  clock += 600_000;
  s = await startServer(dbPath, () => new Date(clock), on);
}

it('a worker that outlived the server keeps its run', async () => {
  const run = await held();
  await tenMinutesOff();
  expect(await status(run)).toBe('running');
  expect((await beat(run)).status).toBe(200);
  // Its lease is its own again: nothing waits for the grace to end.
  clock += 100_000;
  expect(reapExpiredRuns(s.app.ctx)).toEqual([]);
  expect(await status(run)).toBe('running');
});

it('a worker that is really gone is found one lease later', async () => {
  const run = await held();
  await tenMinutesOff();
  clock += 60_000;
  expect(reapExpiredRuns(s.app.ctx)).toEqual([]);
  clock += 61_000;
  expect(reapExpiredRuns(s.app.ctx)).toEqual([run.id]);
  const lost = (await s.call<Run>('GET', `/runs/${run.id}`)).data;
  expect(lost).toMatchObject({ status: 'failed', lastError: { kind: 'worker_lost' } });
  expect((await beat(run)).status).toBe(409);
});

it('a lease that runs out while the server is up is not given more', async () => {
  const run = await held();
  clock += 121_000;
  expect(reapExpiredRuns(s.app.ctx)).toEqual([run.id]);
});
