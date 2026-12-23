import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let who: Awaited<ReturnType<typeof bootstrap>>;
let clock: number;
beforeEach(async () => {
  clock = Date.parse('2026-12-01T12:00:00.000Z');
  s = await startServer(undefined, () => new Date(clock));
  who = await bootstrap(s);
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});

async function claimed() {
  const project = 'agent-platform-ycs';
  const task = (
    await s.call<Task>('POST', '/tasks', {
      ...{ project, as: ref(who.human), title: 'T', assignee: ref(who.claude) },
    })
  ).data;
  const agent = ref(who.claude);
  const asked = await s.call<Run>('POST', '/runs', { as: ref(who.human), taskId: task.id, agent });
  const ownerId = asked.data.ownerId;
  const owner = { kind: 'human', id: ownerId };
  if (asked.data.status === 'awaiting_approval')
    await s.call('POST', `/runs/${asked.data.id}/approve`, { as: owner });
  const { run } = (
    await s.call<{ run: Run }>('POST', '/runs/claim', {
      ...{ as: agent, workerId: 'w', leaseSeconds: 60 },
    })
  ).data;
  expect(run.id).toBe(asked.data.id);
  const cancel = () => s.call<Run>('POST', `/runs/${run.id}/cancel`, { as: owner });
  const beat = () =>
    s.call<{ cancelRequested: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
      ...{ as: agent, leaseToken: run.lease!.token, leaseSeconds: 60 },
    });
  return { cancel, beat };
}

it('cancels at once a run whose worker is gone', async () => {
  const { cancel, beat } = await claimed();
  clock += 61_000;
  const run = (await cancel()).data;
  expect(run.status).toBe('cancelled');
  expect(run.lease).toBeUndefined();
  // Should that worker wake up after all, it is told that the run is no longer its own.
  expect((await beat()).status).toBe(409);
});

it('still lets a live worker stop by itself', async () => {
  const { cancel, beat } = await claimed();
  clock += 30_000;
  expect((await cancel()).data).toMatchObject({ status: 'running', cancelRequested: true });
  expect((await beat()).data.cancelRequested).toBe(true);
});

it('a cancellation still pending when managed runs are switched off is final', async () => {
  const { cancel, beat } = await claimed();
  const { id } = (await cancel()).data;
  const { dbPath } = s;
  await s.close();
  const old = s;
  s = await startServer(dbPath, () => new Date(clock), { managedRuns: 'off' });
  // It used to be paused instead, and resuming it made the cancelled run claimable again.
  expect((await s.call<Run>('GET', `/runs/${id}`)).data.status).toBe('cancelled');
  await s.close();
  s = await startServer(dbPath, () => new Date(clock), { managedRuns: 'on' });
  expect((await beat()).status).toBe(409);
  const as = ref(who.claude);
  const claim = await s.call<{ run: Run | null }>('POST', '/runs/claim', { as, workerId: 'w2' });
  expect(claim.data.run).toBeNull();
  old.cleanup();
});
