/**
 * Shared-server identity and access control. In local mode there is no principal and every check
 * here is a no-op, preserving single-machine behaviour. With auth required, the HTTP layer resolves
 * a bearer token to a Principal and runs the request inside `requestScope`, so domain services
 * enforce workspace and project isolation without threading the principal through every call.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import type {
  CredentialInfo,
  Developer,
  SetMemberRequest,
  TeamMember,
  Workspace,
  WorkspaceRole,
} from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { AppError, conflict, forbidden, invalid, notFound } from './context';
import type { Db } from './db';

export interface Principal {
  kind: 'human' | 'agent';
  credentialId: string;
  workspaceId: string;
  developerId: string;
  role: WorkspaceRole;
  agentId: string | null;
  /** null = every project the developer can access. */
  projectScope: string[] | null;
}

export const requestScope = new AsyncLocalStorage<Principal>();
export const currentPrincipal = (): Principal | undefined => requestScope.getStore();

export const unauthorized = (message = 'missing or invalid credential') =>
  new AppError('unauthorized', message, 401);

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');
/** 256-bit random token. Prefix identifies the kind (and lets secret scanning catch leaks). */
export const newToken = (kind: 'human' | 'agent') =>
  `ycs_${kind === 'human' ? 'h' : 'a'}_${randomBytes(32).toString('base64url')}`;

export function authenticate(db: Db, token: string, nowIso: string): Principal {
  if (!/^ycs_[ha]_[A-Za-z0-9_-]{30,}$/.test(token)) throw unauthorized();
  return principalWhere(db, 'c.token_hash = ?', hashSecret(token), nowIso);
}

/** Was this credential ever issued here? One that ended is an old sign-in, not a guess. */
export const isKnownCredential = (db: Db, token: string): boolean =>
  !!db.get('SELECT 1 AS x FROM credentials WHERE token_hash = ?', hashSecret(token));

/** (1.11.0) The caller behind an OAuth access token, whose grant names a credential. */
export const principalForCredential = (db: Db, credentialId: string, nowIso: string): Principal =>
  principalWhere(db, 'c.id = ?', credentialId, nowIso);

function principalWhere(
  db: Db,
  where: 'c.token_hash = ?' | 'c.id = ?',
  value: string,
  nowIso: string,
): Principal {
  const row = db.get<{
    id: string;
    kind: 'human' | 'agent';
    workspace_id: string;
    developer_id: string;
    agent_id: string | null;
    project_scope: string | null;
    revoked_at: string | null;
    expires_at: string | null;
    role: WorkspaceRole | null;
  }>(
    `SELECT c.id, c.kind, c.workspace_id, c.developer_id, c.agent_id, c.project_scope, c.revoked_at,
            c.expires_at, m.role
       FROM credentials c
       LEFT JOIN workspace_members m
         ON m.developer_id = c.developer_id AND m.workspace_id = c.workspace_id
      WHERE ${where}`,
    value,
  );
  if (!row || row.revoked_at || !row.role || (row.expires_at && row.expires_at <= nowIso))
    throw unauthorized();
  db.run('UPDATE credentials SET last_used_at = ? WHERE id = ?', nowIso, row.id);
  return {
    kind: row.kind,
    credentialId: row.id,
    workspaceId: row.workspace_id,
    developerId: row.developer_id,
    role: row.role,
    agentId: row.agent_id,
    projectScope: row.project_scope ? (JSON.parse(row.project_scope) as string[]) : null,
  };
}

/**
 * Project ids the principal can touch, or null when unrestricted (local mode). An owner in person
 * has the whole workspace (1.11.0); everyone else, and every agent (an owner's too), has the
 * projects shared with that person. Access that came from GitHub ends while the platform has been
 * unable to confirm it (`suspended`).
 */
export function accessibleProjectIds(db: Db, p = currentPrincipal()): Set<string> | null {
  if (!p) return null;
  const rows =
    p.kind === 'human' && p.role === 'owner'
      ? db.all<{ project_id: string }>(
          `SELECT pr.id AS project_id FROM projects pr JOIN workspace_members m
             ON m.workspace_id = pr.workspace_id AND m.developer_id = ?
            WHERE pr.workspace_id = ? AND m.role = 'owner'
              AND NOT (m.source = 'github' AND pr.github_state IS 'suspended')`,
          p.developerId,
          p.workspaceId,
        )
      : db.all<{ project_id: string }>(
          `SELECT a.project_id FROM project_access a JOIN projects pr ON pr.id = a.project_id
            WHERE a.developer_id = ? AND pr.workspace_id = ?
              AND NOT (a.source = 'github' AND pr.github_state IS 'suspended')`,
          p.developerId,
          p.workspaceId,
        );
  const ids = rows.map((r) => r.project_id);
  return new Set(p.projectScope ? ids.filter((id) => p.projectScope!.includes(id)) : ids);
}

/**
 * SQL condition on a project id column: only projects the caller may touch (everything in local
 * mode). It belongs in the query itself, before any LIMIT and before any state change: pruning
 * the response afterwards hides records but cannot undo a delivery, a claim or a cut-off list.
 */
export function projectScope(db: Db, column = 'project_id'): { sql: string; params: string[] } {
  const ids = accessibleProjectIds(db);
  if (!ids) return { sql: '1 = 1', params: [] };
  return {
    sql: `${column} IN (SELECT value FROM json_each(?))`,
    params: [JSON.stringify([...ids])],
  };
}

/**
 * (1.26.0) Whose chats the caller reads: their own, as a person or as one of that person's AIs, and
 * as founder in person everybody's in the organization. Having the repository is not enough: a
 * teammate sees that an AI is at work and on what, not what was said.
 */
export const readsChatsOf = (ownerId: string, p = currentPrincipal()): boolean =>
  !p || p.developerId === ownerId || (p.kind === 'human' && p.role === 'owner');

/** SQL condition on a chat's owner column, to go with `projectScope`. */
export function chatScope(column = 'owner_id'): { sql: string; params: string[] } {
  const p = currentPrincipal();
  if (!p || (p.kind === 'human' && p.role === 'owner')) return { sql: '1 = 1', params: [] };
  return { sql: `${column} = ?`, params: [p.developerId] };
}

export function assertProjectAccess(db: Db, projectId: string): void {
  const ids = accessibleProjectIds(db);
  // Same error as an unknown project: do not reveal that another workspace's project exists.
  if (ids && !ids.has(projectId)) {
    throw new AppError('project_not_allowed', `Project "${projectId}" is not accessible.`, 404);
  }
}

export function developerInWorkspace(db: Db, developerId: string, workspaceId: string): boolean {
  return !!db.get(
    'SELECT 1 AS x FROM workspace_members WHERE developer_id = ? AND workspace_id = ?',
    developerId,
    workspaceId,
  );
}

/** An agent belongs to one workspace, whatever others its person is in (1.11.0). */
export function agentInWorkspace(db: Db, agentId: string, workspaceId: string): boolean {
  return !!db.get(
    `SELECT 1 AS x FROM agents a JOIN workspace_members m
       ON m.developer_id = a.developer_id AND m.workspace_id = a.workspace_id
      WHERE a.id = ? AND a.workspace_id = ?`,
    agentId,
    workspaceId,
  );
}

export function assertActorInWorkspace(db: Db, kind: 'agent' | 'human', id: string): void {
  const p = currentPrincipal();
  if (!p) return;
  const here = kind === 'human' ? developerInWorkspace : agentInWorkspace;
  if (!here(db, id, p.workspaceId)) throw notFound(kind, id);
}

// --- workspace administration (server-side CLI and HTTP)

export function createWorkspace(db: Db, slug: string, name: string, nowIso: string): Workspace {
  const ws: Workspace = { id: newId('workspace'), slug, name, createdAt: nowIso };
  db.run(
    'INSERT INTO workspaces (id, slug, name, created_at) VALUES (?, ?, ?, ?)',
    ws.id,
    ws.slug,
    ws.name,
    ws.createdAt,
  );
  return ws;
}

export function getWorkspace(db: Db, id: string): Workspace {
  const r = db.get<{ id: string; slug: string; name: string; created_at: string }>(
    'SELECT * FROM workspaces WHERE id = ?',
    id,
  );
  if (!r) throw notFound('workspace', id);
  return { id: r.id, slug: r.slug, name: r.name, createdAt: r.created_at };
}

export function addMember(
  db: Db,
  workspaceId: string,
  developerId: string,
  role: WorkspaceRole,
  nowIso: string,
  source: 'invite' | 'github' = 'invite',
): void {
  db.run(
    `INSERT INTO workspace_members (workspace_id, developer_id, role, created_at, source)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    workspaceId,
    developerId,
    role,
    nowIso,
    source,
  );
}

/** What keeps the caller in their workspace: access they take for themselves ends with it. */
export const membershipSource = (db: Db, p: Principal) =>
  db.get<{ source: 'invite' | 'github' }>(
    'SELECT source FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
    p.workspaceId,
    p.developerId,
  )?.source === 'github'
    ? 'github'
    : 'manual';

/** (1.11.0) Every workspace a person is in, oldest membership first. */
export function membershipsOf(
  db: Db,
  developerId: string,
): Array<{ workspace: Workspace; role: WorkspaceRole }> {
  return db
    .all<{ workspace_id: string; role: WorkspaceRole }>(
      'SELECT workspace_id, role FROM workspace_members WHERE developer_id = ? ORDER BY created_at, rowid',
      developerId,
    )
    .map((r) => ({ workspace: getWorkspace(db, r.workspace_id), role: r.role }));
}

/**
 * (1.11.0) Take a person out of a workspace: their project access there ends and every credential
 * they and their agents hold there is revoked. What they wrote stays.
 */
export function removeMember(
  db: Db,
  workspaceId: string,
  developerId: string,
  nowIso: string,
): void {
  db.tx(() => {
    db.run(
      `DELETE FROM project_access WHERE developer_id = ?
         AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)`,
      developerId,
      workspaceId,
    );
    db.run(
      `UPDATE credentials SET revoked_at = ?
        WHERE developer_id = ? AND workspace_id = ? AND revoked_at IS NULL`,
      nowIso,
      developerId,
      workspaceId,
    );
    // Who comes back is asked for again.
    for (const table of ['question_always', 'question_always_people'])
      db.run(
        `DELETE FROM ${table} WHERE workspace_id = ?1 AND (owner_id = ?2 OR teammate_id = ?2)`,
        workspaceId,
        developerId,
      );
    // Nothing of this organization is told to their browsers any more.
    db.run(
      'DELETE FROM push_subscriptions WHERE developer_id = ? AND workspace_id = ?',
      developerId,
      workspaceId,
    );
    db.run(
      'UPDATE workspace_members SET manager_id = NULL WHERE workspace_id = ? AND manager_id = ?',
      workspaceId,
      developerId,
    );
    db.run(
      'DELETE FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
      workspaceId,
      developerId,
    );
  });
}

/** Who lost a project is asked about again: nobody they work with allows their questions unseen. */
export function forgetAlways(db: Db, workspaceId: string, teammateId: string): void {
  for (const table of ['question_always', 'question_always_people'])
    db.run(
      `DELETE FROM ${table} WHERE workspace_id = ? AND teammate_id = ?`,
      workspaceId,
      teammateId,
    );
}

export function grantProject(
  db: Db,
  projectId: string,
  developerId: string,
  grantedBy: string | null,
  nowIso: string,
  source: 'manual' | 'github' = 'manual',
): void {
  // An existing grant keeps its source: re-sharing must not turn access that ends with the GitHub
  // repository into access that never does.
  db.run(
    `INSERT INTO project_access (project_id, developer_id, granted_by, created_at, source)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    projectId,
    developerId,
    grantedBy,
    nowIso,
    source,
  );
}

export function issueCredential(
  db: Db,
  o: {
    kind: 'human' | 'agent';
    workspaceId: string;
    developerId: string;
    agentId?: string | null;
    label: string;
    projectScope?: string[] | null;
    nowIso: string;
    /** null or absent: valid until revoked. */
    expiresAt?: string | null;
    source?: 'issued' | 'github' | 'oauth';
  },
): { token: string; credential: CredentialInfo } {
  const token = newToken(o.kind);
  const credential: CredentialInfo = {
    id: newId('credential'),
    kind: o.kind,
    developerId: o.developerId,
    agentId: o.agentId ?? null,
    label: o.label,
    projectScope: o.projectScope ?? null,
    createdAt: o.nowIso,
    lastUsedAt: null,
    revokedAt: null,
    expiresAt: o.expiresAt ?? null,
  };
  db.run(
    `INSERT INTO credentials (id, kind, token_hash, workspace_id, developer_id, agent_id, label,
       project_scope, created_at, expires_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    credential.id,
    o.kind,
    hashSecret(token),
    o.workspaceId,
    o.developerId,
    credential.agentId,
    o.label,
    o.projectScope ? JSON.stringify(o.projectScope) : null,
    o.nowIso,
    o.expiresAt ?? null,
    o.source ?? 'issued',
  );
  return { token, credential };
}

type CredRow = {
  id: string;
  kind: 'human' | 'agent';
  developer_id: string;
  agent_id: string | null;
  label: string;
  project_scope: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  expires_at: string | null;
};
const toInfo = (r: CredRow): CredentialInfo => ({
  id: r.id,
  kind: r.kind,
  developerId: r.developer_id,
  agentId: r.agent_id,
  label: r.label,
  projectScope: r.project_scope ? (JSON.parse(r.project_scope) as string[]) : null,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
  expiresAt: r.expires_at,
});

/**
 * Owners in person see every credential in the workspace; members see their own, and so does any
 * AI: one that a founder registered is not the founder.
 */
export function listCredentials(db: Db, p: Principal): CredentialInfo[] {
  const rows =
    p.kind === 'human' && p.role === 'owner'
      ? db.all<CredRow>(
          'SELECT * FROM credentials WHERE workspace_id = ? ORDER BY created_at DESC',
          p.workspaceId,
        )
      : db.all<CredRow>(
          'SELECT * FROM credentials WHERE developer_id = ? AND workspace_id = ? ORDER BY created_at DESC',
          p.developerId,
          p.workspaceId,
        );
  return rows.map(toInfo);
}

export function revokeCredential(db: Db, p: Principal, id: string, nowIso: string): CredentialInfo {
  const r = db.get<CredRow & { workspace_id: string }>(
    'SELECT * FROM credentials WHERE id = ?',
    id,
  );
  if (!r || r.workspace_id !== p.workspaceId) throw notFound('credential', id);
  if (r.developer_id !== p.developerId && p.role !== 'owner') {
    throw forbidden('only the credential owner or a workspace owner can revoke it');
  }
  if (p.kind === 'agent' && r.id !== p.credentialId) {
    throw forbidden('an agent credential can only revoke itself');
  }
  if (!r.revoked_at) db.run('UPDATE credentials SET revoked_at = ? WHERE id = ?', nowIso, id);
  return toInfo({ ...r, revoked_at: r.revoked_at ?? nowIso });
}

export function createInvite(
  db: Db,
  p: Principal,
  role: WorkspaceRole,
  expiresInHours: number,
  now: Date,
) {
  if (p.kind !== 'human' || p.role !== 'owner') throw forbidden('only workspace owners can invite');
  const code = `ycs_inv_${randomBytes(24).toString('base64url')}`;
  const id = newId('invite');
  const expiresAt = new Date(now.getTime() + expiresInHours * 3_600_000).toISOString();
  db.run(
    `INSERT INTO invites (id, code_hash, workspace_id, role, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    hashSecret(code),
    p.workspaceId,
    role,
    p.developerId,
    now.toISOString(),
    expiresAt,
  );
  return { id, code, role, expiresAt };
}

/** Consumes an invite. Caller creates/looks up the developer inside the same transaction. */
export function consumeInvite(db: Db, code: string, nowIso: string) {
  const r = db.get<{
    id: string;
    workspace_id: string;
    role: WorkspaceRole;
    expires_at: string;
    used_at: string | null;
  }>('SELECT * FROM invites WHERE code_hash = ?', hashSecret(code));
  if (!r || r.used_at || r.expires_at < nowIso)
    throw unauthorized('invite is invalid, used or expired');
  return r;
}

export function markInviteUsed(db: Db, id: string, developerId: string, nowIso: string) {
  db.run('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?', nowIso, developerId, id);
}

export function assertValidScope(projectIds: string[]): void {
  if (!projectIds.length) throw invalid('agent credentials need at least one project in scope');
}

// --- who may see whom (1.10.0)

/**
 * Developers whose agents the caller may look at; null in local mode (no identity to check).
 * Owners: the workspace. Managers: themselves and everyone who reports to them, also through
 * another manager. Members and every agent credential: that person alone.
 */
export function visibleDeveloperIds(db: Db, p = currentPrincipal()): Set<string> | null {
  if (!p) return null;
  if (p.kind === 'human' && p.role === 'owner')
    return new Set(
      db
        .all<{ id: string }>(
          'SELECT developer_id AS id FROM workspace_members WHERE workspace_id = ?',
          p.workspaceId,
        )
        .map((r) => r.id),
    );
  if (p.kind === 'human' && p.role === 'manager')
    return new Set([p.developerId, ...reportsOf(db, p.workspaceId, p.developerId)]);
  return new Set([p.developerId]);
}

/** Everyone below a manager. Only managers pass a view on; UNION ends on a cycle. */
function reportsOf(db: Db, workspaceId: string, managerId: string): string[] {
  return db
    .all<{ id: string }>(
      `WITH RECURSIVE below(id, role) AS (
         SELECT developer_id, role FROM workspace_members WHERE workspace_id = ?1 AND manager_id = ?2
         UNION
         SELECT m.developer_id, m.role FROM workspace_members m JOIN below b ON m.manager_id = b.id
          WHERE m.workspace_id = ?1 AND b.role = 'manager')
       SELECT id FROM below`,
      workspaceId,
      managerId,
    )
    .map((r) => r.id);
}

/** Members the caller may see, with role and manager. */
export function listMembers(db: Db, p: Principal): TeamMember[] {
  const visible = visibleDeveloperIds(db, p)!;
  return db
    .all<{ id: string; role: WorkspaceRole; manager_id: string | null; doc: string }>(
      `SELECT m.developer_id AS id, m.role, m.manager_id, d.doc FROM workspace_members m
         JOIN developers d ON d.id = m.developer_id WHERE m.workspace_id = ? ORDER BY d.handle`,
      p.workspaceId,
    )
    .filter((r) => visible.has(r.id))
    .map((r) => {
      const d = JSON.parse(r.doc) as Developer;
      return {
        developerId: d.id,
        handle: d.handle,
        displayName: d.displayName,
        role: r.role,
        managerId: r.manager_id,
      };
    });
}

/** Change a member's role or manager. Owners only, in person. */
export function setMember(db: Db, p: Principal, req: SetMemberRequest) {
  if (p.kind !== 'human' || p.role !== 'owner')
    throw forbidden('only workspace owners can change roles and managers');
  const find = (who: string) => {
    const r = db.get<{ id: string; role: WorkspaceRole; manager_id: string | null }>(
      `SELECT m.developer_id AS id, m.role, m.manager_id FROM workspace_members m
         JOIN developers d ON d.id = m.developer_id
        WHERE m.workspace_id = ? AND (d.handle = ? OR d.id = ?)`,
      p.workspaceId,
      who,
      who,
    );
    if (!r) throw notFound('workspace member', who);
    return r;
  };
  return db.tx(() => {
    const m = find(req.developer);
    const role = req.role ?? m.role;
    if (m.role === 'owner' && role !== 'owner') {
      const owners = db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'",
        p.workspaceId,
      )!.n;
      if (owners <= 1) throw conflict('a workspace needs at least one owner');
    }
    let managerId = role === 'owner' ? null : m.manager_id;
    if (req.manager === null) managerId = null;
    else if (req.manager !== undefined) {
      if (role === 'owner') throw invalid('an owner reports to nobody');
      const boss = find(req.manager);
      if (boss.role !== 'manager') throw invalid('make them a manager first (role: manager)');
      if (boss.id === m.id || reportsOf(db, p.workspaceId, m.id).includes(boss.id))
        throw conflict('that would make someone their own manager');
      managerId = boss.id;
    }
    db.run(
      'UPDATE workspace_members SET role = ?, manager_id = ? WHERE workspace_id = ? AND developer_id = ?',
      role,
      managerId,
      p.workspaceId,
      m.id,
    );
    // Nobody reports to someone who does not manage: a later promotion must not revive old lines.
    if (role !== 'manager')
      db.run(
        'UPDATE workspace_members SET manager_id = NULL WHERE workspace_id = ? AND manager_id = ?',
        p.workspaceId,
        m.id,
      );
    return listMembers(db, p).find((x) => x.developerId === m.id)!;
  });
}

// --- what members are told about owners (1.11.0)

/** For a member who has not acknowledged it yet: the owners, who see all work in the workspace. */
export function founderNotice(db: Db, p: Principal): { founderNotice?: { founders: string[] } } {
  if (p.kind !== 'human' || p.role === 'owner') return {};
  const unseen = db.get(
    `SELECT 1 AS x FROM workspace_members
      WHERE workspace_id = ? AND developer_id = ? AND notice_seen_at IS NULL`,
    p.workspaceId,
    p.developerId,
  );
  return unseen ? { founderNotice: { founders: foundersOf(db, p.workspaceId) } } : {};
}

export const foundersOf = (db: Db, workspaceId: string): string[] =>
  db
    .all<{ doc: string }>(
      `SELECT d.doc FROM workspace_members m JOIN developers d ON d.id = m.developer_id
        WHERE m.workspace_id = ? AND m.role = 'owner' ORDER BY m.created_at, m.rowid`,
      workspaceId,
    )
    .map((r) => (JSON.parse(r.doc) as Developer).displayName);

export function acknowledgeNotice(db: Db, p: Principal, nowIso: string): void {
  db.run(
    `UPDATE workspace_members SET notice_seen_at = ?
      WHERE workspace_id = ? AND developer_id = ? AND notice_seen_at IS NULL`,
    nowIso,
    p.workspaceId,
    p.developerId,
  );
}
