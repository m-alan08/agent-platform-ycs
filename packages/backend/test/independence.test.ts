/** A review is independent only of somebody else's work, whatever the request says about it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run, TaskHistoryEntry } from '@ycs/protocol';
import { sameActor } from '@ycs/protocol';
import { getTaskRecord, verificationFor } from '../src/services/tasks';
import { bootstrap, ref, startServer } from './helpers';

const P = 'agent-platform-ycs';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
let s: Awaited<ReturnType<typeof startServer>>;
let who: Awaited<ReturnType<typeof bootstrap>>;
beforeEach(async () => {
  s = await startServer();
  who = await bootstrap(s);
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});

type Who = { kind: 'agent' | 'human'; id: string };
const task = async (assignee?: Who) =>
  (
    await s.call<{ id: string }>('POST', '/tasks', {
      ...{ project: P, as: ref(who.human), title: 'Divide' },
      ...(assignee ? { assignee: ref(assignee) } : {}),
    })
  ).data.id;
const commit = (taskId: string, by: Who, sha: string) =>
  s.call('POST', '/evidence', {
    ...{ project: P, as: ref(by), taskId, kind: 'commit', ref: sha, summary: 'c' },
  });
const review = (taskId: string, o: { as: Who; implementer?: Who; reviewer: Who; sha?: string }) =>
  s.call<{ id: string }>('POST', '/reviews', {
    ...{ project: P, as: ref(o.as), taskId, reviewer: ref(o.reviewer), requirements: 'Works.' },
    ...(o.implementer ? { implementer: ref(o.implementer) } : {}),
    ...(o.sha ? { commit: o.sha } : {}),
  });
const approve = (id: string, by: Who) =>
  s.call('POST', `/reviews/${id}/results`, {
    ...{ as: ref(by), verdict: 'approve', summary: 'Fine.', findings: [] },
  });
const verification = async (taskId: string) =>
  (await s.call<{ task: { verification: Record<string, unknown> } }>('GET', `/tasks/${taskId}`))
    .data.task.verification;

describe('reviewing one’s own work', () => {
  it.each([
    ['naming its commit', A],
    ['naming no commit', undefined],
  ])('is refused although the request names another implementer, %s', async (_, sha) => {
    const t = await task(who.claude);
    await commit(t, who.claude, A);
    const r = await review(t, {
      ...{ as: who.claude, implementer: who.codex, reviewer: who.claude },
      ...(sha ? { sha } : {}),
    });
    expect(r.status).toBe(400);
    expect(r.error!.message).toContain('independent');
  });

  it('is refused for the assignee also before it has recorded a commit', async () => {
    const t = await task(who.claude);
    const r = await review(t, {
      ...{ as: who.claude, implementer: who.codex, reviewer: who.claude, sha: A },
    });
    expect(r.status).toBe(400);
  });

  it('is refused for a recorded author also when a person asks for it', async () => {
    const t = await task(who.claude);
    await commit(t, who.claude, A);
    const r = await review(t, {
      ...{ as: who.human, implementer: who.codex, reviewer: who.claude, sha: A },
    });
    expect(r.status).toBe(400);
  });

  it('does not count when the reviewer turns out to have made the commit', async () => {
    const t = await task();
    const r = await review(t, {
      ...{ as: who.claude, implementer: who.codex, reviewer: who.claude, sha: A },
    });
    expect(r.status).toBe(201);
    await approve(r.data.id, who.claude);
    await commit(t, who.claude, A);
    expect((await verification(t)).independentReview).toBeNull();
  });
});

describe('who made a commit', () => {
  const FULL = `abcdef1${'2'.repeat(33)}`;

  it('is not decided by a short sha that somebody else recorded earlier', async () => {
    const t = await task(who.claude);
    await commit(t, who.codex, FULL.slice(0, 7));
    await commit(t, who.claude, FULL);
    const own = { as: who.claude, implementer: who.codex, reviewer: who.claude, sha: FULL };
    expect((await review(t, own)).status).toBe(400);
    // Nor is whoever recorded the short one independent: it can be this very commit.
    const theirs = await review(t, { as: who.claude, reviewer: who.codex, sha: FULL });
    expect(theirs.status).toBe(400);
    const other = await review(t, { as: who.claude, reviewer: who.human, sha: FULL });
    await approve(other.data.id, who.human);
    expect((await verification(t)).independentReview).toBe('approve');
  });

  it('is the same for the summary and the signals: a review of own work says nothing', async () => {
    const t = await task(who.codex);
    await s.call('PATCH', `/tasks/${t}`, { as: ref(who.codex), state: 'in_progress' });
    const own = { as: who.claude, implementer: who.codex, reviewer: who.claude, sha: A };
    const r = await review(t, own);
    expect(r.status).toBe(201);
    await approve(r.data.id, who.claude);
    const about = async () => {
      const url = `/summary?project=${P}`;
      const { items } = (await s.call<{ items: Array<{ reviewId?: string }> }>('GET', url)).data;
      return items.filter((i) => i.reviewId === r.data.id);
    };
    expect(await about()).toHaveLength(1); // approved, and nothing says yet whose commit it is
    await commit(t, who.claude, A);
    expect(await about()).toEqual([]);
    await commit(t, who.codex, B);
    const signals = await s.call<unknown>('GET', `/overview?project=${P}`);
    expect(signals.status).toBe(200);
    expect(JSON.stringify(signals.data)).not.toContain('outdated_review');
  });
});

describe('when only one reviewer (codex) may approve', () => {
  /** What decides, as an objective sees it; `human` is another reviewer, who may only object. */
  const decided = (t: string) =>
    verificationFor(s.app.ctx, getTaskRecord(s.app.ctx, t), (by) => sameActor(by, ref(who.codex)))
      .independentReview;
  const say = async (t: string, by: Who, verdict: 'approve' | 'request_changes', sha = A) => {
    const r = await review(t, { as: who.claude, implementer: who.claude, reviewer: by, sha });
    const findings = verdict === 'approve' ? [] : [{ severity: 'major', summary: 'No.' }];
    const body = { as: ref(by), verdict, summary: 'S.', findings };
    expect((await s.call('POST', `/reviews/${r.data.id}/results`, body)).status).toBe(201);
  };
  const start = async () => {
    const t = await task(who.claude);
    await commit(t, who.claude, A);
    return t;
  };

  it('another approval counts for nothing, before or after an objection', async () => {
    const t = await start();
    await say(t, who.human, 'approve');
    expect(decided(t)).toBeNull();
    await say(t, who.codex, 'request_changes');
    await say(t, who.human, 'approve');
    expect(decided(t)).toBe('request_changes');
  });

  it('another objection counts until it is withdrawn, also in a new review', async () => {
    const t = await start();
    await say(t, who.codex, 'approve');
    await say(t, who.human, 'request_changes');
    expect(decided(t)).toBe('request_changes');
    await say(t, who.human, 'approve');
    expect(decided(t)).toBe('approve');
  });

  it('withdrawn before the reviewer approves, it does not count either', async () => {
    const t = await start();
    await say(t, who.human, 'request_changes');
    await say(t, who.human, 'approve');
    expect(decided(t)).toBeNull();
    await say(t, who.codex, 'approve');
    expect(decided(t)).toBe('approve');
  });

  it('an objection to an older commit does not outlive an approval of the current one', async () => {
    const t = await start();
    await say(t, who.human, 'request_changes');
    await commit(t, who.claude, B);
    await say(t, who.human, 'approve', B);
    expect(decided(t)).toBeNull();
    await say(t, who.codex, 'approve', B);
    expect(decided(t)).toBe('approve');
  });
});

describe('reviewing somebody else’s work still counts', () => {
  it('by the usual reviewer', async () => {
    const t = await task(who.claude);
    await commit(t, who.claude, A);
    const r = await review(t, { as: who.claude, reviewer: who.codex, sha: A });
    await approve(r.data.id, who.codex);
    expect(await verification(t)).toMatchObject({
      ...{ independentReview: 'approve', reviewOutdated: false, reviewUnpinned: false },
    });
  });

  it('by a reviewer who recorded the same commit again', async () => {
    const t = await task(who.claude);
    await commit(t, who.claude, A);
    await commit(t, who.codex, A);
    const r = await review(t, { as: who.claude, reviewer: who.codex, sha: A });
    await approve(r.data.id, who.codex);
    expect((await verification(t)).independentReview).toBe('approve');
  });

  it('by the agent the task was handed to', async () => {
    const t = await task(who.codex);
    await commit(t, who.claude, A);
    const r = await review(t, {
      ...{ as: who.codex, implementer: who.claude, reviewer: who.codex, sha: A },
    });
    await approve(r.data.id, who.codex);
    expect((await verification(t)).independentReview).toBe('approve');
  });

  it('by whoever got the task and has not begun with it', async () => {
    const t = await task(who.claude);
    await state(t, who.claude, 'in_progress');
    await commit(t, who.claude, A);
    await assign(t, who.codex);
    const r = await review(t, {
      as: who.human,
      implementer: who.claude,
      reviewer: who.codex,
      sha: A,
    });
    expect(r.status).toBe(201);
    await approve(r.data.id, who.codex);
    expect((await verification(t)).independentReview).toBe('approve');
    // What they begin afterwards does not take back what they said before, about the same commit.
    await state(t, who.codex, 'in_progress');
    expect((await verification(t)).independentReview).toBe('approve');
    await state(t, who.codex, 'completed');
    expect((await verification(t)).independentReview).toBe('approve');
  });
});

const state = async (taskId: string, as: Who, to: string, note?: string) => {
  const r = await s.call('PATCH', `/tasks/${taskId}`, {
    ...{ as: ref(as), state: to, ...(note ? { note } : {}) },
  });
  expect(r.status).toBe(200);
};
const assign = async (taskId: string, to: Who) =>
  expect(
    (await s.call('POST', `/tasks/${taskId}/assign`, { as: ref(who.human), assignee: ref(to) }))
      .status,
  ).toBe(200);
/** Unlike `assign`, also possible while a review is open. */
const transfer = async (taskId: string, to: Who) => {
  const body = { as: ref(who.human), to: ref(to), note: 'Go on.' };
  expect((await s.call('POST', `/tasks/${taskId}/transfer`, body)).status).toBe(200);
};
const third = async (key = 'test:gemini') => {
  const r = await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
    agent: { agentKey: key, provider: 'other', displayName: key, origin: 'test_client' },
    ...{ developer: { handle: 'alan' }, session: { project: P, repository: P } },
  });
  return { kind: 'agent' as const, id: r.data.agent.id };
};

/** How Claude can have worked on the task without a commit of its own in the records. */
const WORK: Array<[string, (t: string) => Promise<unknown>]> = [
  ['began with it', (t) => state(t, who.claude, 'in_progress')],
  [
    'began with it, with a note that looks like a reviewer’s',
    (t) =>
      state(t, who.claude, 'in_progress', 'changes requested in rvr_01M9S5KXB6N8MTHJ4PKVXXTG8Z'),
  ],
  [
    'declared what it changes',
    async (t) => {
      const body = { as: ref(who.claude), intent: 'Write it', paths: ['src/a.ts'] };
      expect((await s.call('POST', `/tasks/${t}/claim`, body)).status).toBe(201);
    },
  ],
  [
    'was seen changing files for it',
    async (t) => {
      const r = await s.call<{ results: Array<{ status: string }> }>('POST', '/events', {
        events: [
          {
            ...{ eventKey: `edit-${t}`, sessionId: who.claude.sessionId, taskId: t },
            ...{ occurredAt: new Date().toISOString(), source: 'observed' },
            data: { type: 'files_changed', files: ['src/a.ts'] },
          },
        ],
      });
      expect(r.data.results[0]!.status).toBe('created');
    },
  ],
  ['made an earlier commit', (t) => commit(t, who.claude, B)],
];

describe('whoever worked on the task before it was given to somebody else', () => {
  /** Claude works on it in this way, then the task goes to Codex, which makes the commit. */
  const given = async (work: (t: string) => Promise<unknown>, how: 'assign' | 'transfer') => {
    const t = await task(who.claude);
    await work(t);
    await (how === 'assign' ? assign : transfer)(t, who.codex);
    await state(t, who.codex, 'in_progress');
    await commit(t, who.codex, A);
    return t;
  };

  it.each(WORK)('is not asked to review it: %s', async (_, work) => {
    for (const how of ['assign', 'transfer'] as const) {
      const t = await given(work, how);
      for (const as of [who.codex, who.human]) {
        const r = await review(t, { as, implementer: who.codex, reviewer: who.claude, sha: A });
        expect([how, r.status, r.error?.message]).toEqual([
          ...[how, 400],
          expect.stringContaining('independent'),
        ]);
      }
    }
  });

  it('nor anybody further back in its history', async () => {
    const t = await given(WORK[0]![1], 'assign');
    const gemini = await third();
    await assign(t, gemini);
    await state(t, gemini, 'in_progress');
    await commit(t, gemini, B);
    for (const reviewer of [who.claude, who.codex])
      expect((await review(t, { as: gemini, reviewer, sha: B })).status).toBe(400);
    expect(
      (await review(t, { as: gemini, reviewer: await third('test:new'), sha: B })).status,
    ).toBe(201);
  });

  it.each(WORK)(
    'approves nothing when it was asked before it did: %s; an objection still counts',
    async (_, work) => {
      const t = await task(who.codex);
      await state(t, who.codex, 'in_progress');
      await commit(t, who.codex, A);
      const r = await review(t, { as: who.codex, reviewer: who.claude, sha: A });
      expect(r.status).toBe(201);
      await transfer(t, who.claude);
      await work(t);
      await transfer(t, who.codex);
      await commit(t, who.codex, A); // the reviewed commit is the current one again
      await approve(r.data.id, who.claude);
      expect((await verification(t)).independentReview).toBeNull();
      const findings = [{ severity: 'major', summary: 'No.' }];
      const body = { as: ref(who.claude), verdict: 'request_changes', summary: 'S.', findings };
      expect((await s.call('POST', `/reviews/${r.data.id}/results`, body)).status).toBe(201);
      expect((await verification(t)).independentReview).toBe('request_changes');
      const signals = await s.call<unknown>('GET', `/overview?project=${P}`);
      expect(JSON.stringify(signals.data)).not.toContain('outdated_review');
    },
  );

  it('is found in records written before the assignee was kept with them', async () => {
    const t = await given(WORK[0]![1], 'assign');
    const { db } = s.app;
    const rows = db.all<{ seq: number; doc: string }>('SELECT seq, doc FROM task_history');
    for (const { seq, doc } of rows) {
      const { assignee: _, ...entry } = JSON.parse(doc) as TaskHistoryEntry;
      db.run('UPDATE task_history SET doc = ? WHERE seq = ?', JSON.stringify(entry), seq);
    }
    const r = await review(t, { as: who.codex, reviewer: who.claude, sha: A });
    expect(r.status).toBe(400);
  });

  it('is told to whoever finishes the task: the approval is not an independent one', async () => {
    const t = await task(who.codex);
    await state(t, who.codex, 'in_progress');
    await commit(t, who.codex, A);
    const r = await review(t, { as: who.codex, reviewer: who.claude, sha: A });
    await transfer(t, who.claude);
    await state(t, who.claude, 'in_progress');
    await state(t, who.claude, 'review_requested');
    await approve(r.data.id, who.claude);
    const { items } = (
      await s.call<{ items: Array<{ id: string }> }>('GET', `/summary?project=${P}`)
    ).data;
    expect(items.map((i) => i.id)).not.toContain(`complete:${r.data.id}`);
  });
});

describe('a managed run that was started and taken away', () => {
  it.each(['task', 'implement'] as const)('makes its agent an implementer: %s', async (mode) => {
    await s.close();
    s.cleanup();
    s = await startServer(undefined, undefined, { managedRuns: 'on' });
    who = await bootstrap(s);
    const t = await task(who.claude);
    const asked = await s.call<Run>('POST', '/runs', {
      ...{ as: ref(who.human), taskId: t, agent: ref(who.claude), mode },
      ...(mode === 'implement'
        ? { workspace: { repository: P, scope: ['src/'], test: 'unit' } }
        : {}),
    });
    expect([asked.status, asked.error]).toEqual([201, undefined]);
    // Asked for, but never begun: no work yet.
    await assign(t, who.codex);
    await commit(t, who.codex, A);
    const ask = () => review(t, { as: who.codex, reviewer: who.claude, sha: A });
    expect((await ask()).status).toBe(201);

    await assign(t, who.claude);
    const again = await s.call<Run>('POST', '/runs', {
      ...{ as: ref(who.human), taskId: t, agent: ref(who.claude), mode },
      ...(mode === 'implement'
        ? { workspace: { repository: P, scope: ['src/'], test: 'unit' } }
        : {}),
    });
    expect(again.status).toBe(201);
    const claimed = await s.call<{ run: Run | null }>('POST', '/runs/claim', {
      ...{ as: ref(who.claude), workerId: 'w', leaseSeconds: 600 },
    });
    expect(claimed.data.run?.id).toBe(again.data.id);
    await assign(t, who.codex);
    const refused = await ask();
    expect(refused.status).toBe(400);
    expect(refused.error!.message).toContain('independent');
  });
});
