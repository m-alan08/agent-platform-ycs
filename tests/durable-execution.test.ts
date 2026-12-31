import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { retryDelaySeconds, reapExpiredRuns } from '../packages/backend/src/services/runs';
import { recordRunEvent } from '../packages/backend/src/services/run-events';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';
import type { Run } from '../packages/protocol';

type Server = Awaited<ReturnType<typeof startServer>>;

const BASE_TIME = Date.parse('2026-12-30T10:00:00.000Z');

async function createAssignedTask(
  client: YcsClient,
  ids: Awaited<ReturnType<typeof bootstrap>>,
  title = 'Durable execution task',
) {
  const task = await client.createTask({
    as: ref(ids.human),
    project: 'agent-platform-ycs',
    title,
    description: 'Task used by durable execution integration tests.',
  });
  await client.assignTask(task.id, { as: ref(ids.human), assignee: ref(ids.claude) });
  return task;
}

describe('durable execution', () => {
  let servers: Server[] = [];

  async function openServer(dbPath?: string, getNow?: () => Date) {
    const s = await startServer(dbPath, getNow);
    servers.push(s);
    return s;
  }

  afterEach(async () => {
    for (const s of servers.reverse()) {
      await s.close();
      s.cleanup();
    }
    servers = [];
  });

  it('1. persists task/run state, checkpoint, and events across server restart and reaps expired exhausted runs a lease after startup', async () => {
    let t = BASE_TIME;
    const now = () => new Date(t);
    const s1 = await openServer(undefined, now);
    const dbPath = s1.dbPath;
    const ids = await bootstrap(s1);
    const client1 = new YcsClient({ baseUrl: s1.url });

    // Run A: claimed + checkpointed before restart
    const taskA = await createAssignedTask(client1, ids, 'Restart survival task');
    const createdA = await client1.createRun({
      as: ref(ids.human),
      taskId: taskA.id,
      agent: ref(ids.claude),
      timeoutSeconds: 600,
      budget: { maxTokens: 5000, maxCostUsd: 2.5, maxSteps: 20 },
      maxAttempts: 3,
    });
    const claimedA = await client1.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-restart-1',
      leaseSeconds: 120,
    });
    expect(claimedA.run?.id).toBe(createdA.id);
    const tokenA = claimedA.run!.lease!.token!;
    await client1.runHeartbeat(createdA.id, {
      as: ref(ids.claude),
      leaseToken: tokenA,
      leaseSeconds: 120,
      checkpoint: {
        providerSessionId: 'prov-sess-abc',
        step: 3,
        note: 'saved progress before restart',
        output: {
          acknowledged: true,
          outcome: 'completed',
          summary: 'draft output survived restart',
        },
      },
      usage: { tokens: 420, costUsd: 0.12, steps: 3 },
    });

    // Run B: single attempt, will expire while server is down
    const taskB = await createAssignedTask(client1, ids, 'Expired exhausted task');
    const createdB = await client1.createRun({
      as: ref(ids.human),
      taskId: taskB.id,
      agent: ref(ids.claude),
      maxAttempts: 1,
    });
    const claimedB = await client1.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-doomed',
      leaseSeconds: 60,
    });
    expect(claimedB.run?.id).toBe(createdB.id);

    // Close server without touching db file, advance time past Run B lease expiry (keep Run A? Run B is 60s, advance 90s)
    await s1.close();
    t += 90_000;

    // Reopen a new server instance on the exact same SQLite dbPath
    const s2 = await openServer(dbPath, now);
    const client2 = new YcsClient({ baseUrl: s2.url });

    // Run A state, config, checkpoint, usage, and events all survived
    const recoveredA = await client2.getRun(createdA.id);
    expect(recoveredA.status).toBe('running');
    expect(recoveredA.timeoutSeconds).toBe(600);
    expect(recoveredA.budget).toEqual({ maxTokens: 5000, maxCostUsd: 2.5, maxSteps: 20 });
    expect(recoveredA.deadlineAt).toBeDefined();
    expect(recoveredA.checkpoint?.providerSessionId).toBe('prov-sess-abc');
    expect(recoveredA.checkpoint?.step).toBe(3);
    expect(recoveredA.checkpoint?.output?.summary).toBe('draft output survived restart');
    expect(recoveredA.usage).toEqual({ tokens: 420, costUsd: 0.12, steps: 3 });

    const eventsA = await client2.listRunEvents(createdA.id);
    expect(eventsA.map((e) => e.event)).toEqual(['run.created', 'run.claimed', 'run.checkpoint']);

    // Run B's lease ran out while the server was off, when its worker could not renew it: it is
    // given one more lease to be heard in, and only then counts as lost.
    expect((await client2.getRun(createdB.id)).status).toBe('running');
    t += 121_000;
    // The next worker takes over run A, and at its next claim finds that B cannot be tried again.
    for (const _ of [1, 2])
      await client2.claimRun({ as: ref(ids.claude), workerId: 'worker-after-restart' });
    const reapedB = await client2.getRun(createdB.id);
    expect(reapedB.status).toBe('failed');
    expect(reapedB.lastError?.kind).toBe('worker_lost');
    expect(reapedB.lease).toBeUndefined();

    const eventsB = await client2.listRunEvents(createdB.id);
    expect(eventsB.some((e) => e.event === 'run.worker_lost')).toBe(true);
  });

  it('2. recovers from worker crash via checkpoint, fencing stale worker tokens with 409', async () => {
    let t = BASE_TIME;
    const s = await openServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    const task = await createAssignedTask(client, ids, 'Crash recovery task');
    const run = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
      maxAttempts: 3,
    });

    // Worker 1 claims and checkpoints output, then crashes
    const claim1 = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-1',
      leaseSeconds: 60,
    });
    expect(claim1.run?.attempts).toBe(1);
    const token1 = claim1.run!.lease!.token!;

    await client.runHeartbeat(run.id, {
      as: ref(ids.claude),
      leaseToken: token1,
      leaseSeconds: 60,
      checkpoint: {
        providerSessionId: 'session-before-crash',
        step: 5,
        note: 'checkpoint before crash',
        output: {
          acknowledged: true,
          outcome: 'completed',
          summary: 'computed result before crash',
        },
      },
    });

    // Advance clock past lease expiry
    t += 61_000;

    // Worker 2 reclaims the run and sees the saved checkpoint
    const claim2 = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-2',
      leaseSeconds: 60,
    });
    expect(claim2.run?.id).toBe(run.id);
    expect(claim2.run?.attempts).toBe(2);
    const token2 = claim2.run!.lease!.token!;
    expect(token2).not.toBe(token1);
    expect(claim2.run?.checkpoint?.providerSessionId).toBe('session-before-crash');
    expect(claim2.run?.checkpoint?.step).toBe(5);
    expect(claim2.run?.checkpoint?.output?.summary).toBe('computed result before crash');

    // Stale worker 1 is fenced out on both heartbeat and complete (409)
    const staleHb = await s.call('POST', `/runs/${run.id}/heartbeat`, {
      as: ref(ids.claude),
      leaseToken: token1,
      leaseSeconds: 60,
    });
    expect(staleHb.status).toBe(409);

    const staleComplete = await s.call('POST', `/runs/${run.id}/complete`, {
      as: ref(ids.claude),
      leaseToken: token1,
      outcome: 'succeeded',
      result: { output: { acknowledged: true, outcome: 'completed', summary: 'stale write' } },
    });
    expect(staleComplete.status).toBe(409);

    // Worker 2 completes cleanly
    const completed = await client.completeRun(run.id, {
      as: ref(ids.claude),
      leaseToken: token2,
      outcome: 'succeeded',
      result: { output: claim2.run!.checkpoint!.output },
    });
    expect(completed.status).toBe('succeeded');
    expect(completed.result?.output?.summary).toBe('computed result before crash');
  });

  it('3. handles explicit pause, resume, cancel of expired lease, and cancel precedence over late completion', async () => {
    let t = BASE_TIME;
    const s = await openServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    // (a) Pause queued run -> resume -> claim
    const taskA = await createAssignedTask(client, ids, 'Pause queued task');
    const runA = await client.createRun({
      as: ref(ids.human),
      taskId: taskA.id,
      agent: ref(ids.claude),
    });
    expect(runA.status).toBe('queued');

    const pausedA = await client.pauseRun(runA.id, {
      as: ref(ids.human),
      note: 'waiting for operator',
    });
    expect(pausedA.status).toBe('paused');

    const claimWhilePaused = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-p',
      leaseSeconds: 60,
    });
    expect(claimWhilePaused.run).toBeNull();

    const resumedA = await client.resumeRun(runA.id, { as: ref(ids.human), note: 'go ahead' });
    expect(resumedA.status).toBe('queued');

    const claimedA = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-p',
      leaseSeconds: 60,
    });
    expect(claimedA.run?.id).toBe(runA.id);
    const oldToken = claimedA.run!.lease!.token!;

    // (b) Pause running run revokes lease immediately -> old worker heartbeat fails 409 -> resume -> reclaim
    const pausedRunning = await client.pauseRun(runA.id, {
      as: ref(ids.human),
      note: 'maintenance window',
    });
    expect(pausedRunning.status).toBe('paused');
    expect(pausedRunning.lease).toBeUndefined();

    const hbAfterPause = await s.call('POST', `/runs/${runA.id}/heartbeat`, {
      as: ref(ids.claude),
      leaseToken: oldToken,
      leaseSeconds: 60,
    });
    expect(hbAfterPause.status).toBe(409);

    await client.resumeRun(runA.id, { as: ref(ids.human), note: 'maintenance complete' });
    const reclaimedA = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-p2',
      leaseSeconds: 60,
    });
    expect(reclaimedA.run?.id).toBe(runA.id);
    expect(reclaimedA.run?.attempts).toBe(2);
    const newToken = reclaimedA.run!.lease!.token!;
    expect(newToken).not.toBe(oldToken);

    // Finish runA so queue is clean
    await client.completeRun(runA.id, {
      as: ref(ids.claude),
      leaseToken: newToken,
      outcome: 'succeeded',
    });

    // (c) Cancel expired-lease running run ends immediately as cancelled
    const taskB = await createAssignedTask(client, ids, 'Cancel expired lease task');
    const runB = await client.createRun({
      as: ref(ids.human),
      taskId: taskB.id,
      agent: ref(ids.claude),
    });
    const claimedB = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-dead',
      leaseSeconds: 30,
    });
    expect(claimedB.run?.id).toBe(runB.id);
    t += 31_000;

    const cancelledB = await client.cancelRun(runB.id, {
      as: ref(ids.human),
      note: 'worker never came back',
    });
    expect(cancelledB.status).toBe('cancelled');
    expect(cancelledB.lease).toBeUndefined();

    // (d) Cancel precedence over late completion
    const taskC = await createAssignedTask(client, ids, 'Cancel precedence task');
    const runC = await client.createRun({
      as: ref(ids.human),
      taskId: taskC.id,
      agent: ref(ids.claude),
    });
    const claimedC = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-c',
      leaseSeconds: 120,
    });
    const tokenC = claimedC.run!.lease!.token!;

    const cancelReq = await client.cancelRun(runC.id, {
      as: ref(ids.human),
      note: 'stop right now',
    });
    expect(cancelReq.status).toBe('running');
    expect(cancelReq.cancelRequested).toBe(true);

    const lateComplete = await client.completeRun(runC.id, {
      as: ref(ids.claude),
      leaseToken: tokenC,
      outcome: 'succeeded',
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: 'late success output' },
      },
    });
    expect(lateComplete.status).toBe('cancelled');
    expect(lateComplete.result?.output?.summary).toBe('late success output');
  });

  it('4. enforces idempotent run creation and rejects key reuse for a different task with 409', async () => {
    const s = await openServer();
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    const task1 = await createAssignedTask(client, ids, 'Idempotency task 1');
    const task2 = await createAssignedTask(client, ids, 'Idempotency task 2');

    const first = await client.createRun({
      as: ref(ids.human),
      taskId: task1.id,
      agent: ref(ids.claude),
      idempotencyKey: 'idem-key-001',
    });
    const duplicate = await client.createRun({
      as: ref(ids.human),
      taskId: task1.id,
      agent: ref(ids.claude),
      idempotencyKey: 'idem-key-001',
    });
    expect(duplicate.id).toBe(first.id);

    const allRuns = await client.listRuns({ project: 'agent-platform-ycs' });
    expect(allRuns.filter((r) => r.taskId === task1.id)).toHaveLength(1);

    // Reusing the same idempotencyKey for a different task returns 409
    const conflict = await s.call('POST', '/runs', {
      as: ref(ids.human),
      taskId: task2.id,
      agent: ref(ids.claude),
      idempotencyKey: 'idem-key-001',
    });
    expect(conflict.status).toBe(409);
  });

  it('5. computes jittered exponential backoff within [0.5*cap, cap] and does not retry terminal error kinds', async () => {
    // Unit tests on retryDelaySeconds
    const base = 15;
    const max = 300;
    for (let attempt = 1; attempt <= 10; attempt++) {
      const cap = Math.min(base * 2 ** Math.max(0, attempt - 1), max);
      const low = retryDelaySeconds(attempt, base, max, () => 0);
      const mid = retryDelaySeconds(attempt, base, max, () => 0.5);
      const high = retryDelaySeconds(attempt, base, max, () => 1);
      expect(low).toBeGreaterThanOrEqual(Math.round(0.5 * cap));
      expect(low).toBeLessThanOrEqual(cap);
      expect(mid).toBeGreaterThanOrEqual(Math.round(0.5 * cap));
      expect(mid).toBeLessThanOrEqual(cap);
      expect(high).toBe(cap);
      expect(high).toBeLessThanOrEqual(max);
    }

    // Integration tests: non-retriable error kinds fail immediately without retry
    const s = await openServer();
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    for (const errorKind of ['timeout', 'budget_exceeded', 'bad_output', 'forbidden'] as const) {
      const task = await createAssignedTask(client, ids, `Non-retriable ${errorKind}`);
      const run = await client.createRun({
        as: ref(ids.human),
        taskId: task.id,
        agent: ref(ids.claude),
        maxAttempts: 3,
      });
      const claimed = await client.claimRun({
        as: ref(ids.claude),
        workerId: 'worker-nr',
        leaseSeconds: 60,
      });
      expect(claimed.run?.id).toBe(run.id);
      const finished = await client.completeRun(run.id, {
        as: ref(ids.claude),
        leaseToken: claimed.run!.lease!.token!,
        outcome: 'failed',
        errorKind,
        message: `failed with ${errorKind}`,
      });
      expect(finished.status).toBe('failed');
      expect(finished.attempts).toBe(1);
      expect(finished.lastError?.kind).toBe(errorKind);
    }

    // Contrast: a retriable error is re-queued for retry
    const retryTask = await createAssignedTask(client, ids, 'Retriable error task');
    const retryRun = await client.createRun({
      as: ref(ids.human),
      taskId: retryTask.id,
      agent: ref(ids.claude),
      maxAttempts: 3,
    });
    const retryClaim = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-r',
      leaseSeconds: 60,
    });
    const retried = await client.completeRun(retryRun.id, {
      as: ref(ids.claude),
      leaseToken: retryClaim.run!.lease!.token!,
      outcome: 'failed',
      errorKind: 'error',
      message: 'transient error',
    });
    expect(retried.status).toBe('queued');
    expect(Date.parse(retried.runAt)).toBeGreaterThan(Date.parse(retried.updatedAt));
  });

  it('6. enforces atomic single claim under Promise.all and maxConcurrent cap', async () => {
    let t = BASE_TIME;
    const s = await openServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    // 1 run, 5 simultaneous claimants -> exactly 1 wins
    const task1 = await createAssignedTask(client, ids, 'Race claim task');
    const run1 = await client.createRun({
      as: ref(ids.human),
      taskId: task1.id,
      agent: ref(ids.claude),
    });

    const raceResults = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        client.claimRun({
          as: ref(ids.claude),
          workerId: `racer-${i}`,
          leaseSeconds: 60,
        }),
      ),
    );
    const winners = raceResults.filter((r) => r.run !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.run!.id).toBe(run1.id);

    // Enqueue a second run and enforce maxConcurrent: 1
    const task2 = await createAssignedTask(client, ids, 'Concurrency cap task 2');
    const run2 = await client.createRun({
      as: ref(ids.human),
      taskId: task2.id,
      agent: ref(ids.claude),
    });

    const blocked = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-extra',
      leaseSeconds: 60,
      maxConcurrent: 1,
    });
    expect(blocked.run).toBeNull();

    // Completing run1 unblocks run2
    await client.completeRun(run1.id, {
      as: ref(ids.claude),
      leaseToken: winners[0]!.run!.lease!.token!,
      outcome: 'succeeded',
    });
    const allowedAfterComplete = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-extra',
      leaseSeconds: 30,
      maxConcurrent: 1,
    });
    expect(allowedAfterComplete.run?.id).toBe(run2.id);

    // Enqueue a third run; blocked while run2 is live, allowed once run2 lease expires
    const task3 = await createAssignedTask(client, ids, 'Concurrency cap task 3');
    const run3 = await client.createRun({
      as: ref(ids.human),
      taskId: task3.id,
      agent: ref(ids.claude),
    });
    const blockedAgain = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-extra-2',
      leaseSeconds: 60,
      maxConcurrent: 1,
    });
    expect(blockedAgain.run).toBeNull();

    t += 31_000; // run2 lease expired
    const allowedAfterExpiry = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-extra-2',
      leaseSeconds: 60,
      maxConcurrent: 1,
    });
    // Either run2 (reclaim) or run3 is returned because run2 lease is no longer live
    expect(allowedAfterExpiry.run).not.toBeNull();
    expect([run2.id, run3.id]).toContain(allowedAfterExpiry.run!.id);
  });

  it('7. reports worker health transitions (healthy/degraded/offline), activeRuns, and lastError', async () => {
    let t = BASE_TIME;
    const s = await openServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    const task = await createAssignedTask(client, ids, 'Worker health task');
    const run = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
      maxAttempts: 2,
    });

    const claimed = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-health-1',
      leaseSeconds: 300,
    });
    const token = claimed.run!.lease!.token!;

    // Immediately healthy with 1 active run
    let workers = await client.listWorkerHealth({ agent: ids.claude.id });
    expect(workers).toHaveLength(1);
    expect(workers[0]).toMatchObject({
      agentId: ids.claude.id,
      workerId: 'worker-health-1',
      status: 'healthy',
      activeRuns: 1,
    });

    // Advance 61s -> degraded
    t += 61_000;
    workers = await client.listWorkerHealth({ agent: ids.claude.id });
    expect(workers[0]!.status).toBe('degraded');
    expect(workers[0]!.activeRuns).toBe(1);

    // Heartbeat restores healthy
    await client.runHeartbeat(run.id, {
      as: ref(ids.claude),
      leaseToken: token,
      leaseSeconds: 300,
    });
    workers = await client.listWorkerHealth({ agent: ids.claude.id });
    expect(workers[0]!.status).toBe('healthy');

    // Advance 181s -> offline
    t += 181_000;
    workers = await client.listWorkerHealth({ agent: ids.claude.id });
    expect(workers[0]!.status).toBe('offline');

    // Fail completion -> activeRuns drops to 0 and lastError is recorded
    await client.completeRun(run.id, {
      as: ref(ids.claude),
      leaseToken: token,
      outcome: 'failed',
      errorKind: 'bad_output',
      message: 'schema validation failed',
    });
    workers = await client.listWorkerHealth({ agent: ids.claude.id });
    expect(workers[0]!.activeRuns).toBe(0);
    expect(workers[0]!.lastError).toContain('schema validation failed');
    expect(workers[0]!.lastErrorAt).toBeDefined();
  });

  it('8. enforces per-run timeoutSeconds via deadlineAt on heartbeat and reaper', async () => {
    let t = BASE_TIME;
    const s = await openServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    // (a) Heartbeat detects timeout exceeded
    const task1 = await createAssignedTask(client, ids, 'Timeout heartbeat task');
    const run1 = await client.createRun({
      as: ref(ids.human),
      taskId: task1.id,
      agent: ref(ids.claude),
      timeoutSeconds: 60,
    });
    expect(run1.deadlineAt).toBeUndefined();

    const claimed1 = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-to-1',
      leaseSeconds: 300,
    });
    const expectedDeadline = new Date(t + 60_000).toISOString();
    expect(claimed1.run?.deadlineAt).toBe(expectedDeadline);

    // Advance past deadline while lease is still live
    t += 61_000;
    const hb = await client.runHeartbeat(run1.id, {
      as: ref(ids.claude),
      leaseToken: claimed1.run!.lease!.token!,
      leaseSeconds: 300,
    });
    expect(hb.timeoutExceeded).toBe(true);
    expect(hb.cancelRequested).toBe(true);

    const events1 = await client.listRunEvents(run1.id);
    expect(events1.some((e) => e.event === 'run.timeout')).toBe(true);

    // (b) Reaper transitions expired-lease timed-out run to failed with errorKind: 'timeout'
    const task2 = await createAssignedTask(client, ids, 'Timeout reaper task');
    const run2 = await client.createRun({
      as: ref(ids.human),
      taskId: task2.id,
      agent: ref(ids.claude),
      timeoutSeconds: 60,
      maxAttempts: 3,
    });
    const claimed2 = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-to-2',
      leaseSeconds: 30,
    });
    expect(claimed2.run?.id).toBe(run2.id);

    // Advance past both lease (30s) and deadline (60s)
    t += 61_000;
    const ended = reapExpiredRuns(s.app.ctx);
    expect(ended).toContain(run2.id);

    const reaped2 = await client.getRun(run2.id);
    expect(reaped2.status).toBe('failed');
    expect(reaped2.lastError?.kind).toBe('timeout');
    expect(reaped2.lease).toBeUndefined();
  });

  it('9. enforces resource/spending budget caps and merges cumulative usage across heartbeats', async () => {
    const s = await openServer();
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    // Token cap + cumulative usage merge
    const taskTok = await createAssignedTask(client, ids, 'Budget token cap');
    const runTok = await client.createRun({
      as: ref(ids.human),
      taskId: taskTok.id,
      agent: ref(ids.claude),
      budget: { maxTokens: 1000, maxCostUsd: 0.5, maxSteps: 10 },
    });
    const claimTok = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-b1',
      leaseSeconds: 120,
    });
    const tokToken = claimTok.run!.lease!.token!;

    const hb1 = await client.runHeartbeat(runTok.id, {
      as: ref(ids.claude),
      leaseToken: tokToken,
      leaseSeconds: 120,
      usage: { tokens: 600, costUsd: 0.2, steps: 4 },
    });
    expect(hb1.budgetExceeded).toBeUndefined();
    expect(hb1.cancelRequested).toBe(false);

    // Report a lower token count alongside higher cost -> monotonic max merge preserves tokens=600
    const hb2 = await client.runHeartbeat(runTok.id, {
      as: ref(ids.claude),
      leaseToken: tokToken,
      leaseSeconds: 120,
      usage: { tokens: 500, costUsd: 0.3, steps: 6 },
    });
    expect(hb2.budgetExceeded).toBeUndefined();
    const midRun = await client.getRun(runTok.id);
    expect(midRun.usage).toEqual({ tokens: 600, costUsd: 0.3, steps: 6 });

    // Exceed token cap
    const hb3 = await client.runHeartbeat(runTok.id, {
      as: ref(ids.claude),
      leaseToken: tokToken,
      leaseSeconds: 120,
      usage: { tokens: 1001, costUsd: 0.3, steps: 7 },
    });
    expect(hb3.budgetExceeded).toBe(true);
    expect(hb3.cancelRequested).toBe(true);
    await client.completeRun(runTok.id, {
      as: ref(ids.claude),
      leaseToken: tokToken,
      outcome: 'cancelled',
    });

    // Cost cap
    const taskCost = await createAssignedTask(client, ids, 'Budget cost cap');
    const runCost = await client.createRun({
      as: ref(ids.human),
      taskId: taskCost.id,
      agent: ref(ids.claude),
      budget: { maxTokens: 1000, maxCostUsd: 0.5, maxSteps: 10 },
    });
    const claimCost = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-b2',
      leaseSeconds: 120,
    });
    const costHb = await client.runHeartbeat(runCost.id, {
      as: ref(ids.claude),
      leaseToken: claimCost.run!.lease!.token!,
      leaseSeconds: 120,
      usage: { costUsd: 0.51 },
    });
    expect(costHb.budgetExceeded).toBe(true);
    expect(costHb.cancelRequested).toBe(true);
    await client.completeRun(runCost.id, {
      as: ref(ids.claude),
      leaseToken: claimCost.run!.lease!.token!,
      outcome: 'cancelled',
    });

    // Step cap
    const taskStep = await createAssignedTask(client, ids, 'Budget step cap');
    const runStep = await client.createRun({
      as: ref(ids.human),
      taskId: taskStep.id,
      agent: ref(ids.claude),
      budget: { maxTokens: 1000, maxCostUsd: 0.5, maxSteps: 10 },
    });
    const claimStep = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-b3',
      leaseSeconds: 120,
    });
    const stepHb = await client.runHeartbeat(runStep.id, {
      as: ref(ids.claude),
      leaseToken: claimStep.run!.lease!.token!,
      leaseSeconds: 120,
      usage: { steps: 11 },
    });
    expect(stepHb.budgetExceeded).toBe(true);
    expect(stepHb.cancelRequested).toBe(true);
  });

  it('10. records ordered append-only execution events with since cursor pagination and secret redaction', async () => {
    const s = await openServer();
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });

    const fakeOpenAiKey = 'sk-proj-' + 'A'.repeat(40);
    const fakeGithubToken = 'ghp_' + 'B'.repeat(36);

    const task = await createAssignedTask(client, ids, 'Structured logs task');
    const run: Run = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
    });
    const claimed = await client.claimRun({
      as: ref(ids.claude),
      workerId: 'worker-logs',
      leaseSeconds: 120,
    });
    const token = claimed.run!.lease!.token!;

    await client.runHeartbeat(run.id, {
      as: ref(ids.claude),
      leaseToken: token,
      leaseSeconds: 120,
      checkpoint: {
        step: 1,
        note: `leaked key ${fakeOpenAiKey}`,
      },
    });

    // Also record a structured event with a secret in data to verify deep redaction
    recordRunEvent(s.app.ctx, {
      runId: run.id,
      projectId: run.projectId,
      event: 'run.debug',
      attempt: 1,
      workerId: 'worker-logs',
      message: `debug token ${fakeGithubToken}`,
      data: { nested: { apiKey: fakeOpenAiKey, safe: 'ok' } },
    });

    await client.completeRun(run.id, {
      as: ref(ids.claude),
      leaseToken: token,
      outcome: 'succeeded',
      message: 'completed cleanly',
    });

    const allEvents = await client.listRunEvents(run.id);
    expect(allEvents.map((e) => e.event)).toEqual([
      'run.created',
      'run.claimed',
      'run.checkpoint',
      'run.debug',
      'run.succeeded',
    ]);

    // Strictly ascending seq
    for (let i = 1; i < allEvents.length; i++) {
      expect(allEvents[i]!.seq).toBeGreaterThan(allEvents[i - 1]!.seq);
    }

    // Cursor pagination with since + limit
    const page1 = await client.listRunEvents(run.id, { limit: 2 });
    expect(page1).toHaveLength(2);
    expect(page1.map((e) => e.event)).toEqual(['run.created', 'run.claimed']);

    const page2 = await client.listRunEvents(run.id, { since: page1[1]!.seq, limit: 2 });
    expect(page2).toHaveLength(2);
    expect(page2.map((e) => e.event)).toEqual(['run.checkpoint', 'run.debug']);

    const page3 = await client.listRunEvents(run.id, { since: page2[1]!.seq });
    expect(page3.map((e) => e.event)).toEqual(['run.succeeded']);

    // Verify secrets are completely redacted from messages and nested data
    const serialized = JSON.stringify(allEvents);
    expect(serialized).not.toContain(fakeOpenAiKey);
    expect(serialized).not.toContain(fakeGithubToken);

    const debugEvent = allEvents.find((e) => e.event === 'run.debug')!;
    expect((debugEvent.data?.nested as Record<string, unknown>)?.safe).toBe('ok');
  });
});
