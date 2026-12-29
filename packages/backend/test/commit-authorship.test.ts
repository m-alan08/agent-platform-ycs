/**
 * Nobody approves a commit that they made, wherever they recorded it: for another task, in an event
 * without a task, or by a run elsewhere. The task that is reviewed need not know about it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { type EvidenceRef, type ReviewRequest, newId } from '@ycs/protocol';
import { Db, MIGRATIONS } from '@ycs/storage';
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

/** A run of the reviewer in `mode` on another task, whose worker reports `commit` on top of `base`. */
const reviewersRun = async (mode: 'task' | 'implement', commit: string, base = sha('0')) => {
  const asked = await w.alan.call('POST', '/runs', {
    ...{ as: w.alan.ref, taskId: await taskOf(w.rev, 'Other'), agent: w.rev.ref, mode },
    ...(mode === 'task'
      ? { question: 'What is it?' }
      : { workspace: { repository: REPO, scope: ['src/'], test: 'unit' } }),
  });
  expect(asked.status).toBe(201);
  const run = (await w.claim(w.rev))!;
  const result = w.made('src/x.ts', commit, run.id);
  result.workspace.baseCommit = base;
  return (await w.complete(w.rev, run, result)).data;
};

describe('a commit that the reviewer made elsewhere', () => {
  it('is not reviewed by them: reported by a run that was asked for something else', async () => {
    w = await loopWorld();
    expect((await reviewersRun('task', sha('c'))).result?.workspace?.commit).toBe(sha('c'));
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });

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
const [LIST, UPGRADE] = [
  'commit_records',
  MIGRATIONS.find((m) => m.includes('TABLE commit_records'))!,
];
/**
 * Everything so far as earlier versions left it, upgraded now: they named nobody as the first and kept no
 * order, and what was recorded for this task has the time of a clock that had been set back by an hour.
 */
const asBefore = (taskId: string, by = HOUR) => {
  for (const { type, name } of w.db.all<{ type: string; name: string }>(
    "SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view') AND sql LIKE ?",
    `%${LIST}%`,
  ))
    w.db.raw.exec(`DROP ${type} ${name}`);
  w.db.raw.exec(`DROP VIEW commit_sources; DROP TABLE ${LIST}`);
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
  w.db.raw.exec(UPGRADE);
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

describe('a commit of which only a short sha, or more than its sha, was recorded', () => {
  const FULL = sha('c');
  const link = `https://git.example/core/commit/${FULL}`;
  it.each(['c'.repeat(8), 'c'.repeat(7), FULL.toUpperCase(), link, `${FULL}\n`, `\t${FULL}`])(
    'is not reviewed by whoever recorded it first as %j',
    async (ref) => {
      w = await loopWorld();
      const taskId = await taskOf(w.impl, 'Pay page');
      await commits(w.rev, null, ref);
      expect((await ask(taskId, FULL)).status).toBe(400);
      await commits(w.impl, taskId, FULL);
      expect((await ask(taskId, FULL)).status).toBe(400);
    },
  );

  it('nor in an event, as `git commit` shows it', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await reports(w.rev, 'c'.repeat(7));
    await commits(w.impl, taskId, FULL);
    expect((await ask(taskId, FULL)).status).toBe(400);
  });

  it('nor when the implementer recorded it in short as well', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.rev, null, 'c'.repeat(8));
    await commits(w.impl, taskId, 'c'.repeat(8));
    expect((await ask(taskId, FULL)).status).toBe(400);
  });

  it.each(['event', 'evidence'])(
    'nor when the implementer had recorded only a short one before them: in %s',
    async (as) => {
      w = await loopWorld();
      const taskId = await taskOf(w.impl, 'Pay page');
      // It can be another commit with the same beginning.
      if (as === 'event') await reports(w.impl, 'c'.repeat(7));
      else await commits(w.impl, taskId, 'c'.repeat(8));
      await commits(w.rev, null, FULL);
      expect((await ask(taskId, FULL)).status).toBe(400);
      await commits(w.impl, taskId, FULL);
      expect((await ask(taskId, FULL)).status).toBe(400);
    },
  );

  it('nor when they recorded another one with the same beginning only later', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.rev, null, 'c'.repeat(8));
    await commits(w.rev, null, `${'c'.repeat(8)}${'2'.repeat(32)}`);
    await commits(w.impl, taskId, FULL);
    expect((await ask(taskId, FULL)).status).toBe(400);
  });

  it.each([FULL, 'c'.repeat(8)])('but by somebody who did so after its maker: %s', async (made) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, made);
    await commits(w.rev, null, 'c'.repeat(8));
    await reports(w.rev, 'c'.repeat(7));
    const review = await ask(taskId, FULL);
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBe('approve');
  });
});

describe('a commit that the reviewer named as theirs without recording it', () => {
  it('is not reviewed by them: they had asked for a review of it', async () => {
    w = await loopWorld();
    const other = await taskOf(w.rev, 'Other');
    const asked = await w.rev.call('POST', '/reviews', {
      ...{ as: w.rev.ref, project: 'core', taskId: other, reviewer: w.impl.ref, repository: REPO },
      ...{ commit: sha('c'), requirements: 'Look at it.' },
    });
    expect(asked.status).toBe(201);
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });

  it('nor when they had handed another task over with it', async () => {
    w = await loopWorld();
    const other = await taskOf(w.rev, 'Other');
    const given = await w.rev.call('POST', '/handoffs', {
      ...{ as: w.rev.ref, taskId: other, to: w.mimpl.ref, commit: sha('c') },
      ...{ progress: 'Half of it.', nextAction: 'The rest.' },
    });
    expect(given.status).toBe(201);
    const taskId = await taskOf(w.impl, 'Pay page');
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

  it('nor when their run ended first, although the one of the implementer was added before it', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const run = await implementing(taskId);
    await reviewersRun('implement', sha('c'));
    await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
    asBefore(taskId);
    expect((await ask(taskId, sha('c'))).status).toBe(400);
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

describe('an approval that is on record already', () => {
  it.each(MADE)('stops counting when its reviewer made the commit: %s', async (_, made) => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    expect((await ask(taskId, sha('c'))).status).toBe(201);
    await w.verdict('approve');
    await made(sha('c'));
    await commits(w.impl, taskId, sha('c'));
    asBefore(taskId);
    expect(await verdictOn(taskId)).toBeNull();
  });
});

describe('upgrading an existing database', () => {
  it('comes after every step that others have made already', () => {
    // Its number says which steps a database has: one that is put before another would be left out.
    const channels = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE channel_posts'));
    expect([channels, MIGRATIONS.indexOf(UPGRADE)]).toEqual([29, 30]);
  });

  it('lists who named which commit, as far as that is on record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-commits-'));
    try {
      const file = join(dir, 'old.sqlite');
      const old = new DatabaseSync(file);
      const before = MIGRATIONS.indexOf(UPGRADE);
      for (const m of MIGRATIONS.slice(0, before)) old.exec(m);
      old.exec(`PRAGMA foreign_keys = OFF; PRAGMA user_version = ${before}`);
      const add = (table: string, row: Record<string, string | null>, doc: object) => {
        const all = { ...row, project_id: 'p', doc: JSON.stringify(doc) };
        const names = Object.keys(all);
        old
          .prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => '?').join()})`)
          .run(...Object.values(all));
      };
      const [a, b] = ['a', 'b'].map((id) => ({ kind: 'agent', id }));
      const evidence = (id: string, kind: string, ref: string, at: string) =>
        add('evidence', { id, kind, recorded_at: at }, { ref, provenance: { reportedBy: a } });
      evidence('e1', 'commit', sha('c').toUpperCase(), 't9');
      evidence('e2', 'commit', `${'c'.repeat(8)}\n`, 't1');
      evidence('e3', 'commit', 'not a commit', 't1');
      evidence('e4', 'test', sha('c'), 't1');
      const event = { session_id: 's', event_key: 'k', agent_id: 'b', occurred_at: 't0' };
      add('events', { id: 'v1', type: 'commit_created', ...event }, { data: { sha: sha('d') } });
      const run = {
        task_id: 't',
        agent_id: 'b',
        status: 'succeeded',
        run_at: 't',
        created_at: 't',
      };
      const made = { workspace: { commit: sha('e'), baseCommit: sha('0') } };
      add('runs', { id: 'r1', ...run }, { mode: 'implement', updatedAt: 't5', result: made });
      add('runs', { id: 'r2', ...run }, { mode: 'review', updatedAt: 't5', result: made });
      const asked = { reviewer: 'agent:b', status: 'open', created_at: 't6' };
      add('reviews', { id: 'q1', ...asked }, { commit: sha('f'), implementer: a, requestedBy: a });
      add('reviews', { id: 'q2', ...asked }, { commit: sha('f'), implementer: a, requestedBy: b });
      old.close();
      const db = new Db(file);
      expect(
        db.all('SELECT sha, actor, at, source_id AS id, earlier FROM commit_records ORDER BY n'),
      ).toEqual([
        { sha: sha('d'), actor: 'agent:b', at: 't0', id: 'v1', earlier: 1 },
        { sha: sha('c'), actor: 'agent:a', at: 't9', id: 'e1', earlier: 1 },
        { sha: 'c'.repeat(8), actor: 'agent:a', at: 't1', id: 'e2', earlier: 1 },
        { sha: sha('f'), actor: 'agent:a', at: 't6', id: 'q1', earlier: 1 },
        { sha: sha('e'), actor: 'agent:b', at: 't5', id: 'r1', earlier: 1 },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('an older server that still writes to the same database', () => {
  /** As 1.21.0 records it: by the clock, and without a word about who was first. */
  const byOlder = (who: Bot, taskId: string | null, commit: string, at: string) => {
    const id = newId('evidence');
    const { project_id } = w.db.get<{ project_id: string }>(
      'SELECT project_id FROM tasks LIMIT 1',
    )!;
    const doc = {
      ...{ schemaVersion: 1, id, projectId: project_id, ...(taskId ? { taskId } : {}) },
      ...{ kind: 'commit', ref: commit, summary: 'made it', recordedAt: at },
      provenance: { source: 'observed', reportedBy: who.ref, via: 'api' },
    };
    w.db.run(
      'INSERT INTO evidence (id, project_id, task_id, kind, recorded_at, doc) VALUES (?, ?, ?, ?, ?, ?)',
      ...[id, project_id, taskId, 'commit', at, JSON.stringify(doc)],
    );
  };
  const [EARLY, LATE] = ['2026-12-23T09:00:00.000Z', '2026-12-25T09:00:00.000Z'];

  it('cannot make the maker look independent', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('a'));
    byOlder(w.rev, null, sha('c'), LATE);
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(400);
  });

  it('nor whoever came later look like the maker', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    byOlder(w.rev, null, sha('c'), EARLY);
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBe('approve');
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

  it('nor does what the reviewer reports in this version take it from the maker', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    asBefore(taskId);
    await reports(w.rev, sha('c'));
    const review = await ask(taskId, sha('c'));
    expect(review.status).toBe(201);
    expect((await approve(review.data.id)).status).toBe(201);
    expect(await verdictOn(taskId)).toBe('approve');
  });

  it('is listed once for each record, however often that is saved', async () => {
    w = await loopWorld();
    const taskId = await taskOf(w.impl, 'Pay page');
    const run = await implementing(taskId);
    await commits(w.impl, taskId, sha('c'));
    await w.complete(w.impl, run, w.made('src/x.ts', sha('c'), run.id));
    w.db.run('UPDATE runs SET doc = doc, status = status');
    expect(w.db.all('SELECT sha, source FROM commit_records ORDER BY n')).toEqual([
      { sha: '', source: 'runs' },
      { sha: sha('c'), source: 'evidence' },
      { sha: sha('c'), source: 'runs' },
      // The loop asks for a review in their name.
      { sha: sha('c'), source: 'reviews' },
    ]);
  });

  it('is not made by a run of the reviewer that only began from it', async () => {
    w = await loopWorld();
    await reviewersRun('implement', sha('c'), sha('c'));
    const taskId = await taskOf(w.impl, 'Pay page');
    await commits(w.impl, taskId, sha('c'));
    expect((await ask(taskId, sha('c'))).status).toBe(201);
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
