/**
 * AIs that answer wherever their person takes part: the one on a cloud computer (1.16.0), and those
 * that the Agentycs app runs on a person's own computer (1.18.0). Each has one key for all of its
 * projects, and the server keeps it in every project its person can use.
 */
import {
  type Agent,
  type OwnAiKey,
  type OwnAiRequest,
  type RegisterAgentRequest,
  type Run,
  OwnAiRequest as OwnAi,
} from '@ycs/protocol';
import {
  type Ctx,
  type Principal,
  accessibleProjectIds,
  conflict,
  doc,
  docs,
  forbidden,
  issueCredential,
  iso,
  notFound,
  requestScope,
} from '@ycs/storage';
import { registerAgent } from './agents';
import { MANAGED_RUNS, cancelRun, completeRun, getRunRecord, resumeRun } from './runs';
import { itWorks } from './working';

type Entry = RegisterAgentRequest['agent'];

/** Its person, as far as they may still act in that organization. */
export function personOf(
  ctx: Ctx,
  workspaceId: string,
  developerId: string,
): Principal | undefined {
  const m = ctx.db.get<{ role: Principal['role'] }>(
    'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
    workspaceId,
    developerId,
  );
  return (
    m && {
      kind: 'human',
      credentialId: '',
      workspaceId,
      developerId,
      role: m.role,
      agentId: null,
      projectScope: null,
    }
  );
}

/** Enters it in the projects where it is missing. Returns its id: null when there is no project. */
export function enlist(
  ctx: Ctx,
  p: Principal,
  entry: Entry,
  agentId: string | null,
  via: 'cloud' | 'app',
): string | null {
  const { db } = ctx;
  const { handle } = doc<{ handle: string }>(
    db.get('SELECT doc FROM developers WHERE id = ?', p.developerId),
  )!;
  const missing = [...accessibleProjectIds(db, p)!].filter(
    (id) =>
      !agentId ||
      !db.get(
        'SELECT 1 AS x FROM sessions WHERE agent_id = ? AND project_id = ? AND ended_at IS NULL',
        agentId,
        id,
      ),
  );
  for (const project of missing) {
    const r = requestScope.run(p, () =>
      registerAgent(ctx, {
        agent: entry,
        developer: { handle },
        session: { project, status: 'idle' },
        via,
      }),
    );
    // It has one key for all of its projects, and only that computer ever sees it.
    db.run('DELETE FROM credentials WHERE id = ?', r.credential!.id);
    agentId = r.agent.id;
  }
  return agentId;
}

export const revokeKeys = (ctx: Ctx, agentId: string) =>
  ctx.db.run(
    'UPDATE credentials SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL',
    iso(ctx),
    agentId,
  );

const runsOf = (ctx: Ctx, agentId: string, where: string) =>
  docs<Run>(ctx.db.all(`SELECT doc FROM runs WHERE agent_id = ? AND ${where}`, agentId));

/** Signed in again: what stopped for that goes on. */
export function goOn(ctx: Ctx, agentId: string, developerId: string): void {
  const as = { kind: 'human' as const, id: developerId };
  itWorks(ctx, agentId);
  for (const r of runsOf(ctx, agentId, "status = 'paused'"))
    if (r.pause?.kind === 'auth')
      requestScope.exit(() => resumeRun(ctx, r.id, { as, note: 'signed in again' }));
}

/** It answers no more. It stays in what it wrote, and is offered nowhere. */
export function retire(ctx: Ctx, agentId: string, developerId: string, note: string): void {
  const { db } = ctx;
  const as = { kind: 'human' as const, id: developerId };
  db.tx(() => {
    revokeKeys(ctx, agentId);
    const agent = doc<Agent>(db.get('SELECT doc FROM agents WHERE id = ?', agentId))!;
    agent.capabilities = agent.capabilities.filter((c) => c !== MANAGED_RUNS);
    db.run('UPDATE agents SET doc = ? WHERE id = ?', JSON.stringify(agent), agentId);
    db.run(
      `UPDATE sessions SET ended_at = ?1, doc = json_set(doc, '$.endedAt', ?1)
        WHERE agent_id = ?2 AND ended_at IS NULL`,
      iso(ctx),
      agentId,
    );
    for (const r of runsOf(ctx, agentId, "status IN ('queued', 'running', 'paused')"))
      requestScope.exit(() => {
        const left = cancelRun(ctx, r.id, { as, note });
        // Nobody is there to stop it, so it ends here.
        if (left.status === 'running')
          completeRun(ctx, r.id, {
            as: { kind: 'agent', id: agentId },
            leaseToken: getRunRecord(ctx, r.id).lease!.token!,
            outcome: 'cancelled',
            message: note,
          });
      });
  });
}

// --- the AIs of the app (1.18.0)

/** Keys of agents that only the server hands out: whoever took one first would keep its person out. */
export const RESERVED_KEYS = ['cloud:', 'app:'];

const KINDS: Record<OwnAiRequest['ai'], Pick<Entry, 'provider' | 'app' | 'displayName'>> = {
  claude: { provider: 'claude-code', displayName: 'Claude' },
  codex: { provider: 'codex', displayName: 'ChatGPT' },
  gemini: { provider: 'other', app: 'gemini', displayName: 'Gemini' },
  grok: { provider: 'other', app: 'grok', displayName: 'Grok' },
  cursor: { provider: 'other', app: 'cursor', displayName: 'Cursor' },
};
const CAPABILITIES = ['inbox', 'tasks', 'reviews', MANAGED_RUNS];

function onlyPerson(p: Principal) {
  if (p.kind !== 'human') throw forbidden('only a person can add or remove their AIs');
}

/** The same AI on the same computer again gets a new key, and what waited for a sign-in goes on. */
export function addOwnAi(ctx: Ctx, p: Principal, input: unknown): OwnAiKey {
  onlyPerson(p);
  const { ai, computer } = OwnAi.parse(input);
  const { db } = ctx;
  return db.tx(() => {
    const entry: Entry = {
      agentKey: `app:${p.workspaceId}:${p.developerId}:${computer.id}:${ai}`,
      ...KINDS[ai],
      origin: 'live',
      machine: computer.name,
      capabilities: CAPABILITIES,
    };
    const had = doc<Agent>(db.get('SELECT doc FROM agents WHERE agent_key = ?', entry.agentKey));
    const agentId = enlist(ctx, p, entry, had?.id ?? null, 'app');
    if (!agentId) throw conflict('Connect a repository first.');
    if (had)
      db.run(
        'UPDATE agents SET doc = ? WHERE id = ?',
        JSON.stringify({ ...had, ...entry }),
        agentId,
      );
    revokeKeys(ctx, agentId);
    const { credential, token } = issueCredential(db, {
      kind: 'agent',
      workspaceId: p.workspaceId,
      developerId: p.developerId,
      agentId,
      label: `${entry.displayName} on ${computer.name}`,
      nowIso: iso(ctx),
    });
    goOn(ctx, agentId, p.developerId);
    return { agentId, token, credentialId: credential.id, workspaceId: p.workspaceId };
  });
}

/** In any of their organizations: signing out of a computer ends all of its AIs at once. */
export function removeOwnAi(ctx: Ctx, p: Principal, agentId: string): { removed: true } {
  onlyPerson(p);
  const agent = doc<Agent>(
    ctx.db.get("SELECT doc FROM agents WHERE id = ? AND agent_key LIKE 'app:%'", agentId),
  );
  if (agent?.developerId !== p.developerId) throw notFound('AI', agentId);
  retire(ctx, agentId, p.developerId, 'its person disconnected it');
  return { removed: true };
}

/** Somebody joined a project, or a new one is there: their AIs answer in it too. */
export function enlistOwnAis(ctx: Ctx): void {
  const rows = ctx.db.all<{ doc: string; workspace_id: string }>(
    `SELECT a.doc, a.workspace_id FROM agents a WHERE a.agent_key LIKE 'app:%' AND EXISTS (
       SELECT 1 FROM credentials c WHERE c.agent_id = a.id AND c.revoked_at IS NULL)`,
  );
  for (const row of rows) {
    const agent = doc<Agent>(row)!;
    const p = personOf(ctx, row.workspace_id, agent.developerId);
    if (!p) continue; // their keys ended with the membership
    ctx.db.tx(() =>
      enlist(
        ctx,
        p,
        {
          agentKey: agent.agentKey,
          provider: agent.provider,
          ...(agent.app ? { app: agent.app } : {}),
          displayName: agent.displayName,
          origin: agent.origin,
          ...(agent.machine ? { machine: agent.machine } : {}),
          capabilities: agent.capabilities,
        },
        agent.id,
        'app',
      ),
    );
  }
}
