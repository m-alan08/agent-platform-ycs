/**
 * (1.10.0) The team page: every person the caller may see, their agents and what those work on.
 * Who is included is decided by role (`visibleDeveloperIds`); what a project's records show is
 * still decided by project sharing, so work elsewhere appears as private. An owner has every
 * project of the workspace (1.11.0), so nothing is private to them.
 */
import {
  type Agent,
  type AgentSession,
  type Handoff,
  type Project,
  type Task,
  type TeamAgent,
  type TeamHandoff,
  type TeamOverview,
} from '@ycs/protocol';
import {
  type Ctx,
  type Principal,
  accessibleProjectIds,
  doc,
  docs,
  iso,
  listMembers,
} from '@ycs/storage';
import { CONNECTION_RANK, withConnection } from './agents';
import { presence, workerSeen } from './presence';
import { currentUsage } from './usage';

const HANDOFFS_PER_PERSON = 5;

export function teamOverview(ctx: Ctx, p: Principal): TeamOverview {
  const shared = accessibleProjectIds(ctx.db, p)!;
  return {
    people: listMembers(ctx.db, p).map((m) => {
      const agents = docs<Agent>(
        ctx.db.all(
          'SELECT doc FROM agents WHERE developer_id = ? AND workspace_id = ? ORDER BY rowid',
          m.developerId,
          p.workspaceId,
        ),
      );
      return {
        ...m,
        agents: agents.map((a) => teamAgent(ctx, a, shared)),
        recentHandoffs: recentHandoffs(ctx, agents, shared),
      };
    }),
    generatedAt: iso(ctx),
  };
}

/** Read across projects on purpose: that an agent is busy shows, what with does not. */
function teamAgent(ctx: Ctx, a: Agent, shared: Set<string>): TeamAgent {
  const session = docs<AgentSession>(
    ctx.db.all('SELECT doc FROM sessions WHERE agent_id = ? ORDER BY started_at DESC', a.id),
  )
    .map((s) => withConnection(ctx, s))
    .sort((x, y) => CONNECTION_RANK[x.connection] - CONNECTION_RANK[y.connection])[0];
  const connection = presence(ctx, a.id, session?.connection ?? 'ended');
  const here = connection === 'online' || connection === 'stale';
  const usage = currentUsage(ctx, a.id);
  const inHand = docs<Task>(
    ctx.db.all(
      `SELECT doc FROM tasks WHERE assignee = ? AND state IN ('in_progress','blocked','assigned')
       ORDER BY CASE state WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 ELSE 2 END, updated_at DESC`,
      `agent:${a.id}`,
    ),
  );
  const task = inHand.find((t) => here && t.id === session?.currentTaskId) ?? inHand[0];
  const running = !!ctx.db.get(
    "SELECT 1 AS x FROM runs WHERE agent_id = ? AND status = 'running' LIMIT 1",
    a.id,
  );
  const reported = here ? session!.reportedStatus : 'idle';
  return {
    id: a.id,
    displayName: a.displayName,
    provider: a.provider,
    ...(a.app ? { app: a.app } : {}),
    origin: a.origin,
    status:
      usage?.state === 'limited'
        ? 'limited'
        : usage?.state === 'near'
          ? 'near_limit'
          : reported === 'blocked' || task?.state === 'blocked'
            ? 'blocked'
            : running || reported === 'working' || reported === 'reviewing'
              ? 'working'
              : 'idle',
    connection,
    lastSeenAt: workerSeen(ctx, a.id) ? iso(ctx) : (session?.lastHeartbeatAt ?? null),
    usage,
    currentTask: !task
      ? null
      : !shared.has(task.projectId)
        ? { private: true }
        : {
            private: false,
            id: task.id,
            title: task.title,
            state: task.state,
            projectName: doc<Project>(
              ctx.db.get('SELECT doc FROM projects WHERE id = ?', task.projectId),
            )!.name,
          },
  };
}

function recentHandoffs(ctx: Ctx, agents: Agent[], shared: Set<string>): TeamHandoff[] {
  const names = new Map(agents.map((a) => [a.id, a.displayName]));
  const name = (ref: { kind: string; id: string }) =>
    names.get(ref.id) ??
    doc<{ displayName: string }>(
      ctx.db.get(
        `SELECT doc FROM ${ref.kind === 'agent' ? 'agents' : 'developers'} WHERE id = ?`,
        ref.id,
      ),
    )?.displayName ??
    ref.id;
  return docs<Handoff>(
    ctx.db.all(
      `SELECT doc FROM handoffs WHERE json_extract(doc, '$.from.id') IN (SELECT value FROM json_each(?1))
          OR json_extract(doc, '$.to.id') IN (SELECT value FROM json_each(?1))
       ORDER BY created_at DESC, rowid DESC LIMIT ?2`,
      JSON.stringify([...names.keys()]),
      HANDOFFS_PER_PERSON,
    ),
  ).map((h) =>
    !shared.has(h.projectId)
      ? { private: true, id: h.id, createdAt: h.createdAt }
      : {
          private: false,
          id: h.id,
          taskId: h.taskId,
          taskTitle: doc<Task>(ctx.db.get('SELECT doc FROM tasks WHERE id = ?', h.taskId))!.title,
          from: h.from,
          fromName: name(h.from),
          to: h.to ?? null,
          toName: h.to ? name(h.to) : null,
          automatic: h.trigger === 'usage_limit',
          source: h.provenance.source,
          nextAction: h.nextAction,
          createdAt: h.createdAt,
        },
  );
}
