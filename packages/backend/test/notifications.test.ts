import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InboxResponse, Message, ReviewRequest, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const PROJECT = 'agent-platform-ycs';
const words = (n: number) => 'word '.repeat(n / 5).trimEnd();
const TITLE = words(200);

/** Notifications are a side effect: they never make a valid request fail. */
describe('generated notifications', () => {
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

  const inbox = async (a: { kind: 'agent' | 'human'; id: string }): Promise<Message[]> =>
    (await s.call<InboxResponse>('GET', `/inbox?recipient=${a.kind}:${a.id}&peek=true`)).data
      .messages;
  const createTask = (extra: Record<string, unknown> = {}) =>
    s.call<Task>('POST', '/tasks', {
      as: ref(who.human),
      project: PROJECT,
      title: TITLE,
      assignee: ref(who.claude),
      ...extra,
    });

  it('assigns a task with the longest allowed title and description', async () => {
    const t = await createTask({ description: words(20_000) });
    expect(t.error).toBeUndefined();
    const [m] = await inbox(who.claude);
    expect(m!.subject!.length).toBeLessThanOrEqual(200);
    expect(m!.body.length).toBeLessThanOrEqual(20_000);
    expect(m!.body).toContain(t.data.id);
    expect(m!.body).toContain('shortened');
    expect(m!.body).toContain('not authorization for privileged');
  });

  it('delivers a handoff at the size limits with its next action intact', async () => {
    const t = (await createTask()).data;
    const items = Array.from({ length: 50 }, () => words(280));
    const h = await s.call('POST', '/handoffs', {
      as: ref(who.claude),
      taskId: t.id,
      to: ref(who.codex),
      progress: words(20_000),
      completedSteps: items,
      remainingWork: items,
      nextAction: 'Run the migration rehearsal first.',
    });
    expect(h.error).toBeUndefined();
    const m = (await inbox(who.codex)).find((x) => x.kind === 'handoff')!;
    expect(m.body.length).toBeLessThanOrEqual(20_000);
    expect(m.body).toContain('Run the migration rehearsal first.');
  });

  it('accepts a review request and a result at the size limits', async () => {
    const t = (await createTask()).data;
    const r = await s.call<ReviewRequest>('POST', '/reviews', {
      as: ref(who.claude),
      project: PROJECT,
      taskId: t.id,
      reviewer: ref(who.codex),
      requirements: words(20_000),
      changedFiles: Array.from({ length: 200 }, (_, i) => `src/${'d'.repeat(380)}/${i}.ts`),
    });
    expect(r.error).toBeUndefined();
    const asked = (await inbox(who.codex)).find((x) => x.kind === 'review_request')!;
    expect(asked.body).toContain(`/v1/reviews/${r.data.id}/results`);
    const res = await s.call('POST', `/reviews/${r.data.id}/results`, {
      as: ref(who.codex),
      verdict: 'request_changes',
      summary: words(20_000),
      findings: [{ severity: 'blocker', summary: 'Broken' }],
    });
    expect(res.error).toBeUndefined();
    const answer = (await inbox(who.claude)).find((x) => x.kind === 'review_response')!;
    expect(answer.body).toContain('not proof of correctness');
  });

  it('lets a person take over a task', async () => {
    const t = (await createTask({ title: 'Stuck' })).data;
    const out = await s.call<Task>('POST', `/tasks/${t.id}/transfer`, {
      as: ref(who.human),
      to: ref(who.human),
      note: 'I will finish this one',
    });
    expect(out.error).toBeUndefined();
    expect(out.data.assignee).toEqual(ref(who.human));
    expect(await inbox(who.human)).toHaveLength(0);
    // The previous owner still learns about it.
    expect((await inbox(who.claude)).some((m) => m.subject?.includes('transferred'))).toBe(true);
  });

  it("lets a person review an agent's work themselves", async () => {
    const t = (await createTask({ title: 'Feature' })).data;
    const r = await s.call<ReviewRequest>('POST', '/reviews', {
      as: ref(who.human),
      project: PROJECT,
      taskId: t.id,
      reviewer: ref(who.human),
      requirements: 'Look at it myself',
    });
    expect(r.error).toBeUndefined();
    const res = await s.call('POST', `/reviews/${r.data.id}/results`, {
      as: ref(who.human),
      verdict: 'approve',
      summary: 'Fine',
    });
    expect(res.error).toBeUndefined();
  });
});
