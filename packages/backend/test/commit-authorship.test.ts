/**
 * Nobody approves a commit that they made, wherever they recorded it: for another task, in an event
 * without a task, or by a run elsewhere. The task that is reviewed need not know about it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewRequest } from '@ycs/protocol';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(async () => {
  await w?.close();
});
type Bot = LoopWorld['impl'];

const taskOf = async (who: Bot, title: string) =>
  (
    await w.alan.call('POST', '/tasks', {
      ...{ as: w.alan.ref, project: 'core', title, assignee: who.ref },
    })
  ).data.id;
const commits = async (who: Bot, taskId: string | null, ref: string) => {
  const res = await who.call('POST', '/evidence', {
    ...{ as: who.ref, project: 'core', ...(taskId ? { taskId } : {}) },
    ...{ kind: 'commit', ref, summary: 'made it', source: 'observed' },
  });
  expect(res.status).toBe(201);
};
const reports = async (who: Bot, commit: string, taskId?: string) => {
  const res = await who.call<{ results: Array<{ status: string }> }>('POST', '/events', {
    events: [
      {
        ...{ sessionId: who.session, eventKey: `commit-${commit}`, source: 'observed' },
        ...{ occurredAt: '2026-12-24T09:00:00Z', ...(taskId ? { taskId } : {}) },
        data: { type: 'commit_created', sha: commit },
      },
    ],
  });
  expect(res.data.results).toMatchObject([{ status: 'created' }]);
};
const ask = (taskId: string, commit: string) =>
  w.impl.call<ReviewRequest>('POST', '/reviews', {
    ...{ as: w.impl.ref, project: 'core', taskId, reviewer: w.rev.ref, repository: REPO },
    ...{ commit, requirements: 'Look at it.' },
  });
const approve = (reviewId: string) =>
  w.rev.call('POST', `/reviews/${reviewId}/results`, {
    ...{ as: w.rev.ref, verdict: 'approve', summary: 'ok', findings: [] },
  });
const verdictOn = async (taskId: string) =>
  (await w.task(taskId)).task.verification.independentReview;

/** A run of the implementer that is under way. */
const implementing = async (taskId: string) => {
  const asked = await w.alan.call('POST', '/runs', {
    ...{ as: w.alan.ref, taskId, agent: w.impl.ref, mode: 'implement' },
    workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
  });
  expect(asked.status).toBe(201);
  return (await w.claim(w.impl))!;
};

/** The reviewer made `commit` and said so somewhere else than on the task that is reviewed. */
const MADE: Array<[string, (commit: string) => Promise<void>]> = [
  ['for another task', async (c) => commits(w.rev, await taskOf(w.rev, 'Other'), c)],
  ['for no task', (c) => commits(w.rev, null, c)],
  ['in an event without a task', (c) => reports(w.rev, c)],
  ['in an event of another task', async (c) => reports(w.rev, c, await taskOf(w.rev, 'Other'))],
  [
    'by a run on another task',
    async (c) => {
      const asked = await w.alan.call('POST', '/runs', {
        ...{ as: w.alan.ref, taskId: await taskOf(w.rev, 'Other'), agent: w.rev.ref },
        ...{ mode: 'implement', workspace: { repository: REPO, scope: ['src/'], test: 'unit' } },
      });
      expect(asked.status).toBe(201);
      const run = (await w.claim(w.rev))!;
      const end = await w.complete(w.rev, run, w.made('src/x.ts', c, run.id));
      expect(end.data.status).toBe('succeeded');
    },
  ],
];

describe('a commit that the reviewer made elsewhere', () => {
  it.each(MADE)('is not reviewed by them: recorded %s', async (_, made) => {
    w = await loopWorld();
    await made(sha('c'));
    const taskId = await taskOf(w.impl, 'Pay page');
    // Whether or not the implementer has recorded it as theirs by then.
    expect((await ask(taskId, sha('c'))).status).toBe(400);
    await commits(w.impl, taskId, sha('c'));
    const res = await ask(taskId, sha('c'));
    expect(res.status).toBe(400);
    expect(res.error!.message).toContain('independent');
  });

  it('is not reviewed by them either when both recorded it before this was compared', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.rev, null, sha('c'));
    await commits(w.impl, taskId, sha('c'));
    w.db.run(
      "UPDATE evidence SET doc = json_remove(doc, '$.firstRecorded') WHERE task_id = ?",
      taskId,
    );
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });

  it('nor does their approval count when it was asked for in good time', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    await commits(w.rev, null, sha('c'));
    await commits(w.impl, taskId, sha('c'));
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBeNull();
  });

  it.each([true, false])(
    'nor when a run of the implementer went over to it (its worker recorded it: %s)',
    async (recorded) => {
      w = await loopWorld();
      await commits(w.rev, null, sha('c'));
      const taskId = await taskOf(w.impl, 'Pay page');
      const run = await implementing(taskId);
      if (recorded) await commits(w.impl, taskId, sha('c'));
      await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
      // The loop asks its reviewer by itself; it must not, and its owner hears why.
      expect(await w.claim(w.rev)).toBeNull();
      expect((await w.task(taskId)).reviews).toEqual([]);
      expect((await w.told()).map((m) => m.body).join('\n')).toContain('independent');
    },
  );
});

describe('a commit that somebody else made', () => {
  it('stays theirs when the reviewer records it later, for whatever', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    await commits(w.rev, await taskOf(w.rev, 'Builds on it'), sha('c'));
    await reports(w.rev, sha('c'));
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBe('approve');
  });

  it('is that of the run that made it, also when the reviewer recorded it while the run went on', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const run = await implementing(taskId);
    await commits(w.rev, null, sha('c'));
    await commits(w.impl, taskId, sha('c'));
    await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
    await w.verdict('approve');
    expect(await verdictOn(taskId)).toBe('approve');
  });

  it('is not taken for another one with the same beginning', async () => {
    w = await loopWorld();
    const [mine, theirs] = [
      `${'c'.repeat(8)}${'1'.repeat(32)}`,
      `${'c'.repeat(8)}${'2'.repeat(32)}`,
    ];
    await commits(w.rev, null, theirs);
    await commits(w.rev, null, 'c'.repeat(8));
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, mine);
    const review = await ask(taskId, mine);
    expect(review.status).toBe(201);
    await approve(review.data.id);
    expect(await verdictOn(taskId)).toBe('approve');
  });
});
