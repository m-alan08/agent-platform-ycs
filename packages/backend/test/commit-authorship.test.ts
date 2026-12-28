/**
 * Nobody approves a commit that they made, wherever they recorded it: for another task, in an event
 * without a task, or by a run elsewhere. The task that is reviewed need not know about it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EvidenceRef, ReviewRequest } from '@ycs/protocol';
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

const HOUR = 3_600_000;
/**
 * Everything so far as earlier versions left it: they named nobody as the first and kept no order, and
 * what was recorded for this task has the time of a clock that had been set back by an hour.
 */
const asBefore = (taskId: string, by = HOUR) => {
  const back = (at: string) => new Date(Date.parse(at) - by).toISOString();
  for (const table of ['evidence', 'events', 'runs'])
    for (const { id, doc } of w.db.all<{ id: string; doc: string }>(
      `SELECT id, doc FROM ${table} WHERE task_id = ?`,
      taskId,
    )) {
      const d = JSON.parse(doc) as Record<string, unknown> & { history?: Array<{ at: string }> };
      for (const k of ['recordedAt', 'receivedAt', 'updatedAt'])
        if (typeof d[k] === 'string') d[k] = back(d[k]);
      for (const h of d.history ?? []) h.at = back(h.at);
      w.db.run(`UPDATE ${table} SET doc = ? WHERE id = ?`, JSON.stringify(d), id);
      if (table === 'evidence')
        w.db.run('UPDATE evidence SET recorded_at = ? WHERE id = ?', d.recordedAt as string, id);
    }
  for (const table of ['evidence', 'events'])
    w.db.run(`UPDATE ${table} SET doc = json_remove(doc, '$.firstRecorded')`);
  w.db.run("DELETE FROM server_settings WHERE key LIKE 'commit_order:%'");
};

describe('a commit that the reviewer made before the clock was set back', () => {
  it.each(MADE)('is not reviewed by them: recorded %s', async (_, made) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await made(sha('c'));
    w.later(-HOUR);
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });

  it('nor when a run of the implementer went over to it', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.rev, null, sha('c'));
    w.later(-HOUR);
    const run = await implementing(taskId);
    await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
    expect(await w.claim(w.rev)).toBeNull();
    expect((await w.task(taskId)).reviews).toEqual([]);
    expect((await w.told()).map((m) => m.body).join('\n')).toContain('independent');
  });

  it.each(MADE)('nor when a third agent recorded it in between: %s', async (_, made) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await made(sha('c'));
    w.later(-HOUR);
    await commits(w.mimpl, null, sha('c'));
    w.later(-HOUR);
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });
});

describe('a commit that the reviewer made and the implementer recorded in short', () => {
  it.each(['before the verdict', 'after it'])('is not approved by them: %s', async (when) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    if (when === 'after it') expect((await approve(review.data.id)).status).toBe(201);
    await commits(w.rev, null, sha('c'));
    await commits(w.impl, taskId, 'c'.repeat(8));
    if (when !== 'after it') expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBeNull();
  });
});

describe('a commit that the reviewer made, in the records of an earlier version', () => {
  it.each(MADE)('is not reviewed by them: recorded %s', async (_, made) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await made(sha('c'));
    await commits(w.impl, taskId, sha('c'));
    asBefore(taskId);
    expect((await ask(taskId, sha('c'))).status).toBe(400);
    // Nor once somebody records it again with this version, and that names them.
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
    const last = w.db.get<{ doc: string }>('SELECT doc FROM evidence ORDER BY rowid DESC LIMIT 1')!;
    expect((JSON.parse(last.doc) as EvidenceRef).firstRecorded?.by).toEqual(w.rev.ref);
  });

  it.each(['before that', 'since'])(
    'nor when a run of the implementer, which began %s, went over to it',
    async (began) => {
      w = await loopWorld();
      const taskId = await taskOf(w.impl, 'Pay page');
      await commits(w.rev, null, sha('c'));
      if (began === 'since') {
        asBefore(taskId);
        w.later(-HOUR);
      }
      const run = await implementing(taskId);
      if (began === 'before that') asBefore(taskId);
      await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
      expect(await w.claim(w.rev)).toBeNull();
      expect((await w.task(taskId)).reviews).toEqual([]);
    },
  );

  it.each(['c', 'd'])(
    'nor is their approval of %s taken, asked for in that version',
    async (on) => {
      w = await loopWorld();
      const taskId = await taskOf(w.impl, 'Pay page');
      const review = await ask(taskId, sha(on));
      expect(review.status).toBe(201);
      await commits(w.rev, null, sha('c'));
      await commits(w.impl, taskId, sha('c'));
      // What the implementer has built on it.
      if (on === 'd') await commits(w.impl, taskId, sha('d'));
      asBefore(taskId);
      const res = await approve(review.data.id);
      expect(res.status).toBe(400);
      expect(res.error!.message).toContain('independent');
      expect(await verdictOn(taskId)).toBeNull();
      // They may still say what is wrong with it.
      const objects = await w.rev.call('POST', `/reviews/${review.data.id}/results`, {
        ...{ as: w.rev.ref, verdict: 'request_changes', summary: 'no' },
        findings: [{ severity: 'major', summary: 'Wrong.' }],
      });
      expect(objects.status).toBe(201);
    },
  );

  it('nor is what the implementer has built on it in the same task', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.rev, null, sha('c'));
    await commits(w.impl, taskId, sha('c'));
    asBefore(taskId);
    await commits(w.impl, taskId, sha('d'));
    expect((await ask(taskId, sha('d'))).status).toBe(400);
  });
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

  it('stays theirs when the clock was set back before the reviewer recorded it', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    w.later(-HOUR);
    await commits(w.rev, null, sha('c'));
    await reports(w.rev, sha('c'));
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBe('approve');
  });

  it('nor does the clock take it from the run that made it', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const run = await implementing(taskId);
    w.later(-HOUR);
    await commits(w.rev, null, sha('c'));
    await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
    await w.verdict('approve');
    expect(await verdictOn(taskId)).toBe('approve');
  });

  it('is theirs in the records of an earlier version as well when they were added first', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    await commits(w.rev, null, sha('c'));
    // The implementer's has the later time.
    asBefore(taskId, -HOUR);
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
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
