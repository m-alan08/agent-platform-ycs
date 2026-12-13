/**
 * Work claims: declared implementation scope for a task, made before work begins. Overlaps are
 * *potential* and only warn and notify; nothing is locked, blocked, discarded or overwritten.
 */
import {
  type ActorRef,
  type ClaimResponse,
  type RelatedTask,
  type Task,
  type WorkClaim,
  ClaimRequest,
  RelatedTasksQuery,
  ReleaseClaimRequest,
  actorKey,
  newId,
  normalizeClaimPath,
  overlappingPaths,
  sameActor,
  titleTerms,
} from '@ycs/protocol';
import { assertNoSecrets, sendMessage } from '@ycs/messaging';
import {
  type Ctx,
  assertActor,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  resolveProject,
} from '@ycs/storage';
import { getTaskRecord } from './tasks';

const OPEN = "('unassigned','assigned','in_progress','blocked','review_requested')";

export function activeClaims(ctx: Ctx, projectId: string): WorkClaim[] {
  return docs<WorkClaim>(
    ctx.db.all(
      'SELECT doc FROM work_claims WHERE project_id = ? AND active = 1 ORDER BY created_at',
      projectId,
    ),
  );
}

export function activeClaimForTask(ctx: Ctx, taskId: string): WorkClaim | null {
  return (
    doc<WorkClaim>(
      ctx.db.get('SELECT doc FROM work_claims WHERE task_id = ? AND active = 1', taskId),
    ) ?? null
  );
}

function save(ctx: Ctx, c: WorkClaim) {
  ctx.db.run(
    `INSERT INTO work_claims (id, project_id, task_id, owner, active, created_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET active = excluded.active, doc = excluded.doc`,
    c.id,
    c.projectId,
    c.taskId,
    actorKey(c.owner),
    c.releasedAt ? 0 : 1,
    c.createdAt,
    JSON.stringify(c),
  );
}

/** Called by the task service when a task closes or changes owner. */
export function releaseClaimsForTask(ctx: Ctx, taskId: string, reason: string): void {
  const c = activeClaimForTask(ctx, taskId);
  if (!c) return;
  save(ctx, { ...c, releasedAt: iso(ctx), releaseReason: reason });
  ctx.emit('task.updated', c.projectId, taskId);
}

function openTasks(ctx: Ctx, projectId: string): Task[] {
  return docs<Task>(
    ctx.db.all(`SELECT doc FROM tasks WHERE project_id = ? AND state IN ${OPEN}`, projectId),
  );
}

/**
 * Open tasks that look related to the given title and/or paths. Path intersection with another
 * task's active claim is a potential overlap; shared distinctive title terms (2+) are a hint.
 */
export function findRelated(
  ctx: Ctx,
  projectId: string,
  opts: { title?: string; paths?: string[]; excludeTaskId?: string },
): RelatedTask[] {
  const claims = new Map(activeClaims(ctx, projectId).map((c) => [c.taskId, c]));
  const terms = new Set(opts.title ? titleTerms(opts.title) : []);
  const out: RelatedTask[] = [];
  for (const t of openTasks(ctx, projectId)) {
    if (t.id === opts.excludeTaskId) continue;
    const claim = claims.get(t.id) ?? null;
    const overlapPaths =
      claim && opts.paths?.length ? overlappingPaths(opts.paths, claim.paths) : [];
    const theirs = titleTerms(`${t.title} ${claim?.intent ?? ''}`);
    const sharedTerms = theirs.filter((x) => terms.has(x));
    const reasons: RelatedTask['reasons'] = [];
    if (overlapPaths.length) reasons.push('scope_overlap');
    if (sharedTerms.length >= 2) reasons.push('similar_title');
    if (reasons.length)
      out.push({
        task: t,
        owner: claim?.owner ?? t.assignee ?? null,
        reasons,
        overlapPaths,
        sharedTerms,
        claim,
      });
  }
  return out.sort(
    (a, b) =>
      b.overlapPaths.length - a.overlapPaths.length || b.sharedTerms.length - a.sharedTerms.length,
  );
}

export function relatedTasks(ctx: Ctx, query: unknown): RelatedTask[] {
  const q = RelatedTasksQuery.parse(query);
  const project = resolveProject(ctx, q.project);
  return findRelated(ctx, project.id, {
    ...(q.title ? { title: q.title } : {}),
    ...(q.paths ? { paths: q.paths.map(normalizeClaimPath) } : {}),
    ...(q.excludeTaskId ? { excludeTaskId: q.excludeTaskId } : {}),
  });
}

export function claimTask(ctx: Ctx, taskId: string, input: unknown): ClaimResponse {
  const req = ClaimRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const task = getTaskRecord(ctx, taskId);
    resolveProject(ctx, task.projectId);
    if (['completed', 'verified', 'cancelled'].includes(task.state))
      throw invalid(`task is ${task.state}; claims are for open work`);
    // Explicit ownership: only the task's assignee declares its scope.
    if (!task.assignee || !sameActor(task.assignee, req.as))
      throw forbidden('only the task assignee can claim its scope; assign the task first');
    assertNoSecrets({ intent: req.intent });
    const paths = [...new Set(req.paths.map(normalizeClaimPath))].sort();
    const previous = activeClaimForTask(ctx, task.id);
    const now = iso(ctx);
    if (previous)
      save(ctx, { ...previous, releasedAt: now, releaseReason: 'replaced by a new claim' });
    const claim: WorkClaim = {
      schemaVersion: 1,
      id: newId('claim'),
      projectId: task.projectId,
      taskId: task.id,
      owner: req.as,
      intent: req.intent,
      paths,
      createdAt: now,
    };
    save(ctx, claim);

    const related = findRelated(ctx, task.projectId, {
      title: `${task.title} ${req.intent}`,
      paths,
      excludeTaskId: task.id,
    });
    const isOther = (r: RelatedTask) => !!r.owner && !sameActor(r.owner, req.as);
    const overlaps = related.filter((r) => r.reasons.includes('scope_overlap') && isOther(r));
    const similar = related.filter((r) => !r.reasons.includes('scope_overlap'));

    // Tell each other owner once per claim: a potential overlap, with an explicit no-overwrite note.
    const notified: ActorRef[] = [];
    for (const r of overlaps) {
      if (!r.owner || r.owner.kind === 'system' || notified.some((n) => sameActor(n, r.owner!)))
        continue;
      sendMessage(ctx, {
        project: task.projectId,
        as: { kind: 'system', id: 'system' },
        to: r.owner,
        kind: 'dependency',
        subject: `Potential overlap with your task: ${r.task.title}`.slice(0, 200),
        body: [
          `Another participant just claimed scope that intersects your active claim.`,
          ``,
          `**Their task:** ${task.title} (\`${task.id}\`)`,
          `**Their intent:** ${req.intent}`,
          `**Your task:** ${r.task.title} (\`${r.task.id}\`)`,
          `**Intersecting paths:** ${r.overlapPaths.join(', ')}`,
          ``,
          `This is a *potential* overlap from declared scope, not a confirmed conflict. Agree on`,
          `ownership or split the work before both continue. Do not discard or overwrite each`,
          `other's work; record the outcome as a decision.`,
        ].join('\n'),
        taskId: r.task.id,
        requiresAck: true,
        clientMessageId: `claim-overlap-${claim.id}-${actorKey(r.owner)}`,
        via: 'system:claims',
      });
      notified.push(r.owner);
    }
    ctx.emit('task.updated', task.projectId, task.id);
    return { claim, overlaps, related: similar, notified };
  });
}

export function releaseClaim(ctx: Ctx, taskId: string, input: unknown): WorkClaim {
  const req = ReleaseClaimRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const task = getTaskRecord(ctx, taskId);
    resolveProject(ctx, task.projectId);
    const c = activeClaimForTask(ctx, task.id);
    if (!c) throw invalid('this task has no active claim');
    if (!sameActor(c.owner, req.as)) throw forbidden('only the claim owner can release it');
    const next = {
      ...c,
      releasedAt: iso(ctx),
      ...(req.reason ? { releaseReason: req.reason } : {}),
    };
    save(ctx, next);
    ctx.emit('task.updated', task.projectId, task.id);
    return next;
  });
}

export function listClaims(ctx: Ctx, query: { project?: string; active?: string }): WorkClaim[] {
  if (!query.project) throw invalid('project is required');
  const project = resolveProject(ctx, query.project);
  if (query.active === 'false')
    return docs<WorkClaim>(
      ctx.db.all(
        'SELECT doc FROM work_claims WHERE project_id = ? ORDER BY created_at DESC LIMIT 200',
        project.id,
      ),
    );
  return activeClaims(ctx, project.id);
}
