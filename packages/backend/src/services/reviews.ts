import {
  type EvidenceRef,
  type Handoff,
  type HumanApproval,
  type Repository,
  type ReviewDetail,
  type ReviewRequest,
  type ReviewResult,
  type Run,
  CreateHandoffRequest,
  CancelReviewRequest,
  CreateReviewRequest,
  HumanApprovalRequest,
  RecordEvidenceRequest,
  ResolveFindingRequest,
  SubmitReviewResultRequest,
  actorKey,
  newId,
  requiresFix,
  sameActor,
} from '@ycs/protocol';
import { assertNoSecrets, notifyActor } from '@ycs/messaging';
import {
  type Ctx,
  assertActor,
  conflict,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
  projectScope,
  chatScope,
} from '@ycs/storage';
import { tellReview } from './channel-events';
import { assertMayApprove, assertMayTest, assertWorksOn, personOf } from './ownership';
import { assertAtWork, assertNotStopped, duringRun, stopNow } from './after-stop';
import { isToStop, leaseLost } from './runs';
import { assignTask, getTaskRecord, transition, verifiedWorkerRun } from './tasks';
import {
  judgedOwnTask,
  firstRecords,
  implementationHead,
  recordNamed,
  recordedBefore,
  recordedStamp,
  reviewFreshness,
  reviewSuperseded,
  reviewsOwnWork,
  sameSha,
  taskChanges,
  workOn,
  workedBefore,
} from './freshness';

/** Requested fixes (blocker/major) across a review's results that have no resolution yet. */
function openFixes(r: ReviewRequest, results: ReviewResult[]) {
  const out: Array<{ result: ReviewResult; index: number }> = [];
  for (const res of results)
    res.findings.forEach((f, index) => {
      if (!requiresFix(f)) return;
      const resolved = (r.findingResolutions ?? []).some(
        (x) => x.resultId === res.id && x.index === index,
      );
      if (!resolved) out.push({ result: res, index });
    });
  return out;
}

/** The message body limit (`SendMessageRequest.body`). */
const MESSAGE_MAX = 20_000;

/** Earlier reviews of the same task: their requested fixes and how the implementer answered. */
function priorReviewSummary(ctx: Ctx, taskId: string, budget: number): string {
  const lines: string[] = [];
  for (const r of docs<ReviewRequest>(
    ctx.db.all(
      "SELECT doc FROM reviews WHERE task_id = ? AND status = 'completed' ORDER BY created_at",
      taskId,
    ),
  )) {
    const results = docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', r.id),
    );
    for (const res of results)
      res.findings.forEach((f, i) => {
        if (!requiresFix(f)) return;
        const fix = (r.findingResolutions ?? []).find(
          (x) => x.resultId === res.id && x.index === i,
        );
        lines.push(
          `- [${f.severity}] ${f.summary.slice(0, 160)} → ${fix ? `${fix.status}${fix.commit ? ` in ${fix.commit.slice(0, 7)}` : ''}: ${fix.note}` : '**no response yet**'}`,
        );
      });
  }
  if (!lines.length) return '';
  // The newest matter most and are kept; the message has a size limit, and a long history must
  // not make the next review impossible to request.
  const head =
    "\n\n**Requested fixes from earlier reviews** (implementer's responses are agent-reported; please confirm):";
  const omitted = (n: number) => `\n- … ${n} earlier one(s) omitted; see the task for its reviews`;
  let room = budget - head.length - omitted(lines.length).length;
  const kept: string[] = [];
  for (const line of lines.reverse()) {
    if (line.length + 1 > room) break;
    room -= line.length + 1;
    kept.unshift(line);
  }
  const left = lines.length - kept.length;
  if (budget < head.length + omitted(left).length) return '';
  return `${head}${left ? omitted(left) : ''}${kept.map((l) => `\n${l}`).join('')}`;
}

export function recordEvidence(ctx: Ctx, input: unknown): EvidenceRef {
  const req = RecordEvidenceRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    assertNoSecrets({ ref: req.ref, summary: req.summary, command: req.test?.command });
    const task = req.taskId ? getTaskRecord(ctx, req.taskId) : undefined;
    if (task && task.projectId !== project.id) throw invalid('task belongs to another project');
    // Anybody may leave a note. A commit becomes the task's current one.
    if (task && req.kind === 'commit')
      assertWorksOn(ctx, task.id, req.as, 'record a commit for it');
    else if (task && (req.kind === 'test_run' || req.source === 'observed'))
      assertMayTest(ctx, task.id, req.as);
    if (req.kind === 'test_run' && !req.test)
      throw invalid('test_run evidence requires a "test" outcome');
    const work = req.kind === 'commit' || req.kind === 'test_run' || req.source === 'observed';
    if (task && !req.leaseToken && (req.via === 'worker' || work))
      assertNotStopped(ctx, task.id, req.as, req.via);
    const workerRunId = task
      ? verifiedWorkerRun(ctx, task.id, req.as, req.via, req.leaseToken)
      : undefined;
    const during = task && !workerRunId ? duringRun(ctx, task.id, req.as) : null;
    const first = req.kind === 'commit' ? recordedBefore(ctx, project.id, req.ref, req.as) : null;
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
      ...(workerRunId ? { workerRunId } : {}),
      ...(during ? { duringRunId: during } : {}),
      ...(first ? { firstRecorded: first } : {}),
      recordedAt: req.taskId ? recordedStamp(ctx, req.taskId) : iso(ctx),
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
    if (ev.kind === 'commit') recordNamed(ctx, ev, req.as);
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
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  const all = where.join(' AND ');
  // The newest, and whatever a decision or handoff of the project cites, however old: without it a
  // reader would call a decision unsupported although its evidence is on record.
  const cited = filter.projectId
    ? `OR id IN (SELECT value FROM decisions d, json_each(d.doc, '$.evidenceIds') WHERE d.project_id = ?
         UNION SELECT value FROM handoffs h, json_each(h.doc, '$.evidenceIds') WHERE h.project_id = ?)`
    : '';
  return docs<EvidenceRef>(
    ctx.db.all(
      `SELECT doc FROM evidence WHERE ${all} AND (rowid IN (
         SELECT rowid FROM evidence WHERE ${all} ORDER BY recorded_at DESC LIMIT 200) ${cited})
       ORDER BY recorded_at DESC`,
      ...params,
      ...params,
      ...(filter.projectId ? [filter.projectId, filter.projectId] : []),
    ),
  );
}

const bullets = (title: string, items: string[]) =>
  items.length ? `\n**${title}:**\n${items.map((i) => `- ${i}`).join('\n')}` : '';

export function insertHandoff(ctx: Ctx, h: Handoff): void {
  ctx.db.run(
    'INSERT INTO handoffs (id, project_id, task_id, created_at, doc) VALUES (?, ?, ?, ?, ?)',
    h.id,
    h.projectId,
    h.taskId,
    h.createdAt,
    JSON.stringify(h),
  );
}

/** The handoff as its receiver reads it; the next action goes in the message's `tail`. */
export const handoffBody = (h: Handoff): string =>
  `**Handoff** \`${h.id}\` for task \`${h.taskId}\`\n\n${h.progress}` +
  (h.branch ? `\n\n**Branch:** ${h.branch}${h.commit ? ` @ ${h.commit}` : ''}` : '') +
  bullets('Completed', h.completedSteps) +
  bullets('Remaining', h.remainingWork) +
  bullets('Open decisions', h.openDecisions ?? []) +
  bullets('Known issues', h.knownIssues) +
  bullets('Failed approaches', h.failedApproaches) +
  bullets('Relevant files', h.relevantFiles);

export function createHandoff(ctx: Ctx, input: unknown): Handoff {
  const req = CreateHandoffRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (req.to) assertActor(ctx, req.to);
    const task = getTaskRecord(ctx, req.taskId);
    assertWorksOn(ctx, task.id, req.as, 'hand it over');
    assertNoSecrets({
      progress: req.progress,
      nextAction: req.nextAction,
      lists: [
        ...req.completedSteps,
        ...req.remainingWork,
        ...req.knownIssues,
        ...req.failedApproaches,
        ...req.openDecisions,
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
      ...(req.openDecisions.length ? { openDecisions: req.openDecisions } : {}),
      evidenceIds: req.evidenceIds,
      nextAction: req.nextAction,
      provenance: {
        source: req.as.kind === 'human' ? 'human_entered' : 'agent_reported',
        reportedBy: req.as,
        via: req.via,
      },
      createdAt: iso(ctx),
    };
    insertHandoff(ctx, h);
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
      notifyActor(ctx, {
        project: task.projectId,
        as: req.as,
        to: req.to,
        kind: 'handoff',
        subject: `Handoff: ${task.title}`,
        body: handoffBody(h),
        tail: `\n\n**Recommended next action:** ${h.nextAction}`,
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

/**
 * A person had the changes of their chat read. Such a review quotes the chat, so it is as private as
 * the chat: nothing of it goes to an inbox, the project's channel or a list for the project.
 */
const isOfChat = (ctx: Ctx, reviewId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM chat_reviews WHERE review_id = ?', reviewId);

/** SQL condition on a review id column: not one of a chat that the caller does not read. */
function chatReviewScope(column = 'id'): { sql: string; params: string[] } {
  const whose = chatScope('c.owner_id');
  return {
    sql: `${column} NOT IN (SELECT v.review_id FROM chat_reviews v JOIN chats c ON c.id = v.chat_id
            WHERE NOT (${whose.sql}))`,
    params: whose.params,
  };
}

/**
 * `ofChat` is set by the server's own code only: a person has the changes of their chat read. The
 * chat goes on as it was, so its task is not sent to review. The AI that reads is told in its run,
 * and the chat shows what it found: no message, and no news for the project.
 */
export function createReview(
  ctx: Ctx,
  input: unknown,
  source: { ofChat?: true } = {},
): ReviewRequest {
  const req = CreateReviewRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    assertActor(ctx, req.reviewer);
    assertNoSecrets({ requirements: req.requirements });
    const task = req.taskId ? getTaskRecord(ctx, req.taskId) : undefined;
    if (task && task.projectId !== project.id) throw invalid('task belongs to another project');
    if (task) assertWorksOn(ctx, task.id, req.as, 'have it reviewed');
    const implementer = req.implementer ?? task?.assignee ?? req.as;
    assertActor(ctx, implementer);
    if (sameActor(implementer, req.reviewer)) {
      throw invalid('reviewer must be independent of the implementer');
    }
    // The request's own word about the implementer is not enough: the records must not contradict it.
    // A person may still ask the assignee to review a commit that nobody has recorded yet.
    if (task) {
      const changes = taskChanges(ctx, task.id);
      const others = changes.some(
        (c) =>
          c.sha &&
          (!req.commit || sameSha(c.sha, req.commit)) &&
          c.by &&
          !sameActor(c.by, req.reviewer),
      );
      const elsewhere = req.commit ? firstRecords(ctx, project.id, req.commit) : [];
      if (
        reviewsOwnWork(req, changes, elsewhere) ||
        (req.as.kind === 'agent' && sameActor(task.assignee, req.reviewer) && !others)
      )
        throw invalid(
          'reviewer must be independent of the implementer: they are assigned to this task or recorded its commit. If somebody else made the commit, let them record it first.',
        );
      if (workedBefore(workOn(ctx, task.id, changes), req.reviewer))
        throw invalid(
          'reviewer must be independent: they worked on this task themself before it went to somebody else. Ask another agent or a person.',
        );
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
      ...(task?.acceptanceCriteria?.length ? { acceptanceCriteria: task.acceptanceCriteria } : {}),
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
    if (task && task.state === 'in_progress' && !source.ofChat)
      transition(ctx, task, 'review_requested', req.as, `review ${r.id}`);
    const before =
      `**Review request** \`${r.id}\`${task ? ` for task \`${task.id}\`` : ''}\n\n${r.requirements}` +
      (r.acceptanceCriteria?.length
        ? `\n\n**Acceptance criteria**\n${r.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
        : '') +
      (r.branch ? `\n\n**Branch:** ${r.branch}${r.commit ? ` @ ${r.commit}` : ''}` : '') +
      (r.commit ? '' : '\n\n_No commit named: this review cannot be pinned to exact code._') +
      bullets('Changed files', r.changedFiles);
    const after = `\n\nSubmit findings with POST /v1/reviews/${r.id}/results.`;
    if (source.ofChat) return r;
    notifyActor(ctx, {
      project: project.id,
      as: req.as,
      to: req.reviewer,
      kind: 'review_request',
      subject: `Review requested${task ? `: ${task.title}` : ''}`,
      body:
        before +
        (task ? priorReviewSummary(ctx, task.id, MESSAGE_MAX - before.length - after.length) : ''),
      tail: after,
      ...(task ? { taskId: task.id } : {}),
      reviewRequestId: r.id,
      correlationId: r.correlationId,
      via: req.via,
    });
    ctx.emit('review.created', project.id, r.id);
    tellReview(ctx, r, 'open');
    return r;
  });
}

/** Somebody asks for a review over the API. The server's own steps ask with `createReview`. */
export function requestReview(ctx: Ctx, input: unknown): ReviewRequest {
  const { taskId, as, via } = CreateReviewRequest.parse(input);
  return ctx.db.tx(() => {
    if (taskId) assertNotStopped(ctx, taskId, as, via);
    return createReview(ctx, input);
  });
}

/**
 * A review run delivers one verdict. A worker that lost its lease may still try to deliver its own
 * after another worker did, or after the run was cancelled or given up: the verdict already
 * recorded stands and is returned, and a run that ended without one takes none.
 */
function workerVerdict(ctx: Ctx, reviewId: string): ReviewResult | undefined {
  const earlier = docs<ReviewResult>(
    ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', reviewId),
  ).find((r) => r.provenance.via === 'worker');
  if (earlier) return earlier;
  const runs = reviewRuns(ctx, reviewId);
  if (runs.length && runs.every((r) => ENDED.includes(r.status) || isToStop(ctx, r)))
    throw invalid('the review run was cancelled or has ended; its verdict is not taken');
  return undefined;
}
const ENDED = ['succeeded', 'failed', 'cancelled'];

const reviewRuns = (ctx: Ctx, reviewId: string): Run[] =>
  docs<Run>(
    ctx.db.all(
      "SELECT doc FROM runs WHERE json_extract(doc, '$.workspace.reviewRequestId') = ?",
      reviewId,
    ),
  );

/**
 * Once a run of this review was stopped or is past its limit, only the lease of another one brings its
 * verdict: what comes without can be that of the stopped one, whatever it calls itself. Who says that
 * they are a worker needs a run that is under way as well, and a lease also after a pause.
 */
function assertVerdictOf(
  ctx: Ctx,
  reviewId: string,
  { leaseToken, via }: { leaseToken?: string | undefined; via: string },
): void {
  const runs = reviewRuns(ctx, reviewId);
  if (leaseToken) {
    // One that was asked to stop has its lease until its worker ends.
    if (
      !runs.some(
        (r) => r.status === 'running' && !isToStop(ctx, r) && r.lease?.token === leaseToken,
      )
    )
      throw leaseLost();
  } else if (via === 'worker' && runs.length) assertAtWork(ctx, runs);
  else if (runs.some((r) => stopNow(ctx, r)))
    throw invalid(
      'a run of this review was stopped, so its reviewer does not answer it any more. Ask for the review again.',
    );
}

/**
 * Asked for in an earlier version, which did not see that its reviewer had recorded a commit of the task
 * before. They hear it at once. What was recorded since is known when a review is asked for; a verdict
 * that turns out to be on own work after that is kept, and does not count.
 */
function assertNotOwnWork(ctx: Ctx, review: ReviewRequest, said: string): void {
  if (!review.taskId) return;
  const changes = taskChanges(ctx, review.taskId);
  const before = changes.some((c) =>
    c.first?.some((f) => !f.n && sameActor(f.by, review.reviewer)),
  );
  if (before && judgedOwnTask(ctx, review, said, changes))
    throw invalid(
      'reviewer must be independent of the implementer: they recorded a commit of this task before, or nothing tells who was first. Ask another agent or a person.',
    );
}

export function submitReviewResult(ctx: Ctx, reviewId: string, input: unknown): ReviewResult {
  const req = SubmitReviewResultRequest.parse(input);
  return ctx.db.tx(() => {
    const review = getReviewRecord(ctx, reviewId);
    if (!sameActor(review.reviewer, req.as))
      throw forbidden('only the assigned reviewer may submit results');
    if (review.status === 'cancelled') throw invalid('review was cancelled');
    if (req.via === 'worker' || req.leaseToken) {
      const earlier = workerVerdict(ctx, review.id);
      if (earlier) return earlier;
    }
    assertVerdictOf(ctx, review.id, req);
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
    const now = review.taskId ? recordedStamp(ctx, review.taskId) : iso(ctx);
    if (req.verdict === 'approve') assertNotOwnWork(ctx, review, now);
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
      if (
        task.state === 'review_requested' &&
        !reviewSuperseded(review, taskChanges(ctx, review.taskId))
      )
        transition(ctx, task, 'in_progress', req.as, `changes requested in ${result.id}`);
    }
    const fresh = review.taskId
      ? reviewFreshness(review, taskChanges(ctx, review.taskId))
      : { status: 'current' as const, latestCommit: null };
    const counts = req.findings.reduce<Record<string, number>>(
      (a, f) => ((a[f.severity] = (a[f.severity] ?? 0) + 1), a),
      {},
    );
    if (isOfChat(ctx, review.id)) {
      if (review.taskId) ctx.emit('task.updated', review.projectId, review.taskId);
      return result;
    }
    notifyActor(ctx, {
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
                (f, i) =>
                  `${i}. **${f.severity}**${requiresFix(f) ? ' (fix requested)' : ''}${f.file ? ` \`${f.file}${f.line ? `:${f.line}` : ''}\`` : ''}: ${f.summary}`,
              )
              .join('\n')
          : ''),
      tail:
        (req.findings.some(requiresFix)
          ? `\n\nRespond to each requested fix: \`ycs review resolve ${review.id} --result ${result.id} --finding <n> --status fixed|wont_fix|disputed --note "…" [--commit <sha>]\`, then request a re-review of the fixing commit.`
          : '') +
        (fresh.status === 'outdated'
          ? `\n\n⚠ This review is **outdated** (${fresh.reason}). It does not verify the newer changes.`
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
    const verdicts = {
      approve: 'approved',
      request_changes: 'changes',
      comment: 'commented',
    } as const;
    tellReview(ctx, review, verdicts[req.verdict], req.findings.length);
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
      // Still in review while another request is open.
      const open = ctx.db.get(
        "SELECT 1 AS x FROM reviews WHERE task_id = ? AND status IN ('requested','in_review')",
        review.taskId,
      );
      if (task.state === 'review_requested' && !open)
        transition(ctx, task, 'in_progress', req.as, `review ${review.id} cancelled`);
    }
    if (isOfChat(ctx, review.id)) return updated;
    notifyActor(ctx, {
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
    tellReview(ctx, review, 'cancelled');
    return updated;
  });
}

export function getReview(ctx: Ctx, id: string): ReviewDetail {
  const r = getReviewRecord(ctx, id);
  const results = docs<ReviewResult>(
    ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', id),
  );
  return {
    ...r,
    freshness: r.taskId
      ? reviewFreshness(r, taskChanges(ctx, r.taskId))
      : { status: r.commit ? 'current' : 'unpinned', latestCommit: r.commit ?? null },
    openFixes: openFixes(r, results).length,
    results,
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
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  const whose = chatReviewScope();
  where.push(whose.sql);
  params.push(...whose.params);
  const all = where.join(' AND ');
  // The newest, and every one still waiting for its reviewer, however old.
  return docs<ReviewRequest>(
    ctx.db.all(
      `SELECT doc FROM reviews WHERE ${all} AND (status NOT IN ('completed', 'cancelled') OR rowid IN (
         SELECT rowid FROM reviews WHERE ${all} ORDER BY created_at DESC LIMIT 200))
       ORDER BY created_at DESC`,
      ...params,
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
    if (req.taskId && review && review.taskId !== req.taskId)
      throw invalid(
        `review ${review.id} is not about task ${req.taskId}: approve one or the other`,
      );
    const taskId = req.taskId ?? review?.taskId;
    const task = taskId ? getTaskRecord(ctx, taskId) : undefined;
    if (task) assertMayApprove(ctx, task.id, req.as);
    else if (!sameActor(personOf(ctx, review!.requestedBy), req.as))
      throw forbidden(
        'this review belongs to whoever asked for it: only that person can approve it',
      );
    const projectId = task?.projectId ?? review!.projectId;
    // Bind the approval to the implementation as it is now (1.7.0). When the person names the
    // commit they looked at, it must still be the current one.
    const head = task ? implementationHead(taskChanges(ctx, task.id)) : null;
    if (req.commit && (!head || !sameSha(head.sha!, req.commit)))
      throw conflict(
        head
          ? `the implementation is now at ${head.sha!.slice(0, 10)}, not ${req.commit.slice(0, 10)}: review the current change before approving`
          : `the task records no implementation commit; ${req.commit.slice(0, 10)} cannot be approved for it`,
        { latestCommit: head?.sha ?? null },
      );
    const a: HumanApproval = {
      schemaVersion: 1,
      id: newId('approval'),
      projectId,
      ...(task ? { taskId: task.id } : {}),
      ...(review ? { reviewRequestId: review.id } : {}),
      approvedBy: req.as,
      ...(req.note ? { note: req.note } : {}),
      ...(head ? { commit: head.sha! } : {}),
      createdAt: task ? recordedStamp(ctx, task.id) : iso(ctx),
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

/** The implementer (or requester) answers one finding. Agent-reported; a re-review confirms it. */
export function resolveFinding(ctx: Ctx, reviewId: string, input: unknown): ReviewDetail {
  const req = ResolveFindingRequest.parse(input);
  return ctx.db.tx(() => {
    const review = getReviewRecord(ctx, reviewId);
    if (!sameActor(review.implementer, req.as) && !sameActor(review.requestedBy, req.as))
      throw forbidden('only the implementer or requester responds to findings');
    // Their answer is what the next reviewer is told. Whoever gave the task away answers no more.
    if (review.taskId) assertWorksOn(ctx, review.taskId, req.as, 'answer findings about it');
    const result = doc<ReviewResult>(
      ctx.db.get(
        'SELECT doc FROM review_results WHERE id = ? AND review_id = ?',
        req.resultId,
        review.id,
      ),
    );
    if (!result) throw notFound('review result', req.resultId);
    if (!result.findings[req.index]) throw invalid(`result has no finding #${req.index}`);
    assertNoSecrets({ note: req.note });
    const resolution = {
      resultId: result.id,
      index: req.index,
      status: req.status,
      ...(req.commit ? { commit: req.commit } : {}),
      note: req.note,
      by: req.as,
      at: iso(ctx),
    };
    const updated: ReviewRequest = {
      ...review,
      findingResolutions: [
        ...(review.findingResolutions ?? []).filter(
          (x) => !(x.resultId === result.id && x.index === req.index),
        ),
        resolution,
      ],
      updatedAt: resolution.at,
    };
    ctx.db.run('UPDATE reviews SET doc = ? WHERE id = ?', JSON.stringify(updated), review.id);
    // No message per finding (noise): the re-review request lists every response for the reviewer.
    ctx.emit('review.updated', review.projectId, review.id);
    return getReview(ctx, review.id);
  });
}
