import {
  type ActivityEvent,
  type Agent,
  type CoordinationSignal,
  type Message,
  type Overview,
  type ProjectContext,
  type ReviewRequest,
  actorKey,
} from '@ycs/protocol';
import { computeSignals } from '@ycs/coordination';
import { NEEDS_ATTENTION } from '@ycs/messaging';
import { listDecisions, listHandoffs } from '@ycs/memory';
import { type Ctx, docs, iso, parseActorKey, resolveProject } from '@ycs/storage';
import { listAgents, listSessions } from './agents';
import { activeClaims } from './claims';
import { listEvents } from './events';
import { listTasks } from './tasks';
import { listProjects, listRepositories } from './workspace';

const OPEN = new Set(['unassigned', 'assigned', 'in_progress', 'blocked', 'review_requested']);

export function coordinationSignals(ctx: Ctx, projectId: string): CoordinationSignal[] {
  const reads = new Map(
    ctx.db
      .all<{ agent_id: string; at: string }>(
        'SELECT agent_id, at FROM context_reads WHERE project_id = ?',
        projectId,
      )
      .map((r) => [r.agent_id, r.at]),
  );
  return computeSignals({
    projectId,
    now: ctx.now(),
    claims: activeClaims(ctx, projectId),
    agents: docs<Agent>(ctx.db.all('SELECT doc FROM agents')),
    sessions: listSessions(ctx, { projectId, active: true }),
    fileEvents: docs<ActivityEvent>(
      ctx.db.all(
        "SELECT doc FROM events WHERE project_id = ? AND type IN ('files_changed','commit_created') ORDER BY occurred_at DESC LIMIT 2000",
        projectId,
      ),
    ),
    tasks: listTasks(ctx, { projectId, limit: 500 }),
    pendingMessages: docs<Message>(
      ctx.db.all(`SELECT doc FROM messages WHERE project_id = ? AND ${NEEDS_ATTENTION}`, projectId),
    ),
    reviews: docs<ReviewRequest>(
      ctx.db.all('SELECT doc FROM reviews WHERE project_id = ?', projectId),
    ),
    contextReads: reads,
  });
}

export function projectContext(ctx: Ctx, project: string, forActor?: string): ProjectContext {
  const p = resolveProject(ctx, project);
  const tasks = listTasks(ctx, { projectId: p.id, limit: 500 });
  const decisions = listDecisions(ctx, { projectId: p.id });
  const out: ProjectContext = {
    project: p,
    repositories: listRepositories(ctx, p.id),
    claims: activeClaims(ctx, p.id),
    activeAgents: listAgents(ctx, { projectId: p.id }).filter((a) => a.currentSession),
    openTasks: tasks.filter((t) => OPEN.has(t.state)),
    decisions: decisions.filter(
      (d) => d.kind === 'architecture' || d.kind === 'implementation' || d.kind === 'convention',
    ),
    knownIssues: decisions.filter((d) => d.kind === 'known_issue'),
    rejectedApproaches: decisions.filter((d) => d.kind === 'rejected_approach'),
    recentHandoffs: listHandoffs(ctx, { projectId: p.id, limit: 20 }),
    pendingReviews: docs<ReviewRequest>(
      ctx.db.all(
        "SELECT doc FROM reviews WHERE project_id = ? AND status IN ('requested','in_review')",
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
    out.yourTasks = tasks.filter(
      (t) => t.assignee && actorKey(t.assignee) === actorKey(who) && OPEN.has(t.state),
    );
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
  const projects = listProjects(ctx);
  const scoped = filter.projectId ? projects.filter((p) => p.id === filter.projectId) : projects;
  let agents = listAgents(ctx, {
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    ...(filter.provider ? { provider: filter.provider } : {}),
  });
  if (filter.developerId) agents = agents.filter((a) => a.agent.developerId === filter.developerId);
  const agentIds = new Set(agents.map((a) => a.agent.id));
  const tasks = scoped.flatMap((p) => listTasks(ctx, { projectId: p.id, limit: 500 }));
  const signals = scoped.flatMap((p) => coordinationSignals(ctx, p.id));
  const recentEvents = listEvents(ctx, {
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    limit: 60,
  }).filter((e) => !(filter.provider || filter.developerId) || agentIds.has(e.agentId));
  const projectIds = new Set(scoped.map((p) => p.id));
  const recentMessages = docs<Message>(
    ctx.db.all('SELECT doc FROM messages ORDER BY created_at DESC LIMIT 30'),
  ).filter((m) => projectIds.has(m.projectId));
  const pending = ctx.db
    .all<{ project_id: string }>(`SELECT project_id FROM messages WHERE ${NEEDS_ATTENTION}`)
    .filter((r) => projectIds.has(r.project_id)).length;
  const reviewsPending = ctx.db
    .all<{ project_id: string }>(
      "SELECT project_id FROM reviews WHERE status IN ('requested','in_review')",
    )
    .filter((r) => projectIds.has(r.project_id)).length;
  return {
    projects,
    agents,
    counts: {
      agentsOnline: agents.filter((a) => a.currentSession?.connection === 'online').length,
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
