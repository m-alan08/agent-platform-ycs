/**
 * Cross-agent verification (protocol 1.4.0): an approval or a passing test of older code must not
 * verify newer changes; requested fixes are tracked to a response; criteria travel with the review.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
type V = {
  latestObservedTest: string | null;
  independentReview: string | null;
  reviewOutdated?: boolean;
  testOutdated?: boolean;
  approvalOutdated?: boolean;
  reviewedCommit?: string | null;
  latestCommit?: string | null;
};

describe('review freshness and finding resolution', () => {
  it('does not let an approval of an older commit verify newer changes', async () => {
    let t = Date.parse('2026-12-01T00:00:00Z');
    const clock = () => new Date((t += 1000));
    s = await startServer(undefined, clock);
    const ids = await bootstrap(s);
    const task = await s.call<{ id: string }>('POST', '/tasks', {
      project: P,
      as: ref(ids.human),
      title: 'Refuse redirects',
      assignee: ref(ids.codex),
      acceptanceCriteria: ['No token follows a redirect', 'Test fails without the fix'],
    });
    const tid = task.data.id;
    await s.call('PATCH', `/tasks/${tid}`, { as: ref(ids.codex), state: 'in_progress' });
    const test = async (commit: string) =>
      s.call('POST', '/events', {
        events: [
          {
            eventKey: `test-${commit}-${t}`,
            sessionId: ids.codex.sessionId,
            occurredAt: clock().toISOString(),
            source: 'observed',
            taskId: tid,
            data: {
              type: 'test_run',
              test: {
                command: 'pnpm test',
                passed: 3,
                failed: 0,
                exitCode: 0,
                commit,
                dirty: false,
              },
            },
          },
        ],
      });
    const verification = async () =>
      (await s.call<{ task: { verification: V } }>('GET', `/tasks/${tid}`)).data.task.verification;

    const commit = (sha: string, summary: string) =>
      s.call('POST', '/evidence', {
        project: P,
        as: ref(ids.codex),
        taskId: tid,
        kind: 'commit',
        ref: sha,
        summary,
        source: 'observed',
      });
    // (1.7.0) A review is pinned to a recorded implementation commit, never to itself.
    await commit(A, 'Refuse redirects');
    await test(A);
    const r1 = await s.call<{ id: string; acceptanceCriteria: string[] }>('POST', '/reviews', {
      project: P,
      as: ref(ids.codex),
      taskId: tid,
      reviewer: ref(ids.claude),
      requirements: 'Check the redirect fix',
      commit: A,
    });
    expect(r1.data.acceptanceCriteria).toEqual([
      'No token follows a redirect',
      'Test fails without the fix',
    ]);
    const res1 = await s.call<{ id: string }>('POST', `/reviews/${r1.data.id}/results`, {
      as: ref(ids.claude),
      verdict: 'request_changes',
      summary: 'One gap',
      findings: [
        { severity: 'major', summary: 'Retries can still follow redirects' },
        { severity: 'nit', summary: 'Comment wording' },
      ],
    });
    let detail = await s.call<{ openFixes: number; freshness: { status: string } }>(
      'GET',
      `/reviews/${r1.data.id}`,
    );
    expect(detail.data.openFixes).toBe(1); // the nit is a suggestion, not a requested fix
    expect(detail.data.freshness.status).toBe('current');

    // Only the implementer (or requester) answers a finding.
    const wrong = await s.call('POST', `/reviews/${r1.data.id}/findings/resolve`, {
      as: ref(ids.claude),
      resultId: res1.data.id,
      index: 0,
      status: 'fixed',
      note: 'n/a',
    });
    expect(wrong.status).toBe(403);
    const fixed = await s.call<{ openFixes: number; freshness: { status: string } }>(
      'POST',
      `/reviews/${r1.data.id}/findings/resolve`,
      {
        as: ref(ids.codex),
        resultId: res1.data.id,
        index: 0,
        status: 'fixed',
        commit: B,
        note: 'redirect: error on retries too',
      },
    );
    expect(fixed.data.openFixes).toBe(0);

    // The fix lands as commit B: the first review is now outdated.
    await commit(B, 'Refuse redirects on retries');
    detail = await s.call('GET', `/reviews/${r1.data.id}`);
    expect(detail.data.freshness.status).toBe('outdated');
    let v = await verification();
    expect(v.latestCommit).toBe(B);
    expect(v.testOutdated).toBe(true); // the passing test ran on A

    // Re-review of B: the reviewer sees the earlier requested fix and the implementer's response.
    const r2 = await s.call<{ id: string }>('POST', '/reviews', {
      project: P,
      as: ref(ids.codex),
      taskId: tid,
      reviewer: ref(ids.claude),
      requirements: 'Re-review the fix',
      commit: B,
    });
    const inbox = await s.call<{ messages: Array<{ reviewRequestId?: string; body: string }> }>(
      'GET',
      `/inbox?recipient=agent:${ids.claude.id}&peek=true`,
    );
    const req2 = inbox.data.messages.find((m) => m.reviewRequestId === r2.data.id)!;
    expect(req2.body).toContain('Requested fixes from earlier reviews');
    expect(req2.body).toContain('fixed in bbbbbbb');
    expect(req2.body).toContain('No token follows a redirect');
    await s.call('POST', `/reviews/${r2.data.id}/results`, {
      as: ref(ids.claude),
      verdict: 'approve',
      summary: 'Fix confirmed',
    });
    v = await verification();
    expect(v.independentReview).toBe('approve');
    expect(v.reviewOutdated).toBe(false);
    // Approval alone is not enough while the only passing test predates B.
    let up = await s.call('PATCH', `/tasks/${tid}`, { as: ref(ids.codex), state: 'completed' });
    expect(up.status).toBe(200);
    up = await s.call('PATCH', `/tasks/${tid}`, { as: ref(ids.codex), state: 'verified' });
    expect(up.status).toBe(409);
    await test(B);
    expect((await verification()).testOutdated).toBe(false);
    // (1.7.0) Current review and test still do not verify without a person.
    up = await s.call('PATCH', `/tasks/${tid}`, { as: ref(ids.codex), state: 'verified' });
    expect(up.status).toBe(409);
    // An approval names the commit the person saw; a stale one is refused.
    const stale = await s.call('POST', '/approvals', { as: ids.human, taskId: tid, commit: A });
    expect(stale.status).toBe(409);
    const approval = await s.call<{ commit: string }>('POST', '/approvals', {
      as: ids.human,
      taskId: tid,
      commit: B,
    });
    expect(approval.data.commit).toBe(B);
    expect((await verification()).approvalOutdated).toBe(false);

    // A later change after the approval makes it outdated again, and the dashboard is told.
    await s.call('POST', '/evidence', {
      project: P,
      as: ref(ids.codex),
      taskId: tid,
      kind: 'commit',
      ref: 'c'.repeat(40),
      summary: 'Follow-up tweak',
      source: 'observed',
    });
    v = await verification();
    expect(v.reviewOutdated).toBe(true);
    expect(v.testOutdated).toBe(true);
    expect(v.approvalOutdated).toBe(true);
    up = await s.call('PATCH', `/tasks/${tid}`, { as: ref(ids.codex), state: 'verified' });
    expect(up.status).toBe(409);
    const sig = await s.call<Array<{ kind: string; detail: string }>>(
      'GET',
      `/coordination?project=${P}`,
    );
    const outdated = sig.data.find((x) => x.kind === 'outdated_review');
    expect(outdated?.detail).toMatch(/ccccccc.*does not verify the newer changes/);
  });
});
