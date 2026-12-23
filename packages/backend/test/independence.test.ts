/** A review is independent only of somebody else's work, whatever the request says about it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
