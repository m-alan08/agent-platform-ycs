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
  CoordinateClaimRequest,
  RelatedTasksQuery,
  ReleaseClaimRequest,
  TransferTaskRequest,
  actorKey,
  newId,
  normalizeClaimPath,
  overlappingPaths,
  sameActor,
  samePlace,
  titleTerms,
} from '@ycs/protocol';
import { assertNoSecrets, notifyActor } from '@ycs/messaging';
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
import { assertMayAssign, personOf, workOwner } from './ownership';
import { addHistory, getTaskRecord, saveTask, transition } from './tasks';
import { revokeTaskRuns } from './runs';

/**
 * Latest recorded activity per participant (actorKey → ISO time) in a project: session heartbeats,
 * activity events and messages sent. Used to tell an active owner from a possibly abandoned one.
 */
export function ownerActivity(ctx: Ctx, projectId: string): Map<string, string> {
  const out = new Map<string, string>();
  const put = (key: string, at: string | null) => {
    if (at && at > (out.get(key) ?? '')) out.set(key, at);
  };
  for (const r of ctx.db.all<{ k: string; at: string }>(
    'SELECT agent_id AS k, max(last_heartbeat_at) AS at FROM sessions WHERE project_id = ? GROUP BY agent_id',
    projectId,
  ))
    put(`agent:${r.k}`, r.at);
  for (const r of ctx.db.all<{ k: string; at: string }>(
    'SELECT agent_id AS k, max(occurred_at) AS at FROM events WHERE project_id = ? GROUP BY agent_id',
    projectId,
  ))
    put(`agent:${r.k}`, r.at);
  for (const r of ctx.db.all<{ k: string; at: string }>(
    'SELECT sender AS k, max(created_at) AS at FROM messages WHERE project_id = ? GROUP BY sender',
    projectId,
  ))
    put(r.k, r.at);
  return out;
}

/** Did either claim record an agreement about the other task? */
const agreed = (a: WorkClaim | null | undefined, otherTaskId: string) =>
  !!a?.coordinated?.some((c) => c.taskId === otherTaskId);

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

export function saveClaim(ctx: Ctx, c: WorkClaim) {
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
  saveClaim(ctx, { ...c, releasedAt: iso(ctx), releaseReason: reason });
  ctx.emit('task.updated', c.projectId, taskId);
}

/** (1.11.0) Free the scope held in a project by a person who left it, and by their agents. */
export function releaseClaimsOf(
  ctx: Ctx,
  projectId: string,
  developerId: string,
  reason: string,
): void {
  const theirs = ctx.db.all<{ task_id: string }>(
    `SELECT task_id FROM work_claims WHERE project_id = ? AND active = 1
       AND (owner = 'human:' || ?
         OR owner IN (SELECT 'agent:' || id FROM agents WHERE developer_id = ?))`,
    projectId,
    developerId,
    developerId,
  );
  for (const c of theirs) releaseClaimsForTask(ctx, c.task_id, reason);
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
  const mine = opts.excludeTaskId ? claims.get(opts.excludeTaskId) : undefined;
  const activity = ownerActivity(ctx, projectId);
  const terms = new Set(opts.title ? titleTerms(opts.title) : []);
  const out: RelatedTask[] = [];
  for (const t of openTasks(ctx, projectId)) {
    if (t.id === opts.excludeTaskId) continue;
    const claim = claims.get(t.id) ?? null;
    const overlapPaths =
      claim && opts.paths?.length && (!mine || samePlace(claim, mine))
        ? overlappingPaths(opts.paths, claim.paths).slice(0, 50)
        : [];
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
        ownerLastActiveAt: (() => {
          const owner = claim?.owner ?? t.assignee;
          if (!owner) return null;
          const a = activity.get(actorKey(owner)) ?? null;
          const c = claim?.createdAt ?? null;
          return a && c ? (a > c ? a : c) : (a ?? c);
        })(),
        coordinated:
          !!opts.excludeTaskId && (agreed(claim, opts.excludeTaskId) || agreed(mine, t.id)),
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
      saveClaim(ctx, { ...previous, releasedAt: now, releaseReason: 'replaced by a new claim' });
    const claim: WorkClaim = {
      schemaVersion: 1,
      id: newId('claim'),
      projectId: task.projectId,
      taskId: task.id,
      owner: req.as,
      intent: req.intent,
      paths,
      createdAt: now,
      // Agreements are about the pair of tasks, so they survive a scope update.
      ...(previous?.coordinated?.length ? { coordinated: previous.coordinated } : {}),
    };
    saveClaim(ctx, claim);

    const related = findRelated(ctx, task.projectId, {
      title: `${task.title} ${req.intent}`,
      paths,
      excludeTaskId: task.id,
    });
    const isOther = (r: RelatedTask) => !!r.owner && !sameActor(r.owner, req.as);
    const overlaps = related.filter((r) => r.reasons.includes('scope_overlap') && isOther(r));
    const similar = related.filter((r) => !r.reasons.includes('scope_overlap'));

    // Tell each other owner once: a potential overlap, with an explicit no-overwrite note. Stay quiet
    // when they already know: an agreement is recorded, or a scope update adds no new intersection.
    const notified: ActorRef[] = [];
    const suppressed: ActorRef[] = [];
    for (const r of overlaps) {
      if (!r.owner || r.owner.kind === 'system' || notified.some((n) => sameActor(n, r.owner!)))
        continue;
      const before = previous && r.claim ? overlappingPaths(previous.paths, r.claim.paths) : [];
      const isNew = r.overlapPaths.some((p) => !before.includes(p));
      if (r.coordinated || !isNew) {
        if (!suppressed.some((n) => sameActor(n, r.owner!))) suppressed.push(r.owner);
        continue;
      }
      notifyActor(ctx, {
        project: task.projectId,
        as: { kind: 'system', id: 'system' },
        to: r.owner,
        kind: 'dependency',
        subject: `Potential overlap with your task: ${r.task.title}`,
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
        // The AI of a chat is told with its person's next message, and its person sees it there.
        requiresAck: !r.claim?.chatId,
        clientMessageId: `claim-overlap-${claim.id}-${actorKey(r.owner)}`,
        via: 'system:claims',
      });
      notified.push(r.owner);
    }
    ctx.emit('task.updated', task.projectId, task.id);
    return { claim, overlaps, related: similar, notified, suppressed };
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
    saveClaim(ctx, next);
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

/** Record that the owners discussed an overlap and agreed how to split or sequence the work. */
export function coordinateClaim(ctx: Ctx, taskId: string, input: unknown): WorkClaim {
  const req = CoordinateClaimRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const task = getTaskRecord(ctx, taskId);
    resolveProject(ctx, task.projectId);
    if (req.withTask === task.id) throw invalid('an agreement needs two different tasks');
    const other = getTaskRecord(ctx, req.withTask);
    if (other.projectId !== task.projectId) throw invalid('tasks belong to different projects');
    const mine = activeClaimForTask(ctx, task.id);
    const theirs = activeClaimForTask(ctx, other.id);
    if (!mine) throw invalid('this task has no active claim');
    const owners = [mine.owner, theirs?.owner, task.assignee, other.assignee].filter(
      (x): x is ActorRef => !!x,
    );
    const people = [...owners, workOwner(ctx, task.id), workOwner(ctx, other.id)];
    if (
      !owners.some((o) => sameActor(o, req.as)) &&
      !(req.as.kind === 'human' && people.some((o) => sameActor(personOf(ctx, o), req.as)))
    )
      throw forbidden('only an owner of either task (or their person) can record their agreement');
    assertNoSecrets({ note: req.note });
    const entry = { taskId: other.id, by: req.as, note: req.note, at: iso(ctx) };
    const next: WorkClaim = {
      ...mine,
      coordinated: [...(mine.coordinated ?? []).filter((c) => c.taskId !== other.id), entry],
    };
    saveClaim(ctx, next);
    ctx.emit('task.updated', task.projectId, task.id);
    ctx.emit('task.updated', task.projectId, other.id);
    return next;
  });
}

/**
 * Explicit ownership transfer. The task's person may transfer it, and whoever has it among their own
 * AIs or back; anyone else asks first. The declared scope moves with the task unless keepScope=false.
 */
export function transferTask(ctx: Ctx, taskId: string, input: unknown): Task {
  const req = TransferTaskRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    assertActor(ctx, req.to);
    const task = getTaskRecord(ctx, taskId);
    resolveProject(ctx, task.projectId);
    if (['completed', 'verified', 'cancelled'].includes(task.state))
      throw invalid(`task is ${task.state}`);
    const prev = task.assignee;
    const allowed =
      req.as.kind === 'human' ||
      (prev && sameActor(prev, req.as)) ||
      sameActor(task.createdBy, req.as);
    if (!allowed)
      throw forbidden(
        'only the current owner, the task creator or its person can transfer it; ask the owner first (ycs task request)',
      );
    assertMayAssign(ctx, task, req.as, req.to, 'transfer it');
    if (prev && sameActor(prev, req.to)) throw invalid('already owned by that participant');
    if (prev?.kind === 'agent') revokeTaskRuns(ctx, task.id, prev.id, 'task transferred');
    assertNoSecrets({ note: req.note });
    const now = iso(ctx);
    const old = activeClaimForTask(ctx, task.id);
    if (old)
      saveClaim(ctx, {
        ...old,
        releasedAt: now,
        releaseReason: `transferred to ${actorKey(req.to)}`,
      });
    if (old && req.keepScope)
      saveClaim(ctx, {
        ...old,
        id: newId('claim'),
        owner: req.to,
        createdAt: now,
        releasedAt: undefined,
        releaseReason: undefined,
      } as WorkClaim);
    const next: Task = { ...task, assignee: req.to, updatedAt: now };
    saveTask(ctx, next);
    const note = `transferred from ${prev ? actorKey(prev) : 'nobody'} to ${actorKey(req.to)}: ${req.note}`;
    // A task under review keeps its state: the review continues with the new owner.
    if (task.state === 'assigned' || task.state === 'review_requested') {
      addHistory(ctx, next, req.as, task.state, task.state, note);
      ctx.emit('task.updated', task.projectId, task.id);
    } else transition(ctx, next, 'assigned', req.as, note);
    const scope =
      old && req.keepScope
        ? `\n\n**Declared scope (now yours):** ${old.intent}\n${old.paths.map((p) => `- \`${p}\``).join('\n')}`
        : '';
    notifyActor(ctx, {
      project: task.projectId,
      as: req.as,
      to: req.to,
      kind: 'delegation',
      subject: `Task transferred to you: ${task.title}`,
      body:
        `**Task** \`${task.id}\`: ${task.title}\n\n**Why:** ${req.note}${scope}\n\n` +
        `Read the context first (\`ycs context --task ${task.id}\`), then acknowledge with \`ycs task ack ${task.id}\`.`,
      taskId: task.id,
      correlationId: task.correlationId,
      requiresAck: true,
      via: req.via ?? 'api',
    });
    if (prev && !sameActor(prev, req.as) && prev.kind !== 'system')
      notifyActor(ctx, {
        project: task.projectId,
        as: req.as,
        to: prev,
        kind: 'status_update',
        subject: `Your task was transferred: ${task.title}`,
        body: `\`${task.id}\` now belongs to ${actorKey(req.to)}. Reason: ${req.note}\n\nIf you have unpushed work, record a handoff (\`ycs handoff ${task.id} …\`). Nothing of yours was discarded.`,
        taskId: task.id,
        correlationId: task.correlationId,
        requiresAck: false,
        via: req.via ?? 'api',
      });
    ctx.emit('task.updated', task.projectId, task.id);
    return getTaskRecord(ctx, task.id);
  });
}
