/**
 * A worker records its commit and its tests before it reports the run. When the run was stopped
 * meanwhile, or its success is refused, they stay on record and nothing is built on them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatDetail, EvidenceRef, Run } from '@ycs/protocol';
import { countedRecords } from '../src/services/freshness';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(async () => {
  await w?.close();
});

const DONE = {
  provider: 'simulated',
  output: { acknowledged: true, outcome: 'completed', summary: 'done' },
};
const newTask = async () =>
  (
    await w.alan.call('POST', '/tasks', {
      ...{ as: w.alan.ref, project: 'core', title: 'Pay page', assignee: w.impl.ref },
    })
  ).data.id;
const start = async (taskId: string, leaseSeconds?: number) => {
  const asked = await w.alan.call<Run>('POST', '/runs', {
    ...{ as: w.alan.ref, taskId, agent: w.impl.ref, mode: 'implement' },
    workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
  });
  expect(asked.status).toBe(201);
  const run = (await w.claim(w.impl, leaseSeconds))!;
  expect(run.id).toBe(asked.data.id);
  return run;
};
const stop = (run: Run) => w.alan.call<Run>('POST', `/runs/${run.id}/cancel`, { as: w.alan.ref });
const record = (run: Run, what: object, lease: object = { leaseToken: run.lease!.token }) =>
  w.impl.call<EvidenceRef>('POST', '/evidence', {
    ...{ as: w.impl.ref, project: 'core', taskId: run.taskId, source: 'observed', via: 'worker' },
    ...{ ...lease, summary: 'observed', ...what },
  });
/** As the real worker does it, just before it reports the run. */
const recordWork = async (run: Run, commit: string, exitCode = 0, lease?: object) => {
  const test = { command: 'x', passed: 3, failed: exitCode ? 1 : 0, exitCode, commit };
  const made = await record(run, { kind: 'commit', ref: commit }, lease);
  const tested = await record(run, { kind: 'test_run', ref: `run:${run.id}:unit`, test }, lease);
  expect([made.status, tested.status]).toEqual([201, 201]);
  return [made.data, tested.data];
};
const verified = async (taskId: string) => (await w.task(taskId)).task.verification;

describe('what the worker of a stopped run recorded', () => {
  it.each([
    ['stopped before', undefined],
    ['stopped after', undefined],
    ['stopped after', {}],
  ] as const)('is not the task’s work: %s it was recorded', async (order, lease) => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId);
    await recordWork(first, sha('a'));
    await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
    expect(await verified(taskId)).toMatchObject({
      ...{ latestCommit: sha('a'), latestObservedTest: 'passed', testOutdated: false },
    });

    const second = await start(taskId);
    if (order === 'stopped before') await stop(second);
    // The third case is a worker of an earlier version, which sends no lease.
    const kept = await recordWork(second, sha('b'), 0, lease);
    if (order === 'stopped after') await stop(second);
    // Also while the worker has not reported the end yet.
    expect((await verified(taskId)).latestCommit).toBe(sha('a'));
    const end = await w.complete(w.impl, second, w.made('src/pay.ts', sha('b'), second.id));
    expect(end.data.status).toBe('cancelled');
    expect(await verified(taskId)).toMatchObject({
      ...{ latestCommit: sha('a'), latestObservedTest: 'passed', testOutdated: false },
    });
    // Still there to be read, with the run it came from.
    const { evidence } = await w.task(taskId);
    for (const { id } of kept)
      expect(evidence.find((e) => e.id === id)).toMatchObject({ workerRunId: second.id });
  });

  it('nor is a passing test of a run that was the only one', async () => {
    w = await loopWorld();
    const run = await start(await newTask());
    await recordWork(run, sha('a'));
    await stop(run);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    expect(await verified(run.taskId)).toMatchObject({
      ...{ latestCommit: null, latestObservedTest: null },
    });
  });

  it('nor of a run whose success was refused', async () => {
    w = await loopWorld();
    const run = await start(await newTask());
    await recordWork(run, sha('a'));
    const end = await w.complete(w.impl, run, w.made('elsewhere/x.ts', sha('a'), run.id));
    expect(end.data.status).toBe('failed');
    expect(await verified(run.taskId)).toMatchObject({
      ...{ latestCommit: null, latestObservedTest: null },
    });
  });

  it('nor of an answer whose evidence the server records itself (1.21.0)', async () => {
    w = await loopWorld();
    for (const stopped of [false, true]) {
      const { chat } = (
        await w.alan.call<ChatDetail>('POST', '/chats', {
          ...{ as: w.alan.ref, project: 'core', repository: REPO, agentId: w.impl.ref.id },
          text: `Fix it ${stopped}`,
        })
      ).data;
      const run = (await w.claim(w.impl))!;
      if (stopped) await w.alan.call('POST', `/chats/${chat.id}/stop`, { as: w.alan.ref });
      const end = await w.impl.call<Run>('POST', `/runs/${run.id}/complete`, {
        ...{ as: w.impl.ref, leaseToken: run.lease!.token, outcome: 'succeeded', settle: true },
        result: w.made('src/pay.ts', sha('a'), run.id),
      });
      expect(end.data.status).toBe(stopped ? 'cancelled' : 'succeeded');
      expect((await verified(run.taskId)).latestCommit).toBe(stopped ? null : sha('a'));
      const { evidence } = await w.task(run.taskId);
      expect(evidence.map((e) => e.kind)).toContain('commit');
      for (const e of evidence) expect(e.workerRunId).toBe(run.id);
    }
  });

  it('but the answer that goes on from it has recorded it itself, and stopping one takes back no other', async () => {
    w = await loopWorld();
    const { chat } = (
      await w.alan.call<ChatDetail>('POST', '/chats', {
        ...{ as: w.alan.ref, project: 'core', repository: REPO, agentId: w.impl.ref.id },
        text: 'Fix it',
      })
    ).data;
    // Each of them ends at the same commit: the second kept what the first left, the third added nothing.
    for (const [i, stopped] of [true, false, true].entries()) {
      if (i)
        await w.alan.call('POST', `/chats/${chat.id}/messages`, { as: w.alan.ref, text: 'Go on' });
      const run = (await w.claim(w.impl))!;
      if (stopped) await w.alan.call('POST', `/chats/${chat.id}/stop`, { as: w.alan.ref });
      const end = await w.impl.call<Run>('POST', `/runs/${run.id}/complete`, {
        ...{ as: w.impl.ref, leaseToken: run.lease!.token, outcome: 'succeeded', settle: true },
        result: w.made('src/pay.ts', sha('a'), run.id),
      });
      expect(end.data.status).toBe(stopped ? 'cancelled' : 'succeeded');
      expect((await verified(run.taskId)).latestCommit).toBe(i ? sha('a') : null);
    }
  });

  it('nor does it take along what another run had recorded before evidence named its run', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId);
    const [made] = await recordWork(first, sha('a'));
    const result = (run: Run) => {
      const r = w.made('src/pay.ts', sha('a'), run.id);
      return { ...r, workspace: { ...r.workspace, evidenceIds: [made!.id] } };
    };
    await w.complete(w.impl, first, result(first));
    // As an earlier version stored it, without the run.
    w.db.run(
      "UPDATE evidence SET doc = json_remove(doc, '$.workerRunId') WHERE task_id = ?",
      taskId,
    );
    const second = await start(taskId);
    await stop(second);
    await w.complete(w.impl, second, result(second));
    const { evidence } = await w.task(taskId);
    const counted = countedRecords(w.s.app.ctx, taskId).evidence.map((e) => e.id);
    expect(evidence.map((e) => e.id)).toContain(made!.id);
    expect(counted).toContain(made!.id);
  });

  it('but a failed test of the current commit still counts', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId);
    await recordWork(first, sha('a'));
    await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
    const second = await start(taskId);
    const test = { command: 'x', passed: 2, failed: 1, exitCode: 1, commit: sha('a') };
    await record(second, { kind: 'test_run', ref: 'again', test });
    await stop(second);
    await w.complete(w.impl, second, DONE);
    expect((await verified(taskId)).latestObservedTest).toBe('failed');
  });

  it.each(['its first run was stopped', 'the run that tests it records it again'])(
    'also of one that a stopped run had recorded: %s',
    async (which) => {
      w = await loopWorld();
      const taskId = await newTask();
      const adopted = which === 'its first run was stopped';
      if (adopted) {
        const first = await start(taskId);
        await recordWork(first, sha('a'));
        await stop(first);
        await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
      }
      const second = await start(taskId);
      await recordWork(second, sha('a'));
      await w.complete(w.impl, second, w.made('src/pay.ts', sha('a'), second.id));
      const good = { latestCommit: sha('a'), latestObservedTest: 'passed', testOutdated: false };
      expect(await verified(taskId)).toMatchObject(good);

      const third = await start(taskId);
      const test = { command: 'x', passed: 2, failed: 1, exitCode: 1, commit: sha('a') };
      if (adopted) await record(third, { kind: 'test_run', ref: 'again', test });
      else await recordWork(third, sha('a'), 1);
      await stop(third);
      await w.complete(w.impl, third, DONE);
      expect(await verified(taskId)).toMatchObject({ ...good, latestObservedTest: 'failed' });
    },
  );

  it.each(['a run that succeeded', 'evidence', 'an event'])(
    'and its own failed test counts from when its commit is the task’s: by %s',
    async (how) => {
      w = await loopWorld();
      const taskId = await newTask();
      const first = await start(taskId);
      await recordWork(first, sha('a'), 1);
      await stop(first);
      await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
      expect(await verified(taskId)).toMatchObject({
        latestCommit: null,
        latestObservedTest: null,
      });

      if (how === 'an event') {
        const say = (eventKey: string) =>
          w.impl.call('POST', '/events', {
            events: [
              {
                ...{ eventKey, sessionId: w.impl.session, taskId, source: 'observed' },
                occurredAt: '2026-12-24T09:00:00Z',
                data: { type: 'commit_created', sha: sha('a') },
              },
            ],
          });
        // It counts with the stopped run until its person gives the agent the task again.
        await say('commit-before');
        expect((await verified(taskId)).latestCommit).toBeNull();
        await w.alan.call('POST', `/tasks/${taskId}/assign`, {
          ...{ as: w.alan.ref, assignee: w.impl.ref },
        });
        await say('commit-again');
      } else {
        const second = await start(taskId);
        if (how === 'evidence') await record(second, { kind: 'commit', ref: sha('a') });
        else await w.complete(w.impl, second, w.made('src/pay.ts', sha('a'), second.id));
      }
      expect(await verified(taskId)).toMatchObject({
        ...{ latestCommit: sha('a'), latestObservedTest: 'failed', testOutdated: false },
      });
    },
  );

  it('but not a failed test of what only it made', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId);
    await recordWork(first, sha('a'));
    await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
    const second = await start(taskId);
    await recordWork(second, sha('b'), 1);
    await stop(second);
    await w.complete(w.impl, second, w.made('src/pay.ts', sha('b'), second.id));
    expect(await verified(taskId)).toMatchObject({
      ...{ latestCommit: sha('a'), latestObservedTest: 'passed', testOutdated: false },
    });
  });

  it('cannot be approved by whoever made it once somebody else records it', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await recordWork(run, sha('a'));
    await stop(run);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    await w.alan.call('POST', `/tasks/${taskId}/assign`, { as: w.alan.ref, assignee: w.rev.ref });
    const again = await w.rev.call('POST', '/evidence', {
      ...{ as: w.rev.ref, project: 'core', taskId, kind: 'commit', ref: sha('a'), summary: 'c' },
    });
    expect(again.status).toBe(201);
    const review = await w.rev.call('POST', '/reviews', {
      ...{ as: w.rev.ref, project: 'core', taskId, reviewer: w.impl.ref, repository: REPO },
      ...{ commit: sha('a'), requirements: 'Look at it.' },
    });
    expect(review.status).toBe(400);
  });
});

describe('a worker that does not know yet that its run is over', () => {
  it('changes nothing about the task', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId, 60);
    const lease = { as: w.impl.ref, via: 'worker', leaseToken: run.lease!.token };
    const change = (state: string) => w.impl.call('PATCH', `/tasks/${taskId}`, { ...lease, state });
    expect((await change('in_progress')).status).toBe(200);
    // Its computer slept past the lease; meanwhile its person stopped the run.
    w.later(120_000);
    expect((await stop(run)).data.status).toBe('cancelled');
    const late = await change('completed');
    expect(late.status).toBe(409);
    expect(late.error!.message).toContain('lease_lost');
    expect((await record(run, { kind: 'commit', ref: sha('a') })).status).toBe(409);
    const { task, evidence } = await w.task(taskId);
    expect(task.state).toBe('in_progress');
    expect(task.verification.latestCommit).toBeNull();
    expect(evidence).toEqual([]);
  });

  it('nor with the lease of another run', async () => {
    w = await loopWorld();
    const [mine, other] = [await newTask(), await newTask()];
    const run = await start(mine);
    const patch = (taskId: string) =>
      w.impl.call('PATCH', `/tasks/${taskId}`, {
        ...{ as: w.impl.ref, state: 'in_progress', via: 'worker', leaseToken: run.lease!.token },
      });
    expect((await patch(other)).status).toBe(409);
    expect((await patch(mine)).status).toBe(200);
    expect((await w.task(mine)).history.at(-1)).toMatchObject({ workerRunId: run.id });
  });
});
