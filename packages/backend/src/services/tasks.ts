import {
  type ActivityEvent,
  type ActorRef,
  type EvidenceRef,
  type HumanApproval,
  type ReviewRequest,
  type ReviewResult,
  type Run,
  type Task,
  type TaskDetail,
  type TaskHistoryEntry,
  type TaskState,
  type TestOutcome,
  type VerificationSummary,
  AssignTaskRequest,
  CreateTaskRequest,
  TaskQuery,
  UpdateTaskRequest,
  actorKey,
  canTransition,
  isVerifiable,
  newId,
  sameActor,
} from '@ycs/protocol';
import { wouldCycle } from '@ycs/coordination';
import { assertNoSecrets, listMessages, notifyActor } from '@ycs/messaging';
import { listHandoffs } from '@ycs/memory';
import { activeClaimForTask, releaseClaimsForTask } from './claims';
import {
  approvalCurrent,
  countedRecords,
  implementationHead,
  judgedOwnTask,
  recordedStamp,
  reviewFreshness,
  reviewSuperseded,
  reviewsOwnWork,
  taskChanges,
  testPinning,
} from './freshness';
import {
  type Ctx,
  AppError,
  assertActor,
  doc,
  docs,
  invalid,
  iso,
  notFound,
  resolveProject,
  forbidden,
  chatScope,
  projectScope,
} from '@ycs/storage';
import { approvalCounts, assertMayAssign, assertMayUpdate } from './ownership';
import { assertNotStopped, assertWorkerAtWork, goesOn, heldBackBy } from './after-stop';
import {
  REASSIGNED,
  getRunRecord,
  isToStop,
  leaseLost,
  revokeTaskRuns,
  stopRunsForTasks,
} from './runs';

const passed = (t: TestOutcome) => t.failed === 0 && t.exitCode === 0;
/** A command that ended well without running any test says nothing about the work. */
const saysNothing = (t: TestOutcome) => passed(t) && t.passed === 0 && !t.uncounted;

/** What a review's results (oldest first) decide: a comment does not take back a decision. */
export function decidingResult(results: ReviewResult[]): ReviewResult | undefined {
  return results.findLast((x) => x.verdict !== 'comment') ?? results.at(-1);
}

/** Compute every verification signal separately from stored records. */
export function verificationFor(
  ctx: Ctx,
  task: Pick<Task, 'id' | 'assignee'>,
  /** Whose approval counts, when not every independent reviewer's does. Objections always do. */
  mayApprove: (reviewer: ActorRef) => boolean = () => true,
): VerificationSummary {
  const history = docs<TaskHistoryEntry>(
    ctx.db.all('SELECT doc FROM task_history WHERE task_id = ? ORDER BY seq', task.id),
  );
  // Recorded order, not the client's `occurredAt`: a backdated failure must not hide behind an
  // older pass (see freshness.ts).
  const events = docs<ActivityEvent>(
    ctx.db.all('SELECT doc FROM events WHERE task_id = ? ORDER BY rowid', task.id),
  );
  const evidence = docs<EvidenceRef>(
    ctx.db.all('SELECT doc FROM evidence WHERE task_id = ? ORDER BY recorded_at', task.id),
  );
  const reviews = docs<ReviewRequest>(
    ctx.db.all('SELECT doc FROM reviews WHERE task_id = ? ORDER BY created_at', task.id),
  );

  const observedTests: Array<{ at: string; ok: boolean; outcome: TestOutcome }> = [];
  const counted = countedRecords(ctx, task.id);
  for (const { event: e } of counted.events) {
    if (e.data.type === 'test_run' && e.provenance.source === 'observed') {
      observedTests.push({ at: e.receivedAt, ok: passed(e.data.test), outcome: e.data.test });
    }
  }
  for (const ev of counted.evidence) {
    if (ev.kind === 'test_run' && ev.test && ev.provenance.source === 'observed') {
      observedTests.push({ at: ev.recordedAt, ok: passed(ev.test), outcome: ev.test });
    }
  }
  observedTests.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const latest = observedTests.findLast((t) => !saysNothing(t.outcome));

  type Verdict = {
    rank: number;
    at: string;
    verdict: ReviewResult['verdict'];
    review: ReviewRequest;
  };
  /** `b` decides rather than `a`. */
  const outranks = (b: Verdict, a: Verdict | undefined) =>
    !a || b.rank > a.rank || (b.rank === a.rank && b.at >= a.at);
  const changes = taskChanges(ctx, task.id);
  // The latest verdict, but one that names a replaced commit counts only when there is no other,
  // however late it arrived, and a comment does not take back a decision. A review that names no
  // commit is not about a replaced one: its objection must stay visible (as unpinned).
  // First each reviewer's own: an approval that does not count still withdraws their objection.
  const byReviewer = new Map<string, Verdict>();
  for (const r of reviews) {
    if (sameActor(r.reviewer, r.implementer) || reviewsOwnWork(r, changes)) continue;
    const results = docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', r.id),
    ).filter((x) => sameActor(x.reviewer, r.reviewer));
    const res = decidingResult(results);
    if (!res) continue;
    const replaced = !!r.commit && reviewSuperseded(r, changes);
    const rank = replaced ? 0 : res.verdict === 'comment' ? 1 : 2;
    const v = { rank, at: res.createdAt, verdict: res.verdict, review: r };
    if (outranks(v, byReviewer.get(actorKey(r.reviewer)))) byReviewer.set(actorKey(r.reviewer), v);
  }
  // Whoever worked on the task can object to it, and approve it no more than its implementer can.
  const counts = (v: Verdict) =>
    v.verdict !== 'approve' ||
    (mayApprove(v.review.reviewer) && !judgedOwnTask(ctx, v.review, v.at, changes));
  let deciding: Verdict | undefined;
  for (const v of byReviewer.values()) if (counts(v) && outranks(v, deciding)) deciding = v;
  const independentReview = deciding?.verdict ?? null;
  const reviewedFrom = deciding?.review ?? null;
  const head = implementationHead(changes);
  // Only its person's approval counts, also when an earlier version recorded somebody else's.
  const latestApproval = docs<HumanApproval>(
    ctx.db.all(
      'SELECT doc FROM approvals WHERE task_id = ? ORDER BY created_at DESC, rowid DESC',
      task.id,
    ),
  ).find((a) => approvalCounts(ctx, task.id, a.approvedBy));
  const review = reviewedFrom ? reviewFreshness(reviewedFrom, changes) : null;
  const test = latest ? testPinning(latest, changes) : null;

  return {
    agentClaimedComplete: history.some((h) => h.to === 'completed' && h.by.kind === 'agent'),
    activityObserved:
      events.some(
        (e) =>
          e.provenance.source === 'observed' &&
          (e.data.type === 'files_changed' || e.data.type === 'commit_created'),
      ) ||
      evidence.some(
        (e) => e.provenance.source === 'observed' && (e.kind === 'commit' || e.kind === 'file'),
      ),
    latestObservedTest: latest ? (latest.ok ? 'passed' : 'failed') : null,
    independentReview,
    humanApproved: !!latestApproval,
    reviewedCommit: reviewedFrom?.commit ?? null,
    latestCommit: head?.sha ?? null,
    reviewOutdated: review?.status === 'outdated',
    reviewUnpinned: review?.status === 'unpinned',
    testOutdated: test === 'outdated',
    testUnpinned: test === 'unpinned',
    approvalOutdated: !!latestApproval && !approvalCurrent(latestApproval, changes),
    approvedCommit: latestApproval?.commit ?? null,
  };
}

export function getTaskRecord(ctx: Ctx, id: string): Task {
  const t = doc<Task>(ctx.db.get('SELECT doc FROM tasks WHERE id = ?', id));
  if (!t) throw notFound('task', id);
  return { ...t, verification: verificationFor(ctx, t) };
}

export function saveTask(ctx: Ctx, t: Task) {
  ctx.db.run(
    'UPDATE tasks SET state = ?, assignee = ?, updated_at = ?, doc = ? WHERE id = ?',
    t.state,
    t.assignee ? actorKey(t.assignee) : null,
    t.updatedAt,
    JSON.stringify(t),
    t.id,
  );
}

export function addHistory(
  ctx: Ctx,
  task: Pick<Task, 'id' | 'assignee'>,
  by: ActorRef,
  from: TaskState | null,
  to: TaskState,
  note?: string,
  workerRunId?: string,
) {
  const entry: TaskHistoryEntry = {
    taskId: task.id,
    at: recordedStamp(ctx, task.id),
    by,
    from,
    to,
    ...(note ? { note } : {}),
    ...(workerRunId ? { workerRunId } : {}),
    ...(task.assignee ? { assignee: task.assignee } : {}),
  };
  ctx.db.run(
    'INSERT INTO task_history (task_id, doc) VALUES (?, ?)',
    task.id,
    JSON.stringify(entry),
  );
}

function edges(ctx: Ctx, projectId: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const t of docs<Task>(ctx.db.all('SELECT doc FROM tasks WHERE project_id = ?', projectId)))
    m.set(t.id, t.dependsOn);
  return m;
}

function validateDeps(ctx: Ctx, projectId: string, taskId: string, deps: string[]) {
  for (const d of deps) {
    if (d === taskId) throw invalid('a task cannot depend on itself');
    if (!ctx.db.get('SELECT 1 AS x FROM tasks WHERE id = ? AND project_id = ?', d, projectId)) {
      throw notFound('dependency task in this project', d);
    }
  }
  if (wouldCycle(taskId, deps, edges(ctx, projectId))) throw invalid('dependency cycle detected');
}

const NOT_AUTHORIZATION =
  '\n\n_This is a structured request, not authorization for privileged or destructive actions._';

function delegationBody(t: Task, note?: string) {
  return [
    `**Task:** ${t.title} (\`${t.id}\`)`,
    t.description ? `\n${t.description}` : '',
    note ? `\n**Note:** ${note}` : '',
    t.dependsOn.length ? `\n**Depends on:** ${t.dependsOn.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function notify(ctx: Ctx, from: ActorRef, t: Task, note: string | undefined, via: string) {
  if (!t.assignee) return;
  notifyActor(ctx, {
    project: t.projectId,
    as: from,
    to: t.assignee,
    kind: 'delegation',
    subject: `Task assigned: ${t.title}`,
    body: delegationBody(t, note),
    tail: NOT_AUTHORIZATION,
    taskId: t.id,
    correlationId: t.correlationId,
    via,
  });
}

export function createTask(ctx: Ctx, input: unknown): Task {
  const req = CreateTaskRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    if (req.assignee) assertActor(ctx, req.assignee);
    assertNoSecrets({
      title: req.title,
      description: req.description,
      criteria: req.acceptanceCriteria?.join('\n'),
    });
    const id = newId('task');
    validateDeps(ctx, project.id, id, req.dependsOn);
    const now = iso(ctx);
    const task: Task = {
      schemaVersion: 1,
      id,
      projectId: project.id,
      title: req.title,
      ...(req.description ? { description: req.description } : {}),
      ...(req.acceptanceCriteria?.length ? { acceptanceCriteria: req.acceptanceCriteria } : {}),
      state: req.assignee ? 'assigned' : 'unassigned',
      ...(req.assignee ? { assignee: req.assignee } : {}),
      createdBy: req.as,
      dependsOn: req.dependsOn,
      priority: req.priority,
      correlationId: req.correlationId ?? newId('correlation'),
      createdAt: now,
      updatedAt: now,
      verification: {
        agentClaimedComplete: false,
        activityObserved: false,
        latestObservedTest: null,
        independentReview: null,
        humanApproved: false,
      },
    };
    ctx.db.run(
      'INSERT INTO tasks (id, project_id, state, assignee, created_at, updated_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)',
      task.id,
      project.id,
      task.state,
      task.assignee ? actorKey(task.assignee) : null,
      now,
      now,
      JSON.stringify(task),
    );
    addHistory(ctx, task, req.as, null, task.state);
    ctx.emit('task.created', project.id, task.id);
    if (req.notifyAssignee) notify(ctx, req.as, task, undefined, req.via);
    return task;
  });
}

/** Apply a state transition with validation. Shared by update, assign, handoff and review flows. */
/**
 * The managed run whose worker is making this change: only when the caller says it is the worker
 * AND that agent has a running run (a live lease) on this task. A self-declared "via" alone proves
 * nothing, so without the run the change stays the agent's own assertion.
 */
export function verifiedWorkerRun(
  ctx: Ctx,
  taskId: string,
  by: ActorRef,
  via: string | undefined,
  leaseToken?: string,
): string | undefined {
  // Its worker may not know yet that the run was stopped or went to another one, as after its
  // computer slept. What it still says would be about a run that has ended.
  if (leaseToken) {
    const run = docs<Run>(
      ctx.db.all(
        "SELECT doc FROM runs WHERE task_id = ? AND agent_id = ? AND status = 'running'",
        taskId,
        by.id,
      ),
    ).find((r) => r.lease?.token === leaseToken);
    if (!run) throw leaseLost();
    return run.id;
  }
  if (via !== 'worker' || by.kind !== 'agent') return undefined;
  const row = ctx.db.get<{ id: string }>(
    "SELECT id FROM runs WHERE task_id = ? AND agent_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1",
    taskId,
    by.id,
  );
  return row?.id;
}

/**
 * What a worker tells of its run cannot be taken back, so that run must be under way, and not stopping
 * either. Who calls itself a worker and shows no lease is held to that too (see after-stop.ts).
 */
export function assertRunGoesOn(
  ctx: Ctx,
  m: { taskId?: string | undefined; as: ActorRef; via?: string; leaseToken?: string | undefined },
): void {
  if (!m.leaseToken && (m.via !== 'worker' || m.as.kind !== 'agent')) return;
  assertActor(ctx, m.as);
  if (m.leaseToken) {
    const id = verifiedWorkerRun(ctx, m.taskId ?? '', m.as, 'worker', m.leaseToken);
    if (!id || isToStop(ctx, getRunRecord(ctx, id))) throw leaseLost();
  } else if (!m.taskId) throw invalid('a message of a worker names the task of its run');
  else assertWorkerAtWork(ctx, m.taskId, m.as);
}

export function transition(
  ctx: Ctx,
  task: Task,
  to: TaskState,
  by: ActorRef,
  note?: string,
  workerRunId?: string,
): Task {
  if (task.state === to) return task;
  if (!canTransition(task.state, to)) {
    throw new AppError('invalid_transition', `cannot move task from ${task.state} to ${to}`, 409, {
      from: task.state,
      to,
    });
  }
  if (to === 'verified') {
    const v = verificationFor(ctx, task);
    if (!isVerifiable(v)) {
      throw new AppError(
        'invalid_transition',
        v.humanApproved
          ? `verified requires a current human approval: the latest one covers ${v.approvedCommit?.slice(0, 10) ?? 'no commit'}, but the implementation is at ${v.latestCommit?.slice(0, 10) ?? '(uncommitted changes)'}. Review the current implementation and approve again.`
          : 'verified requires a human approval of the current implementation; reviews and test runs inform it but never replace it',
        409,
        { verification: v },
      );
    }
  }
  if ((to === 'assigned' || to === 'in_progress') && !task.assignee) {
    throw new AppError('invalid_transition', `cannot move to ${to} without an assignee`, 409);
  }
  const next: Task = { ...task, state: to, updatedAt: iso(ctx) };
  if (to !== 'blocked') delete next.blockedReason;
  saveTask(ctx, next);
  addHistory(ctx, next, by, task.state, to, note, workerRunId);
  if (to === 'completed' || to === 'verified' || to === 'cancelled')
    releaseClaimsForTask(ctx, task.id, `task ${to}`);
  // Nobody wants the result any more: waiting runs end now, a running one is asked to stop.
  if (to === 'cancelled') stopRunsForTasks(ctx, [task.id], 'task cancelled');
  ctx.emit('task.updated', task.projectId, task.id);
  return next;
}

export function updateTask(ctx: Ctx, id: string, input: unknown): Task {
  const req = UpdateTaskRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    let task = getTaskRecord(ctx, id);
    const workerRunId = verifiedWorkerRun(ctx, task.id, req.as, req.via, req.leaseToken);
    if (req.as.kind === 'agent' && req.state && !sameActor(task.assignee, req.as)) {
      // A worker and an interactive session use the same agent credential; `via` is caller data.
      // Fence a former managed task agent independently of that label, even if its run was not
      // claimed yet. Review runs are separate requests about a commit and do not affect task
      // execution ownership.
      const executed = ctx.db.get<{ present: number }>(
        `SELECT 1 AS present FROM runs WHERE task_id = ? AND agent_id = ?
         AND COALESCE(json_extract(doc, '$.mode'), 'task') != 'review' LIMIT 1`,
        task.id,
        req.as.id,
      );
      if (req.via === 'worker' || executed)
        throw forbidden('a former managed task agent cannot change state after ownership changes');
    }
    assertMayUpdate(ctx, task, req);
    if (!req.leaseToken && (req.via === 'worker' || goesOn(req.state)))
      assertNotStopped(ctx, task.id, req.as, req.via);
    assertNoSecrets({
      title: req.title,
      description: req.description,
      note: req.note,
      blockedReason: req.blockedReason,
      criteria: req.acceptanceCriteria?.join('\n'),
    });
    let changed = false;
    if (req.acceptanceCriteria !== undefined) {
      if (req.acceptanceCriteria.length) task.acceptanceCriteria = req.acceptanceCriteria;
      else delete task.acceptanceCriteria;
      changed = true;
    }
    if (req.title !== undefined) {
      task.title = req.title;
      changed = true;
    }
    if (req.description !== undefined) {
      task.description = req.description;
      changed = true;
    }
    if (req.priority !== undefined) {
      task.priority = req.priority;
      changed = true;
    }
    if (req.dependsOn !== undefined) {
      validateDeps(ctx, task.projectId, task.id, req.dependsOn);
      task.dependsOn = req.dependsOn;
      changed = true;
    }
    if (req.blockedReason === null) {
      delete task.blockedReason;
      changed = true;
    } else if (req.blockedReason !== undefined) {
      task.blockedReason = req.blockedReason;
      changed = true;
    }
    if (changed) {
      task.updatedAt = iso(ctx);
      saveTask(ctx, task);
      ctx.emit('task.updated', task.projectId, task.id);
    }
    if (req.state) {
      const keepReason = req.state === 'blocked' ? task.blockedReason : undefined;
      task = transition(ctx, task, req.state, req.as, req.note, workerRunId);
      if (keepReason) {
        task.blockedReason = keepReason;
        saveTask(ctx, task);
      }
    }
    return getTaskRecord(ctx, id);
  });
}

/** `platform` is set by the server's own code only: a handoff at a usage limit, in the agent's name. */
export function assignTask(
  ctx: Ctx,
  id: string,
  input: unknown,
  source: { platform?: true } = {},
): Task {
  const req = AssignTaskRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (req.assignee) assertActor(ctx, req.assignee);
    let task = getTaskRecord(ctx, id);
    if (
      req.as.kind !== 'human' &&
      !sameActor(task.assignee, req.as) &&
      !sameActor(task.createdBy, req.as)
    )
      throw forbidden('only the current owner, the task creator or its person can assign it');
    if (!source.platform) assertMayAssign(ctx, task, req.as, req.assignee);
    if (req.assignee === null) {
      if (task.assignee?.kind === 'agent')
        revokeTaskRuns(ctx, id, task.assignee.id, 'task unassigned');
      const next: Task = { ...task, updatedAt: iso(ctx) };
      delete next.assignee;
      saveTask(ctx, next);
      releaseClaimsForTask(ctx, id, 'task unassigned');
      task = transition(ctx, next, 'unassigned', req.as, req.note);
      return getTaskRecord(ctx, id);
    }
    if (['completed', 'verified', 'cancelled'].includes(task.state)) {
      throw new AppError('invalid_transition', `cannot assign a ${task.state} task`, 409);
    }
    const prev = task.assignee;
    if (!sameActor(prev, req.assignee) && prev?.kind === 'agent')
      revokeTaskRuns(ctx, id, prev.id, REASSIGNED);
    const next: Task = { ...task, assignee: req.assignee, updatedAt: iso(ctx) };
    // To the agent that had it when it was stopped: on record, because that lets it go on.
    const again =
      req.as.kind === 'human' &&
      sameActor(prev, req.assignee) &&
      !!heldBackBy(ctx, id, req.assignee);
    saveTask(ctx, next);
    // Scope belongs to an owner: a new owner declares its own.
    if (!sameActor(prev, req.assignee)) releaseClaimsForTask(ctx, id, 'task reassigned');
    if (next.state === 'assigned' && (again || !sameActor(prev, req.assignee))) {
      addHistory(
        ctx,
        next,
        req.as,
        'assigned',
        'assigned',
        req.note ?? `${again ? 'given again' : 'reassigned'} to ${actorKey(req.assignee)}`,
      );
      ctx.emit('task.updated', next.projectId, id);
    } else {
      transition(ctx, next, 'assigned', req.as, req.note);
    }
    if (req.notifyAssignee && !sameActor(prev, req.assignee))
      notify(ctx, req.as, next, req.note, req.via);
    return getTaskRecord(ctx, id);
  });
}

export function listTasks(ctx: Ctx, query: unknown): Task[] {
  const q = TaskQuery.parse(query);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.projectId) {
    where.push('project_id = ?');
    params.push(q.projectId);
  }
  if (q.state) {
    where.push('state = ?');
    params.push(q.state);
  }
  if (q.assignee) {
    where.push('assignee = ?');
    params.push(q.assignee);
  }
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  // The task under a chat is as private as the chat (1.26.0).
  const whose = chatScope();
  where.push(`id NOT IN (SELECT task_id FROM chats WHERE NOT (${whose.sql}))`);
  params.push(...whose.params);
  return docs<Task>(
    ctx.db.all(
      `SELECT doc FROM tasks WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
      ...params,
      q.limit,
    ),
  ).map((t) => ({ ...t, verification: verificationFor(ctx, t) }));
}

/** Every task of a project as stored: `verification` is not recomputed (see getTaskRecord). */
export const projectTasks = (ctx: Ctx, projectId: string): Task[] =>
  docs<Task>(
    ctx.db.all(
      'SELECT doc FROM tasks WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC',
      projectId,
    ),
  );

export function getTaskDetail(ctx: Ctx, id: string): TaskDetail {
  const task = getTaskRecord(ctx, id);
  const related = projectTasks(ctx, task.projectId);
  const verified = (tasks: Task[]) =>
    tasks.map((t) => ({ ...t, verification: verificationFor(ctx, t) }));
  const reviews = docs<ReviewRequest>(
    ctx.db.all('SELECT doc FROM reviews WHERE task_id = ? ORDER BY created_at', id),
  ).map((r) => ({
    ...r,
    results: docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', r.id),
    ),
  }));
  return {
    task,
    history: docs<TaskHistoryEntry>(
      ctx.db.all('SELECT doc FROM task_history WHERE task_id = ? ORDER BY seq', id),
    ),
    dependencies: verified(related.filter((t) => task.dependsOn.includes(t.id))),
    dependents: verified(related.filter((t) => t.dependsOn.includes(id))),
    messages: listMessages(ctx, { taskId: id }),
    evidence: docs<EvidenceRef>(
      ctx.db.all('SELECT doc FROM evidence WHERE task_id = ? ORDER BY recorded_at', id),
    ),
    handoffs: listHandoffs(ctx, { taskId: id }),
    reviews,
    approvals: docs<HumanApproval>(
      ctx.db.all('SELECT doc FROM approvals WHERE task_id = ? ORDER BY created_at', id),
    ),
    events: docs<ActivityEvent>(
      ctx.db.all(
        'SELECT doc FROM events WHERE task_id = ? ORDER BY occurred_at DESC LIMIT 100',
        id,
      ),
    ),
    claim: activeClaimForTask(ctx, id),
  };
}
