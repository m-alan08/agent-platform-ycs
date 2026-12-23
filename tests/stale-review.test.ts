/**
 * A review speaks for the commit it names. Codex's finding: a late result of an older review could
 * start a fix round against a newer implementation. Results arrive over HTTP exactly as a reviewer
 * or a worker would send them; implementations are recorded through the run protocol.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewRequest, Run, ReviewVerdict } from '@ycs/protocol';
import { YcsClient } from '../packages/client/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const P = 'agent-platform-ycs';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

async function setup(rounds = 3) {
  let skew = 0;
  s = await startServer(undefined, () => new Date(Date.now() + skew));
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const human = ref(ids.human);
  const claude = ref(ids.claude);
  const codex = ref(ids.codex);
  const { agent } = (
    await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: 'test:reviewer',
        provider: 'codex',
        displayName: 'Managed reviewer',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'alan', displayName: 'Alan' },
      session: { project: P, repository: P, providerSessionRef: 'reviewer-1' },
    })
  ).data;
  const rev = { kind: 'agent' as const, id: agent.id };
  const { id: taskId } = await client.createTask({
    project: P,
    as: human,
    title: 'Fix add()',
    assignee: claude,
  });
  await client.setAutonomyPolicy(claude.id, {
    as: human,
    reviewer: rev,
    project: P,
    repository: P,
    scope: ['src/'],
    test: 'unit',
    maxReviewRounds: rounds,
  });
  const claim = async (as: { kind: 'agent'; id: string }, workerId = 'w1') =>
    (await client.claimRun({ as, workerId, leaseSeconds: 30 } as never)).run as Run;
  const start = () =>
    client.createRun({
      as: human,
      taskId,
      agent: claude,
      mode: 'implement',
      workspace: { repository: P, scope: ['src/'], test: 'unit' },
    });
  /** Claims the next implement run and completes it with this commit and passing tests. */
  const implement = async (commit: string) => finish(await claim(claude as never), commit);
  const finish = async (run: Run, commit: string) => {
    if ((await client.getTask(taskId)).task.state === 'assigned')
      await client.updateTask(taskId, { as: claude, state: 'in_progress' } as never);
    return client.completeRun(run.id, {
      as: claude,
      leaseToken: run.lease!.token,
      outcome: 'succeeded',
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: 'done' },
        workspace: {
          repository: P,
          branch: `ycs/${run.id}`,
          baseCommit: '0'.repeat(40),
          commit,
          changedFiles: ['src/math.js'],
          scopeViolations: [],
          diffStat: '1 file changed',
          protectedCheck: { checked: 1, hits: [], hitsTotal: 0 },
          test: {
            name: 'unit',
            command: 'node --test',
            exitCode: 0,
            sandboxed: true,
            outputTail: '',
            durationMs: 1,
          },
        },
      },
    } as never);
  };
  const reviewOf = async (commit: string) =>
    (await client.getTask(taskId)).reviews.find((r) => r.commit === commit) as ReviewRequest;
  const answer = (
    r: { id: string },
    verdict: ReviewVerdict,
    summary = `${verdict}.`,
    via = 'cli',
  ) =>
    client.submitReviewResult(r.id, {
      as: rev,
      verdict,
      summary,
      findings: verdict === 'request_changes' ? [{ severity: 'major', summary: 'Late.' }] : [],
      via,
    } as never);
  /** Everything a stale or duplicate result must leave alone. */
  const snapshot = async () => {
    const { task } = await client.getTask(taskId);
    const { independentReview, reviewedCommit, reviewOutdated, latestCommit } = task.verification;
    return {
      state: task.state,
      verification: { independentReview, reviewedCommit, reviewOutdated, latestCommit },
      runs: (await client.listRuns({ project: P }))
        .map((r) => `${r.id} ${r.mode} ${r.status}`)
        .sort(),
      owner: (await client.listMessages({ limit: 200 } as never))
        .filter((m) => m.to?.id === human.id && m.from.kind === 'system')
        .map((m) => m.subject),
    };
  };
  /** A implemented, R1 open; the owner starts another run; B implemented, R2 open. */
  const twoCommits = async () => {
    await start();
    await implement(A);
    const r1 = await reviewOf(A);
    await start();
    await implement(B);
    const r2 = await reviewOf(B);
    expect(r1.id).not.toBe(r2.id);
    return { r1, r2 };
  };
  return {
    ...{
      client,
      human,
      claude,
      codex,
      rev,
      taskId,
      claim,
      start,
      implement,
      finish,
      reviewOf,
      answer,
    },
    ...{ snapshot, twoCommits, later: (ms: number) => (skew += ms) },
  };
}

describe('a late result of an older review', () => {
  it.each(['request_changes', 'approve', 'comment'] as const)(
    '%s for commit A changes nothing while B is under review',
    async (verdict) => {
      const x = await setup();
      const { r1, r2 } = await x.twoCommits();
      const before = await x.snapshot();
      expect(before.state).toBe('review_requested');
      await x.answer(r1, verdict);
      const after = await x.snapshot();
      expect({ ...after, verification: null }).toEqual({ ...before, verification: null });
      // R2 still decides about B, and a fix round is about B alone.
      await x.answer(r2, 'request_changes', 'Fix B.');
      const fix = (await x.client.listRuns({ project: P })).filter(
        (r) => r.mode === 'implement' && r.status === 'queued',
      );
      expect(fix).toHaveLength(1);
      expect(fix[0]!.instructions).toContain(B);
      expect(fix[0]!.instructions).not.toContain(A);
    },
  );

  it.each(['request_changes', 'approve', 'comment'] as const)(
    '%s for commit A does not override the approval of B',
    async (verdict) => {
      const x = await setup();
      const { r1, r2 } = await x.twoCommits();
      await x.answer(r2, 'approve');
      const before = await x.snapshot();
      expect(before).toMatchObject({
        state: 'completed',
        verification: { independentReview: 'approve', reviewedCommit: B, reviewOutdated: false },
        owner: ['Ready for your approval: Fix add()'],
      });
      await x.answer(r1, verdict);
      expect(await x.snapshot()).toEqual(before);
      // The result is kept as what it is: a review of A.
      expect((await x.client.getReview(r1.id)).results).toHaveLength(1);
    },
  );

  it('does not count against the round limit of B', async () => {
    const x = await setup(1);
    const { r1, r2 } = await x.twoCommits();
    await x.answer(r1, 'request_changes');
    await x.answer(r2, 'request_changes');
    const { state, owner, runs } = await x.snapshot();
    expect(state).toBe('in_progress');
    expect(owner).toEqual([]);
    expect(runs.filter((r) => r.endsWith('implement queued'))).toHaveLength(1);
  });

  it('does not speak for a newer implementation that is still running', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await x.start();
    const running = await x.claim(x.claude as never);
    expect(running.mode).toBe('implement');
    for (const v of ['request_changes', 'approve'] as const) {
      const before = await x.snapshot();
      await x.answer(r1, v);
      const after = await x.snapshot();
      expect(after.runs).toEqual(before.runs);
      expect(after.owner).toEqual([]);
      expect(after.state).not.toBe('completed');
    }
  });

  describe('takes effect after all when the newer run is cancelled without a commit', () => {
    const pending = async () => {
      const x = await setup();
      await x.start();
      await x.implement(A);
      const r1 = await x.reviewOf(A);
      const next = await x.start();
      return { x, r1, next };
    };
    const ready = ['Ready for your approval: Fix add()'];

    it('an approval, sent once or twice', async () => {
      for (const times of [1, 2]) {
        const { x, r1, next } = await pending();
        await x.client.updateTask(x.taskId, { as: x.claude, state: 'in_progress' } as never);
        for (let i = 0; i < times; i++) await x.answer(r1, 'approve');
        expect((await x.snapshot()).owner).toEqual([]);
        await x.client.cancelRun(next.id, { as: x.human });
        expect(await x.snapshot()).toMatchObject({ state: 'completed', owner: ready });
        await s.close();
        s.cleanup();
      }
      await setup(); // for afterEach
    });

    it('requested changes: they go to the owner, and no run is requested (loop-authority.test.ts)', async () => {
      const { x, r1, next } = await pending();
      await x.answer(r1, 'request_changes');
      await x.client.cancelRun(next.id, { as: x.human });
      const { runs, owner, state } = await x.snapshot();
      expect(runs.filter((r) => /implement (queued|running|paused)$/.test(r))).toEqual([]);
      expect(state).toBe('blocked');
      expect(owner).toEqual(['Needs you: Fix add()']);
      expect((await x.client.getReview(r1.id)).results).toHaveLength(1);
    });

    it('a comment goes to the owner', async () => {
      const { x, r1, next } = await pending();
      await x.answer(r1, 'comment');
      await x.client.cancelRun(next.id, { as: x.human });
      expect((await x.snapshot()).owner).toEqual(['Needs you: Fix add()']);
    });

    it('also when the worker stops the run, or is lost with the cancellation pending', async () => {
      for (const lost of [false, true]) {
        const { x, r1, next } = await pending();
        const run = await x.claim(x.claude as never);
        expect(run.id).toBe(next.id);
        await x.answer(r1, 'approve');
        await x.client.cancelRun(run.id, { as: x.human });
        expect((await x.snapshot()).owner).toEqual([]);
        if (lost) {
          x.later(120_000);
          await x.client.claimRun({ as: x.claude, workerId: 'w2', leaseSeconds: 30 } as never);
        } else
          await x.client.completeRun(run.id, {
            as: x.claude,
            leaseToken: run.lease!.token,
            outcome: 'cancelled',
          } as never);
        expect(await x.snapshot()).toMatchObject({ state: 'completed', owner: ready });
        await s.close();
        s.cleanup();
      }
      await setup(); // for afterEach
    });

    it('a failed review run is reported then, not lost', async () => {
      const { x, next } = await pending();
      const review = await x.claim(x.rev);
      await x.client.completeRun(review.id, {
        as: x.rev,
        leaseToken: review.lease!.token,
        outcome: 'failed',
        errorKind: 'forbidden',
        message: 'no checkout',
      } as never);
      expect((await x.snapshot()).owner).toEqual([]);
      await x.client.cancelRun(next.id, { as: x.human });
      expect((await x.snapshot()).owner).toEqual(['Needs you: Fix add()']);
    });

    it('not a verdict that already had its effect before that run', async () => {
      const x = await setup();
      await x.start();
      await x.implement(A);
      const r1 = await x.reviewOf(A);
      await x.answer(r1, 'approve');
      // The owner sends the approved work back, starts over, and changes their mind.
      await x.client.updateTask(x.taskId, { as: x.human, state: 'in_progress' } as never);
      const next = await x.start();
      const before = await x.snapshot();
      await x.answer(r1, 'approve'); // the same approval once more
      await x.client.cancelRun(next.id, { as: x.human });
      const after = await x.snapshot();
      expect({ ...after, runs: null }).toEqual({ ...before, runs: null });
      expect(after.state).toBe('in_progress');
    });

    it('once, also when runs overlap in another order', async () => {
      const { x, r1, next } = await pending();
      await x.answer(r1, 'approve');
      const third = await x.start(); // requested after the verdict
      await x.client.cancelRun(next.id, { as: x.human });
      expect((await x.snapshot()).owner).toEqual([]);
      await x.client.cancelRun(third.id, { as: x.human });
      expect(await x.snapshot()).toMatchObject({ state: 'completed', owner: ready });
      // Sent back by the owner; another run is requested and cancelled: nothing is repeated.
      await x.client.updateTask(x.taskId, { as: x.human, state: 'in_progress' } as never);
      const fourth = await x.start();
      await x.client.cancelRun(fourth.id, { as: x.human });
      expect(await x.snapshot()).toMatchObject({ state: 'in_progress', owner: ready });
    });

    it('not while another newer run is still open', async () => {
      const { x, r1, next } = await pending();
      const third = await x.start();
      await x.answer(r1, 'approve');
      await x.client.cancelRun(next.id, { as: x.human });
      expect((await x.snapshot()).owner).toEqual([]);
      await x.client.cancelRun(third.id, { as: x.human });
      expect((await x.snapshot()).owner).toEqual(ready);
    });
  });

  it('for a commit replaced outside the loop starts no fix; the owner hears that nobody reviews it', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await x.client.recordEvidence({
      project: P,
      as: x.claude,
      taskId: x.taskId,
      kind: 'commit',
      ref: B,
      summary: 'by hand',
    } as never);
    const before = await x.snapshot();
    await x.answer(r1, 'request_changes');
    await x.answer(r1, 'request_changes');
    const after = await x.snapshot();
    expect(after.runs).toEqual(before.runs);
    expect(after.state).toBe(before.state);
    expect(after.owner).toEqual(['Not reviewed yet: Fix add()']);
  });

  it('requested changes on a review that names no commit are not hidden by an approval', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    await x.answer(await x.reviewOf(A), 'approve');
    const second = await x.client.createReview({
      project: P,
      as: x.human,
      taskId: x.taskId,
      implementer: x.claude,
      reviewer: x.codex,
      requirements: 'Second opinion.',
    } as never);
    await x.client.submitReviewResult(second.id, {
      as: x.codex,
      verdict: 'request_changes',
      summary: 'Loses data.',
      findings: [{ severity: 'blocker', summary: 'Loses data.' }],
    } as never);
    const { verification } = (await x.client.getTask(x.taskId)).task;
    expect(verification).toMatchObject({
      independentReview: 'request_changes',
      reviewUnpinned: true,
    });
  });
});

describe('duplicate and concurrent results', () => {
  it('requested changes sent several times at once start one fix, also at the round limit', async () => {
    const x = await setup(1);
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await Promise.all([1, 2, 3].map(() => x.answer(r1, 'request_changes')));
    const { state, runs, owner } = await x.snapshot();
    expect(runs.filter((r) => r.endsWith('implement queued'))).toHaveLength(1);
    expect(state).toBe('in_progress');
    expect(owner).toEqual([]);
  });

  it('a comment sent twice is handed to the owner once', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await x.answer(r1, 'comment');
    await x.answer(r1, 'comment');
    expect((await x.snapshot()).owner).toEqual(['Needs you: Fix add()']);
  });

  it('requested changes sent again past the round limit tell the owner once', async () => {
    const x = await setup(1);
    await x.start();
    await x.implement(A);
    await x.answer(await x.reviewOf(A), 'request_changes');
    await x.implement(B); // the one fix round
    const r2 = await x.reviewOf(B);
    await x.answer(r2, 'request_changes');
    const before = await x.snapshot();
    expect(before.state).toBe('blocked');
    expect(before.owner).toEqual(['Needs you: Fix add()']);
    await x.answer(r2, 'request_changes');
    expect(await x.snapshot()).toEqual(before);
  });

  it('requested changes repeated after the fix was cancelled go to the owner', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await x.answer(r1, 'request_changes');
    const fix = (await x.client.listRuns({ project: P })).find(
      (r) => r.mode === 'implement' && r.status === 'queued',
    )!;
    await x.client.cancelRun(fix.id, { as: x.human });
    await x.answer(r1, 'request_changes');
    const after = await x.snapshot();
    expect(after.state).toBe('blocked');
    expect(after.owner).toEqual(['Needs you: Fix add()']);
    expect(after.runs.filter((r) => r.endsWith('implement queued'))).toEqual([]);
  });

  it('when runs finish out of order, a fix continues from the commit that was reviewed', async () => {
    const x = await setup();
    const first = await x.start();
    await x.start();
    const a = await x.claim(x.claude as never, 'w1');
    const b = await x.claim(x.claude as never, 'w2');
    expect(a.id).toBe(first.id);
    await x.finish(b, B);
    await x.finish(a, A); // recorded last: A is the current implementation
    await x.answer(await x.reviewOf(B), 'request_changes');
    expect((await x.snapshot()).runs.filter((r) => r.endsWith('implement queued'))).toEqual([]);
    await x.answer(await x.reviewOf(A), 'request_changes');
    const fix = (await x.client.listRuns({ project: P })).find(
      (r) => r.mode === 'implement' && r.status === 'queued',
    )!;
    expect(fix.workspace!.baseRef).toBe(`ycs/${a.id}`);
    expect(fix.instructions).toContain(A);
  });

  it('an approval sent several times is reported once and survives a comment', async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    const r1 = await x.reviewOf(A);
    await Promise.all([1, 2, 3].map(() => x.answer(r1, 'approve')));
    const before = await x.snapshot();
    expect(before.state).toBe('completed');
    expect(before.owner).toEqual(['Ready for your approval: Fix add()']);
    await x.answer(r1, 'comment');
    expect(await x.snapshot()).toEqual(before);
  });

  it('results for A and B arriving together act on B only', async () => {
    const x = await setup();
    const { r1, r2 } = await x.twoCommits();
    await Promise.all([
      x.answer(r1, 'request_changes'),
      x.answer(r2, 'approve'),
      x.answer(r1, 'request_changes'),
    ]);
    const { state, runs, owner, verification } = await x.snapshot();
    expect(state).toBe('completed');
    expect(verification).toMatchObject({ independentReview: 'approve', reviewedCommit: B });
    expect(owner).toEqual(['Ready for your approval: Fix add()']);
    expect(runs.filter((r) => r.endsWith('implement queued'))).toEqual([]);
  });
});

describe('cancellation and leases', () => {
  const oneReview = async () => {
    const x = await setup();
    await x.start();
    await x.implement(A);
    return { x, r1: await x.reviewOf(A) };
  };

  it('a cancelled review takes no result, and cancelling an old one leaves the newer alone', async () => {
    const x = await setup();
    const { r1 } = await x.twoCommits();
    const before = await x.snapshot();
    await x.client.cancelReview(r1.id, { as: x.claude } as never);
    await expect(x.answer(r1, 'request_changes')).rejects.toThrow(/cancelled/);
    expect(await x.snapshot()).toEqual(before);
  });

  it('a worker whose review run was cancelled cannot deliver a verdict', async () => {
    const { x, r1 } = await oneReview();
    const run = await x.claim(x.rev);
    expect(run.workspace!.reviewRequestId).toBe(r1.id);
    await x.client.cancelRun(run.id, { as: x.human });
    const before = await x.snapshot();
    await expect(x.answer(r1, 'approve', 'late', 'worker')).rejects.toThrow(/cancel/);
    expect(await x.snapshot()).toEqual(before);
  });

  it('after a lease change the first verdict of the run stands; the lost worker adds none', async () => {
    const { x, r1 } = await oneReview();
    const lost = await x.claim(x.rev, 'w-lost');
    x.later(120_000);
    const again = await x.claim(x.rev, 'w-new');
    expect(again.id).toBe(lost.id);
    expect(again.lease!.token).not.toBe(lost.lease!.token);
    const first = await x.answer(r1, 'approve', 'new worker', 'worker');
    const before = await x.snapshot();
    // Still running, then finished: the old worker's different verdict is not recorded.
    const repeat = await x.answer(r1, 'request_changes', 'lost worker', 'worker');
    expect(repeat.id).toBe(first.id);
    await x.client.completeRun(again.id, {
      as: x.rev,
      leaseToken: again.lease!.token,
      outcome: 'succeeded',
      result: { summary: 'ok' },
    } as never);
    expect((await x.answer(r1, 'request_changes', 'lost worker', 'worker')).id).toBe(first.id);
    const after = await x.snapshot();
    expect({ ...after, runs: null }).toEqual({ ...before, runs: null });
    expect((await x.client.getReview(r1.id)).results).toHaveLength(1);
  });
});
