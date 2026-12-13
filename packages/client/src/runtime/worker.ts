/**
 * Managed-run worker: claims runs for one agent, executes them with a provider executor in a
 * per-run scratch directory, keeps the lease alive, and performs every YCS write with keys derived
 * from the run (not the attempt), so a crash at any point never duplicates a side effect.
 * See docs/runtime.md.
 */
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Run, RunCheckpoint, RunOutput, Task } from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../index';
import { type Executor, ExecutorError, buildPrompt } from './executor';

export type WorkerPhase =
  'claimed' | 'executed' | 'acknowledged' | 'task_updated' | 'evidence' | 'replied';

export interface WorkerOptions {
  client: YcsClient;
  agentId: string;
  workerId: string;
  executor: Executor;
  /** Parent of per-run scratch directories (kept across attempts so provider sessions resume). */
  workRoot?: string;
  leaseSeconds?: number;
  /** Stop after this many runs (default: run until aborted). */
  maxRuns?: number;
  /** Stop when nothing is claimable instead of waiting. */
  exitWhenIdle?: boolean;
  /** Idle wait between claim attempts: starts here, doubles to idleMaxMs. Local HTTP only. */
  idleMs?: number;
  idleMaxMs?: number;
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** Test hook: throw to simulate the worker dying at this point (no cleanup, no completion). */
  onPhase?: (phase: WorkerPhase, run: Run) => void | Promise<void>;
}

export interface WorkerStats {
  claimed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  leaseLost: number;
  /** The backend was unreachable while finishing; the lease will expire and the run replays. */
  abandoned: number;
}

/** Thrown by onPhase in tests to emulate a process crash: the worker stops without reporting. */
export class SimulatedCrash extends Error {}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

/** Backend restarting or unreachable: worth waiting for, never a reason to give up on a run. */
export const isTransient = (e: unknown) =>
  e instanceof YcsApiError && (e.code === 'network_error' || [502, 503, 504].includes(e.status));

async function retrying<T>(fn: () => Promise<T>, signal?: AbortSignal, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e) || i >= tries || signal?.aborted) throw e;
      await sleep(500 * 2 ** i, signal);
    }
  }
}

const isLeaseLost = (e: unknown) =>
  e instanceof YcsApiError && e.status === 409 && /lease_lost/.test(e.message);

export async function runWorker(o: WorkerOptions): Promise<WorkerStats> {
  const stats: WorkerStats = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    leaseLost: 0,
    abandoned: 0,
  };
  const as = { kind: 'agent' as const, id: o.agentId };
  const leaseSeconds = o.leaseSeconds ?? 120;
  const log = o.log ?? (() => {});
  const idleMin = o.idleMs ?? 5_000;
  const idleMax = o.idleMaxMs ?? 60_000;
  let idle = idleMin;
  while (!o.signal?.aborted) {
    if (o.maxRuns !== undefined && stats.claimed >= o.maxRuns) break;
    let run: Run | null;
    try {
      ({ run } = await o.client.claimRun({ as, workerId: o.workerId, leaseSeconds }));
    } catch (e) {
      if (!isTransient(e)) throw e;
      // A lost claim response is harmless: that lease expires and the run is reclaimed.
      log(`backend unreachable (${(e as Error).message}); waiting`);
      if (o.exitWhenIdle && o.maxRuns === undefined) break;
      await sleep(idle, o.signal);
      idle = Math.min(idle * 2, idleMax);
      continue;
    }
    if (!run) {
      if (o.exitWhenIdle) break;
      await sleep(idle, o.signal);
      idle = Math.min(idle * 2, idleMax);
      continue;
    }
    idle = idleMin;
    stats.claimed++;
    log(`claimed ${run.id} (attempt ${run.attempts}/${run.maxAttempts})`);
    const outcome = await processRun(o, run, leaseSeconds, log);
    stats[outcome]++;
  }
  return stats;
}

async function processRun(
  o: WorkerOptions,
  run: Run,
  leaseSeconds: number,
  log: (l: string) => void,
): Promise<'succeeded' | 'failed' | 'cancelled' | 'leaseLost' | 'abandoned'> {
  const as = { kind: 'agent' as const, id: o.agentId };
  const token = run.lease!.token!;
  const ac = new AbortController();
  let lost = false;
  let cancelRequested = !!run.cancelRequested;
  let checkpoint: Omit<RunCheckpoint, 'at'> = { ...run.checkpoint };
  delete (checkpoint as { at?: string }).at;

  const beat = async (extra?: Omit<RunCheckpoint, 'at'>) => {
    if (extra) checkpoint = { ...checkpoint, ...extra };
    try {
      const r = await o.client.runHeartbeat(run.id, {
        as,
        leaseToken: token,
        leaseSeconds,
        ...(extra ? { checkpoint } : {}),
      });
      if (r.cancelRequested && !cancelRequested) {
        cancelRequested = true;
        ac.abort();
      }
    } catch (e) {
      if (isLeaseLost(e)) {
        lost = true;
        ac.abort();
      } else if (extra) throw e; // a checkpoint must be durable before side effects
      // A missed plain heartbeat is retried at the next interval; the lease has slack for it.
    }
  };
  // Stopping the worker (Ctrl-C, SIGTERM) stops the provider too. The run is left to lease expiry,
  // like a crash, and the next worker resumes the checkpointed provider session.
  let stopping = false;
  const onStop = () => {
    stopping = true;
    ac.abort();
  };
  o.signal?.addEventListener('abort', onStop, { once: true });
  const timer = setInterval(() => void beat(), (leaseSeconds * 1000) / 3);
  timer.unref?.();
  const phase = async (p: WorkerPhase) => {
    await o.onPhase?.(p, run);
    if (lost) throw new ExecutorError('worker_lost', 'lease lost');
  };

  try {
    await phase('claimed');
    if (cancelRequested) throw new ExecutorError('cancelled', 'cancel requested');
    const task = await o.client.getTask(run.taskId);
    let output: RunOutput | undefined = checkpoint.output;
    let provider = o.executor.name;
    if (output) {
      log(`${run.id}: provider output already checkpointed; replaying side effects only`);
    } else {
      const workdir = join(o.workRoot ?? join(tmpdir(), 'ycs-runs'), run.id);
      mkdirSync(workdir, { recursive: true });
      await startTask(o, run, task.task);
      const res = await o.executor.execute({
        run,
        prompt: buildPrompt(run, task.task),
        ...(checkpoint.providerSessionId ? { sessionId: checkpoint.providerSessionId } : {}),
        workdir,
        signal: ac.signal,
        onSession: (sid) => {
          // Best effort: if this early checkpoint is lost, the session id is saved again with the
          // output. Never let it become an unhandled rejection (that would kill the worker).
          if (sid !== checkpoint.providerSessionId)
            beat({ providerSessionId: sid, step: 0 }).catch(() => {});
        },
      });
      output = res.output;
      provider = res.provider;
      // Durable before any side effect: a crash from here on replays, never re-executes.
      await beat({
        ...(res.sessionId ? { providerSessionId: res.sessionId } : {}),
        step: 1,
        note: `executed by ${res.provider}`,
        output,
      });
      if (lost) throw new ExecutorError('worker_lost', 'lease lost');
    }
    await phase('executed');
    const replyId = await applySideEffects(o, run, output, provider, phase);
    await retrying(
      () =>
        o.client.completeRun(run.id, {
          as,
          leaseToken: token,
          outcome: 'succeeded',
          result: { output, provider, ...(replyId ? { replyMessageId: replyId } : {}) },
        }),
      o.signal,
    );
    log(`${run.id}: succeeded (${output.outcome})`);
    return 'succeeded';
  } catch (e) {
    if (e instanceof SimulatedCrash) throw e;
    if (stopping) {
      log(`${run.id}: worker stopping; the run resumes elsewhere after its lease expires`);
      return 'abandoned';
    }
    if (lost || isLeaseLost(e)) {
      log(`${run.id}: lease lost; another worker owns it now`);
      return 'leaseLost';
    }
    if (isTransient(e)) {
      log(`${run.id}: backend unreachable; leaving the run to lease expiry and replay`);
      return 'abandoned';
    }
    const err =
      e instanceof ExecutorError
        ? e
        : new ExecutorError('error', e instanceof Error ? e.message : String(e));
    try {
      if (err.kind === 'cancelled' || cancelRequested) {
        await o.client.completeRun(run.id, {
          as,
          leaseToken: token,
          outcome: 'cancelled',
          message: 'cancelled on request',
        });
        log(`${run.id}: cancelled`);
        return 'cancelled';
      }
      const failure = {
        as,
        leaseToken: token,
        outcome: 'failed' as const,
        errorKind: err.kind,
        message: err.message.slice(0, 200),
        ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
        ...(checkpoint.providerSessionId ? { checkpoint } : {}),
      };
      await retrying(() => o.client.completeRun(run.id, failure), o.signal);
      log(`${run.id}: ${err.kind}: ${err.message.slice(0, 160)}`);
      return 'failed';
    } catch (e2) {
      if (isLeaseLost(e2)) return 'leaseLost';
      if (isTransient(e2)) return 'abandoned';
      throw e2;
    }
  } finally {
    clearInterval(timer);
    o.signal?.removeEventListener('abort', onStop);
  }
}

async function startTask(o: WorkerOptions, run: Run, task: Task) {
  if (task.state !== 'assigned' && task.state !== 'blocked') return;
  try {
    await o.client.updateTask(run.taskId, {
      as: { kind: 'agent', id: o.agentId },
      state: 'in_progress',
      note: `managed run ${run.id} started`,
      via: 'worker',
    });
  } catch (e) {
    if (!(e instanceof YcsApiError && e.code === 'invalid_transition')) throw e;
  }
}

/** Every write is keyed by the run, so replaying after a crash changes nothing twice. */
async function applySideEffects(
  o: WorkerOptions,
  run: Run,
  output: RunOutput,
  provider: string,
  phase: (p: WorkerPhase) => Promise<void>,
): Promise<string | undefined> {
  const as = { kind: 'agent' as const, id: o.agentId };
  if (output.acknowledged) {
    // The run's own delegation, plus any other delegation about this task addressed to this agent
    // (e.g. the automatic "Task assigned" notice): the run is the agent's answer to all of them.
    const pending = (await o.client.listMessages({ taskId: run.taskId, limit: 200 }))
      .filter(
        (m) =>
          m.to?.kind === 'agent' &&
          m.to.id === o.agentId &&
          m.kind === 'delegation' &&
          m.delivery.state !== 'acknowledged' &&
          m.delivery.state !== 'failed',
      )
      .map((m) => m.id);
    const ids = [...new Set([...(run.messageId ? [run.messageId] : []), ...pending])];
    for (const id of ids) {
      try {
        await o.client.ack(id, { as, note: `accepted by managed run ${run.id}`, via: 'worker' });
      } catch (e) {
        // Already acknowledged (an earlier attempt, or the agent by hand) is fine.
        if (!(e instanceof YcsApiError && ['invalid_transition', 'conflict'].includes(e.code)))
          throw e;
      }
    }
  }
  await phase('acknowledged');

  const { task } = await o.client.getTask(run.taskId);
  const target =
    output.outcome === 'completed' ? 'completed' : output.outcome === 'blocked' ? 'blocked' : null;
  if (target && task.state !== target && !(target === 'completed' && task.state === 'verified')) {
    if (task.state === 'assigned' || (task.state === 'blocked' && target === 'completed'))
      await o.client.updateTask(run.taskId, { as, state: 'in_progress', via: 'worker' });
    await o.client.updateTask(run.taskId, {
      as,
      state: target,
      note: `managed run ${run.id}: ${output.summary.slice(0, 180)}`,
      ...(target === 'blocked' ? { blockedReason: output.summary.slice(0, 200) } : {}),
      via: 'worker',
    });
  }
  await phase('task_updated');

  const ref = `run:${run.id}`;
  const existing = await o.client.listEvidence({ taskId: run.taskId });
  if (!existing.some((e) => e.ref === ref))
    await o.client.recordEvidence({
      project: run.projectId,
      as,
      taskId: run.taskId,
      kind: 'note',
      ref,
      // Observed: the worker saw the provider run and exit. What the agent says it did is in the reply.
      summary:
        `Managed run by ${provider}${provider === 'simulated' ? ' (SIMULATED, no model called)' : ''}: ${output.outcome}${output.filesChanged?.length ? `; files: ${output.filesChanged.slice(0, 5).join(', ')}` : ''}`.slice(
          0,
          200,
        ),
      source: 'observed',
      via: 'worker',
    });
  await phase('evidence');

  const reply = await o.client.sendMessage({
    project: run.projectId,
    as,
    to: run.requestedBy.kind === 'system' ? { kind: 'human', id: run.ownerId } : run.requestedBy,
    kind: 'status_update',
    subject: `Run ${output.outcome}: ${task.title}`.slice(0, 200),
    body: [
      `Managed run ${run.id} (${provider}${provider === 'simulated' ? ', simulated' : ''}) finished: ${output.outcome}.`,
      '',
      `Agent-reported summary: ${output.summary}`,
      output.reply ? `\nReply: ${output.reply}` : '',
      output.filesChanged?.length
        ? `\nFiles (in the run's scratch directory): ${output.filesChanged.join(', ')}`
        : '',
    ].join('\n'),
    taskId: run.taskId,
    ...(run.messageId ? { inReplyTo: run.messageId } : {}),
    clientMessageId: `run-${run.id}-reply`,
    via: 'worker',
  });
  await phase('replied');
  return reply.id;
}
