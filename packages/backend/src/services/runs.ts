/**
 * Managed runs (protocol 1.5.0): durable, leased, fenced executions of a task by a managed agent.
 * See docs/runtime.md. SQLite serialises writers, so a claim inside one transaction is atomic.
 */
import {
  type Agent,
  type Message,
  type Run,
  type RunErrorKind,
  type RunPolicy,
  type RunStatus,
  ClaimRunRequest,
  CompleteRunRequest,
  CreateRunRequest,
  RunActionRequest,
  RunHeartbeatRequest,
  SetRunPolicyRequest,
  actorKey,
  newId,
  sameActor,
  ulid,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  AppError,
  assertActor,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
} from '@ycs/storage';
import { getTaskRecord } from './tasks';

const TERMINAL: RunStatus[] = ['succeeded', 'failed', 'cancelled'];
const BACKOFF_BASE_S = 15;
const BACKOFF_MAX_S = 30 * 60;
const DEFAULT_LIMIT_PAUSE_S = 5 * 60;

const leaseLost = () =>
  new AppError(
    'conflict',
    'lease_lost: this worker no longer holds the run lease (it was reclaimed or ended)',
    409,
  );

function save(ctx: Ctx, r: Run, insert = false) {
  const cols: [string, string, string | null, string] = [
    r.status,
    r.runAt,
    r.status === 'running' ? (r.lease?.expiresAt ?? null) : null,
    JSON.stringify(r),
  ];
  if (insert)
    ctx.db.run(
      'INSERT INTO runs (id, project_id, task_id, agent_id, status, run_at, lease_expires_at, idempotency_key, created_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      r.id,
      r.projectId,
      r.taskId,
      r.agent.id,
      cols[0],
      cols[1],
      cols[2],
      r.idempotencyKey ?? null,
      r.createdAt,
      cols[3],
    );
  else
    ctx.db.run(
      'UPDATE runs SET status = ?, run_at = ?, lease_expires_at = ?, doc = ? WHERE id = ?',
      ...cols,
      r.id,
    );
  ctx.emit('run.updated', r.projectId, r.id);
}

function move(ctx: Ctx, r: Run, to: RunStatus, note?: string, by?: string): Run {
  const at = iso(ctx);
  const next: Run = {
    ...r,
    status: to,
    updatedAt: at,
    history: [
      ...r.history,
      {
        at,
        from: r.status,
        to,
        attempt: r.attempts,
        ...(note ? { note: note.slice(0, 500) } : {}),
        ...(by ? { by } : {}),
      },
    ].slice(-200),
  };
  return next;
}

/** Leases are capabilities: only the claim response carries the token. */
export function publicRun(r: Run): Run {
  if (!r.lease) return r;
  const { token: _token, ...lease } = r.lease;
  return { ...r, lease };
}

export function getRunRecord(ctx: Ctx, id: string): Run {
  const r = doc<Run>(ctx.db.get('SELECT doc FROM runs WHERE id = ?', id));
  if (!r) throw notFound('run', id);
  return r;
}

function agentRecord(ctx: Ctx, id: string): Agent {
  const a = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', id));
  if (!a) throw notFound('agent', id);
  return a;
}

function policy(ctx: Ctx, agentId: string): RunPolicy | null {
  return (
    doc<RunPolicy>(ctx.db.get('SELECT doc FROM run_policies WHERE agent_id = ?', agentId)) ?? null
  );
}

const isOwner = (r: Pick<Run, 'ownerId'>, as: { kind: string; id: string }) =>
  as.kind === 'human' && as.id === r.ownerId;

export function createRun(ctx: Ctx, input: unknown): Run {
  const req = CreateRunRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const task = getTaskRecord(ctx, req.taskId);
    resolveProject(ctx, task.projectId);
    const agent = agentRecord(ctx, req.agent.id);
    assertActor(ctx, req.agent);
    if (req.idempotencyKey) {
      const existing = doc<Run>(
        ctx.db.get('SELECT doc FROM runs WHERE idempotency_key = ?', req.idempotencyKey),
      );
      if (existing) {
        if (existing.taskId !== task.id || existing.agent.id !== agent.id)
          throw new AppError('conflict', 'idempotency key already used for a different run', 409);
        return publicRun(existing); // duplicate submission: nothing new is created
      }
    }
    if (['completed', 'verified', 'cancelled'].includes(task.state))
      throw invalid(`task is ${task.state}`);
    if (!task.assignee || !sameActor(task.assignee, req.agent))
      throw invalid(
        'assign the task to the managed agent first (ycs task assign <id> --to <agent>); a run executes its own task',
      );
    const instructions =
      req.instructions ??
      [
        `Task: ${task.title}`,
        task.description ? `\n${task.description}` : '',
        task.acceptanceCriteria?.length
          ? `\nAcceptance criteria:\n${task.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
          : '',
      ].join('');
    assertNoSecrets({ instructions });
    const now = iso(ctx);
    // Untrusted requests wait for the owner. The owner, or a requester the owner pre-approved, starts at once.
    const approved =
      (req.as.kind === 'human' && req.as.id === agent.developerId) ||
      !!policy(ctx, agent.id)?.autoApprove.some((a) => sameActor(a, req.as));
    const run: Run = {
      schemaVersion: 1,
      id: newId('run'),
      projectId: task.projectId,
      taskId: task.id,
      agent: { kind: 'agent', id: agent.id },
      ownerId: agent.developerId,
      requestedBy: req.as,
      instructions,
      ...(req.messageId ? { messageId: req.messageId } : {}),
      status: approved ? 'queued' : 'awaiting_approval',
      attempts: 0,
      maxAttempts: req.maxAttempts,
      runAt: now,
      ...(approved
        ? {
            approvedBy: req.as.kind === 'human' ? req.as : { kind: 'human', id: agent.developerId },
          }
        : {}),
      ...(req.idempotencyKey ? { idempotencyKey: req.idempotencyKey } : {}),
      history: [
        {
          at: now,
          from: null,
          to: approved ? 'queued' : 'awaiting_approval',
          attempt: 0,
          note: approved
            ? req.as.kind === 'human' && req.as.id === agent.developerId
              ? 'requested by the owner'
              : "pre-approved by the owner's run policy"
            : "waiting for the owner's approval",
          by: actorKey(req.as),
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    save(ctx, run, true);
    return publicRun(run);
  });
}

/** Agents that execute delegations through managed runs register with this capability. */
export const MANAGED_RUNS = 'managed_runs';

/**
 * A delegation about a task assigned to a managed agent requests a run (still subject to the
 * owner's approval). One open run per task and agent: further delegations do not add runs.
 */
export function requestRunForDelegation(ctx: Ctx, m: Message): Run | null {
  if (m.kind !== 'delegation' || !m.taskId || m.to?.kind !== 'agent' || m.from.kind === 'system')
    return null;
  const agent = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', m.to.id));
  if (!agent?.capabilities.includes(MANAGED_RUNS)) return null;
  const task = getTaskRecord(ctx, m.taskId);
  if (!task.assignee || !sameActor(task.assignee, m.to)) return null;
  if (['completed', 'verified', 'cancelled'].includes(task.state)) return null;
  const open = ctx.db.get(
    "SELECT 1 AS x FROM runs WHERE task_id = ? AND agent_id = ? AND status IN ('awaiting_approval', 'queued', 'running', 'paused')",
    task.id,
    agent.id,
  );
  if (open) return null;
  return createRun(ctx, {
    as: m.from,
    taskId: task.id,
    agent: { kind: 'agent', id: agent.id },
    messageId: m.id,
    idempotencyKey: `delegation:${m.id}`,
    via: 'delegation',
  });
}

export function approveRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    if (!isOwner(r, req.as)) throw forbidden("only the managed agent's owner can approve its runs");
    if (r.status !== 'awaiting_approval') throw invalid(`run is ${r.status}`);
    const next = {
      ...move(ctx, r, 'queued', req.note ?? 'approved by the owner', actorKey(req.as)),
      approvedBy: req.as,
      runAt: iso(ctx),
    };
    save(ctx, next);
    return publicRun(next);
  });
}

export function cancelRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    const allowed =
      isOwner(r, req.as) || sameActor(r.requestedBy, req.as) || sameActor(r.agent, req.as);
    if (!allowed) throw forbidden('only the owner, the requester or the agent can cancel a run');
    if (TERMINAL.includes(r.status)) throw invalid(`run is already ${r.status}`);
    // A running attempt stops cooperatively: the worker sees the request at its next heartbeat.
    const next =
      r.status === 'running'
        ? { ...r, cancelRequested: true, updatedAt: iso(ctx) }
        : move(ctx, r, 'cancelled', req.note ?? 'cancelled', actorKey(req.as));
    save(ctx, next);
    return publicRun(next);
  });
}

export function resumeRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    if (!isOwner(r, req.as) && !sameActor(r.requestedBy, req.as))
      throw forbidden('only the owner or the requester can resume a run');
    if (r.status !== 'paused') throw invalid(`run is ${r.status}`);
    const next = move(
      ctx,
      { ...r, runAt: iso(ctx) },
      'queued',
      req.note ?? 'resumed',
      actorKey(req.as),
    );
    delete next.pause;
    save(ctx, next);
    return publicRun(next);
  });
}

export function setRunPolicy(ctx: Ctx, agentId: string, input: unknown): RunPolicy {
  const req = SetRunPolicyRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const agent = agentRecord(ctx, agentId);
    if (req.as.kind !== 'human' || req.as.id !== agent.developerId)
      throw forbidden("only the agent's owner can set its run policy");
    for (const a of req.autoApprove) assertActor(ctx, a);
    const p: RunPolicy = { agentId, autoApprove: req.autoApprove, setBy: req.as, at: iso(ctx) };
    ctx.db.run(
      'INSERT INTO run_policies (agent_id, doc) VALUES (?, ?) ON CONFLICT(agent_id) DO UPDATE SET doc = excluded.doc',
      agentId,
      JSON.stringify(p),
    );
    return p;
  });
}

/**
 * Take the oldest runnable run for this agent: queued and due, paused for a usage limit that has
 * reset, or running with an expired lease (its worker died). Each claim is a new attempt with a new
 * lease token.
 */
export function claimRun(ctx: Ctx, input: unknown): { run: Run | null } {
  const req = ClaimRunRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const now = iso(ctx);
    const candidates = docs<Run>(
      ctx.db.all(
        `SELECT doc FROM runs WHERE agent_id = ? AND (
           (status = 'queued' AND run_at <= ?) OR
           (status = 'running' AND lease_expires_at < ?) OR
           status = 'paused')
         ORDER BY run_at, created_at LIMIT 50`,
        req.as.id,
        now,
        now,
      ),
    );
    for (let r of candidates) {
      if (r.status === 'paused') {
        // Only usage/rate limits with a known reset time resume by themselves.
        if (
          !r.pause?.until ||
          r.pause.until > now ||
          !['usage_limit', 'rate_limit'].includes(r.pause.kind)
        )
          continue;
      }
      if (r.status === 'running') {
        r = {
          ...r,
          lastError: {
            kind: 'worker_lost',
            message: `lease of ${r.lease?.workerId ?? 'a worker'} expired`,
            at: now,
          },
        };
        if (r.cancelRequested) {
          const done = move(ctx, r, 'cancelled', 'cancel requested; previous worker lost');
          delete done.lease;
          save(ctx, done);
          continue;
        }
        if (r.attempts >= r.maxAttempts) {
          const failed = move(
            ctx,
            r,
            'failed',
            `worker lost on the last attempt (${r.attempts}/${r.maxAttempts})`,
          );
          delete failed.lease;
          save(ctx, failed);
          continue;
        }
      }
      const expiresAt = new Date(Date.parse(now) + req.leaseSeconds * 1000).toISOString();
      const claimed: Run = {
        ...move(
          ctx,
          { ...r, attempts: r.attempts + 1 },
          'running',
          r.status === 'running'
            ? 'reclaimed after an expired lease'
            : `claimed by ${req.workerId}`,
          req.workerId,
        ),
        lease: { workerId: req.workerId, token: ulid(), expiresAt },
      };
      delete claimed.pause;
      save(ctx, claimed);
      return { run: claimed };
    }
    return { run: null };
  });
}

function held(ctx: Ctx, id: string, as: { id: string }, token: string): Run {
  const r = getRunRecord(ctx, id);
  if (r.agent.id !== as.id) throw forbidden('this run belongs to another agent');
  // The token alone fences: a reclaim always issues a new one. A holder whose lease lapsed but was
  // not reclaimed (e.g. the machine slept) may continue instead of redoing the work elsewhere.
  if (r.status !== 'running' || r.lease?.token !== token) throw leaseLost();
  return r;
}

export function heartbeatRun(ctx: Ctx, id: string, input: unknown) {
  const req = RunHeartbeatRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = held(ctx, id, req.as, req.leaseToken);
    const now = iso(ctx);
    const expiresAt = new Date(Date.parse(now) + req.leaseSeconds * 1000).toISOString();
    const next: Run = {
      ...r,
      lease: { ...r.lease!, expiresAt },
      ...(req.checkpoint ? { checkpoint: { ...r.checkpoint, ...req.checkpoint, at: now } } : {}),
      updatedAt: now,
    };
    save(ctx, next);
    return { cancelRequested: !!r.cancelRequested, expiresAt };
  });
}

export function completeRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = CompleteRunRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = held(ctx, id, req.as, req.leaseToken);
    const now = iso(ctx);
    let base: Run = {
      ...r,
      ...(req.checkpoint ? { checkpoint: { ...r.checkpoint, ...req.checkpoint, at: now } } : {}),
      ...(req.result ? { result: { ...r.result, ...req.result } } : {}),
    };
    delete base.lease;
    const errorKind: RunErrorKind = req.errorKind ?? 'error';
    const message = (req.message ?? errorKind).slice(0, 200);
    let next: Run;
    if (req.outcome === 'succeeded') next = move(ctx, base, 'succeeded', req.message);
    else if (req.outcome === 'cancelled' || r.cancelRequested)
      next = move(ctx, base, 'cancelled', req.message ?? 'cancelled by request');
    else {
      base = { ...base, lastError: { kind: errorKind, message, at: now } };
      // Limits and missing auth are not the task's fault: the attempt is refunded.
      const refund = { ...base, attempts: Math.max(0, base.attempts - 1) };
      if (errorKind === 'rate_limit') {
        const runAt = new Date(
          Date.parse(now) + (req.retryAfterSeconds ?? DEFAULT_LIMIT_PAUSE_S) * 1000,
        ).toISOString();
        next = move(ctx, { ...refund, runAt }, 'queued', `rate limited; retry at ${runAt}`);
      } else if (
        errorKind === 'usage_limit' ||
        errorKind === 'auth' ||
        errorKind === 'unavailable'
      ) {
        const until =
          errorKind === 'usage_limit' && req.retryAfterSeconds
            ? new Date(Date.parse(now) + req.retryAfterSeconds * 1000).toISOString()
            : undefined;
        next = move(
          ctx,
          { ...refund, pause: { kind: errorKind, reason: message, ...(until ? { until } : {}) } },
          'paused',
          `${errorKind}: ${message}`,
        );
      } else if (base.attempts < base.maxAttempts && errorKind !== 'bad_output') {
        const delay = Math.min(BACKOFF_BASE_S * 2 ** (base.attempts - 1), BACKOFF_MAX_S);
        const runAt = new Date(Date.parse(now) + delay * 1000).toISOString();
        next = move(
          ctx,
          { ...base, runAt },
          'queued',
          `${errorKind}: ${message}; retry ${base.attempts + 1}/${base.maxAttempts} in ${delay}s`,
        );
      } else next = move(ctx, base, 'failed', `${errorKind}: ${message}`);
    }
    delete next.cancelRequested;
    save(ctx, next);
    return publicRun(next);
  });
}

export function listRuns(
  ctx: Ctx,
  q: { project?: string; status?: string; agent?: string },
): Run[] {
  if (!q.project) throw invalid('project is required');
  const project = resolveProject(ctx, q.project);
  const where = ['project_id = ?'];
  const params: string[] = [project.id];
  if (q.status) {
    where.push('status = ?');
    params.push(q.status);
  }
  if (q.agent) {
    where.push('agent_id = ?');
    params.push(q.agent.replace(/^agent:/, ''));
  }
  return docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
      ...params,
    ),
  ).map(publicRun);
}

export function getRun(ctx: Ctx, id: string): Run {
  return publicRun(getRunRecord(ctx, id));
}
