/**
 * Managed runs (protocol 1.5.0): durable, leased, fenced executions of a task by a managed agent.
 * See docs/runtime.md. SQLite serialises writers, so a claim inside one transaction is atomic.
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canWake } from '../computers/known';
import { closeParts, hasParts } from './parts';
import { hasFiles, keepAbilities } from './files';
import { takeMemories } from './person-memory';
import { takeProposal } from './shared';
import { workspaceEvidenceProblem } from './evidence';
import {
  type ActorRef,
  type Agent,
  type AnswerTrace,
  type Followed,
  type Handoff,
  type Message,
  type Run,
  type RunBudget,
  type RunErrorKind,
  OVERLAP_WAIT_MS,
  type RunPolicy,
  RunStatus,
  type RunUsage,
  type RunWorkspace,
  type ReviewRequest,
  type TaskHistoryEntry,
  type WorkClaim,
  ClaimRunRequest,
  CompleteRunRequest,
  CreateRunRequest,
  RunActionRequest,
  ReportLiveRequest,
  ReportSpentRequest,
  RunHeartbeatRequest,
  SetRunPolicyRequest,
  actorKey,
  newId,
  normalizeClaimPath,
  overlappingPaths,
  sameActor,
  ulid,
  redactDeep,
  redactSecrets,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  AppError,
  assertActor,
  conflict,
  chatScope,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
  projectScope,
} from '@ycs/storage';
import {
  CANCEL_REQUESTED,
  autonomyApproves,
  cancelHold,
  getAutonomyPolicy,
  policyWorkspace,
} from './autonomy';
import { heldBackBy, saidDuring } from './after-stop';
import { activeClaimForTask, activeClaims } from './claims';
import { recordedStamp } from './freshness';
import {
  endedObjectiveOf,
  objectiveAllowsReview,
  objectiveAllowsRun,
  objectiveTaskOf,
} from './objectives';
import {
  assertWorksOn,
  isPersonal,
  onlyAsked,
  personOf,
  sameSide,
  workOwner,
  worksOn,
} from './ownership';
import { READY_MS, workerSeen } from './presence';
import { recordRunEvent } from './run-events';
import { recordWorkerError, recordWorkerSeen } from './worker-health';
import { mayAnswer, tellChannelOf } from './question-store';
import { cleanSteps, dropLive, keepLive, liveOf } from './live';
import { getTaskRecord, transition } from './tasks';
import { isShortWait, reportsOf, usageIn, usedText } from './usage';
import {
  LIMIT_AGAIN_MS,
  MAY_START,
  REASSIGNED,
  couldNotStart,
  itWorks,
  mayStartSince,
} from './working';
import { mayContinue, noteContinue, waitsAtLimit } from './continues';

const OPEN: RunStatus[] = ['awaiting_approval', 'queued', 'running', 'paused'];

function repositoryNamed(ctx: Ctx, projectId: string, name: string): { id: string } | undefined {
  return doc<{ id: string }>(
    ctx.db.get('SELECT doc FROM repositories WHERE project_id = ? AND name = ?', projectId, name),
  );
}

/**
 * Validate an implement or review workspace and find open work whose declared scope intersects it.
 * Overlaps are potential conflicts shown to the approver, never locks.
 */
function checkWorkspace(
  ctx: Ctx,
  mode: 'implement' | 'review',
  ws: Omit<RunWorkspace, 'overlaps'> | undefined,
  task: { id: string; projectId: string },
  agentId: string,
  claim: WorkClaim | null,
): RunWorkspace {
  if (!ws) throw invalid(`${mode} runs need a workspace (repository and scope)`);
  const repo = repositoryNamed(ctx, task.projectId, ws.repository);
  if (!repo)
    throw invalid(
      `repository "${ws.repository}" is not registered in this project (ycs repo register)`,
    );
  if (mode === 'review') {
    if (!ws.commit || !ws.reviewRequestId)
      throw invalid('review runs name the commit and the review request they answer');
    const review = doc<ReviewRequest>(
      ctx.db.get('SELECT doc FROM reviews WHERE id = ?', ws.reviewRequestId),
    );
    if (!review) throw notFound('review', ws.reviewRequestId);
    if (review.reviewer.kind !== 'agent' || review.reviewer.id !== agentId)
      throw invalid('a review run executes as the review request’s reviewer');
    if (review.taskId !== task.id) throw invalid('the review request is about another task');
    // A review run answers for exactly the code the request names: same repository, same commit.
    if (!review.commit || review.commit.toLowerCase() !== ws.commit.toLowerCase())
      throw invalid(
        `the review request is for commit ${review.commit ?? '(none)'}, not ${ws.commit}: a review run reviews exactly the requested commit`,
      );
    // (1.7.0) Pinned or not at all: a full sha and the request's own repository binding.
    if (!/^[0-9a-f]{40}$/i.test(ws.commit))
      throw invalid('a review run names the full 40-character commit sha');
    if (!review.repositoryId)
      throw invalid(
        'the review request names no repository; request the review with --repository so the run is bound to it',
      );
    if (review.repositoryId !== repo.id)
      throw invalid('the review request is for another repository');
    const { scope: _s, test: _t, ...rest } = ws;
    return rest;
  }
  // The declared scope is the request's, or the task's active claim.
  const scope = [
    ...new Set((ws.scope?.length ? ws.scope : (claim?.paths ?? [])).map(normalizeClaimPath)),
  ].sort();
  if (!scope.length)
    throw invalid(
      'declare the implementation scope: --scope <paths> (files, or directories ending in "/"), or claim the task first',
    );
  const overlaps: NonNullable<RunWorkspace['overlaps']> = [];
  for (const c of activeClaims(ctx, task.projectId)) {
    // What chats change is told to their people, and goes with the chat when that is deleted.
    if (c.taskId === task.id || c.chatId) continue;
    const paths = overlappingPaths(scope, c.paths);
    if (paths.length) overlaps.push({ taskId: c.taskId, paths: paths.slice(0, 50) });
  }
  for (const other of docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE project_id = ? AND task_id != ? AND status IN (${OPEN.map(() => '?').join(', ')})`,
      task.projectId,
      task.id,
      ...OPEN,
    ),
  )) {
    if (other.mode !== 'implement' || other.workspace?.repository !== ws.repository) continue;
    const paths = overlappingPaths(scope, other.workspace.scope ?? []);
    if (paths.length && !overlaps.some((o) => o.taskId === other.taskId && !o.runId))
      overlaps.push({ taskId: other.taskId, runId: other.id, paths: paths.slice(0, 50) });
  }
  const { commit: _c, reviewRequestId: _r, ...rest } = ws;
  return { ...rest, scope, ...(overlaps.length ? { overlaps: overlaps.slice(0, 20) } : {}) };
}

const TERMINAL: RunStatus[] = ['succeeded', 'failed', 'cancelled'];
/** The protocol's bound on a run's instructions (`LongText`). */
export const MAX_INSTRUCTIONS = 20_000;
const BACKOFF_BASE_S = 15;
const BACKOFF_MAX_S = 30 * 60;
const DEFAULT_LIMIT_PAUSE_S = 5 * 60;

/**
 * Exponential backoff with equal jitter: keeps delay in [0.5 * cap, cap] so simultaneous failures
 * across workers disperse instead of forming synchronized retry storms.
 */
export function retryDelaySeconds(
  attempt: number,
  base = BACKOFF_BASE_S,
  max = BACKOFF_MAX_S,
  random: () => number = Math.random,
): number {
  const cap = Math.min(base * 2 ** Math.max(0, attempt - 1), max);
  const jitter = 0.5 + random() * 0.5;
  return Math.max(1, Math.min(max, Math.round(cap * jitter)));
}

/** Merge cumulative resource usage across heartbeats and completion. */
function mergeUsage(prev: RunUsage | undefined, next: RunUsage | undefined): RunUsage | undefined {
  if (!next) return prev;
  const tokens =
    next.tokens !== undefined || prev?.tokens !== undefined
      ? Math.max(prev?.tokens ?? 0, next.tokens ?? 0)
      : undefined;
  const costUsd =
    next.costUsd !== undefined || prev?.costUsd !== undefined
      ? Math.max(prev?.costUsd ?? 0, next.costUsd ?? 0)
      : undefined;
  const steps =
    next.steps !== undefined || prev?.steps !== undefined
      ? Math.max(prev?.steps ?? 0, next.steps ?? 0)
      : undefined;
  return {
    ...(tokens !== undefined ? { tokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(steps !== undefined ? { steps } : {}),
  };
}

/** Human-readable reason if the run exceeded any configured resource/spending cap, else null. */
function budgetExceededReason(
  budget: RunBudget | undefined,
  usage: RunUsage | undefined,
): string | null {
  if (!budget || !usage) return null;
  if (budget.maxTokens !== undefined && (usage.tokens ?? 0) > budget.maxTokens)
    return `token budget exceeded (${usage.tokens}/${budget.maxTokens})`;
  if (budget.maxCostUsd !== undefined && (usage.costUsd ?? 0) > budget.maxCostUsd)
    return `cost budget exceeded ($${usage.costUsd}/$${budget.maxCostUsd})`;
  if (budget.maxSteps !== undefined && (usage.steps ?? 0) > budget.maxSteps)
    return `step budget exceeded (${usage.steps}/${budget.maxSteps})`;
  return null;
}

const isTimedOut = (ctx: Ctx, r: Run): boolean => !!r.deadlineAt && iso(ctx) > r.deadlineAt;

interface PastLimit {
  kind: 'timeout' | 'budget_exceeded';
  message: string;
}

/** The run's own time or budget is used up, whether or not its worker has asked since. */
function pastLimit(ctx: Ctx, r: Run, usage: RunUsage | undefined = r.usage): PastLimit | null {
  if (isTimedOut(ctx, r))
    return { kind: 'timeout', message: `execution timeout exceeded (deadline ${r.deadlineAt})` };
  const message = budgetExceededReason(r.budget, usage);
  return message ? { kind: 'budget_exceeded', message } : null;
}

/** Its worker has the lease until it ends, and is to end now: nothing new is taken from it. */
export const isToStop = (ctx: Ctx, r: Run): boolean => !!r.cancelRequested || !!pastLimit(ctx, r);

export const leaseLost = () =>
  new AppError(
    'conflict',
    'lease_lost: this worker no longer holds the run lease (it was reclaimed or ended)',
    409,
  );

function save(ctx: Ctx, run: Run, insert = false) {
  const r0 = settleTrace(ctx, run);
  // Defense in depth (1.7.0): nothing that looks like a credential is ever stored with a run, in
  // its checkpoint, result (diff, test output, review), errors or notes, whatever the worker sent.
  const { lease, ...rest } = r0;
  const r: Run = { ...redactDeep(rest), ...(lease ? { lease } : {}) };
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

/**
 * (1.14.0) A chat's answer that ended without its worker reporting how (stopped, revoked, lost)
 * keeps what was last seen of it. Thinking goes to its own table, never into the run.
 */
function settleTrace(ctx: Ctx, r: Run): Run {
  if (!r.chatId || ['queued', 'awaiting_approval'].includes(r.status)) return r;
  if (r.status === 'running') return r;
  const l = liveOf(ctx, r.id);
  dropLive(ctx, r.id);
  closeParts(ctx, r);
  // It has everything that led up to it. Nobody needs that twice once it is over.
  const { own: _own, ...over } = r;
  const kept = TERMINAL.includes(r.status) ? over : r;
  return l && !r.trace && !hasParts(ctx, r.id) ? withTrace(ctx, kept, l) : kept;
}

function withTrace(ctx: Ctx, r: Run, t: AnswerTrace): Run {
  if (!r.chatId) return r;
  const thinking = redactSecrets(t.thinking ?? '').text.trim();
  const steps = cleanSteps(t.steps);
  if (thinking || steps.length)
    ctx.db.run(
      `INSERT INTO chat_thinking (run_id, chat_id, text, steps) VALUES (?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET text = excluded.text, steps = excluded.steps`,
      r.id,
      r.chatId,
      thinking,
      JSON.stringify(steps),
    );
  return {
    ...r,
    trace: {
      hasThinking: !!thinking || steps.length > 0,
      ...(t.model ? { model: t.model } : {}),
      ...(t.text?.trim() ? { text: t.text } : {}),
      ...(t.thinkingSeconds !== undefined ? { thinkingSeconds: t.thinkingSeconds } : {}),
      ...(t.notKept?.length ? { notKept: t.notKept } : {}),
    },
  };
}

/** The answer so far, from the worker that holds the run. */
export function reportLive(
  ctx: Ctx,
  id: string,
  input: unknown,
): { ok: true; cancelRequested?: true } {
  const req = ReportLiveRequest.parse(input);
  assertActor(ctx, req.as);
  const r = held(ctx, id, req.as, req.leaseToken);
  keepLive(ctx, r, req);
  // Sooner than its next sign of life: the person waits for it to stop.
  return { ok: true, ...(r.cancelRequested ? { cancelRequested: true as const } : {}) };
}

/**
 * The time to record on the owner's decision to run, when it makes a run or sets the policy: now, but
 * always later than anything in the history of the task's (or agent's) runs, because `cancelHold`
 * compares them and the wall clock can stand still or be set back. Call it inside the transaction that
 * saves. Every later step of a run has `recordedStamp`.
 */
function decisionStamp(ctx: Ctx, of: { taskId: string } | { agentId: string }): string {
  const [column, id] = 'taskId' in of ? ['task_id', of.taskId] : ['agent_id', of.agentId];
  const last = docs<Run>(ctx.db.all(`SELECT doc FROM runs WHERE ${column} = ?`, id))
    .flatMap((r) => r.history.map((h) => Date.parse(h.at)))
    .reduce((a, b) => Math.max(a, b), 0);
  return new Date(Math.max(ctx.now().getTime(), last + 1)).toISOString();
}

function move(ctx: Ctx, r: Run, to: RunStatus, note?: string, by?: string): Run {
  const at = recordedStamp(ctx, r.taskId);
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

/**
 * A run that ends after it was asked to stop leaves no completed task behind. Its worker says that
 * the task is done just before it reports the run, so a request can fall in between, or come first
 * and not have reached it. Only what was said under this very run is taken back, also by the agent
 * itself before the request, never what another run or the agent has said since, nor what a person has
 * verified.
 */
function takeBackCompletion(ctx: Ctx, run: Run, why = 'was cancelled'): void {
  const task = getTaskRecord(ctx, run.taskId);
  if (task.state !== 'completed') return;
  const last = docs<TaskHistoryEntry>(
    ctx.db.all('SELECT doc FROM task_history WHERE task_id = ? ORDER BY seq DESC', task.id),
  ).find((h) => h.from !== h.to);
  if (!last || (last.workerRunId !== run.id && !saidDuring(run, last))) return;
  const by = { kind: 'system', id: 'system' } as const;
  transition(ctx, task, 'in_progress', by, `run ${run.id} ${why}, so it completed nothing`);
}

/** The server's own request to stop, for a limit (the reasons that `pastLimit` gives). */
const askedForLimit = (h: Run['history'][number]) =>
  h.by === 'system:system' &&
  /^(execution timeout|\w+ budget) exceeded /.test(h.note!.slice(`${CANCEL_REQUESTED}: `.length));

/**
 * That a run is past its limit ends it, unless somebody had asked it to stop, or its task or objective
 * has ended: that was their decision, and it was cancelled.
 */
function endsAtLimit(ctx: Ctx, r: Run, usage: RunUsage | undefined = r.usage): PastLimit | null {
  const past = pastLimit(ctx, r, usage);
  if (!past || !r.cancelRequested) return past;
  const asked = r.history.filter((h) => h.to === 'running' && h.note?.startsWith(CANCEL_REQUESTED));
  const forLimit = asked.length > 0 && asked.every(askedForLimit);
  return forLimit && !runStopped(ctx, r.taskId) ? past : null;
}

/** As after any request to stop, neither its worker nor its agent goes on with the task by itself. */
const pastNote = (past: PastLimit) => `${CANCEL_REQUESTED}; ${past.message}`;

function recordPastLimit(ctx: Ctx, r: Run, past: PastLimit): void {
  // Its last sign of life had told already.
  if (r.cancelRequested) return;
  recordRunEvent(ctx, {
    runId: r.id,
    projectId: r.projectId,
    level: 'error',
    event: past.kind === 'timeout' ? 'run.timeout' : 'run.budget_exceeded',
    attempt: r.attempts,
    ...(r.lease?.workerId ? { workerId: r.lease.workerId } : {}),
    message: past.message,
  });
}

/** Ends a run past its limit that no worker has, or whose worker was lost. */
function endAtLimit(ctx: Ctx, r: Run, past: PastLimit): Run {
  const failed = move(
    ctx,
    { ...r, lastError: { kind: past.kind, message: past.message.slice(0, 200), at: iso(ctx) } },
    'failed',
    pastNote(past),
    'system:system',
  );
  delete failed.lease;
  delete failed.pause;
  delete failed.cancelRequested;
  delete failed.limitReached;
  save(ctx, failed);
  recordPastLimit(ctx, r, past);
  takeBackCompletion(ctx, failed, 'went past its limit');
  return failed;
}

/**
 * Managed runs are off on this server (1.7.1): no worker may continue. Every running run loses its
 * lease (a capability) and is paused, so heartbeats and results from a worker that claimed it
 * before are refused, and the work resumes only if a person turns runs on and resumes it.
 */
export function suspendLeasedRuns(ctx: Ctx): number {
  return ctx.db.tx(() => {
    const running = docs<Run>(ctx.db.all("SELECT doc FROM runs WHERE status = 'running'"));
    for (const r of running) {
      const { lease: _lease, cancelRequested, ...rest } = r;
      // Nobody is left to act on a pending cancellation: it takes effect now, not after a resume.
      if (cancelRequested) {
        save(ctx, move(ctx, rest, 'cancelled', 'managed runs disabled; cancel was requested'));
        takeBackCompletion(ctx, r);
        continue;
      }
      save(
        ctx,
        move(
          ctx,
          {
            ...rest,
            pause: { kind: 'unavailable', reason: 'managed runs are disabled on this server' },
          },
          'paused',
          'managed runs disabled: lease revoked',
          'system',
        ),
      );
    }
    return running.length;
  });
}

/** One lease as a claim asks for it when it names none. */
const HEARD_AGAIN_S = 120;

/**
 * A lease that ran out while the server was off says nothing about its worker, which had nobody to
 * renew it with. Each gets one more, counted from the server's return; a worker that is really gone
 * is found when that runs out, as ever. Once, before anything reaps or claims.
 */
export function renewAfterDowntime(ctx: Ctx): number {
  return ctx.db.tx(() => {
    const now = iso(ctx);
    const lapsed = docs<Run>(
      ctx.db.all("SELECT doc FROM runs WHERE status = 'running' AND lease_expires_at < ?", now),
    );
    const expiresAt = new Date(Date.parse(now) + HEARD_AGAIN_S * 1000).toISOString();
    for (const r of lapsed) if (r.lease) save(ctx, { ...r, lease: { ...r.lease, expiresAt } });
    return lapsed.length;
  });
}

/** Leases are capabilities: only the claim response carries the token. */
export function publicRun(record: Run): Run {
  const {
    owes: _owes,
    reported: _reported,
    leases: _leases,
    knew: _knew,
    ...r
  } = record as Owing & Reported & Began;
  if (!r.lease) return r;
  const { token: _token, ...lease } = r.lease;
  return { ...r, lease };
}

export function getRunRecord(ctx: Ctx, id: string): Run {
  const r = doc<Run>(ctx.db.get('SELECT doc FROM runs WHERE id = ?', id));
  if (!r) throw notFound('run', id);
  return r;
}

/**
 * What still has to follow from a run's end, in this order (after-answer.ts): the first three from
 * any end, the rest from an answer in a chat.
 */
const AFTER_END = ['overlaps', 'autonomy', 'objective'] as const;
const AFTER_ANSWER = ['news', 'questions', 'goOn'] as const;
export type Owed = (typeof AFTER_END)[number] | (typeof AFTER_ANSWER)[number];
type Owing = Run & { owes?: Owed[] };

export const owedBy = (ctx: Ctx, runId: string): Owed[] =>
  (getRunRecord(ctx, runId) as Owing).owes ?? [];

/** Naming every status changes nothing but the way there: through `runs_owing`. */
export const runsThatOwe = (ctx: Ctx): string[] =>
  ctx.db
    .all<{ id: string }>(
      `SELECT id FROM runs WHERE status IN (${RunStatus.options.map(() => '?').join(', ')})
       AND json_type(doc, '$.owes') IS NOT NULL ORDER BY rowid`,
      ...RunStatus.options,
    )
    .map((r) => r.id);

/** With the end itself, in its transaction: so what follows it cannot be lost. */
export function owe(ctx: Ctx, runId: string, parts: readonly Owed[] = AFTER_END): void {
  const run = getRunRecord(ctx, runId);
  ctx.db.run(
    'UPDATE runs SET doc = ? WHERE id = ?',
    JSON.stringify({ ...run, owes: parts }),
    runId,
  );
}

/** Its worker said that it was done, whatever became of the run. */
export const saidDone = (run: Run): boolean => (run as Reported).reported?.outcome === 'succeeded';

export function settleOwed(ctx: Ctx, runId: string, part: Owed): void {
  const { owes, ...run } = getRunRecord(ctx, runId) as Owing;
  const left = owes?.filter((o) => o !== part);
  ctx.db.run(
    'UPDATE runs SET doc = ? WHERE id = ?',
    JSON.stringify(left?.length ? { ...run, owes: left } : run),
    runId,
  );
}

export function agentRecord(ctx: Ctx, id: string): Agent {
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

/** What a chat, or a question to the AI behind one, adds to its run. It is stored with the run. */
type FromChat = Pick<Run, 'model' | 'effort' | 'followUp' | 'own'> &
  ({ chatId: string } | Pick<Run, 'question' | 'workspace'>);

/**
 * A run that somebody asks for over the API. Their key names their own requests only: the keys of the
 * server's steps can be guessed from ids that every member of the project sees, and whoever used one
 * first would keep that step from ever starting. A run the server already requested in their name,
 * like that of their delegation, is still the same one.
 */
export function requestRun(ctx: Ctx, input: unknown): Run {
  const { idempotencyKey: key, ...req } = CreateRunRequest.parse(input);
  if (!key) return createRun(ctx, req);
  return ctx.db.tx(() => {
    const made = doc<Run>(ctx.db.get('SELECT doc FROM runs WHERE idempotency_key = ?', key));
    if (made && sameActor(made.requestedBy, req.as))
      return createRun(ctx, { ...req, idempotencyKey: key });
    const own = `${actorKey(req.as)}/${key}`;
    const short = () => `${actorKey(req.as)}/${createHash('sha256').update(key).digest('hex')}`;
    return createRun(ctx, { ...req, idempotencyKey: own.length > 200 ? short() : own });
  });
}

/**
 * `source` is set by the server's own code only, never from a request: the chat that asked, or
 * `platform` for a next step the server itself decided on (an objective, the review loop), and
 * `waits` for one that no standing permission covers. `at`: its place in the order of its chat.
 */
export function createRun(
  ctx: Ctx,
  input: unknown,
  source: { chat?: FromChat; platform?: true; waits?: boolean; at?: string } = {},
): Run {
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
    const mode = req.mode ?? 'task';
    if (mode === 'review') {
      // A review reads committed code; the task may already be completed (it is not yet verified).
      if (['verified', 'cancelled'].includes(task.state)) throw invalid(`task is ${task.state}`);
    } else {
      if (['completed', 'verified', 'cancelled'].includes(task.state))
        throw invalid(`task is ${task.state}`);
      if (!task.assignee || !sameActor(task.assignee, req.agent))
        throw invalid(
          'assign the task to the managed agent first (ycs task assign <id> --to <agent>); a run executes its own task',
        );
    }
    if ((mode === 'task' || mode === 'plan') && req.workspace)
      throw invalid('a workspace needs mode implement or review');
    const checked =
      mode === 'task' || mode === 'plan'
        ? undefined
        : checkWorkspace(
            ctx,
            mode,
            req.workspace,
            task,
            agent.id,
            mode === 'implement' ? activeClaimForTask(ctx, task.id) : null,
          );
    // (1.8.1) Every implement run of a policy's implementer in its repository carries the policy's
    // protected paths, however it was requested, so the worker checks them before committing.
    const ap = mode === 'implement' ? getAutonomyPolicy(ctx, agent.id) : null;
    const workspace =
      checked && ap && ap.repository === checked.repository
        ? {
            ...checked,
            protectedPaths: [
              ...new Set([...ap.protectedPaths, ...(checked.protectedPaths ?? [])]),
            ].slice(0, 100),
          }
        : checked;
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
    // Repository access is a human decision: the owner requesting it in person, approving it, or
    // (1.8.0) the owner's standing autonomy policy, which covers only its own agents, repository,
    // scope and test. Run policies never cover implement or review runs.
    const byOwner = req.as.kind === 'human' && req.as.id === agent.developerId;
    // A standing permission does not outlast a cancellation: the owner decides about the next run.
    const held = byOwner ? null : cancelHold(ctx, task.id);
    const byItself = agent.provider !== 'codex' || ownWork(ctx, req.as, task.id, req.agent);
    const byAutonomy =
      !byOwner &&
      !held &&
      // A yes to work goes on to its review and to the fixes, which keep to the approved text. Not to
      // work that is begun anew with what the task says by now.
      (byItself ||
        ((mode === 'review' || !!source.platform) && saidYes(ctx, task.id, agent.developerId))) &&
      !source.waits &&
      (mode === 'implement' || mode === 'review') &&
      autonomyApproves(ctx, task.projectId, agent.id, mode, req.workspace, req.as);
    // An objective starts the runs of its tasks itself: in order, within its limits and each task's
    // scope. A standing permission is no way around that; agents may only ask for another review of
    // work it started. Refused, not left waiting: an open run counts as work in progress and would
    // hold the objective up.
    if (
      !byOwner &&
      !source.platform &&
      objectiveTaskOf(ctx, task.id) &&
      !(mode === 'review' && byAutonomy && objectiveAllowsReview(ctx, task.id))
    )
      throw forbidden(
        'this task belongs to an objective, which starts its runs itself; only the owner of the managed agent can start another',
      );
    // Somebody else's request would wait there as a second answer, for a person who asked for none.
    // Of an ordinary task it is only a request: the agent's owner sees and answers it, and until then
    // it counts for nothing (see `onlyAsked`).
    if (!byOwner && !source.platform && !source.chat && isPersonal(ctx, task.id))
      assertWorksOn(ctx, task.id, req.as, 'start a run of it');
    const standing = policy(ctx, agent.id);
    const approved =
      byOwner ||
      byAutonomy ||
      (mode === 'task' &&
        !source.waits &&
        !!standing?.autoApprove.some((a) => sameActor(a, req.as)) &&
        byItself &&
        // Set after the cancellation, it is the owner's newer decision.
        (!held || standing.at > held.at));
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
      ...(mode !== 'task' ? { mode } : {}),
      ...(workspace ? { workspace } : {}),
      ...(req.timeoutSeconds !== undefined ? { timeoutSeconds: req.timeoutSeconds } : {}),
      ...(req.budget ? { budget: req.budget } : {}),
      ...source.chat,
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
          at: [byOwner ? decisionStamp(ctx, { taskId: task.id }) : now, source.at ?? '']
            .sort()
            .at(-1)!,
          from: null,
          to: approved ? 'queued' : 'awaiting_approval',
          attempt: 0,
          note: approved
            ? req.as.kind === 'human' && req.as.id === agent.developerId
              ? 'requested by the owner'
              : byAutonomy
                ? "covered by the owner's autonomy policy"
                : "pre-approved by the owner's run policy"
            : `waiting for the owner's approval${held ? ` (run ${held.run} of this task was cancelled)` : ''}`,
          by: actorKey(req.as),
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    save(ctx, run, true);
    recordRunEvent(ctx, {
      runId: run.id,
      projectId: run.projectId,
      event: 'run.created',
      attempt: 0,
      message: run.status,
      data: {
        mode,
        status: run.status,
        maxAttempts: run.maxAttempts,
        ...(run.timeoutSeconds !== undefined ? { timeoutSeconds: run.timeoutSeconds } : {}),
        ...(run.budget ? { budget: run.budget } : {}),
      },
    });
    return publicRun(run);
  });
}

/** One's own AI asks another one of the same person, for that person's own work. */
const ownWork = (ctx: Ctx, by: ActorRef, taskId: string, agent: ActorRef): boolean =>
  sameSide(ctx, by, agent) && sameSide(ctx, workOwner(ctx, taskId) ?? agent, agent);

/** They started this one in person, or approved it. */
const theirClick = (r: Run): boolean =>
  (r.requestedBy.kind === 'human' && r.requestedBy.id === r.ownerId) ||
  r.history.some((h) => h.from === 'awaiting_approval' && h.to === 'queued');

/** Their person approved work on this task with a click of their own: its review and fixes go with it. */
const saidYes = (ctx: Ctx, taskId: string, ownerId: string): boolean =>
  docs<Run>(ctx.db.all('SELECT doc FROM runs WHERE task_id = ?', taskId)).some(
    (r) => r.ownerId === ownerId && r.mode !== 'review' && theirClick(r),
  );

/**
 * Work for a teammate that began by itself before ChatGPT stopped doing that, or before the AI became
 * ChatGPT. Its person has said yes only where they approved this very run.
 */
function wantsYes(ctx: Ctx, r: Run): boolean {
  if (r.chatId || r.question || r.status === 'running') return false;
  if (theirClick(r)) return false;
  return (
    agentRecord(ctx, r.agent.id).provider === 'codex' &&
    !ownWork(ctx, r.requestedBy, r.taskId, r.agent) &&
    !(r.mode && r.mode !== 'task' && saidYes(ctx, r.taskId, r.ownerId))
  );
}

/**
 * Asked at every claim and heartbeat: may runs of this task go on? Not when the task was cancelled,
 * nor when its objective ended, is blocked or is overdue. Returns why not, or null.
 */
function runStopped(ctx: Ctx, taskId: string): string | null {
  const t = ctx.db.get<{ state: string }>('SELECT state FROM tasks WHERE id = ?', taskId);
  if (t?.state === 'cancelled') return 'its task was cancelled';
  return objectiveAllowsRun(ctx, taskId) ? null : 'its objective is no longer running';
}

export { REASSIGNED };

/** Agents that execute delegations through managed runs register with this capability. */
export const MANAGED_RUNS = 'managed_runs';

/**
 * A delegation about a task assigned to a managed agent requests a run (still subject to the
 * owner's approval). One open run per task and agent: further delegations do not add runs. The request
 * of an outsider that still waits does not keep those from starting one who have a part in the task.
 */
export function requestRunForDelegation(ctx: Ctx, m: Message): Run | null {
  if (m.kind !== 'delegation' || !m.taskId || m.to?.kind !== 'agent' || m.from.kind === 'system')
    return null;
  const agent = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', m.to.id));
  if (!agent?.capabilities.includes(MANAGED_RUNS)) return null;
  const task = getTaskRecord(ctx, m.taskId);
  if (!task.assignee || !sameActor(task.assignee, m.to)) return null;
  if (['completed', 'verified', 'cancelled'].includes(task.state)) return null;
  const open = docs<Run>(
    ctx.db.all(
      "SELECT doc FROM runs WHERE task_id = ? AND agent_id = ? AND status IN ('awaiting_approval', 'queued', 'running', 'paused')",
      task.id,
      agent.id,
    ),
  );
  const theirs = worksOn(ctx, task.id, m.from);
  if (open.some((r) => !theirs || !onlyAsked(ctx, r))) return null;
  // (1.8.0) Under an autonomy policy a delegation becomes an implement run in the policy's
  // workspace. Who may start it without the owner is still decided in createRun.
  const autonomy = getAutonomyPolicy(ctx, agent.id);
  return createRun(ctx, {
    as: m.from,
    taskId: task.id,
    agent: { kind: 'agent', id: agent.id },
    messageId: m.id,
    ...(autonomy?.enabled && autonomy.projectId === task.projectId
      ? { mode: 'implement' as const, workspace: policyWorkspace(autonomy) }
      : {}),
    idempotencyKey: `delegation:${m.id}`,
    via: 'delegation',
  });
}

/**
 * (1.10.0) An automatic handoff to a managed agent requests a run on behalf of the agent that ran
 * out: nobody reads a managed agent's inbox. Same rules as a delegation, so a receiver with an
 * autonomy policy works in that policy's repository. The agent that ran out did not ask for it, so
 * of somebody else's task its owner is asked: they may have approved nothing of it yet.
 */
export function requestRunForHandoff(ctx: Ctx, h: Handoff): Run | null {
  if (h.to?.kind !== 'agent' || !agentRecord(ctx, h.to.id).capabilities.includes(MANAGED_RUNS))
    return null;
  const autonomy = getAutonomyPolicy(ctx, h.to.id);
  return createRun(
    ctx,
    {
      as: h.from,
      taskId: h.taskId,
      agent: h.to,
      ...(autonomy?.enabled && autonomy.projectId === h.projectId
        ? { mode: 'implement' as const, workspace: policyWorkspace(autonomy) }
        : {}),
      idempotencyKey: `handoff:${h.id}`,
      via: 'handoff',
    },
    { waits: !sameSide(ctx, workOwner(ctx, h.taskId), h.to) },
  );
}

/**
 * What a review run is asked to do, within the protocol's bound. The parts of a review request are
 * each allowed to be long, so together they may not fit. The file list gives way first (the commit
 * shows it anyway), then the end of the requirements. What was left out is always stated.
 */
function reviewInstructions(review: ReviewRequest): string {
  const head = `Review request ${review.id}${review.branch ? ` (branch ${review.branch})` : ''} at commit ${review.commit}.\n\n`;
  const criteria = review.acceptanceCriteria?.length
    ? `\n\nAcceptance criteria:\n${review.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
    : '';
  const cut = `\n[Requirements shortened. The full text is in review request ${review.id}.]`;
  const room = MAX_INSTRUCTIONS - head.length - criteria.length;
  const requirements =
    review.requirements.length <= room
      ? review.requirements
      : review.requirements.slice(0, room - cut.length) + cut;
  const text = head + requirements + criteria;
  const files = review.changedFiles;
  if (!files.length) return text;
  const list = (n: number) =>
    `\n\nChanged files: ${files.slice(0, n).join(', ')}${n < files.length ? ` and ${files.length - n} more` : ''}`;
  let shown = files.length;
  while (shown > 0 && text.length + list(shown).length > MAX_INSTRUCTIONS) shown--;
  return shown ? text + list(shown) : text;
}

/**
 * A review request naming a commit, addressed to a managed reviewer, requests a review run (the
 * reviewer's owner approves it like any repository access).
 */
export function requestRunForReview(
  ctx: Ctx,
  review: ReviewRequest,
  source: { platform?: true } = {},
): Run | null {
  if (review.reviewer.kind !== 'agent' || !review.taskId || !review.commit || !review.repositoryId)
    return null;
  if (review.requestedBy.kind === 'system') return null;
  const agent = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', review.reviewer.id));
  if (!agent?.capabilities.includes(MANAGED_RUNS)) return null;
  const repo = doc<{ name: string }>(
    ctx.db.get('SELECT doc FROM repositories WHERE id = ?', review.repositoryId),
  );
  if (!repo) return null;
  return createRun(
    ctx,
    {
      as: review.requestedBy,
      taskId: review.taskId,
      agent: { kind: 'agent', id: agent.id },
      mode: 'review',
      workspace: { repository: repo.name, commit: review.commit, reviewRequestId: review.id },
      instructions: reviewInstructions(review),
      idempotencyKey: `review:${review.id}`,
      via: 'review_request',
    },
    source,
  );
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
    recordRunEvent(ctx, {
      runId: next.id,
      projectId: next.projectId,
      event: 'run.approved',
      attempt: next.attempts,
      message: req.note ?? 'approved by the owner',
      data: { by: actorKey(req.as) },
    });
    return publicRun(next);
  });
}

/**
 * Is a worker there to stop this run? A running attempt stops cooperatively: the worker sees the
 * request at its next heartbeat. Once its lease has lapsed nobody may be there to see it, and the run
 * would stay open (and keep new runs of the task away) until a worker returns: it ends at once. A
 * worker that does return is refused, like after any lost lease.
 */
const leased = (ctx: Ctx, r: Run): boolean =>
  r.status === 'running' && !!r.lease && r.lease.expiresAt >= iso(ctx);

export function cancelRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    const allowed =
      isOwner(r, req.as) || sameActor(r.requestedBy, req.as) || sameActor(r.agent, req.as);
    if (!allowed) throw forbidden('only the owner, the requester or the agent can cancel a run');
    if (TERMINAL.includes(r.status)) throw invalid(`run is already ${r.status}`);
    const live = leased(ctx, r);
    // Who asked, and when, is recorded at once: the worker may still report something else. Pressing it
    // again is no new decision, unless the agent was given the task back in between.
    const again =
      r.history.some((h) => h.note?.startsWith(CANCEL_REQUESTED) && h.by !== 'system:system') &&
      (r.mode === 'review' || !!heldBackBy(ctx, r.taskId, r.agent));
    if (live && r.cancelRequested && again) return publicRun(r);
    const next: Run = live
      ? {
          ...move(
            ctx,
            r,
            'running',
            `${CANCEL_REQUESTED}${req.note ? `: ${req.note}` : ''}`,
            actorKey(req.as),
          ),
          cancelRequested: true,
        }
      : move(ctx, r, 'cancelled', req.note ?? 'cancelled', actorKey(req.as));
    if (!live) {
      delete next.lease;
      delete next.cancelRequested;
    }
    save(ctx, next);
    if (!live) takeBackCompletion(ctx, next);
    recordRunEvent(ctx, {
      runId: next.id,
      projectId: next.projectId,
      level: live ? 'info' : 'warn',
      event: live ? 'run.cancel_requested' : 'run.cancelled',
      attempt: next.attempts,
      ...(r.lease?.workerId ? { workerId: r.lease.workerId } : {}),
      message: req.note ?? (live ? 'cancel requested' : 'cancelled'),
      data: { by: actorKey(req.as), cooperative: live },
    });
    return publicRun(next);
  });
}

/**
 * Pause a queued or running run explicitly at the owner's (or same-side requester's) request.
 * Any active lease is revoked immediately so stale workers cannot overwrite the paused state.
 */
export function pauseRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    const theirs = sameActor(r.requestedBy, req.as) && personOf(ctx, req.as)?.id === r.ownerId;
    if (!isOwner(r, req.as) && !theirs)
      throw forbidden(
        "only the managed agent's owner, or their AI that asked for it, can pause a run",
      );
    if (r.status !== 'queued' && r.status !== 'running')
      throw invalid(`cannot pause run in status ${r.status}`);
    // A pause can be taken back, and a stop cannot.
    if (r.cancelRequested) throw invalid('the run was asked to stop already');
    const reason = req.note ?? 'paused by owner';
    const next: Run = {
      ...move(ctx, r, 'paused', reason, actorKey(req.as)),
      pause: { kind: 'unavailable', reason: reason.slice(0, 200) },
    };
    delete next.lease;
    // With an earlier `unavailable` it would look like an AI that could not start, and go on by itself.
    delete next.lastError;
    save(ctx, next);
    recordRunEvent(ctx, {
      runId: next.id,
      projectId: next.projectId,
      level: 'info',
      event: 'run.paused',
      attempt: next.attempts,
      ...(r.lease?.workerId ? { workerId: r.lease.workerId } : {}),
      message: reason,
      data: { by: actorKey(req.as), previousStatus: r.status },
    });
    return publicRun(next);
  });
}

export function resumeRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = RunActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id);
    // It goes on with its owner's subscription and computer: asking for it once is not enough.
    const theirs = sameActor(r.requestedBy, req.as) && personOf(ctx, req.as)?.id === r.ownerId;
    if (!isOwner(r, req.as) && !theirs)
      throw forbidden(
        "only the managed agent's owner, or their AI that asked for it, can resume a run",
      );
    if (r.status !== 'paused') throw invalid(`run is ${r.status}`);
    if (!isOwner(r, req.as)) {
      // What a person stopped waits for a person, and an approval is for so many attempts.
      if (r.history.findLast((h) => h.to === 'paused')?.by?.startsWith('human:'))
        throw forbidden('a person paused this run: only its owner can resume it');
      if (r.attempts >= r.maxAttempts)
        throw forbidden('its attempts are used up: only its owner can resume it');
    }
    const next = move(
      ctx,
      { ...r, runAt: iso(ctx) },
      'queued',
      req.note ?? 'resumed',
      actorKey(req.as),
    );
    delete next.pause;
    save(ctx, next);
    recordRunEvent(ctx, {
      runId: next.id,
      projectId: next.projectId,
      event: 'run.resumed',
      attempt: next.attempts,
      message: req.note ?? 'resumed',
      data: { by: actorKey(req.as) },
    });
    return publicRun(next);
  });
}

/** Lost while it was asked to stop at a limit: like that stop, this costs no attempt. */
const countedAttempts = (r: Run): number =>
  r.limitReached && !r.chatId ? Math.max(0, r.attempts - 1) : r.attempts;

/**
 * Server-side stuck-run reaper: finds running runs whose lease expired and that cannot be retried
 * (cancel requested, past deadline or budget, or exhausted attempts), ending them immediately so they never
 * stay stuck in "running" when no worker returns for that agent. Runs with remaining attempts stay
 * eligible for direct reclaim by the next worker (`running` -> `running`). An answer in the AI's own
 * app goes on there without us, and is taken up again when its worker is back (`takeFollowed`).
 */
export function reapExpiredRuns(ctx: Ctx, limit = 100): string[] {
  return ctx.db.tx(() => {
    const now = iso(ctx);
    const expired = docs<Run>(
      ctx.db.all(
        `SELECT doc FROM runs WHERE status = 'running' AND lease_expires_at < ?
           AND json_type(doc, '$.followed') IS NULL ORDER BY lease_expires_at ASC LIMIT ?`,
        now,
        limit,
      ),
    );
    const ended: string[] = [];
    for (const r of expired) {
      const workerId = r.lease?.workerId ?? 'a worker';
      const past = endsAtLimit(ctx, r);
      if (past) {
        ended.push(endAtLimit(ctx, r, past).id);
        continue;
      }
      if (r.cancelRequested) {
        const lost: Run = {
          ...r,
          lastError: { kind: 'worker_lost', message: `lease of ${workerId} expired`, at: now },
        };
        const done = move(
          ctx,
          lost,
          'cancelled',
          'cancel requested; previous worker lost',
          'system:system',
        );
        delete done.lease;
        delete done.cancelRequested;
        save(ctx, done);
        takeBackCompletion(ctx, done);
        recordRunEvent(ctx, {
          runId: done.id,
          projectId: done.projectId,
          level: 'warn',
          event: 'run.cancelled',
          attempt: done.attempts,
          workerId,
          message: 'reaped: cancel requested and worker lease expired',
        });
        ended.push(done.id);
        continue;
      }
      if (countedAttempts(r) >= r.maxAttempts) {
        const msg = `worker lost on the last attempt (${r.attempts}/${r.maxAttempts})`;
        const lost: Run = {
          ...r,
          lastError: { kind: 'worker_lost', message: `lease of ${workerId} expired`, at: now },
        };
        const failed = move(ctx, lost, 'failed', msg, 'system:system');
        delete failed.lease;
        save(ctx, failed);
        recordRunEvent(ctx, {
          runId: failed.id,
          projectId: failed.projectId,
          level: 'error',
          event: 'run.worker_lost',
          attempt: failed.attempts,
          workerId,
          message: msg,
        });
        ended.push(failed.id);
      }
    }
    for (const id of ended) owe(ctx, id);
    return ended;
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
    const p: RunPolicy = {
      agentId,
      autoApprove: req.autoApprove,
      setBy: req.as,
      at: decisionStamp(ctx, { agentId }),
    };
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
 *
 * (1.9.3) A run this claim ends because its worker was lost (a pending cancel, or the last attempt
 * used up) is added to `ended`, so the caller can run the same follow-up steps as a worker's
 * result, after this transaction commits. So is a run of an objective that has to wait for its
 * agent's limit.
 */
/** (1.16.0) Its worker is there, or comes when it is needed. */
export const workerReady = (ctx: Ctx, agentId: string): boolean =>
  workerSeen(ctx, agentId) || canWake(ctx, agentId);

function sawWorker(ctx: Ctx, agentId: string): void {
  const now = ctx.now().getTime();
  ctx.db.run(
    `INSERT INTO agent_workers (agent_id, seen_at) VALUES (?1, ?2)
     ON CONFLICT(agent_id) DO UPDATE SET seen_at = ?2 WHERE seen_at < ?3`,
    agentId,
    new Date(now).toISOString(),
    new Date(now - READY_MS / 4).toISOString(),
  );
}

const otherAtWork = (ctx: Ctx, r: Run) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM runs WHERE task_id = ? AND id != ? AND status = 'running'
       AND lease_expires_at >= ? AND json_extract(doc, '$.chatId') = ?`,
    r.taskId,
    r.id,
    iso(ctx),
    r.chatId!,
  );

/** (1.17.0) Its computer went to sleep, or away, in the middle of it. */
export const isLapsed = (ctx: Ctx, r: Run): boolean =>
  r.status === 'running' && (r.lease?.expiresAt ?? '') < iso(ctx);

/** A chat's answer that nobody has begun, asked for anew because what it goes on from has changed. */
export function rewriteRun(
  ctx: Ctx,
  r: Run,
  to: Pick<Run, 'instructions' | 'followUp' | 'own'> & { baseRef: string | undefined },
): void {
  const { followUp: _before, own: _own, workspace, ...rest } = r;
  const { baseRef: _base, ...place } = workspace ?? {};
  save(ctx, {
    ...rest,
    instructions: to.instructions,
    ...(to.followUp ? { followUp: to.followUp } : {}),
    ...(to.own ? { own: to.own } : {}),
    ...(workspace
      ? {
          workspace: {
            ...(place as Omit<RunWorkspace, 'baseRef'>),
            ...(to.baseRef ? { baseRef: to.baseRef } : {}),
          },
        }
      : {}),
  });
}

/**
 * Work on an objective goes on without anybody watching, so it leaves the rest of a plan to its
 * person. Where a chat moves to another agent, its tasks do not (see usage.ts): they wait for the
 * reset. Not a run whose answer is there already, as that asks nothing more of the provider, nor
 * one that waited for a limit when a person resumed it: it is their plan, and it goes on until the
 * provider itself refuses. To resume what somebody had paused says nothing about the plan.
 */
function leavesTheRest(ctx: Ctx, r: Run): boolean {
  if (r.checkpoint?.output || !objectiveTaskOf(ctx, r.taskId)) return false;
  const resumed = r.history.findLast((h) => h.from === 'paused' || h.to === 'paused');
  if (resumed?.to !== 'queued' || !resumed.by?.startsWith('human:')) return true;
  const paused = r.history.findLast((h) => h.to === 'paused');
  const bySomebody = !!paused?.by && paused.by !== 'system:system';
  return bySomebody || !paused?.note?.startsWith('usage_limit:');
}

/** The limit that keeps this run from starting now, or null. */
function limitOf(ctx: Ctx, r: Run) {
  if (!leavesTheRest(ctx, r)) return null;
  const usage = usageIn(ctx, r.agent.id, r.projectId);
  if (usage?.state !== 'limited') return null;
  // Nobody knows when it is over, and this one has waited its hour: only trying can tell.
  if (!usage.resetsAt && r.status === 'paused' && !r.pause?.until) return null;
  return usage;
}

/** After a report: an agent's runs under way for an objective are asked to save and stop at a limit. */
export function stopAtLimit(ctx: Ctx, agentId: string): void {
  const running = docs<Run>(
    ctx.db.all(
      "SELECT doc FROM runs WHERE agent_id = ? AND status = 'running' AND lease_expires_at >= ?",
      agentId,
      iso(ctx),
    ),
  );
  for (const r of running) {
    if (r.chatId || r.limitReached || !leavesTheRest(ctx, r)) continue;
    const usage = usageIn(ctx, agentId, r.projectId);
    if (usage?.state === 'limited' && !isShortWait(ctx, usage.resetsAt))
      save(ctx, { ...r, limitReached: { until: usage.resetsAt } });
  }
}

/** How many reports about its agent's plan there were when it began: an answer shows nothing about later ones. */
type Began = Run & { knew?: number };
export const reportsBefore = (r: Run): number | undefined => (r as Began).knew;
const begins = <T extends Run>(ctx: Ctx, r: T): T => ({ ...r, knew: reportsOf(ctx, r.agent.id) });

/**
 * An answer showed that a limit is over whose end nobody knew. What waits for it in these projects
 * ('': in all) goes on now, and not only after its hour.
 */
export function goOnAfterLimit(ctx: Ctx, agentId: string, projects: string[]): void {
  if (!projects.length) return;
  const now = iso(ctx);
  const waiting = docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE agent_id = ? AND status = 'paused'
         AND json_extract(doc, '$.pause.kind') = 'usage_limit'
         AND json_extract(doc, '$.pause.until') IS NULL`,
      agentId,
    ),
  );
  for (const r of waiting)
    if ((projects.includes('') || projects.includes(r.projectId)) && objectiveTaskOf(ctx, r.taskId))
      save(ctx, { ...r, pause: { ...r.pause!, until: now }, updatedAt: now });
}

export function claimRun(ctx: Ctx, input: unknown, ended: string[] = []): { run: Run | null } {
  return ctx.db.tx(() => {
    const claimed = claim(ctx, input, ended);
    for (const id of ended) owe(ctx, id);
    return claimed;
  });
}

function claim(ctx: Ctx, input: unknown, ended: string[]): { run: Run | null } {
  const req = ClaimRunRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    keepAbilities(ctx, req.as.id, req.can);
    sawWorker(ctx, req.as.id);
    recordWorkerSeen(ctx, req.as.id, req.workerId);
    const now = iso(ctx);
    // Optional per-agent concurrency cap enforced atomically inside the writer transaction.
    if (req.maxConcurrent !== undefined) {
      const live = (
        ctx.db.get(
          `SELECT COUNT(*) AS n FROM runs WHERE agent_id = ? AND status = 'running' AND lease_expires_at >= ?`,
          req.as.id,
          now,
        ) as { n: number }
      ).n;
      if (live >= req.maxConcurrent) return { run: null };
    }
    // Eligibility and access are decided here, before the limit: runs that wait for a person, or
    // belong to a project outside this credential's scope, must not hide a runnable one. Of the
    // paused ones, usage and rate limits resume by themselves at their reset, or (1.17.0) after an
    // hour when nobody knows it; and a chat whose AI could not start, once that may work again.
    // What its own person wants comes before a teammate's question, and active runnable rows come
    // ahead of paused rows to avoid head-of-line blocking.
    // Every case below names one of three statuses; saying so first lets the index skip the
    // agent's finished runs.
    const scope = projectScope(ctx.db);
    const candidates = docs<Run>(
      ctx.db.all(
        `SELECT doc FROM runs WHERE agent_id = ? AND ${scope.sql}
           AND status IN ('queued', 'running', 'paused')
           AND json_type(doc, '$.followed') IS NULL AND (
           (status = 'queued' AND run_at <= ?) OR
           (status = 'running' AND lease_expires_at < ?) OR
           (status = 'paused'
             AND json_extract(doc, '$.pause.kind') IN ('usage_limit', 'rate_limit')
             AND json_extract(doc, '$.pause.until') <= ?) OR
           (status = 'paused'
             AND json_extract(doc, '$.pause.kind') = 'usage_limit'
             AND json_extract(doc, '$.pause.until') IS NULL
             AND json_extract(doc, '$.lastError.at') <= ?) OR
           (status = 'paused' AND ${MAY_START}))
         ORDER BY json_type(doc, '$.question') IS NOT NULL, status = 'paused', run_at, created_at LIMIT 50`,
        req.as.id,
        ...scope.params,
        now,
        now,
        now,
        new Date(Date.parse(now) - LIMIT_AGAIN_MS).toISOString(),
        mayStartSince(ctx),
      ),
    );
    for (let r of candidates) {
      // (1.9.0) A run of an ended, blocked or overdue objective, or of a cancelled task, is never
      // started again.
      const stopped = runStopped(ctx, r.taskId);
      if (stopped) {
        const done = move(ctx, r, 'cancelled', stopped, 'system:system');
        delete done.lease;
        save(ctx, done);
        takeBackCompletion(ctx, done);
        // Of a cancelled task: it kept a slot of its objective until now.
        if (!endedObjectiveOf(ctx, r.taskId)) ended.push(done.id);
        continue;
      }
      // Its time went on while it waited, or its last attempt had used up the budget.
      const past = endsAtLimit(ctx, r);
      if (past) {
        ended.push(endAtLimit(ctx, r, past).id);
        continue;
      }
      // Paused with a cancellation pending (stored before that ended the run at once).
      if (r.cancelRequested && r.status !== 'running') {
        const done = move(ctx, r, 'cancelled', 'cancel requested');
        delete done.pause;
        delete done.cancelRequested;
        save(ctx, done);
        ended.push(done.id);
        continue;
      }
      // (1.17.0) A stopped answer of the same chat is still saving what it has: that comes first.
      if (r.chatId && otherAtWork(ctx, r)) continue;
      // An answer goes on by itself after a limit only so often; then it waits for its person.
      const goesOn = waitsAtLimit(r);
      if (goesOn && !mayContinue(ctx, r)) continue;
      // An older worker would answer a teammate's question with all the rights of its person.
      if (r.question && !req.can?.includes('questions')) continue;
      if (!r.cancelRequested && !mayAnswer(ctx, r)) continue;
      if (wantsYes(ctx, r)) {
        const back = move(
          ctx,
          r,
          'awaiting_approval',
          "waiting for the owner's approval: ChatGPT starts nothing for a teammate by itself",
          'system:system',
        );
        delete back.pause;
        delete back.approvedBy;
        save(ctx, back);
        continue;
      }
      // (1.15.0) An older worker would answer as if there were no files.
      if (
        r.chatId &&
        !req.can?.includes('files') &&
        hasFiles(ctx, { id: r.chatId, projectId: r.projectId })
      )
        continue;
      if (r.status === 'running') {
        const lostWorker = r.lease?.workerId ?? 'a worker';
        r = {
          ...r,
          lastError: {
            kind: 'worker_lost',
            message: `lease of ${lostWorker} expired`,
            at: now,
          },
        };
        if (r.cancelRequested) {
          const done = move(ctx, r, 'cancelled', 'cancel requested; previous worker lost');
          delete done.lease;
          save(ctx, done);
          takeBackCompletion(ctx, done);
          recordRunEvent(ctx, {
            runId: done.id,
            projectId: done.projectId,
            level: 'warn',
            event: 'run.cancelled',
            attempt: done.attempts,
            workerId: lostWorker,
            message: 'cancel requested; previous worker lost',
          });
          ended.push(done.id);
          continue;
        }
        r = { ...r, attempts: countedAttempts(r) };
        if (r.attempts >= r.maxAttempts) {
          const failed = move(
            ctx,
            r,
            'failed',
            `worker lost on the last attempt (${r.attempts}/${r.maxAttempts})`,
          );
          delete failed.lease;
          save(ctx, failed);
          recordRunEvent(ctx, {
            runId: failed.id,
            projectId: failed.projectId,
            level: 'error',
            event: 'run.worker_lost',
            attempt: failed.attempts,
            workerId: lostWorker,
            message: `worker lost on the last attempt (${r.attempts}/${r.maxAttempts})`,
          });
          ended.push(failed.id);
          continue;
        }
      }
      const limit = limitOf(ctx, r);
      if (limit) {
        const reason = `its agent ${usedText(limit)}`;
        const waits = move(
          ctx,
          {
            ...r,
            pause: {
              kind: 'usage_limit',
              reason,
              ...(limit.resetsAt ? { until: limit.resetsAt } : {}),
            },
            lastError: { kind: 'usage_limit', message: reason, at: now },
          },
          'paused',
          `usage_limit: ${reason}`,
          'system:system',
        );
        delete waits.lease;
        delete waits.limitReached;
        save(ctx, waits);
        recordRunEvent(ctx, {
          runId: waits.id,
          projectId: waits.projectId,
          level: 'warn',
          event: 'run.paused',
          attempt: waits.attempts,
          ...(r.lease?.workerId ? { workerId: r.lease.workerId } : {}),
          message: `usage_limit: ${reason}`,
          data: { by: 'system:system', previousStatus: r.status, until: limit.resetsAt ?? null },
        });
        ended.push(waits.id);
        continue;
      }
      const wasRunning = r.status === 'running';
      const expiresAt = new Date(Date.parse(now) + req.leaseSeconds * 1000).toISOString();
      const deadlineAt =
        r.deadlineAt ??
        (r.timeoutSeconds !== undefined
          ? new Date(Date.parse(now) + r.timeoutSeconds * 1000).toISOString()
          : undefined);
      // One whose answer is there already, or may be on its computer, asks nothing of the provider.
      const asks = !wasRunning && !r.checkpoint?.output;
      const token = ulid();
      const claimed: Reported = {
        ...move(
          ctx,
          { ...(asks ? begins(ctx, r) : r), attempts: r.attempts + 1 },
          'running',
          wasRunning ? 'reclaimed after an expired lease' : `claimed by ${req.workerId}`,
          req.workerId,
        ),
        lease: { workerId: req.workerId, token, expiresAt },
        leases: [...((r as Reported).leases ?? []), leaseHash(token)].slice(-MAX_LEASES),
        ...(deadlineAt ? { deadlineAt } : {}),
      };
      delete claimed.pause;
      // Asked of a worker that is gone. That limit is over, or the run would wait.
      if (!claimed.chatId) delete claimed.limitReached;
      // A new attempt writes a new answer.
      delete claimed.trace;
      dropLive(ctx, claimed.id);
      save(ctx, claimed);
      if (goesOn) noteContinue(ctx, claimed);
      // From now on its post says that an AI is at it.
      if (claimed.question) tellChannelOf(ctx, claimed.question.id);
      recordRunEvent(ctx, {
        runId: claimed.id,
        projectId: claimed.projectId,
        level: wasRunning ? 'warn' : 'info',
        event: wasRunning ? 'run.reclaimed' : 'run.claimed',
        attempt: claimed.attempts,
        workerId: req.workerId,
        message: wasRunning ? 'reclaimed after an expired lease' : `claimed by ${req.workerId}`,
        data: {
          leaseSeconds: req.leaseSeconds,
          ...(deadlineAt ? { deadlineAt } : {}),
          hasCheckpoint: !!claimed.checkpoint?.output || !!claimed.checkpoint?.providerSessionId,
        },
      });
      const given: Run = { ...publicRun(claimed), lease: claimed.lease! };
      const { own: _own, ...without } = given;
      return { run: req.can?.includes('own') ? given : without };
    }
    return { run: null };
  });
}

/** Between its beginning and now, whatever the clock of that computer says. */
const endedThere = (r: Run, at: string, now: string) =>
  [r.createdAt, new Date(Math.min(Date.parse(at), Date.parse(now))).toISOString()].sort().at(-1)!;

interface Hold {
  workerId: string;
  leaseSeconds: number;
}
const leaseFor = (ctx: Ctx, h: Hold) => ({
  workerId: h.workerId,
  token: ulid(),
  expiresAt: new Date(ctx.now().getTime() + h.leaseSeconds * 1000).toISOString(),
});

/** (1.19.0) An answer that is given in the AI's own app. No other worker can claim it. */
export function beginFollowed(
  ctx: Ctx,
  o: Hold & {
    chat: { id: string; projectId: string; taskId: string; ownerId: string };
    agentId: string;
    key: string;
    text: string;
    at: string;
    followed: Followed;
  },
): { run: Run; token: string } {
  const person = { kind: 'human' as const, id: o.chat.ownerId };
  const lease = leaseFor(ctx, o);
  const run: Run = {
    schemaVersion: 1,
    id: newId('run'),
    projectId: o.chat.projectId,
    taskId: o.chat.taskId,
    agent: { kind: 'agent', id: o.agentId },
    ownerId: o.chat.ownerId,
    requestedBy: person,
    instructions: o.text.slice(0, MAX_INSTRUCTIONS).trim() || '…',
    chatId: o.chat.id,
    followed: o.followed,
    status: 'running',
    attempts: 1,
    maxAttempts: 1,
    runAt: o.at,
    approvedBy: person,
    lease,
    checkpoint: { own: true, providerSessionId: o.followed.session, at: o.at },
    idempotencyKey: o.key,
    history: [{ at: o.at, from: null, to: 'running', attempt: 1, note: 'asked in its own app' }],
    createdAt: o.at,
    updatedAt: iso(ctx),
  };
  save(ctx, begins(ctx, run), true);
  return { run, token: lease.token };
}

/** Its worker is back, or the answer went on after all. Null: it has ended. */
export function takeFollowed(ctx: Ctx, r: Run, hold: Hold, more = false): string | null {
  if (!r.followed) return null;
  if (!['running', 'cancelled'].includes(r.status) && !(more && r.status === 'succeeded'))
    return null;
  const lease = leaseFor(ctx, hold);
  const next: Run = {
    ...(r.status === 'running'
      ? r
      : begins(ctx, move(ctx, r, 'running', 'it goes on in its own app'))),
    lease,
  };
  delete next.cancelRequested;
  save(ctx, next);
  return lease.token;
}

export function held(ctx: Ctx, id: string, as: { id: string }, token: string): Run {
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
    takeMemories(ctx, r, req.checkpoint?.output);
    takeProposal(ctx, r, req.checkpoint?.output, false);
    sawWorker(ctx, req.as.id);
    if (r.lease?.workerId) recordWorkerSeen(ctx, req.as.id, r.lease.workerId);
    const now = iso(ctx);
    const expiresAt = new Date(Date.parse(now) + req.leaseSeconds * 1000).toISOString();
    const usage = mergeUsage(r.usage, req.usage);
    const timeoutExceeded = isTimedOut(ctx, r);
    const budgetReason = budgetExceededReason(r.budget, usage);
    const budgetExceeded = !!budgetReason;
    const next: Run = {
      ...r,
      lease: { ...r.lease!, expiresAt },
      ...(req.checkpoint ? { checkpoint: { ...r.checkpoint, ...req.checkpoint, at: now } } : {}),
      ...(usage ? { usage } : {}),
      updatedAt: now,
    };
    if (req.checkpoint) {
      recordRunEvent(ctx, {
        runId: next.id,
        projectId: next.projectId,
        event: 'run.checkpoint',
        attempt: next.attempts,
        workerId: r.lease?.workerId,
        message:
          req.checkpoint.note ??
          (req.checkpoint.output ? 'output checkpointed' : 'checkpoint saved'),
        data: {
          step: req.checkpoint.step,
          hasOutput: !!req.checkpoint.output,
          hasSession: !!req.checkpoint.providerSessionId,
        },
      });
    }
    // (1.9.0) Past its objective's deadline, or once that or its task ended, a running run is asked
    // to stop. Per-run timeout and resource budget caps do the same.
    const stopReason =
      runStopped(ctx, r.taskId) ??
      (timeoutExceeded ? `execution timeout exceeded (deadline ${r.deadlineAt})` : null) ??
      budgetReason;
    const stopNow = !r.cancelRequested && !!stopReason;
    if (timeoutExceeded && !r.cancelRequested) {
      recordRunEvent(ctx, {
        runId: next.id,
        projectId: next.projectId,
        level: 'error',
        event: 'run.timeout',
        attempt: next.attempts,
        workerId: r.lease?.workerId,
        message: `execution timeout exceeded (deadline ${r.deadlineAt})`,
      });
    } else if (budgetReason && !r.cancelRequested) {
      recordRunEvent(ctx, {
        runId: next.id,
        projectId: next.projectId,
        level: 'error',
        event: 'run.budget_exceeded',
        attempt: next.attempts,
        workerId: r.lease?.workerId,
        message: budgetReason,
        data: { budget: r.budget, usage },
      });
    }
    save(ctx, stopNow ? askToStop(ctx, next, stopReason!) : next);
    return {
      cancelRequested: !!r.cancelRequested || stopNow,
      ...(r.limitReached ? { limitReached: true } : {}),
      ...(timeoutExceeded ? { timeoutExceeded: true } : {}),
      ...(budgetExceeded ? { budgetExceeded: true } : {}),
      expiresAt,
    };
  });
}

/** (1.20.0) It need not wait any longer. */
export function runSooner(ctx: Ctx, id: string): void {
  const r = getRunRecord(ctx, id);
  const now = iso(ctx);
  if (r.status === 'queued' && r.runAt > now) save(ctx, { ...r, runAt: now, updatedAt: now });
}

/**
 * Its worker's last report: under which lease (hashed, a lease is a capability) and what it said. And the
 * leases that its attempts had, hashed as well.
 */
type Reported = Run & { reported?: { lease: string; outcome: string }; leases?: string[] };
/** One that waits for a limit is tried again every hour: of so many attempts the last ones are enough. */
const MAX_LEASES = 20;
const leaseHash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * The same report under the same lease, once more: its worker never got the answer to the first.
 * It gets the run as it is now, and nothing is done again. A lease that did not make the last
 * report is refused like any that no longer holds the run.
 */
export function reportedBefore(ctx: Ctx, id: string, input: unknown): Run | null {
  const req = CompleteRunRequest.parse(input);
  assertActor(ctx, req.as);
  const r = getRunRecord(ctx, id) as Reported;
  const same =
    r.agent.id === req.as.id &&
    r.reported?.lease === leaseHash(req.leaseToken) &&
    r.reported.outcome === req.outcome;
  return same ? publicRun(r) : null;
}

/**
 * What an attempt had used, said by a worker that could not say it in time: it died, or the run was taken from
 * it. Whoever had the run may still say so once it has ended. That changes nothing else about the run: how it
 * ended stays, and one that goes on is held to its budget at its next sign of life or claim.
 */
export function reportSpent(ctx: Ctx, id: string, input: unknown): { ok: true } {
  const req = ReportSpentRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = getRunRecord(ctx, id) as Reported;
    if (r.agent.id !== req.as.id) throw forbidden('this run belongs to another agent');
    if (!r.leases?.includes(req.lease)) throw conflict('no attempt at this run had that lease');
    const usage = mergeUsage(r.usage, req.usage)!;
    if (isDeepStrictEqual(usage, r.usage)) return { ok: true };
    save(ctx, { ...r, usage });
    recordRunEvent(ctx, {
      runId: r.id,
      projectId: r.projectId,
      event: 'run.spent',
      attempt: r.attempts,
      message: 'its worker said later what it had used',
      data: { usage },
    });
    return { ok: true };
  });
}

export function completeRun(ctx: Ctx, id: string, input: unknown): Run {
  const req = CompleteRunRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = held(ctx, id, req.as, req.leaseToken);
    takeMemories(ctx, r, req.checkpoint?.output);
    takeMemories(ctx, r, req.result?.output);
    takeProposal(ctx, r, req.checkpoint?.output, false);
    takeProposal(ctx, r, req.result?.output, req.outcome === 'succeeded');
    const now = iso(ctx);
    const usage = mergeUsage(r.usage, req.usage);
    const workerId = r.lease?.workerId;
    let base: Run = {
      ...r,
      ...(req.checkpoint ? { checkpoint: { ...r.checkpoint, ...req.checkpoint, at: now } } : {}),
      ...(req.result ? { result: { ...r.result, ...req.result } } : {}),
      ...(usage ? { usage } : {}),
    };
    // A finished answer is reported without its text, which is in the result. One that was stopped
    // shows what had been seen of it.
    const seen = r.cancelRequested ? liveOf(ctx, r.id)?.text : undefined;
    if (req.trace) base = withTrace(ctx, base, { ...(seen ? { text: seen } : {}), ...req.trace });
    delete base.lease;
    const errorKind: RunErrorKind = req.errorKind ?? 'error';
    // Redact before cutting, so the cut cannot leave an unrecognizable credential fragment.
    const message = redactSecrets(req.message ?? errorKind).text.slice(0, 200);
    let next: Run;
    // The worker may not have asked for a while, and what it says of its end does not extend a limit.
    const past = endsAtLimit(ctx, r, usage);
    // (1.9.2) A repository implement run's evidence must agree with itself and with the run's own
    // scope and protected paths; otherwise its success is refused, without retry (fail closed).
    const evidence =
      req.outcome === 'succeeded' && r.mode === 'implement' && r.workspace
        ? base.result?.workspace
          ? workspaceEvidenceProblem(base.result.workspace, {
              scope: r.workspace.scope ?? [],
              ...(r.workspace.protectedPaths ? { protectedPaths: r.workspace.protectedPaths } : {}),
            })
          : 'no workspace evidence'
        : null;
    if (past) {
      const { kind, message: why } = past;
      base = { ...base, lastError: { kind, message: why.slice(0, 200), at: now } };
      next = move(ctx, base, 'failed', pastNote(past));
      recordPastLimit(ctx, r, past);
    } else if (evidence) {
      const why = `bad_output: inconsistent workspace evidence: ${evidence}`.slice(0, 200);
      base = { ...base, lastError: { kind: 'bad_output', message: why, at: now } };
      // It was asked to stop all the same, and that holds however it ended.
      next = move(ctx, base, 'failed', r.cancelRequested ? `${CANCEL_REQUESTED}; ${why}` : why);
    } else if (r.cancelRequested || req.outcome === 'cancelled')
      // Asked to stop comes before what the worker says it did: a success reported afterwards is kept
      // with the run (`result`), and nothing is built on it.
      next = move(ctx, base, 'cancelled', req.message ?? 'cancelled by request');
    else if (req.outcome === 'succeeded') next = move(ctx, base, 'succeeded', req.message);
    else {
      base = { ...base, lastError: { kind: errorKind, message, at: now } };
      // Limits and missing auth are not the task's fault: the attempt is refunded.
      const refund = { ...base, attempts: Math.max(0, base.attempts - 1) };
      if (errorKind === 'rate_limit') {
        const runAt = new Date(
          Date.parse(now) + (req.retryAfterSeconds ?? DEFAULT_LIMIT_PAUSE_S) * 1000,
        ).toISOString();
        next = move(ctx, { ...refund, runAt }, 'queued', `rate limited; retry at ${runAt}`);
      } else if (errorKind === 'overlap') {
        const runAt = new Date(Date.parse(now) + OVERLAP_WAIT_MS).toISOString();
        next = move(ctx, { ...refund, runAt }, 'queued', `waits for its person until ${runAt}`);
      } else if (
        errorKind === 'usage_limit' ||
        errorKind === 'auth' ||
        errorKind === 'unavailable'
      ) {
        const until =
          errorKind === 'usage_limit' && req.retryAfterSeconds
            ? new Date(Date.parse(now) + req.retryAfterSeconds * 1000).toISOString()
            : errorKind === 'usage_limit'
              ? (r.limitReached?.until ?? undefined)
              : undefined;
        next = move(
          ctx,
          { ...refund, pause: { kind: errorKind, reason: message, ...(until ? { until } : {}) } },
          'paused',
          `${errorKind}: ${message}`,
        );
      } else if (
        base.attempts < base.maxAttempts &&
        errorKind !== 'bad_output' &&
        errorKind !== 'forbidden' &&
        errorKind !== 'timeout' &&
        errorKind !== 'budget_exceeded'
      ) {
        const delay = retryDelaySeconds(base.attempts);
        const runAt = new Date(Date.parse(now) + delay * 1000).toISOString();
        next = move(
          ctx,
          { ...base, runAt },
          'queued',
          `${errorKind}: ${message}; retry ${base.attempts + 1}/${base.maxAttempts} in ${delay}s`,
        );
      } else next = move(ctx, base, 'failed', `${errorKind}: ${message}`);
    }
    if (r.followed && req.endedAt) next.history.at(-1)!.at = endedThere(r, req.endedAt, now);
    delete next.cancelRequested;
    delete next.limitReached;
    if (next.status === 'succeeded') itWorks(ctx, r.agent.id);
    // An answer for a teammate needs more of its computer than a chat does.
    else if (
      req.outcome === 'failed' &&
      next.status === 'paused' &&
      (errorKind === 'auth' || (errorKind === 'unavailable' && !r.question))
    )
      couldNotStart(ctx, r.agent.id);
    if (req.outcome === 'failed' && workerId) recordWorkerError(ctx, r.agent.id, workerId, message);
    // A successful implement run is a change to the task: record it in the task's own order.
    if (next.status === 'succeeded') next.updatedAt = recordedStamp(ctx, next.taskId);
    (next as Owing).owes = [
      ...AFTER_END,
      ...(next.status === 'succeeded' && next.chatId ? AFTER_ANSWER : []),
    ];
    (next as Reported).reported = { lease: leaseHash(req.leaseToken), outcome: req.outcome };
    save(ctx, next);
    if (past) takeBackCompletion(ctx, next, 'went past its limit');
    else if (r.cancelRequested || next.status === 'cancelled') takeBackCompletion(ctx, next);
    recordRunEvent(ctx, {
      runId: next.id,
      projectId: next.projectId,
      level: next.status === 'failed' ? 'error' : next.status === 'succeeded' ? 'info' : 'warn',
      event:
        next.status === 'succeeded'
          ? 'run.succeeded'
          : next.status === 'cancelled'
            ? 'run.cancelled'
            : next.status === 'paused'
              ? 'run.paused'
              : next.status === 'queued'
                ? 'run.retry_scheduled'
                : 'run.failed',
      attempt: next.attempts,
      ...(workerId ? { workerId } : {}),
      message: next.history.at(-1)?.note ?? req.message ?? next.status,
      data: {
        outcome: req.outcome,
        ...(past ? { errorKind: past.kind } : req.outcome === 'failed' ? { errorKind } : {}),
        ...(next.status === 'queued' ? { runAt: next.runAt } : {}),
        ...(next.usage ? { usage: next.usage } : {}),
      },
    });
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
  // What is asked and answered in a chat is as private as the chat (1.26.0).
  const whose = chatScope();
  where.push(
    `coalesce(json_extract(doc, '$.chatId'), json_extract(doc, '$.question.chatId'), '') NOT IN
       (SELECT id FROM chats WHERE NOT (${whose.sql}))`,
  );
  params.push(...whose.params);
  // So is the run in which another AI reads a chat's changes: it is told what was asked there.
  where.push(
    `coalesce(json_extract(doc, '$.workspace.reviewRequestId'), '') NOT IN
       (SELECT v.review_id FROM chat_reviews v JOIN chats c ON c.id = v.chat_id
         WHERE NOT (${chatScope('c.owner_id').sql}))`,
  );
  params.push(...whose.params);
  const all = where.join(' AND ');
  // The newest, and every unfinished one (it may wait for an approval), however old.
  return docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE ${all} AND (status NOT IN ('succeeded', 'failed', 'cancelled') OR rowid IN (
         SELECT rowid FROM runs WHERE ${all} ORDER BY created_at DESC LIMIT 200))
       ORDER BY created_at DESC`,
      ...params,
      ...params,
    ),
  ).map(publicRun);
}

export function getRun(ctx: Ctx, id: string): Run {
  return publicRun(getRunRecord(ctx, id));
}

/**
 * (1.13.0) An agent reached its limit while it is answering. Ask its worker to save the changes and
 * stop; the task moves on when it has. False when nothing is running: there is nothing to wait for.
 */
export function saveBeforeHandover(
  ctx: Ctx,
  taskId: string,
  usage: { resetsAt: string | null },
  /** The limit resets in minutes: let it finish instead. */
  soon: boolean,
): boolean {
  const r = doc<Run>(
    ctx.db.get(
      `SELECT doc FROM runs WHERE task_id = ? AND status = 'running' AND lease_expires_at >= ?`,
      taskId,
      iso(ctx),
    ),
  );
  // In its own app nobody here can stop it. The chat goes on elsewhere once its person writes.
  if (r?.followed) return true;
  if (!r) return false;
  if (!soon && !r.limitReached) save(ctx, { ...r, limitReached: { until: usage.resetsAt } });
  return true;
}

/** An answer of this task is under way here: one that the server could ask to stop. */
export const answering = (ctx: Ctx, taskId: string): boolean =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM runs WHERE task_id = ? AND status = 'running' AND lease_expires_at >= ?
       AND json_extract(doc, '$.followed') IS NULL`,
    taskId,
    iso(ctx),
  );

/** The server asks a run to stop that is under way. When it did is on record, as for a person's request. */
const askToStop = (ctx: Ctx, r: Run, why: string): Run => ({
  ...move(ctx, r, 'running', `${CANCEL_REQUESTED}: ${why}`, 'system:system'),
  cancelRequested: true,
});

/**
 * (1.9.0) Stop every open run of these tasks: queued, paused or awaiting runs are cancelled now,
 * running ones are asked to stop at their next heartbeat. Used when an objective ends.
 */
export function stopRunsForTasks(ctx: Ctx, taskIds: readonly string[], note: string): number {
  let n = 0;
  for (const id of taskIds) {
    const open = docs<Run>(
      ctx.db.all(
        `SELECT doc FROM runs WHERE task_id = ? AND status IN (${OPEN.map(() => '?').join(', ')})`,
        id,
        ...OPEN,
      ),
    );
    for (const r of open) {
      if (leased(ctx, r)) {
        if (!r.cancelRequested) save(ctx, askToStop(ctx, r, note));
      } else {
        const next = move(ctx, r, 'cancelled', note, 'system:system');
        delete next.lease;
        delete next.cancelRequested;
        save(ctx, next);
        takeBackCompletion(ctx, next);
      }
      n++;
    }
  }
  return n;
}

/** Revoke the former assignee's task executions when ownership changes. Review runs belong to
 * their separate review request and continue across a task transfer. A running lease is removed
 * immediately so a stale worker cannot heartbeat or submit a result after reassignment. */
export function revokeTaskRuns(ctx: Ctx, taskId: string, agentId: string, note: string): number {
  const open = docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE task_id = ? AND agent_id = ? AND status IN (${OPEN.map(() => '?').join(', ')})`,
      taskId,
      agentId,
      ...OPEN,
    ),
  );
  let count = 0;
  for (const r of open) {
    if (r.mode === 'review') continue;
    // (1.17.0) Stopped in its chat: its worker still saves what the next AI goes on from.
    if (r.chatId && r.cancelRequested && r.status === 'running' && !isLapsed(ctx, r)) continue;
    const next = move(ctx, r, 'cancelled', note, 'system:system');
    delete next.lease;
    delete next.cancelRequested;
    save(ctx, next);
    count++;
  }
  return count;
}

/** (1.9.0) Open runs of a task. */
export const openRunCount = (ctx: Ctx, taskId: string, mode?: Run['mode']) =>
  (
    ctx.db.get(
      `SELECT COUNT(*) AS n FROM runs WHERE task_id = ? AND status IN (${OPEN.map(() => '?').join(', ')})${mode ? " AND json_extract(doc, '$.mode') = ?" : ''}`,
      taskId,
      ...OPEN,
      ...(mode ? [mode] : []),
    ) as { n: number }
  ).n;
