/** A review is independent only of somebody else's work, whatever the request says about it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    const other = await review(t, { as: who.claude, reviewer: who.codex, sha: FULL });
    await approve(other.data.id, who.codex);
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

  it('by a reviewer who recorded the same commit again, or made an earlier one', async () => {
    const t = await task(who.claude);
    await commit(t, who.codex, B);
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
});
