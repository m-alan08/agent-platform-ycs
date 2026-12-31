/**
 * A worker that never got the answer to its report sends it again. The same report from the same
 * lease is answered as before and done once; any other lease is refused as ever.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let who: Awaited<ReturnType<typeof bootstrap>>;
let clock: number;
beforeEach(async () => {
  clock = Date.parse('2026-12-01T12:00:00.000Z');
  s = await startServer(undefined, () => new Date((clock += 1000)), { managedRuns: 'on' });
  who = await bootstrap(s);
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});

const claim = async (workerId = 'w') =>
  (
    await s.call<{ run: Run | null }>('POST', '/runs/claim', {
      ...{ as: ref(who.claude), workerId, leaseSeconds: 60 },
    })
  ).data.run;
async function claimed() {
  const project = 'agent-platform-ycs';
  const task = (
    await s.call<Task>('POST', '/tasks', {
      ...{ project, as: ref(who.human), title: 'T', assignee: ref(who.claude) },
    })
  ).data;
  const asked = await s.call<Run>('POST', '/runs', {
    ...{ as: ref(who.human), taskId: task.id, agent: ref(who.claude) },
  });
  if (asked.data.status === 'awaiting_approval')
    await s.call('POST', `/runs/${asked.data.id}/approve`, {
      as: { kind: 'human', id: asked.data.ownerId },
    });
  const run = (await claim())!;
  expect(run.id).toBe(asked.data.id);
  return run;
}
const report = (run: Run, more: object, leaseToken = run.lease!.token) =>
  s.call<Run>('POST', `/runs/${run.id}/complete`, { as: ref(who.claude), leaseToken, ...more });
const done = {
  outcome: 'succeeded',
  result: { output: { acknowledged: true, outcome: 'completed', summary: 'done' } },
};
const events = (run: Run, event: string) =>
  s.app.db.all('SELECT seq FROM run_events WHERE run_id = ? AND event = ?', run.id, event).length;

it('a success reported twice is answered twice and kept once', async () => {
  const run = await claimed();
  const first = await report(run, done);
  expect(first.status).toBe(200);
  const again = await report(run, done);
  expect(again.status).toBe(200);
  expect(again.data).toEqual(first.data);
  expect(again.data.status).toBe('succeeded');
  expect(events(run, 'run.succeeded')).toBe(1);
  // What tells the two apart stays with the server.
  const shown = JSON.stringify((await s.call('GET', `/runs/${run.id}`)).data);
  expect(shown).not.toContain('reported');
  expect(shown).not.toContain(run.lease!.token);
});

it('a failure reported twice costs one attempt', async () => {
  const run = await claimed();
  const failed = { outcome: 'failed', errorKind: 'error', message: 'it broke' };
  const first = await report(run, failed);
  expect(first.data).toMatchObject({ status: 'queued', attempts: 1 });
  const again = await report(run, failed);
  expect(again.status).toBe(200);
  expect(again.data).toEqual(first.data);
  expect(events(run, 'run.retry_scheduled')).toBe(1);
});

it('only the same report from the same lease is taken as said before', async () => {
  const run = await claimed();
  expect((await report(run, done)).status).toBe(200);
  expect((await report(run, done, 'another-token')).status).toBe(409);
  expect((await report(run, { outcome: 'failed', message: 'no' })).status).toBe(409);
  expect((await report(run, { outcome: 'cancelled' })).status).toBe(409);
  expect((await s.call<Run>('GET', `/runs/${run.id}`)).data.status).toBe('succeeded');
});

it('a worker whose run another one took over is still refused', async () => {
  const run = await claimed();
  clock += 61_000;
  const taken = (await claim('w2'))!;
  expect(taken.id).toBe(run.id);
  expect((await report(run, done)).status).toBe(409);
  expect((await report(taken, done)).status).toBe(200);
  // The one that lost it does not become its reporter by saying the same.
  expect((await report(run, done)).status).toBe(409);
  expect((await report(taken, done)).status).toBe(200);
  expect(events(run, 'run.succeeded')).toBe(1);
});
