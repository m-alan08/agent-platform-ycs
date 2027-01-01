/**
 * Coordination summary: deterministic, from records only. Each item names who is expected to act
 * and the step that resolves it. Responsibility is a convention, not an authorization.
 */
import {
  type ActorRef,
  type CoordinationSummary,
  type EvidenceRef,
  type Handoff,
  type Message,
  type ProjectDecision,
  type ReviewRequest,
  type ReviewResult,
  type Run,
  type SummaryItem,
  type Task,
  actorKey,
  isVerifiable,
  overlappingPaths,
  samePlace,
  requiresFix,
  titleTerms,
} from '@ycs/protocol';
import { NEEDS_ATTENTION } from '@ycs/messaging';
import { type Ctx, docs, invalid, parseActorKey, resolveProject } from '@ycs/storage';
import { activeClaimForTask, activeClaims } from './claims';
import { judgedOwnTask, reviewsOwnWork, taskChanges } from './freshness';
import { workOwner } from './ownership';
import { decidingResult, getTaskRecord, projectTasks, verificationFor } from './tasks';
import { coordinationSignals } from './views';

const DONE = new Set(['completed', 'verified', 'cancelled']);
const ORDER: SummaryItem['kind'][] = [
  'conflict',
  'run_approval',
  'run_paused',
  'blocked',
  'changes_requested',
  'unanswered',
  'review_pending',
  'overlap',
  'verification_pending',
  'outdated_review',
  'inactive_owner',
  'unowned',
  'run_failed',
];
const SEV = { action: 0, warning: 1, info: 2 } as const;

export function buildSummary(
  ctx: Ctx,
  query: { project?: string; for?: string; task?: string },
): CoordinationSummary {
  if (!query.project) throw invalid('project is required');
  const project = resolveProject(ctx, query.project);
  const pid = project.id;
  // Every task: one left out would hide who has to act on it, or what others wait for.
  const tasks = projectTasks(ctx, pid);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const owner = (t: Task): ActorRef | null =>
    activeClaimForTask(ctx, t.id)?.owner ?? t.assignee ?? null;
  const items: SummaryItem[] = [];
  const now = ctx.now().toISOString();

  for (const t of tasks) {
    if (DONE.has(t.state)) continue;
    // Blocked: by unfinished dependencies (their owners unblock) or an explicit external reason.
    for (const depId of t.dependsOn) {
      const dep = byId.get(depId);
      if (!dep || DONE.has(dep.state)) continue;
      const depOwner = owner(dep);
      items.push({
        id: `blocked:${t.id}:${dep.id}`,
        kind: 'blocked',
        severity: 'action',
        title: `"${t.title}" waits on "${dep.title}"`,
        why: `The dependency is ${dep.state.replace('_', ' ')}${depOwner ? '' : ' and has no owner'}.`,
        responsible: depOwner ?? dep.createdBy,
        action: depOwner
          ? `Finish or hand off ${dep.id}; if blocked, say why: ycs task update ${dep.id} --state blocked --blocked-reason "…"`
          : `Assign ${dep.id}: ycs task assign ${dep.id} --to <who>`,
        taskId: t.id,
        otherTaskId: dep.id,
        since: t.updatedAt,
      });
    }
    if (t.state === 'blocked' && t.blockedReason)
      items.push({
        id: `blocked:${t.id}:reason`,
        kind: 'blocked',
        severity: 'action',
        title: `"${t.title}" is blocked`,
        why: t.blockedReason,
        responsible: t.createdBy.kind === 'system' ? null : t.createdBy,
        action: `Resolve the blocker, then: ycs task update ${t.id} --state in_progress`,
        taskId: t.id,
        since: t.updatedAt,
      });
    if (!t.assignee && t.state === 'unassigned')
      items.push({
        id: `unowned:${t.id}`,
        kind: 'unowned',
        severity: 'info',
        title: `"${t.title}" has no owner`,
        why: 'Nobody is assigned, so nobody will pick it up.',
        responsible: t.createdBy.kind === 'system' ? null : t.createdBy,
        action: `ycs task assign ${t.id} --to <who>`,
        taskId: t.id,
        since: t.createdAt,
      });
  }
  // Completed but not verifiable from evidence.
  for (const t of tasks) {
    if (t.state !== 'completed') continue;
    const v = verificationFor(ctx, t);
    if (isVerifiable(v)) continue;
    const missing = [
      v.independentReview !== 'approve'
        ? 'an approving independent review'
        : v.reviewOutdated
          ? 'a review of the latest commit'
          : '',
      v.latestObservedTest !== 'passed'
        ? 'a passing observed test'
        : v.testOutdated
          ? 'a test run on the latest commit'
          : '',
    ].filter(Boolean);
    items.push({
      id: `verify:${t.id}`,
      kind: 'verification_pending',
      severity: 'info',
      title: `"${t.title}" is completed but not verified`,
      why: `${v.humanApproved ? 'The human approval predates the latest change' : 'No human has approved it yet'}${missing.length ? `, and it lacks ${missing.join(' and ')}` : ''}.`,
      responsible: workOwner(ctx, t.id),
      action: `${missing.length ? 'Ask the owner for the missing evidence, or approve' : 'Approve'}: dashboard, or ycs task update ${t.id} --state verified --as-human <you>`,
      taskId: t.id,
      since: t.updatedAt,
    });
  }

  // Reviews: pending, and requested fixes without a response.
  const reviews = docs<ReviewRequest>(
    ctx.db.all(
      // Not what was read of a chat's changes: that is the chat's own, and shown there.
      `SELECT doc FROM reviews WHERE project_id = ? AND status != 'cancelled'
         AND id NOT IN (SELECT review_id FROM chat_reviews) ORDER BY rowid`,
      pid,
    ),
  );
  // A later request (insertion order) for the same task and reviewer supersedes an older pending one.
  const supersededBy = (r: ReviewRequest) =>
    reviews
      .slice(reviews.indexOf(r) + 1)
      .find(
        (n) => !!n.taskId && n.taskId === r.taskId && actorKey(n.reviewer) === actorKey(r.reviewer),
      );
  const changes = new Map<string, ReturnType<typeof taskChanges>>();
  /** A review of the reviewer's own work decides nothing, as in `verification`. */
  const ownWork = (r: ReviewRequest) => {
    if (!r.taskId) return false;
    if (!changes.has(r.taskId)) changes.set(r.taskId, taskChanges(ctx, r.taskId));
    return reviewsOwnWork(r, changes.get(r.taskId)!);
  };
  /** An approval by somebody who did not work on the task. */
  const approves = (r: ReviewRequest, res: ReviewResult | undefined) =>
    res?.verdict === 'approve' &&
    !judgedOwnTask(ctx, r, res.createdAt, r.taskId ? changes.get(r.taskId) : undefined);
  /** Whether the same reviewer approved the task in a later request. */
  const approvedLater = (r: ReviewRequest) =>
    reviews
      .slice(reviews.indexOf(r) + 1)
      .some(
        (n) =>
          n.taskId === r.taskId &&
          actorKey(n.reviewer) === actorKey(r.reviewer) &&
          !ownWork(n) &&
          approves(
            n,
            decidingResult(
              docs<ReviewResult>(
                ctx.db.all(
                  'SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at',
                  n.id,
                ),
              ),
            ),
          ),
      );
  for (const r of reviews) {
    const task = r.taskId ? byId.get(r.taskId) : undefined;
    if (task && DONE.has(task.state) && task.state !== 'completed') continue;
    if ((r.status === 'requested' || r.status === 'in_review') && !supersededBy(r)) {
      items.push({
        id: `review:${r.id}`,
        kind: 'review_pending',
        severity: 'warning',
        title: `Review requested${task ? `: ${task.title}` : ''}`,
        why: `${r.commit ? `For ${r.commit.slice(0, 7)}` : 'No commit named'}${r.acceptanceCriteria?.length ? `, ${r.acceptanceCriteria.length} acceptance criteria` : ''}.`,
        responsible: r.reviewer,
        action: `ycs review show ${r.id}, then ycs review submit ${r.id} --verdict … --summary … [--findings …]`,
        ...(r.taskId ? { taskId: r.taskId } : {}),
        reviewId: r.id,
        since: r.createdAt,
      });
      continue;
    }
    if (ownWork(r)) continue;
    const results = docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', r.id),
    );
    const last = decidingResult(results);
    // Approved, but the task still waits for its owner to finish it.
    if (last && task?.state === 'review_requested' && !supersededBy(r) && approves(r, last)) {
      items.push({
        id: `complete:${r.id}`,
        kind: 'verification_pending',
        severity: 'warning',
        title: `"${task.title}" has an approving review and is not completed`,
        why: 'The owner completes it; then a human approves it.',
        responsible: owner(task) ?? r.implementer,
        action: `ycs task done ${task.id} --summary "…"`,
        taskId: task.id,
        reviewId: r.id,
        since: last.createdAt,
      });
      continue;
    }
    if (!last || last.verdict !== 'request_changes' || !task || DONE.has(task.state)) continue;
    const open = last.findings.filter(
      (f, i) =>
        requiresFix(f) &&
        !(r.findingResolutions ?? []).some((x) => x.resultId === last.id && x.index === i),
    );
    if (!open.length) continue;
    // The same reviewer approved a later version: what they asked for here is settled.
    if (approvedLater(r)) continue;
    items.push({
      id: `fixes:${r.id}`,
      kind: 'changes_requested',
      severity: 'action',
      title: `${open.length} requested fix${open.length > 1 ? 'es' : ''} on "${task.title}"`,
      why: open
        .map((f) => `[${f.severity}] ${f.summary}`)
        .join(' · ')
        .slice(0, 900),
      responsible: r.implementer,
      action: `Fix, then ycs review resolve ${r.id} --result ${last.id} --finding <n> --status fixed --commit <sha> --note "…", and request a re-review`,
      taskId: task.id,
      reviewId: r.id,
      since: last.createdAt,
    });
  }

  // Overlaps between declared scopes without a recorded agreement. The later claimant follows up.
  const claims = activeClaims(ctx, pid);
  for (let i = 0; i < claims.length; i++)
    for (let j = i + 1; j < claims.length; j++) {
      const [a, b] = [claims[i]!, claims[j]!].sort((x, y) =>
        x.createdAt.localeCompare(y.createdAt),
      );
      if (actorKey(a!.owner) === actorKey(b!.owner)) continue;
      // Two chats show it themselves, to their own people.
      if ((a!.chatId && b!.chatId) || !samePlace(a!, b!)) continue;
      const paths = overlappingPaths(a!.paths, b!.paths);
      if (!paths.length) continue;
      if (
        a!.coordinated?.some((c) => c.taskId === b!.taskId) ||
        b!.coordinated?.some((c) => c.taskId === a!.taskId)
      )
        continue;
      items.push({
        id: `overlap:${a!.taskId}:${b!.taskId}`,
        kind: 'overlap',
        severity: 'warning',
        title: `Potential overlap: "${byId.get(b!.taskId)?.title ?? b!.taskId}" and "${byId.get(a!.taskId)?.title ?? a!.taskId}"`,
        why: `Both declared ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ', …' : ''}. Nothing has collided yet.`,
        responsible: b!.owner,
        action: `Agree on a split with the other owner, then: ycs task coordinate ${b!.taskId} --with ${a!.taskId} --note "who owns what"`,
        taskId: b!.taskId,
        otherTaskId: a!.taskId,
        since: b!.createdAt,
      });
    }

  // Signals that already carry the facts: confirmed conflicts, inactive owners, outdated reviews.
  for (const sig of coordinationSignals(ctx, pid)) {
    const task = sig.subjects.find((x) => x.type === 'task')?.id;
    const agents = sig.subjects.filter((x) => x.type === 'agent').map((x) => x.id);
    if (sig.kind === 'scope_conflict')
      items.push({
        id: `conflict:${sig.id}`,
        kind: 'conflict',
        severity: 'action',
        title: sig.title,
        why: sig.detail,
        responsible: agents[1] ? { kind: 'agent', id: agents[1] } : null,
        action: `Talk to the claim owner before merging (ycs send --to … --task ${task ?? ''}); do not discard either side`,
        ...(task ? { taskId: task } : {}),
        since: sig.detectedAt,
      });
    if (sig.kind === 'inactive_owner' && task) {
      const t = byId.get(task);
      items.push({
        id: `inactive:${task}`,
        kind: 'inactive_owner',
        severity: 'warning',
        title: sig.title,
        why: sig.detail,
        responsible: t && t.createdBy.kind !== 'system' ? t.createdBy : null,
        action: `Ask first: ycs task request ${task} --reason "…"; its person can transfer it`,
        taskId: task,
        since: sig.detectedAt,
      });
    }
    if (sig.kind === 'outdated_review' && task) {
      const t = byId.get(task);
      items.push({
        id: `outdated:${task}`,
        kind: 'outdated_review',
        severity: 'warning',
        title: sig.title,
        why: sig.detail,
        responsible: t?.assignee ?? null,
        action: `Request a re-review of the latest commit: ycs review request --task ${task} --to <reviewer> --requirements "…"`,
        taskId: task,
        since: sig.detectedAt,
      });
    }
  }

  const openRuns = new Set(
    ctx.db
      .all<{ task_id: string; agent_id: string }>(
        "SELECT task_id, agent_id FROM runs WHERE project_id = ? AND status IN ('awaiting_approval', 'queued', 'running', 'paused')",
        pid,
      )
      .map((r) => `${r.task_id}:${r.agent_id}`),
  );
  // Requests waiting for an acknowledgement (10+ minutes, about open work).
  for (const m of docs<Message>(
    ctx.db.all(`SELECT doc FROM messages WHERE project_id = ? AND ${NEEDS_ATTENTION}`, pid),
  )) {
    if (!m.requiresAck || !m.to) continue;
    // A managed agent answers through its run; an open run is reported on its own.
    if (m.taskId && m.to.kind === 'agent' && openRuns.has(`${m.taskId}:${m.to.id}`)) continue;
    const t = m.taskId ? byId.get(m.taskId) : undefined;
    if (t && DONE.has(t.state)) continue;
    if (Date.parse(now) - Date.parse(m.createdAt) < 10 * 60_000) continue;
    items.push({
      id: `unanswered:${m.id}`,
      kind: 'unanswered',
      severity: 'action',
      title: `${m.kind.replace('_', ' ')} not acknowledged: ${m.subject ?? m.body.slice(0, 80)}`,
      why: `Sent ${m.createdAt.slice(0, 16).replace('T', ' ')} UTC; ${m.delivery.state === 'queued' ? 'the recipient has not retrieved it' : 'retrieved but not acknowledged'}.`,
      responsible: m.to,
      action: `ycs inbox, then ycs ack ${m.id} (or reply)`,
      ...(m.taskId ? { taskId: m.taskId } : {}),
      messageId: m.id,
      since: m.createdAt,
    });
  }

  // Managed runs that need a person. Run text is untrusted: titles come from the task record.
  const day = 24 * 3600_000;
  // A failure needs nobody once the work was requested again or is over. Reviewing is work of its
  // own: it goes on after the task is completed, and each reviewer answers separately.
  const failureStands = (r: Run, state: Task['state'] | undefined) =>
    state !== 'verified' &&
    state !== 'cancelled' &&
    (r.mode === 'review' || state !== 'completed') &&
    !ctx.db.get(
      `SELECT 1 AS x FROM runs later JOIN runs failed ON failed.id = ?
        WHERE later.task_id = failed.task_id AND later.rowid > failed.rowid
          AND later.status != 'cancelled'
          AND ${
            r.mode === 'review'
              ? "json_extract(later.doc, '$.mode') = 'review' AND later.agent_id = failed.agent_id"
              : "coalesce(json_extract(later.doc, '$.mode'), 'task') != 'review'"
          } LIMIT 1`,
      r.id,
    );
  for (const r of docs<Run>(
    ctx.db.all(
      "SELECT doc FROM runs WHERE project_id = ? AND status IN ('awaiting_approval', 'paused', 'failed')",
      pid,
    ),
  )) {
    const t = byId.get(r.taskId);
    const title = t?.title ?? r.taskId;
    const owner: ActorRef = { kind: 'human', id: r.ownerId };
    if (r.status === 'awaiting_approval')
      items.push({
        id: `run_approval:${r.id}`,
        kind: 'run_approval',
        severity: 'action',
        title: `Run waiting for approval: ${title}`,
        why: `${actorKey(r.requestedBy)} asked agent:${r.agent.id} to execute this task on its owner's machine; nothing runs until the owner approves.`,
        responsible: owner,
        action: `Read the task text, then ycs run approve ${r.id} --as-human <you> (or ycs run cancel ${r.id})`,
        taskId: r.taskId,
        since: r.createdAt,
      });
    else if (
      r.status === 'paused' &&
      !(r.pause?.until && ['usage_limit', 'rate_limit'].includes(r.pause.kind))
    )
      items.push({
        id: `run_paused:${r.id}`,
        kind: 'run_paused',
        severity: 'warning',
        title: `Run paused (${r.pause?.kind ?? 'paused'}): ${title}`,
        why: `${(r.pause?.reason ?? '').slice(0, 300)} The provider session is kept; no attempt was consumed.`,
        responsible: owner,
        action:
          r.pause?.kind === 'auth'
            ? `Log the provider CLI in on the worker machine, then ycs run resume ${r.id}`
            : r.pause?.kind === 'unavailable'
              ? `Install or fix the provider CLI on the worker machine, then ycs run resume ${r.id}`
              : `After the provider limit resets, ycs run resume ${r.id}`,
        taskId: r.taskId,
        since: r.updatedAt,
      });
    else if (
      r.status === 'failed' &&
      Date.parse(now) - Date.parse(r.updatedAt) < 7 * day &&
      failureStands(r, t?.state)
    )
      items.push({
        id: `run_failed:${r.id}`,
        kind: 'run_failed',
        severity: 'warning',
        title: `Run failed: ${title}`,
        why: `${r.lastError ? `${r.lastError.kind}: ${r.lastError.message}` : 'failed'} after ${r.attempts} of ${r.maxAttempts} attempts.`,
        responsible: r.requestedBy,
        action: `ycs run show ${r.id}; request a new run if still needed`,
        taskId: r.taskId,
        since: r.updatedAt,
      });
  }

  // Optional filter: what this participant is expected to do.
  let out = items;
  if (query.for) {
    const who = parseActorKey(query.for);
    out = items.filter((x) => x.responsible && actorKey(x.responsible) === actorKey(who));
  }
  out.sort(
    (a, b) =>
      SEV[a.severity] - SEV[b.severity] ||
      ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
      a.since.localeCompare(b.since),
  );
  return {
    projectId: pid,
    generatedAt: now,
    items: out,
    ...(query.task ? { task: briefing(ctx, pid, query.task) } : {}),
  };
}

function briefing(
  ctx: Ctx,
  projectId: string,
  taskId: string,
): NonNullable<CoordinationSummary['task']> {
  const task = getTaskRecord(ctx, taskId);
  if (task.projectId !== projectId) throw invalid('task belongs to another project');
  const claim = activeClaimForTask(ctx, task.id);
  const terms = new Set(titleTerms(`${task.title} ${claim?.intent ?? ''}`));
  const evidence = new Map(
    docs<EvidenceRef>(ctx.db.all('SELECT doc FROM evidence WHERE project_id = ?', projectId)).map(
      (e) => [e.id, e],
    ),
  );
  const decisions = docs<ProjectDecision>(
    ctx.db.all("SELECT doc FROM decisions WHERE project_id = ? AND status = 'active'", projectId),
  );
  const score = (d: ProjectDecision) =>
    d.taskId === task.id
      ? 100
      : titleTerms(`${d.title} ${d.tags.join(' ')}`).filter((t) => terms.has(t)).length;
  const support = (ids: string[]) => {
    const linked = ids.map((i) => evidence.get(i)).filter((e): e is EvidenceRef => !!e);
    if (!linked.length) return 'no evidence' as const;
    return linked.some((e) => e.provenance.source !== 'agent_reported')
      ? ('verified' as const)
      : ('agent-reported' as const);
  };
  const relevant = decisions
    .map((d) => ({ d, s: score(d) }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s)
    .slice(0, 12);
  const failed = [
    ...docs<Handoff>(ctx.db.all('SELECT doc FROM handoffs WHERE task_id = ?', task.id)).flatMap(
      (h) =>
        h.failedApproaches.map((text) => ({ text, source: 'handoff' as const, at: h.createdAt })),
    ),
    ...relevant
      .filter((x) => x.d.kind === 'rejected_approach')
      .map((x) => ({
        text: `${x.d.title}: ${x.d.body.slice(0, 300)}`,
        source: 'decision' as const,
        at: x.d.createdAt,
      })),
  ];
  return {
    task,
    claim,
    decisions: relevant.map(({ d }) => ({
      id: d.id,
      kind: d.kind,
      title: d.title,
      support: support(d.evidenceIds),
      linked: d.taskId === task.id,
    })),
    failedApproaches: failed.slice(0, 50),
  };
}
