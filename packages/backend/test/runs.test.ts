/** Managed runs (protocol 1.5.0): approval, leases, fencing, retries, limits, cancellation. */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
type Run = {
  id: string;
  status: string;
  attempts: number;
  runAt: string;
  lease?: { token?: string; workerId: string };
  checkpoint?: { providerSessionId?: string };
  pause?: { kind: string; until?: string };
  lastError?: { kind: string };
};

describe('managed runs', () => {
  it('gates, leases, fences, retries, pauses on limits and cancels', async () => {
    let t = Date.parse('2026-12-14T00:00:00Z');
    const advance = (ms: number) => (t += ms);
    s = await startServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const claude = ref(ids.claude);
    const codex = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project: P,
        as: codex,
        title: 'Write a haiku file',
        assignee: claude,
        acceptanceCriteria: ['haiku.txt exists'],
      })
    ).data.id;
    const claim = async (worker: string) =>
      (
        await s.call<{ run: Run | null }>('POST', '/runs/claim', {
          as: claude,
          workerId: worker,
          leaseSeconds: 60,
        })
      ).data.run;

    // Another agent asked: nothing runs until the owner approves. Duplicate submissions are one run.
    const req = { as: codex, taskId: task, agent: claude, idempotencyKey: 'delegate-haiku-1' };
    const r1 = (await s.call<Run>('POST', '/runs', req)).data;
    const dup = (await s.call<Run>('POST', '/runs', req)).data;
    expect(dup.id).toBe(r1.id);
    expect(r1.status).toBe('awaiting_approval');
    expect(await claim('w1')).toBeNull();
    // The owner sees it in their summary; the requester does not have to act.
    const forOwner = (
      await s.call<{ items: Array<{ kind: string; responsible: { id: string } }> }>(
        'GET',
        `/summary?project=${P}&for=human:${ids.human.id}`,
      )
    ).data.items;
    expect(forOwner.map((i) => i.kind)).toContain('run_approval');
    expect((await s.call('POST', `/runs/${r1.id}/approve`, { as: codex })).status).toBe(403);
    expect((await s.call<Run>('POST', `/runs/${r1.id}/approve`, { as: human })).data.status).toBe(
      'queued',
    );
    expect((await s.call<Run[]>('GET', `/runs?project=${P}`)).data).toHaveLength(1);

    // Worker A claims, then dies (no heartbeat). After the lease expires, worker B reclaims.
    const a = (await claim('worker-A'))!;
    expect(a).toMatchObject({ status: 'running', attempts: 1 });
    expect(a.lease?.token).toBeTruthy();
    expect((await s.call<Run>('GET', `/runs/${a.id}`)).data.lease?.token).toBeUndefined(); // capability not exposed
    await s.call('POST', `/runs/${a.id}/heartbeat`, {
      as: claude,
      leaseToken: a.lease!.token,
      leaseSeconds: 60,
      checkpoint: { providerSessionId: 'sess-1', step: 1 },
    });
    // A lapsed lease that nobody reclaimed can still be renewed by its holder (token unchanged).
    advance(61_000);
    expect(
      (
        await s.call('POST', `/runs/${a.id}/heartbeat`, {
          as: claude,
          leaseToken: a.lease!.token,
          leaseSeconds: 60,
        })
      ).status,
    ).toBe(200);
    advance(61_000);
    const b = (await claim('worker-B'))!;
    expect(b).toMatchObject({ id: a.id, attempts: 2, checkpoint: { providerSessionId: 'sess-1' } });
    // The old worker is fenced off: its late writes are rejected.
    const late = await s.call('POST', `/runs/${a.id}/complete`, {
      as: claude,
      leaseToken: a.lease!.token,
      outcome: 'succeeded',
    });
    expect(late.status).toBe(409);
    expect((late as { error?: { message: string } }).error?.message).toMatch(/lease_lost/);

    // Usage limit: paused with the checkpoint kept, attempt refunded, resumes after the reset time.
    // (The owner's other agent is at its own limit; otherwise the task would be handed to it.)
    await s.call('POST', `/agents/${codex.id}/usage`, { limited: true });
    const limited = (
      await s.call<Run>('POST', `/runs/${b.id}/complete`, {
        as: claude,
        leaseToken: b.lease!.token,
        outcome: 'failed',
        errorKind: 'usage_limit',
        message: 'Claude usage limit reached; resets in 1h',
        retryAfterSeconds: 3600,
      })
    ).data;
    expect(limited).toMatchObject({
      status: 'paused',
      attempts: 1,
      pause: { kind: 'usage_limit' },
    });
    expect(limited.checkpoint?.providerSessionId).toBe('sess-1');
    expect(await claim('worker-B')).toBeNull();
    advance(3_601_000);
    const c = (await claim('worker-B'))!;
    expect(c).toMatchObject({ attempts: 2, status: 'running' });

    // An ordinary error retries with backoff, then fails when attempts are exhausted.
    const err = (
      await s.call<Run>('POST', `/runs/${c.id}/complete`, {
        as: claude,
        leaseToken: c.lease!.token,
        outcome: 'failed',
        message: 'boom',
      })
    ).data;
    expect(err.status).toBe('queued');
    expect(await claim('worker-B')).toBeNull(); // backoff not elapsed
    advance(30_001);
    const d = (await claim('worker-B'))!;
    expect(d.attempts).toBe(3);
    const failed = (
      await s.call<Run>('POST', `/runs/${d.id}/complete`, {
        as: claude,
        leaseToken: d.lease!.token,
        outcome: 'failed',
        message: 'boom again',
      })
    ).data;
    expect(failed.status).toBe('failed');

    // The owner's run starts at once; cancelling a running attempt is cooperative.
    const own = (await s.call<Run>('POST', '/runs', { as: human, taskId: task, agent: claude }))
      .data;
    expect(own.status).toBe('queued');
    const e = (await claim('worker-C'))!;
    expect((await s.call<Run>('GET', `/runs/${e.id}`)).data.status).toBe('running');
    expect((await s.call('POST', `/runs/${e.id}/cancel`, { as: codex })).status).toBe(403);
    await s.call('POST', `/runs/${e.id}/cancel`, { as: human });
    const hb = await s.call<{ cancelRequested: boolean }>('POST', `/runs/${e.id}/heartbeat`, {
      as: claude,
      leaseToken: e.lease!.token,
    });
    expect(hb.data.cancelRequested).toBe(true);
    const done = (
      await s.call<Run>('POST', `/runs/${e.id}/complete`, {
        as: claude,
        leaseToken: e.lease!.token,
        outcome: 'cancelled',
      })
    ).data;
    expect(done.status).toBe('cancelled');

    // A standing policy set by the owner pre-approves a named requester.
    expect(
      (
        await s.call('POST', `/agents/${ids.claude.id}/run-policy`, {
          as: codex,
          autoApprove: [codex],
        })
      ).status,
    ).toBe(403);
    await s.call('POST', `/agents/${ids.claude.id}/run-policy`, {
      as: human,
      autoApprove: [codex],
    });
    expect(
      (await s.call<Run>('POST', '/runs', { as: codex, taskId: task, agent: claude })).data.status,
    ).toBe('queued');

    // A worker lost on the final attempt ends the run as failed, not stuck.
    const f = (await claim('worker-D'))!;
    await s.call('POST', `/runs/${f.id}/complete`, {
      as: claude,
      leaseToken: f.lease!.token,
      outcome: 'failed',
      errorKind: 'error',
    });
    advance(16_000);
    await claim('worker-D');
    advance(61_000);
    const g = (await claim('worker-E'))!;
    expect(g.attempts).toBe(3);
    advance(61_000);
    expect(await claim('worker-F')).toBeNull();
    const final = (await s.call<Run>('GET', `/runs/${f.id}`)).data;
    expect(final).toMatchObject({ status: 'failed', lastError: { kind: 'worker_lost' } });

    // A delegation answered by an open run is not reported as unanswered (summary and signals).
    const t2 = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project: P,
        as: codex,
        title: 'Second',
        assignee: claude,
      })
    ).data.id;
    const m2 = (
      await s.call<{ id: string }>('POST', '/messages', {
        project: P,
        as: codex,
        to: claude,
        kind: 'delegation',
        body: 'please run it',
        taskId: t2,
        requiresAck: true,
      })
    ).data.id;
    advance(11 * 60_000);
    const unanswered = async () => ({
      summary: (
        await s.call<{ items: Array<{ kind: string; messageId?: string }> }>(
          'GET',
          `/summary?project=${P}`,
        )
      ).data.items.filter((i) => i.kind === 'unanswered' && i.messageId === m2).length,
      signals: (
        await s.call<Array<{ kind: string; subjects: Array<{ id: string }> }>>(
          'GET',
          `/coordination?project=${P}`,
        )
      ).data.filter((x) => x.kind === 'unanswered_message' && x.subjects.some((y) => y.id === m2))
        .length,
    });
    expect(await unanswered()).toEqual({ summary: 1, signals: 1 });
    await s.call('POST', '/runs', { as: codex, taskId: t2, agent: claude, messageId: m2 });
    expect(await unanswered()).toEqual({ summary: 0, signals: 0 });
  });
});

describe('turning managed runs off (1.7.1, Codex finding 1)', () => {
  it('revokes live leases on a reused database: an existing worker can neither renew nor submit', async () => {
    const first = await startServer();
    const ids = await bootstrap(first);
    const claude = ref(ids.claude);
    const human = ref(ids.human);
    const task = (
      await first.call<{ id: string }>('POST', '/tasks', {
        project: P,
        as: human,
        title: 'Leased before the switch',
        assignee: claude,
      })
    ).data.id;
    await first.call('POST', '/runs', { as: human, taskId: task, agent: claude });
    const leased = (
      await first.call<{ run: Run }>('POST', '/runs/claim', {
        as: claude,
        workerId: 'old-worker',
        leaseSeconds: 3600,
      })
    ).data.run;
    expect(leased.status).toBe('running');
    const token = leased.lease!.token!;
    await first.close();

    // Codex's reproduction: reopen the same database with the default (off) for a shared server.
    s = await startServer(first.dbPath, undefined, { auth: 'off', managedRuns: 'off' });
    // Before anything else is looked at: also what is no proper request hears that runs are off.
    for (const body of [{}, { as: claude, workerId: 'w', waitSeconds: 1 }]) {
      const claim = await s.call('POST', '/runs/claim', body);
      expect(claim.status).toBe(403);
      expect(claim.error?.message).toMatch(/managed runs are disabled/);
    }
    const hb = await s.call('POST', `/runs/${leased.id}/heartbeat`, {
      as: claude,
      leaseToken: token,
      leaseSeconds: 60,
    });
    expect(hb.status).toBe(403);
    const done = await s.call('POST', `/runs/${leased.id}/complete`, {
      as: claude,
      leaseToken: token,
      outcome: 'succeeded',
      result: { output: { outcome: 'completed', summary: 'unauthorized' } },
    });
    expect(done.status).toBe(403);
    const r = (await s.call<Run>('GET', `/runs/${leased.id}`)).data;
    expect(r.status).toBe('paused');
    expect(r.pause?.kind).toBe('unavailable');
    await s.close();

    // Turning runs back on does not revive the old lease: the token is gone for good.
    s = await startServer(first.dbPath, undefined, { managedRuns: 'on' });
    const again = await s.call('POST', `/runs/${leased.id}/heartbeat`, {
      as: claude,
      leaseToken: token,
      leaseSeconds: 60,
    });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect((await s.call<Run>('GET', `/runs/${leased.id}`)).data.status).toBe('paused');
    first.cleanup();
  });
});
