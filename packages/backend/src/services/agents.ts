import {
  type ActivityEvent,
  type Agent,
  type AgentSession,
  type AgentSummary,
  type Developer,
  type RegisterAgentResponse,
  type Repository,
  HeartbeatRequest,
  RegisterAgentRequest,
  SessionQuery,
  connectionStateFor,
  newId,
} from '@ycs/protocol';
import { pendingCountFor } from '@ycs/messaging';
import {
  type Ctx,
  AppError,
  conflict,
  currentPrincipal,
  forbidden,
  grantProject,
  issueCredential,
  membershipSource,
  doc,
  docs,
  iso,
  notFound,
  resolveProject,
  projectScope,
  visibleDeveloperIds,
} from '@ycs/storage';
import { presence } from './presence';
import { upsertDeveloper } from './workspace';

/** Sessions are stored without `connection`; it is derived from heartbeat recency on every read. */
export function withConnection(ctx: Ctx, s: AgentSession): AgentSession {
  return {
    ...s,
    connection: connectionStateFor(s.lastHeartbeatAt, s.endedAt, ctx.now().getTime()),
  };
}

function saveSession(ctx: Ctx, s: AgentSession) {
  ctx.db.run(
    'UPDATE sessions SET last_heartbeat_at = ?, ended_at = ?, doc = ? WHERE id = ?',
    s.lastHeartbeatAt,
    s.endedAt ?? null,
    JSON.stringify(s),
    s.id,
  );
}

export function getSession(ctx: Ctx, id: string): AgentSession {
  const s = doc<AgentSession>(ctx.db.get('SELECT doc FROM sessions WHERE id = ?', id));
  if (!s) throw notFound('session', id);
  return withConnection(ctx, s);
}

export function getAgent(ctx: Ctx, id: string): Agent {
  const a = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', id));
  if (!a) throw notFound('agent', id);
  return a;
}

/** Record a server-derived lifecycle event so timelines show session boundaries. */
function lifecycleEvent(ctx: Ctx, s: AgentSession, type: 'session_started' | 'session_ended') {
  const ev: ActivityEvent = {
    schemaVersion: 1,
    id: newId('event'),
    eventKey: `system:${type}:${s.id}:${Date.now()}`,
    projectId: s.projectId,
    sessionId: s.id,
    agentId: s.agentId,
    occurredAt: iso(ctx),
    receivedAt: iso(ctx),
    data: { type },
    provenance: {
      source: 'system_derived',
      reportedBy: { kind: 'system', id: 'system' },
      via: 'backend',
    },
    redacted: false,
  };
  ctx.db.run(
    'INSERT INTO events (id, session_id, event_key, agent_id, project_id, task_id, type, occurred_at, doc) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)',
    ev.id,
    s.id,
    ev.eventKey,
    s.agentId,
    s.projectId,
    type,
    ev.occurredAt,
    JSON.stringify(ev),
  );
}

export function registerAgent(ctx: Ctx, input: unknown): RegisterAgentResponse {
  const req = RegisterAgentRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.session.project);
    const developer = upsertDeveloper(ctx, req.developer);
    let repository: Repository | undefined;
    if (req.session.repository) {
      repository = doc<Repository>(
        ctx.db.get(
          'SELECT doc FROM repositories WHERE project_id = ? AND name = ?',
          project.id,
          req.session.repository,
        ),
      );
      if (!repository) {
        throw new AppError(
          'project_not_allowed',
          `Repository "${req.session.repository}" is not registered in project "${project.slug}".`,
          404,
        );
      }
    }

    let agent = doc<Agent>(
      ctx.db.get('SELECT doc FROM agents WHERE agent_key = ?', req.agent.agentKey),
    );
    const principal = currentPrincipal();
    if (principal?.kind === 'agent' && (!agent || agent.id !== principal.agentId)) {
      throw forbidden(
        'an agent credential can only start sessions for its own agent; register new agents with a developer credential',
      );
    }
    if (agent) {
      if (agent.developerId !== developer.id) {
        throw conflict(`agentKey "${req.agent.agentKey}" belongs to another developer`);
      }
      if (principal) {
        const { workspace_id: at } = ctx.db.get<{ workspace_id: string | null }>(
          'SELECT workspace_id FROM agents WHERE id = ?',
          agent.id,
        )!;
        if (at && at !== principal.workspaceId)
          throw conflict(
            `agentKey "${req.agent.agentKey}" is in use in another organization; use a different key`,
          );
        if (!at)
          ctx.db.run(
            'UPDATE agents SET workspace_id = ? WHERE id = ?',
            principal.workspaceId,
            agent.id,
          );
      }
      if (agent.origin !== req.agent.origin) {
        throw conflict(
          `agentKey "${req.agent.agentKey}" is registered with origin "${agent.origin}"; use a different key`,
        );
      }
      agent = {
        ...agent,
        provider: req.agent.provider,
        ...(req.agent.app ? { app: req.agent.app } : {}),
        displayName: req.agent.displayName,
        capabilities: req.agent.capabilities,
        ...(req.agent.machine ? { machine: req.agent.machine } : {}),
      };
      ctx.db.run(
        'UPDATE agents SET provider = ?, doc = ? WHERE id = ?',
        agent.provider,
        JSON.stringify(agent),
        agent.id,
      );
    } else {
      agent = {
        schemaVersion: 1,
        id: newId('agent'),
        agentKey: req.agent.agentKey,
        provider: req.agent.provider,
        ...(req.agent.app ? { app: req.agent.app } : {}),
        developerId: developer.id,
        displayName: req.agent.displayName,
        origin: req.agent.origin,
        ...(req.agent.machine ? { machine: req.agent.machine } : {}),
        capabilities: req.agent.capabilities,
        createdAt: iso(ctx),
      };
      ctx.db.run(
        'INSERT INTO agents (id, agent_key, developer_id, provider, doc, workspace_id) VALUES (?, ?, ?, ?, ?, ?)',
        agent.id,
        agent.agentKey,
        developer.id,
        agent.provider,
        JSON.stringify(agent),
        principal?.workspaceId ?? null,
      );
    }

    const now = iso(ctx);
    // An owner sees every project, but an agent works only where its person takes part: bringing
    // one is taking part.
    if (principal?.kind === 'human')
      grantProject(
        ctx.db,
        project.id,
        developer.id,
        null, // naming themselves would make them the project's creator (setProjectAccess)
        now,
        membershipSource(ctx.db, principal),
      );
    let session: AgentSession | undefined;
    let resumed = false;
    if (req.session.providerSessionRef) {
      session = doc<AgentSession>(
        ctx.db.get(
          'SELECT doc FROM sessions WHERE agent_id = ? AND provider_session_ref = ? AND project_id = ? AND ended_at IS NULL',
          agent.id,
          req.session.providerSessionRef,
          project.id,
        ),
      );
    }
    if (session) {
      resumed = true;
      session = {
        ...session,
        lastHeartbeatAt: now,
        reportedStatus: req.session.status,
        ...(req.session.branch ? { branch: req.session.branch } : {}),
        ...(req.session.worktree ? { worktree: req.session.worktree } : {}),
        ...(req.session.note ? { statusNote: req.session.note } : {}),
      };
      saveSession(ctx, session);
    } else {
      session = {
        schemaVersion: 1,
        id: newId('session'),
        agentId: agent.id,
        projectId: project.id,
        ...(repository ? { repositoryId: repository.id } : {}),
        ...(req.session.branch ? { branch: req.session.branch } : {}),
        ...(req.session.worktree ? { worktree: req.session.worktree } : {}),
        ...(req.session.providerSessionRef
          ? { providerSessionRef: req.session.providerSessionRef }
          : {}),
        startedAt: now,
        lastHeartbeatAt: now,
        reportedStatus: req.session.status,
        ...(req.session.note ? { statusNote: req.session.note } : {}),
        connection: 'online',
      };
      ctx.db.run(
        'INSERT INTO sessions (id, agent_id, project_id, provider_session_ref, started_at, last_heartbeat_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)',
        session.id,
        agent.id,
        project.id,
        req.session.providerSessionRef ?? null,
        now,
        now,
        JSON.stringify(session),
      );
      lifecycleEvent(ctx, session, 'session_started');
    }
    ctx.emit('agent.registered', project.id, agent.id);
    // Shared servers: a developer credential registering an agent mints a credential for that
    // agent, scoped to this project, returned once. The agent then acts only as itself.
    const credential =
      principal?.kind === 'human'
        ? issueCredential(ctx.db, {
            kind: 'agent',
            workspaceId: principal.workspaceId,
            developerId: principal.developerId,
            agentId: agent.id,
            label: `${agent.agentKey} @ ${project.slug}`,
            projectScope: [project.id],
            nowIso: now,
          })
        : undefined;
    return {
      agent,
      developer,
      session: withConnection(ctx, session),
      project,
      resumed,
      ...(credential
        ? {
            credential: {
              id: credential.credential.id,
              token: credential.token,
              projectScope: [project.id],
            },
          }
        : {}),
    };
  });
}

export function heartbeat(ctx: Ctx, sessionId: string, input: unknown): AgentSession {
  const req = HeartbeatRequest.parse(input);
  return ctx.db.tx(() => {
    const s = getSession(ctx, sessionId);
    if (s.endedAt) throw conflict('session has ended; register again to start a new session');
    if (
      req.currentTaskId &&
      !ctx.db.get(
        'SELECT 1 AS x FROM tasks WHERE id = ? AND project_id = ?',
        req.currentTaskId,
        s.projectId,
      )
    ) {
      throw notFound('task in this project', req.currentTaskId);
    }
    const next: AgentSession = {
      ...s,
      lastHeartbeatAt: iso(ctx),
      reportedStatus: req.status,
      ...(req.branch ? { branch: req.branch } : {}),
    };
    if (req.note !== undefined) next.statusNote = req.note;
    if (req.currentTaskId === null) delete next.currentTaskId;
    else if (req.currentTaskId) next.currentTaskId = req.currentTaskId;
    saveSession(ctx, next);
    ctx.emit('session.updated', s.projectId, s.id);
    return withConnection(ctx, next);
  });
}

export function endSession(ctx: Ctx, sessionId: string): AgentSession {
  return ctx.db.tx(() => {
    const s = getSession(ctx, sessionId);
    if (s.endedAt) return s;
    const next: AgentSession = { ...s, endedAt: iso(ctx), reportedStatus: 'idle' };
    saveSession(ctx, next);
    lifecycleEvent(ctx, next, 'session_ended');
    ctx.emit('session.updated', s.projectId, s.id);
    return withConnection(ctx, next);
  });
}

/** Sessions the caller may see: other people's are withheld on a shared server (1.10.0). */
export function visibleSessions(ctx: Ctx, query: unknown): AgentSession[] {
  const visible = visibleDeveloperIds(ctx.db);
  const all = listSessions(ctx, query);
  return visible ? all.filter((s) => visible.has(getAgent(ctx, s.agentId).developerId)) : all;
}

/** For the server's own use (signals, summaries): not narrowed to whom the caller may see. */
export function listSessions(ctx: Ctx, query: unknown): AgentSession[] {
  const q = SessionQuery.parse(query);
  const where: string[] = [];
  const params: string[] = [];
  if (q.projectId) {
    where.push('project_id = ?');
    params.push(q.projectId);
  }
  if (q.agentId) {
    where.push('agent_id = ?');
    params.push(q.agentId);
  }
  if (q.active) where.push('ended_at IS NULL');
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  return docs<AgentSession>(
    ctx.db.all(
      `SELECT doc FROM sessions WHERE ${where.join(' AND ')} ORDER BY started_at DESC`,
      ...params,
    ),
  ).map((s) => withConnection(ctx, s));
}

export const CONNECTION_RANK = { online: 0, stale: 1, offline: 2, ended: 3 } as const;

export function summarizeAgent(ctx: Ctx, agent: Agent, projectId?: string): AgentSummary {
  const developer = doc<Developer>(
    ctx.db.get('SELECT doc FROM developers WHERE id = ?', agent.developerId),
  )!;
  const all = listSessions(ctx, { agentId: agent.id, ...(projectId ? { projectId } : {}) });
  const sessions = all.slice(0, 10);
  // The best-connected open session, then the newest: one that crashed without ending must not
  // make an agent look offline while an older session is still working.
  const currentSession =
    all
      .filter((s) => !s.endedAt)
      .sort((a, b) => CONNECTION_RANK[a.connection] - CONNECTION_RANK[b.connection])[0] ?? null;
  const connection = presence(ctx, agent.id, currentSession?.connection ?? 'ended');
  const visible = visibleDeveloperIds(ctx.db);
  if (visible && !visible.has(agent.developerId)) {
    // Enough to address a teammate's agent and to see whether it is there; nothing about its work.
    const { machine: _machine, ...known } = agent;
    return {
      agent: known,
      developer,
      sessions: [],
      currentSession: null,
      pendingInbox: 0,
      openTasks: 0,
      lastActivityAt: null,
      recentFiles: [],
      latestTest: null,
      connection,
      restricted: true,
    };
  }
  const actor = { kind: 'agent', id: agent.id } as const;
  // Everything below is derived from the agent's records, which can span projects.
  const scope = projectScope(ctx.db);
  const openTasks =
    ctx.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tasks WHERE assignee = ? AND state NOT IN ('completed','verified','cancelled') AND " +
        scope.sql,
      `agent:${agent.id}`,
      ...scope.params,
    )?.n ?? 0;
  const recent = docs<ActivityEvent>(
    ctx.db.all(
      `SELECT doc FROM events WHERE agent_id = ? AND ${scope.sql} ORDER BY occurred_at DESC LIMIT 100`,
      agent.id,
      ...scope.params,
    ),
  );
  const files: string[] = [];
  for (const e of recent) {
    const fs =
      e.data.type === 'files_changed'
        ? e.data.files
        : e.data.type === 'commit_created'
          ? (e.data.files ?? [])
          : [];
    for (const f of fs) if (!files.includes(f)) files.push(f);
    if (files.length >= 12) break;
  }
  const testEv = recent.find((e) => e.data.type === 'test_run');
  const latestTest =
    testEv && testEv.data.type === 'test_run'
      ? { ...testEv.data.test, at: testEv.occurredAt, source: testEv.provenance.source }
      : null;
  const lastActivityAt =
    recent.find((e) => e.provenance.source !== 'system_derived')?.occurredAt ?? null;
  return {
    agent,
    developer,
    sessions,
    currentSession,
    pendingInbox: pendingCountFor(ctx, actor),
    openTasks,
    lastActivityAt,
    recentFiles: files.slice(0, 12),
    latestTest,
    connection,
  };
}

export function listAgents(
  ctx: Ctx,
  filter: { projectId?: string; provider?: string } = {},
): AgentSummary[] {
  const principal = currentPrincipal();
  let agents = principal
    ? docs<Agent>(
        ctx.db.all(
          `SELECT a.doc FROM agents a JOIN workspace_members m
             ON m.developer_id = a.developer_id AND m.workspace_id = a.workspace_id
            WHERE a.workspace_id = ? ORDER BY a.rowid`,
          principal.workspaceId,
        ),
      )
    : docs<Agent>(ctx.db.all('SELECT doc FROM agents ORDER BY rowid'));
  if (filter.provider) agents = agents.filter((a) => a.provider === filter.provider);
  if (filter.projectId) {
    const inProject = new Set(
      ctx.db
        .all<{ agent_id: string }>(
          'SELECT DISTINCT agent_id FROM sessions WHERE project_id = ?',
          filter.projectId,
        )
        .map((r) => r.agent_id),
    );
    agents = agents.filter((a) => inProject.has(a.id));
  }
  return agents
    .map((a) => summarizeAgent(ctx, a, filter.projectId))
    .sort(
      (a, b) =>
        CONNECTION_RANK[a.connection ?? 'ended'] - CONNECTION_RANK[b.connection ?? 'ended'] ||
        a.agent.displayName.localeCompare(b.agent.displayName),
    );
}
