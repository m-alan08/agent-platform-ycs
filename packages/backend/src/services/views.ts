import {
  type ActivityEvent,
  type Agent,
  type CoordinationSignal,
  type Message,
  type Overview,
  type ProjectContext,
  type ReviewRequest,
  type ReviewResult,
  actorKey,
} from '@ycs/protocol';
import { computeSignals } from '@ycs/coordination';
import { NEEDS_ATTENTION, expireMessages } from '@ycs/messaging';
import { listDecisions, listHandoffs } from '@ycs/memory';
import { type Ctx, docs, iso, parseActorKey, resolveProject, projectScope } from '@ycs/storage';
import { listAgents, listSessions } from './agents';
import { activeClaims, ownerActivity } from './claims';
import { judgedOwnTask, reviewFreshness, reviewsOwnWork, taskChanges } from './freshness';
import { listEvents } from './events';
import { decidingResult, projectTasks, verificationFor } from './tasks';
import { listProjects, listRepositories } from './workspace';

/**
 * What another AI read of a chat's changes is the chat's own, and shown there: it is no work of the
 * project that waits for somebody.
 */
const NOT_OF_CHAT = 'id NOT IN (SELECT review_id FROM chat_reviews)';

const OPEN = new Set(['unassigned', 'assigned', 'in_progress', 'blocked', 'review_requested']);

/** Open tasks whose latest approving independent review is outdated. */
function outdatedApprovals(ctx: Ctx, projectId: string) {
  const out = new Map<string, { reviewId: string; reason: string }>();
  const rows = ctx.db.all<{ doc: string }>(
    `SELECT r.doc FROM reviews r JOIN tasks t ON t.id = r.task_id
     WHERE r.project_id = ? AND r.status = 'completed' AND t.state NOT IN ('verified','cancelled')
       AND r.id NOT IN (SELECT review_id FROM chat_reviews)
     ORDER BY r.created_at`,
    projectId,
  );
  const latest = new Map<string, ReviewRequest>();
  for (const r of docs<ReviewRequest>(rows)) {
    const changes = taskChanges(ctx, r.taskId!);
    if (reviewsOwnWork(r, changes)) continue;
    const results = docs<ReviewResult>(
      ctx.db.all('SELECT doc FROM review_results WHERE review_id = ? ORDER BY created_at', r.id),
    );
    const res = decidingResult(results);
    if (res?.verdict !== 'approve') latest.delete(r.taskId!);
    else if (!judgedOwnTask(ctx, r, res.createdAt, changes)) latest.set(r.taskId!, r);
  }
  for (const [taskId, r] of latest) {
    // A re-review is already pending: nothing more to ask for.
    if (
      ctx.db.get(
        "SELECT 1 AS x FROM reviews WHERE task_id = ? AND status IN ('requested','in_review')",
        taskId,
      )
    )
      continue;
    const f = reviewFreshness(r, taskChanges(ctx, taskId));
    if (f.status === 'outdated')
      out.set(taskId, { reviewId: r.id, reason: f.reason ?? 'newer changes' });
  }
  return out;
}

export function coordinationSignals(ctx: Ctx, projectId: string): CoordinationSignal[] {
  expireMessages(ctx); // an expired request is no longer unanswered
  const reads = new Map(
    ctx.db
      .all<{ agent_id: string; at: string }>(
        'SELECT agent_id, at FROM context_reads WHERE project_id = ?',
        projectId,
      )
      .map((r) => [r.agent_id, r.at]),
  );
  // Managed runs answer their delegations and work in a scratch directory: their tasks are
  // reported through the run (summary, Runs page), not as unanswered or undeclared work.
  const runRows = ctx.db.all<{ task_id: string; agent_id: string }>(
    "SELECT task_id, agent_id FROM runs WHERE project_id = ? AND status IN ('awaiting_approval', 'queued', 'running', 'paused')",
    projectId,
  );
  const runTasks = new Set(runRows.map((r) => r.task_id));
  const runPairs = new Set(runRows.map((r) => `${r.task_id}:${r.agent_id}`));
  const signals = computeSignals({
    projectId,
    now: ctx.now(),
    claims: activeClaims(ctx, projectId),
    ownerActivity: ownerActivity(ctx, projectId),
    outdatedReviews: outdatedApprovals(ctx, projectId),
    // Those of the project's workspace: another organization's agent must not lend its name here.
    agents: docs<Agent>(
      ctx.db.all(
        'SELECT doc FROM agents WHERE workspace_id IS (SELECT workspace_id FROM projects WHERE id = ?)',
        projectId,
      ),
    ),
    sessions: listSessions(ctx, { projectId, active: true }),
    fileEvents: docs<ActivityEvent>(
      ctx.db.all(
        "SELECT doc FROM events WHERE project_id = ? AND type IN ('files_changed','commit_created') ORDER BY occurred_at DESC LIMIT 2000",
        projectId,
      ),
    ),
    tasks: projectTasks(ctx, projectId),
    pendingMessages: docs<Message>(
      ctx.db.all(`SELECT doc FROM messages WHERE project_id = ? AND ${NEEDS_ATTENTION}`, projectId),
    ).filter(
      (m) => !(m.taskId && m.to?.kind === 'agent' && runPairs.has(`${m.taskId}:${m.to.id}`)),
    ),
    reviews: docs<ReviewRequest>(
      ctx.db.all(`SELECT doc FROM reviews WHERE project_id = ? AND ${NOT_OF_CHAT}`, projectId),
    ),
    contextReads: reads,
  });
  return signals.filter(
    (x) =>
      !(
        x.kind === 'unclaimed_work' &&
        x.subjects.some((sub) => sub.type === 'task' && runTasks.has(sub.id))
      ),
  );
}

export function projectContext(ctx: Ctx, project: string, forActor?: string): ProjectContext {
  const p = resolveProject(ctx, project);
  expireMessages(ctx);
  const openTasks = projectTasks(ctx, p.id)
    .filter((t) => OPEN.has(t.state))
    .map((t) => ({ ...t, verification: verificationFor(ctx, t) }));
  const decisions = listDecisions(ctx, { projectId: p.id });
  const out: ProjectContext = {
    project: p,
    repositories: listRepositories(ctx, p.id),
    claims: activeClaims(ctx, p.id),
    activeAgents: listAgents(ctx, { projectId: p.id }).filter((a) => a.connection !== 'ended'),
    openTasks,
    decisions: decisions.filter(
      (d) => d.kind === 'architecture' || d.kind === 'implementation' || d.kind === 'convention',
    ),
    knownIssues: decisions.filter((d) => d.kind === 'known_issue'),
    rejectedApproaches: decisions.filter((d) => d.kind === 'rejected_approach'),
    recentHandoffs: listHandoffs(ctx, { projectId: p.id, limit: 20 }),
    pendingReviews: docs<ReviewRequest>(
      ctx.db.all(
        `SELECT doc FROM reviews WHERE project_id = ? AND status IN ('requested','in_review')
           AND ${NOT_OF_CHAT}`,
        p.id,
      ),
    ),
    signals: [],
    generatedAt: iso(ctx),
  };
  if (forActor) {
    const who = parseActorKey(forActor);
    out.yourPendingMessages = docs<Message>(
      ctx.db.all(
        `SELECT doc FROM messages WHERE project_id = ? AND recipient = ? AND ${NEEDS_ATTENTION} ORDER BY created_at`,
        p.id,
        actorKey(who),
      ),
    );
    out.yourTasks = openTasks.filter((t) => t.assignee && actorKey(t.assignee) === actorKey(who));
    if (who.kind === 'agent') {
      ctx.db.run(
        'INSERT INTO context_reads (agent_id, project_id, at) VALUES (?, ?, ?) ON CONFLICT(agent_id, project_id) DO UPDATE SET at = excluded.at',
        who.id,
        p.id,
        iso(ctx),
      );
    }
  }
  out.signals = coordinationSignals(ctx, p.id);
  return out;
}

export function overview(
  ctx: Ctx,
  dataMode: 'live' | 'demo',
  filter: { projectId?: string; provider?: string; developerId?: string },
): Overview {
  expireMessages(ctx);
  const projects = listProjects(ctx);
  const scoped = filter.projectId ? projects.filter((p) => p.id === filter.projectId) : projects;
  let agents = listAgents(ctx, {
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    ...(filter.provider ? { provider: filter.provider } : {}),
  });
  if (filter.developerId) agents = agents.filter((a) => a.agent.developerId === filter.developerId);
  const agentIds = new Set(agents.map((a) => a.agent.id));
  const tasks = scoped.flatMap((p) => projectTasks(ctx, p.id));
  const signals = scoped.flatMap((p) => coordinationSignals(ctx, p.id));
  const recentEvents = listEvents(ctx, {
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    limit: 60,
  }).filter((e) => !(filter.provider || filter.developerId) || agentIds.has(e.agentId));
  const projectIds = new Set(scoped.map((p) => p.id));
  // Narrowed to the project before LIMIT: a busy project must not hide a quiet one's messages.
  const scope = projectScope(ctx.db);
  const recentMessages = docs<Message>(
    ctx.db.all(
      `SELECT doc FROM messages WHERE ${scope.sql} ${filter.projectId ? 'AND project_id = ?' : ''}
       ORDER BY created_at DESC, rowid DESC LIMIT 30`,
      ...scope.params,
      ...(filter.projectId ? [filter.projectId] : []),
    ),
  ).filter((m) => projectIds.has(m.projectId));
  const pending = ctx.db
    .all<{ project_id: string }>(`SELECT project_id FROM messages WHERE ${NEEDS_ATTENTION}`)
    .filter((r) => projectIds.has(r.project_id)).length;
  const reviewsPending = ctx.db
    .all<{ project_id: string }>(
      `SELECT project_id FROM reviews WHERE status IN ('requested','in_review') AND ${NOT_OF_CHAT}`,
    )
    .filter((r) => projectIds.has(r.project_id)).length;
  return {
    projects,
    agents,
    counts: {
      agentsOnline: agents.filter((a) => a.connection === 'online').length,
      agentsTotal: agents.length,
      tasksActive: tasks.filter((t) => OPEN.has(t.state)).length,
      tasksBlocked: tasks.filter((t) => t.state === 'blocked').length,
      messagesPending: pending,
      reviewsPending,
    },
    signals,
    recentEvents,
    recentMessages,
    dataMode,
    generatedAt: iso(ctx),
  };
}
