import {
  type EvidenceRef,
  type Handoff,
  type HumanApproval,
  type Repository,
  type ReviewDetail,
  type ReviewRequest,
  type ReviewResult,
  CreateHandoffRequest,
  CancelReviewRequest,
  CreateReviewRequest,
  HumanApprovalRequest,
  RecordEvidenceRequest,
  SubmitReviewResultRequest,
  actorKey,
  newId,
  sameActor,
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
  notFound,
  resolveProject,
} from '@ycs/storage';
import { assignTask, getTaskRecord, transition } from './tasks';

export function recordEvidence(ctx: Ctx, input: unknown): EvidenceRef {
  const req = RecordEvidenceRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    assertNoSecrets({ ref: req.ref, summary: req.summary, command: req.test?.command });
    if (req.taskId && getTaskRecord(ctx, req.taskId).projectId !== project.id)
      throw invalid('task belongs to another project');
    if (req.kind === 'test_run' && !req.test)
      throw invalid('test_run evidence requires a "test" outcome');
    const source = req.source ?? (req.as.kind === 'human' ? 'human_entered' : 'agent_reported');
    if (source === 'human_entered' && req.as.kind !== 'human')
      throw invalid('human_entered evidence must come from a human');
    const ev: EvidenceRef = {
      schemaVersion: 1,
      id: newId('evidence'),
      projectId: project.id,
      ...(req.taskId ? { taskId: req.taskId } : {}),
      kind: req.kind,
      ref: req.ref,
      summary: req.summary,
      ...(req.test ? { test: req.test } : {}),
      provenance: { source, reportedBy: req.as, via: req.via },
      recordedAt: iso(ctx),
    };
    ctx.db.run(
      'INSERT INTO evidence (id, project_id, task_id, kind, recorded_at, doc) VALUES (?, ?, ?, ?, ?, ?)',
      ev.id,
      project.id,
      req.taskId ?? null,
      ev.kind,
      ev.recordedAt,
      JSON.stringify(ev),
    );
    ctx.emit('evidence.recorded', project.id, ev.id);
    if (req.taskId) ctx.emit('task.updated', project.id, req.taskId);
    return ev;
  });
}

export function listEvidence(
  ctx: Ctx,
  filter: { projectId?: string; taskId?: string },
): EvidenceRef[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.projectId) {
    where.push('project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.taskId) {
    where.push('task_id = ?');
    params.push(filter.taskId);
  }
  return docs<EvidenceRef>(
    ctx.db.all(
      `SELECT doc FROM evidence ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY recorded_at DESC LIMIT 200`,
      ...params,
    ),
  );
}

const bullets = (title: string, items: string[]) =>
  items.length ? `\n**${title}:**\n${items.map((i) => `- ${i}`).join('\n')}` : '';

export function createHandoff(ctx: Ctx, input: unknown): Handoff {
  const req = CreateHandoffRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (req.to) assertActor(ctx, req.to);
    const task = getTaskRecord(ctx, req.taskId);
    assertNoSecrets({
      progress: req.progress,
      nextAction: req.nextAction,
      lists: [
        ...req.completedSteps,
        ...req.remainingWork,
        ...req.knownIssues,
        ...req.failedApproaches,
      ].join('\n'),
    });
    for (const e of req.evidenceIds) {
      if (
        !ctx.db.get(
          'SELECT 1 AS x FROM evidence WHERE id = ? AND project_id = ?',
          e,
          task.projectId,
        )
      )
        throw notFound('evidence', e);
    }
    const h: Handoff = {
      schemaVersion: 1,
      id: newId('handoff'),
      projectId: task.projectId,
      taskId: task.id,
      from: req.as,
      ...(req.to ? { to: req.to } : {}),
      progress: req.progress,
      relevantFiles: req.relevantFiles,
      ...(req.branch ? { branch: req.branch } : {}),
      ...(req.commit ? { commit: req.commit } : {}),
      completedSteps: req.completedSteps,
      remainingWork: req.remainingWork,
      knownIssues: req.knownIssues,
      failedApproaches: req.failedApproaches,
      evidenceIds: req.evidenceIds,
      nextAction: req.nextAction,
      provenance: {
        source: req.as.kind === 'human' ? 'human_entered' : 'agent_reported',
        reportedBy: req.as,
        via: req.via,
      },
      createdAt: iso(ctx),
    };
    ctx.db.run(
      'INSERT INTO handoffs (id, project_id, task_id, created_at, doc) VALUES (?, ?, ?, ?, ?)',
      h.id,
      h.projectId,
      h.taskId,
      h.createdAt,
      JSON.stringify(h),
    );
    if (req.to && req.reassign && !sameActor(task.assignee, req.to)) {
      assignTask(ctx, task.id, {
        as: req.as,
        assignee: req.to,
        note: `handoff ${h.id}`,
        notifyAssignee: false,
        via: req.via,
      });
    }
    if (req.to) {
      sendMessage(ctx, {
        project: task.projectId,
        as: req.as,
        to: req.to,
        kind: 'handoff',
        subject: `Handoff: ${task.title}`,
        body:
          `**Handoff** \`${h.id}\` for task \`${task.id}\`\n\n${h.progress}` +
          (h.branch ? `\n\n**Branch:** ${h.branch}${h.commit ? ` @ ${h.commit}` : ''}` : '') +
          bullets('Completed', h.completedSteps) +
          bullets('Remaining', h.remainingWork) +
          bullets('Known issues', h.knownIssues) +
          bullets('Failed approaches', h.failedApproaches) +
          bullets('Relevant files', h.relevantFiles) +
          `\n\n**Recommended next action:** ${h.nextAction}`,
        taskId: task.id,
        correlationId: task.correlationId,
        via: req.via,
      });
    }
    ctx.emit('handoff.created', h.projectId, h.id);
    return h;
  });
}

function getReviewRecord(ctx: Ctx, id: string): ReviewRequest {
  const r = doc<ReviewRequest>(ctx.db.get('SELECT doc FROM reviews WHERE id = ?', id));
  if (!r) throw notFound('review', id);
  return r;
}

export function createReview(ctx: Ctx, input: unknown): ReviewRequest {
  const req = CreateReviewRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    assertActor(ctx, req.reviewer);
    assertNoSecrets({ requirements: req.requirements });
    const task = req.taskId ? getTaskRecord(ctx, req.taskId) : undefined;
    if (task && task.projectId !== project.id) throw invalid('task belongs to another project');
    const implementer = req.implementer ?? task?.assignee ?? req.as;
    assertActor(ctx, implementer);
    if (sameActor(implementer, req.reviewer)) {
      throw invalid('reviewer must be independent of the implementer');
    }
    let repository: Repository | undefined;
    if (req.repository) {
      repository = doc<Repository>(
        ctx.db.get(
          'SELECT doc FROM repositories WHERE project_id = ? AND name = ?',
          project.id,
          req.repository,
        ),
      );
      if (!repository) throw notFound('repository in this project', req.repository);
    }
    const now = iso(ctx);
    const r: ReviewRequest = {
      schemaVersion: 1,
      id: newId('review'),
      projectId: project.id,
      ...(task ? { taskId: task.id } : {}),
      requestedBy: req.as,
      implementer,
      reviewer: req.reviewer,
      ...(repository ? { repositoryId: repository.id } : {}),
      ...(req.branch ? { branch: req.branch } : {}),
      ...(req.commit ? { commit: req.commit } : {}),
      changedFiles: req.changedFiles,
      requirements: req.requirements,
      status: 'requested',
      correlationId: req.correlationId ?? task?.correlationId ?? newId('correlation'),
      createdAt: now,
      updatedAt: now,
    };
    ctx.db.run(
      'INSERT INTO reviews (id, project_id, task_id, reviewer, status, created_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)',
      r.id,
      project.id,
      r.taskId ?? null,
      actorKey(r.reviewer),
      r.status,
      now,
      JSON.stringify(r),
    );
    if (task && task.state === 'in_progress')
      transition(ctx, task, 'review_requested', req.as, `review ${r.id}`);
    sendMessage(ctx, {
      project: project.id,
      as: req.as,
      to: req.reviewer,
      kind: 'review_request',
      subject: `Review requested${task ? `: ${task.title}` : ''}`,
      body:
        `**Review request** \`${r.id}\`${task ? ` for task \`${task.id}\`` : ''}\n\n${r.requirements}` +
        (r.branch ? `\n\n**Branch:** ${r.branch}${r.commit ? ` @ ${r.commit}` : ''}` : '') +
        bullets('Changed files', r.changedFiles) +
        `\n\nSubmit findings with POST /v1/reviews/${r.id}/results.`,
      ...(task ? { taskId: task.id } : {}),
      reviewRequestId: r.id,
      correlationId: r.correlationId,
      via: req.via,
    });
    ctx.emit('review.created', project.id, r.id);
    return r;
  });
}

export function submitReviewResult(ctx: Ctx, reviewId: string, input: unknown): ReviewResult {
  const req = SubmitReviewResultRequest.parse(input);
  return ctx.db.tx(() => {
    const review = getReviewRecord(ctx, reviewId);
    if (!sameActor(review.reviewer, req.as))
      throw forbidden('only the assigned reviewer may submit results');
    if (review.status === 'cancelled') throw invalid('review was cancelled');
    assertNoSecrets({
      summary: req.summary,
      findings: req.findings.map((f) => f.summary).join('\n'),
    });
    for (const e of req.evidenceIds) {
      if (
        !ctx.db.get(
          'SELECT 1 AS x FROM evidence WHERE id = ? AND project_id = ?',
          e,
          review.projectId,
        )
      )
        throw notFound('evidence', e);
    }
    const now = iso(ctx);
    const result: ReviewResult = {
      schemaVersion: 1,
      id: newId('reviewResult'),
      reviewRequestId: review.id,
      reviewer: req.as,
      verdict: req.verdict,
      summary: req.summary,
      findings: req.findings,
      evidenceIds: req.evidenceIds,
      provenance: {
        source: req.as.kind === 'human' ? 'human_entered' : 'agent_reported',
        reportedBy: req.as,
        via: req.via,
      },
      createdAt: now,
    };
    ctx.db.run(
      'INSERT INTO review_results (id, review_id, created_at, doc) VALUES (?, ?, ?, ?)',
      result.id,
      review.id,
      now,
      JSON.stringify(result),
    );
    const updated: ReviewRequest = { ...review, status: 'completed', updatedAt: now };
    ctx.db.run(
      'UPDATE reviews SET status = ?, doc = ? WHERE id = ?',
      updated.status,
      JSON.stringify(updated),
      review.id,
    );
    if (review.taskId && req.verdict === 'request_changes') {
      const task = getTaskRecord(ctx, review.taskId);
      if (task.state === 'review_requested')
        transition(ctx, task, 'in_progress', req.as, `changes requested in ${result.id}`);
    }
    const counts = req.findings.reduce<Record<string, number>>(
      (a, f) => ((a[f.severity] = (a[f.severity] ?? 0) + 1), a),
      {},
    );
    sendMessage(ctx, {
      project: review.projectId,
      as: req.as,
      to: review.requestedBy,
      kind: 'review_response',
      subject: `Review ${req.verdict.replace('_', ' ')}`,
      body:
        `**Verdict:** ${req.verdict} — ${req.findings.length} finding(s)` +
        (Object.keys(counts).length
          ? ` (${Object.entries(counts)
              .map(([k, v]) => `${v} ${k}`)
              .join(', ')})`
          : '') +
        `\n\n${req.summary}` +
        (req.findings.length
          ? '\n\n' +
            req.findings
              .map(
                (f) =>
                  `- **${f.severity}**${f.file ? ` \`${f.file}${f.line ? `:${f.line}` : ''}\`` : ''}: ${f.summary}`,
              )
              .join('\n')
          : '') +
        '\n\n_An agent review is one signal, not proof of correctness. Human approval is recorded separately._',
      ...(review.taskId ? { taskId: review.taskId } : {}),
      reviewRequestId: review.id,
      correlationId: review.correlationId,
      requiresAck: false,
      via: req.via,
    });
    ctx.emit('review.updated', review.projectId, review.id);
    if (review.taskId) ctx.emit('task.updated', review.projectId, review.taskId);
    return result;
  });
}

export function cancelReview(ctx: Ctx, reviewId: string, input: unknown): ReviewRequest {
  const req = CancelReviewRequest.parse(input);
  return ctx.db.tx(() => {
    const review = getReviewRecord(ctx, reviewId);
    if (!sameActor(review.requestedBy, req.as))
      throw forbidden('only the requester may cancel a review request');
    if (review.status === 'completed' || review.status === 'cancelled') {
      throw invalid(`review is already ${review.status}`);
    }
    const updated: ReviewRequest = { ...review, status: 'cancelled', updatedAt: iso(ctx) };
    ctx.db.run(
      'UPDATE reviews SET status = ?, doc = ? WHERE id = ?',
      'cancelled',
      JSON.stringify(updated),
      review.id,
    );
    if (review.taskId) {
      const task = getTaskRecord(ctx, review.taskId);
      if (task.state === 'review_requested')
        transition(ctx, task, 'in_progress', req.as, `review ${review.id} cancelled`);
    }
    sendMessage(ctx, {
      project: review.projectId,
      as: req.as,
      to: review.reviewer,
      kind: 'status_update',
      subject: 'Review request withdrawn',
      body: `Review request \`${review.id}\` was withdrawn. No action needed.${req.reason ? `\n\nReason: ${req.reason}` : ''}`,
      reviewRequestId: review.id,
      correlationId: review.correlationId,
      requiresAck: false,
      via: req.via,
    });
    ctx.emit('review.updated', review.projectId, review.id);
    return updated;
  });
}

export function getReview(ctx: Ctx, id: string): ReviewDetail {
  const r = getReviewRecord(ctx, id);
  return {
    ...r,
    results: docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', id),
    ),
    approvals: docs<HumanApproval>(
      ctx.db.all('SELECT doc FROM approvals WHERE review_id = ? ORDER BY created_at', id),
    ),
  };
}

export function listReviews(
  ctx: Ctx,
  filter: { projectId?: string; status?: string },
): ReviewDetail[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.projectId) {
    where.push('project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.status) {
    where.push('status = ?');
    params.push(filter.status);
  }
  return docs<ReviewRequest>(
    ctx.db.all(
      `SELECT doc FROM reviews ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 200`,
      ...params,
    ),
  ).map((r) => getReview(ctx, r.id));
}

export function approve(ctx: Ctx, input: unknown): HumanApproval {
  const req = HumanApprovalRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (!req.taskId && !req.reviewRequestId)
      throw invalid('approval needs taskId or reviewRequestId');
    assertNoSecrets({ note: req.note });
    const review = req.reviewRequestId ? getReviewRecord(ctx, req.reviewRequestId) : undefined;
    const taskId = req.taskId ?? review?.taskId;
    const task = taskId ? getTaskRecord(ctx, taskId) : undefined;
    const projectId = task?.projectId ?? review!.projectId;
    const a: HumanApproval = {
      schemaVersion: 1,
      id: newId('approval'),
      projectId,
      ...(task ? { taskId: task.id } : {}),
      ...(review ? { reviewRequestId: review.id } : {}),
      approvedBy: req.as,
      ...(req.note ? { note: req.note } : {}),
      createdAt: iso(ctx),
    };
    ctx.db.run(
      'INSERT INTO approvals (id, project_id, task_id, review_id, created_at, doc) VALUES (?, ?, ?, ?, ?, ?)',
      a.id,
      projectId,
      a.taskId ?? null,
      a.reviewRequestId ?? null,
      a.createdAt,
      JSON.stringify(a),
    );
    if (task) ctx.emit('task.updated', projectId, task.id);
    if (review) ctx.emit('review.updated', projectId, review.id);
    return a;
  });
}
