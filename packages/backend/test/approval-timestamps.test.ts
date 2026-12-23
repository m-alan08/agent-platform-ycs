/**
 * Verification evidence is ordered by when this server recorded it, never by the client's
 * `occurredAt`. Reported by Adam (coordination request 0003): a backdated or offset timestamp
 * kept an approval current after the code had changed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewRequest, VerificationSummary } from '@ycs/protocol';
import {
  type Change,
  approvalCurrent,
  implementationHead,
  reviewFreshness,
  testPinning,
} from '../src/services/freshness';
import { bootstrap, ref, startServer, type TestServer } from './helpers';

let s: TestServer;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

const P = 'agent-platform-ycs';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const LONG_AGO = '2020-01-01T00:00:00Z';
const settle = () => new Promise((r) => setTimeout(r, 5));

async function setup() {
  s = await startServer();
  const ids = await bootstrap(s);
  const task = await s.call<{ id: string }>('POST', '/tasks', {
    project: P,
    as: ref(ids.claude),
    title: 'x',
    assignee: ref(ids.codex),
  });
  const taskId = task.data.id;
  const send = async (...events: Array<[key: string, occurredAt: string, data: unknown]>) => {
    const r = await s.call<{ results: Array<{ status: string }> }>('POST', '/events', {
      events: events.map(([eventKey, occurredAt, data]) => ({
        eventKey,
        sessionId: ids.codex.sessionId,
        occurredAt,
        source: 'observed',
        taskId,
        data,
      })),
    });
    expect(r.data.results.map((x) => x.status)).toEqual(events.map(() => 'created'));
    await settle();
  };
  const approve = async () => {
    const r = await s.call<{ createdAt: string }>('POST', '/approvals', {
      as: ids.human,
      taskId,
      commit: A,
    });
    expect(r.status).toBe(201);
    await settle();
    return r.data;
  };
  const verification = async () =>
    (await s.call<{ task: { verification: VerificationSummary } }>('GET', `/tasks/${taskId}`)).data
      .task.verification;
  const verify = () =>
    s.call('PATCH', `/tasks/${taskId}`, { as: ref(ids.human), state: 'verified' });
  await send(['commit-a-0001', new Date().toISOString(), { type: 'commit_created', sha: A }]);
  return { ids, taskId, send, approve, verification, verify };
}
const edit = { type: 'files_changed', files: ['src/a.ts'] };
const testRun = (failed: number) => ({
  type: 'test_run',
  test: { command: 'pnpm test', passed: 1, failed, exitCode: failed, commit: A, dirty: false },
});

describe('approval freshness against client-supplied occurredAt', () => {
  it('control: the approval is current until a correctly timestamped edit follows it', async () => {
    const x = await setup();
    await x.approve();
    expect((await x.verification()).approvalOutdated).toBe(false);
    await x.send(['edit-now-0001', new Date().toISOString(), edit]);
    expect((await x.verification()).approvalOutdated).toBe(true);
  });

  it('a backdated edit outdates the approval, and the task cannot be verified', async () => {
    const x = await setup();
    await x.approve();
    await x.send(['edit-back-0001', LONG_AGO, edit]);
    expect((await x.verification()).approvalOutdated).toBe(true);
    expect((await x.verify()).status).not.toBe(200);
  });

  it.each(['-05:00', '+09:00'])('an edit after approval written with %s outdates it', async (z) => {
    const x = await setup();
    const { createdAt } = await x.approve();
    const hours = Number(z.slice(0, 3));
    const local = new Date(Date.parse(createdAt) + 60_000 + hours * 3_600_000)
      .toISOString()
      .replace('Z', z);
    await x.send(['edit-offset-0001', local, edit]);
    expect((await x.verification()).approvalOutdated).toBe(true);
  });

  it('a backdated commit becomes the head and outdates the approval', async () => {
    const x = await setup();
    await x.approve();
    await x.send(['commit-b-0001', LONG_AGO, { type: 'commit_created', sha: B }]);
    const v = await x.verification();
    expect(v.latestCommit).toBe(B);
    expect(v.approvalOutdated).toBe(true);
  });

  it('a future-dated commit cannot pin the head against later commits', async () => {
    const x = await setup();
    await x.send(['commit-f-0001', '2099-01-01T00:00:00Z', { type: 'commit_created', sha: A }]);
    await x.send(['commit-b-0001', new Date().toISOString(), { type: 'commit_created', sha: B }]);
    expect((await x.verification()).latestCommit).toBe(B);
  });

  it('an edit recorded before approval but future-dated does not outdate it', async () => {
    const x = await setup();
    await x.send(['edit-future-0001', '2099-01-01T00:00:00Z', edit]);
    await x.approve();
    expect((await x.verification()).approvalOutdated).toBe(false);
  });
});

describe('review and test evidence against client-supplied occurredAt', () => {
  it('a backdated edit outdates the approving review and the passing test', async () => {
    const x = await setup();
    await x.send(['test-pass-0001', new Date().toISOString(), testRun(0)]);
    const review = await s.call<{ id: string }>('POST', '/reviews', {
      project: P,
      as: ref(x.ids.codex),
      taskId: x.taskId,
      reviewer: ref(x.ids.claude),
      requirements: 'r',
      commit: A,
    });
    await s.call('POST', `/reviews/${review.data.id}/results`, {
      as: ref(x.ids.claude),
      verdict: 'approve',
      summary: 'ok',
    });
    expect(await x.verification()).toMatchObject({ reviewOutdated: false, testOutdated: false });
    await x.send(['edit-back-0001', LONG_AGO, edit]);
    expect(await x.verification()).toMatchObject({ reviewOutdated: true, testOutdated: true });
  });

  it('a backdated failing test run is still the latest one', async () => {
    const x = await setup();
    await x.send(['test-pass-0001', new Date().toISOString(), testRun(0)]);
    await x.send(['test-fail-0001', LONG_AGO, testRun(1)]);
    expect((await x.verification()).latestObservedTest).toBe('failed');
  });

  it('events of one batch keep their order, whatever their timestamps say', async () => {
    const x = await setup();
    const now = new Date().toISOString();
    await x.send(
      ['batch-e-0001', now, edit],
      ['batch-c-0001', LONG_AGO, { type: 'commit_created', sha: B }],
    );
    await x.send(['batch-t-0001', now, { ...testRun(0), test: { ...testRun(0).test, commit: B } }]);
    expect(await x.verification()).toMatchObject({ latestCommit: B, testOutdated: false });
    await x.send(
      ['batch-c-0002', now, { type: 'commit_created', sha: A }],
      ['batch-e-0002', LONG_AGO, edit],
      ['batch-t-0002', now, testRun(0)],
    );
    expect(await x.verification()).toMatchObject({ latestCommit: A, testOutdated: true });
  });
});

describe('changes recorded in the same millisecond, order unknown', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const commit: Change = { at, sha: A, source: 'evidence' };
  const change: Change = { at, seq: 1, source: 'observed file edit' };
  it.each([
    ['commit first', [commit, change]],
    ['edit first', [change, commit]],
  ])('count as an edit after the commit and after the approval (%s)', (_, changes) => {
    expect(implementationHead(changes)?.sha).toBe(A);
    const outcome = {
      skipped: 0,
      command: 't',
      passed: 1,
      failed: 0,
      exitCode: 0,
      commit: A,
      dirty: false,
    };
    expect(testPinning({ outcome }, changes)).toBe('outdated');
    const review = { taskId: 't', commit: A } as unknown as ReviewRequest;
    expect(reviewFreshness(review, changes).status).toBe('outdated');
    expect(approvalCurrent({ createdAt: at, commit: A }, changes)).toBe(false);
  });
});
