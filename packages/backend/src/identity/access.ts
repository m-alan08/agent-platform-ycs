/**
 * The regular check that access which came from GitHub still exists there. Only a definite "no"
 * takes access away; whenever GitHub cannot be asked it is held for a day and then suspended.
 * Members who came by invitation, access given by hand and projects without a repository are
 * never touched.
 */
import { notifyActor } from '@ycs/messaging';
import { type GithubLink, type WorkspaceRole, actorKey } from '@ycs/protocol';
import { type Ctx, forgetAlways, iso, removeMember } from '@ycs/storage';
import { releaseClaimsOf } from '../services/claims';
import { type Github, type OpenedRepository, type Rights, GithubError } from './github';

export const CHECK_EVERY_MS = 10 * 60_000;
export const HOLD_MS = 24 * 3_600_000;
/** Repositories looked at together: one that hangs must not delay all the others. */
const AT_ONCE = 5;
const SYSTEM = { kind: 'system', id: 'system' } as const;
const LOST = 'lost access to the repository on GitHub';

interface CheckedProject {
  id: string;
  workspace_id: string;
  github_repo_id: number;
  github_full_name: string;
  github_installation_id: number;
  github_checked_at: string;
  github_state: GithubLink['state'];
  github_account_id: number;
  name: string;
}
interface Person {
  developer_id: string;
  subject: string;
  login: string;
}
/** What one round found out. */
interface Round {
  /** Projects whose repository GitHub answered for. */
  checked: Set<string>;
  /** "workspace person" who can push to at least one of its repositories. */
  canPush: Set<string>;
  /** People GitHub said "no" about, for at least one repository. */
  denied: Array<{ workspaceId: string; developerId: string }>;
}
const keyOf = (workspaceId: string, developerId: string) => `${workspaceId} ${developerId}`;

/** Check every connected repository once. */
export async function checkAccess(ctx: Ctx, github: Github): Promise<void> {
  const round: Round = { checked: new Set(), canPush: new Set(), denied: [] };
  const queue = ctx.db.all<CheckedProject>(
    `SELECT p.*, w.github_account_id, json_extract(p.doc, '$.name') AS name
       FROM projects p JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.github_repo_id IS NOT NULL ORDER BY p.rowid`,
  );
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) await checkProject(ctx, github, p, round);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (!github.stopping) ctx.db.tx(() => letGo(ctx, round));
}

async function checkProject(ctx: Ctx, github: Github, p: CheckedProject, round: Round) {
  let repo: OpenedRepository;
  let people: Map<number, Rights>;
  const denied: Person[] = [];
  try {
    repo = await github.open({
      id: p.github_repo_id,
      fullName: p.github_full_name,
      installationId: p.github_installation_id,
    });
    people = await github.rightsIn(
      repo,
      membersOf(ctx, p.workspace_id).map((m) => ({ id: Number(m.subject), login: m.login })),
    );
    // Every repository has at least its owner, so this is a fault and not an answer.
    if (!people.size) throw new GithubError(null, 'an empty list of collaborators');
    for (const who of peopleToConfirm(ctx, p)) {
      if (people.get(Number(who.subject))?.push) continue;
      // Asked by name as well: a list that changes while it is read page by page can skip someone.
      const rights = await github.rightsOf(repo, { id: Number(who.subject), login: who.login });
      if (rights.push) people.set(Number(who.subject), rights);
      else denied.push(who);
    }
  } catch (e) {
    if (!(e instanceof GithubError)) throw e;
    if (!github.stopping) hold(ctx, p, e);
    return;
  }
  ctx.db.tx(() => {
    record(ctx, p, repo);
    round.checked.add(p.id);
    for (const m of membersOf(ctx, p.workspace_id))
      if (people.get(Number(m.subject))?.push)
        round.canPush.add(keyOf(p.workspace_id, m.developer_id));
    for (const who of denied) {
      loseProject(ctx, p, who.developer_id);
      round.denied.push({ workspaceId: p.workspace_id, developerId: who.developer_id });
    }
  });
}

const membersOf = (ctx: Ctx, workspaceId: string) =>
  ctx.db.all<Person>(
    `SELECT i.* FROM identities i JOIN workspace_members m ON m.developer_id = i.developer_id
      WHERE i.provider = 'github' AND m.workspace_id = ?`,
    workspaceId,
  );

/** Whoever has this project through GitHub, and the owners, who see it without a grant. */
const peopleToConfirm = (ctx: Ctx, p: CheckedProject) =>
  ctx.db.all<Person>(
    `SELECT * FROM identities WHERE provider = 'github' AND developer_id IN (
       SELECT developer_id FROM project_access WHERE project_id = ? AND source = 'github'
       UNION SELECT developer_id FROM workspace_members
        WHERE workspace_id = ? AND source = 'github' AND role = 'owner')`,
    p.id,
    p.workspace_id,
  );

function hold(ctx: Ctx, p: CheckedProject, why: GithubError): void {
  const age = ctx.now().getTime() - Date.parse(p.github_checked_at);
  const state = age >= HOLD_MS ? 'suspended' : 'held';
  if (state === p.github_state) return;
  ctx.db.run('UPDATE projects SET github_state = ? WHERE id = ?', state, p.id);
  ctx.emit('project.created', p.id, p.id);
  console.warn(`[ycs] access through GitHub to project ${p.id} is ${state}: ${why.message}`);
}

/** GitHub answered: note it, with the repository's present name and place. */
function record(ctx: Ctx, p: CheckedProject, repo: OpenedRepository): void {
  const moved = repo.ownerId !== p.github_account_id;
  const state = moved ? 'moved' : 'ok';
  ctx.db.run(
    `UPDATE projects SET github_full_name = ?, github_installation_id = ?, github_checked_at = ?,
            github_state = ? WHERE id = ?`,
    repo.fullName,
    repo.installationId,
    iso(ctx),
    state,
    p.id,
  );
  if (!moved)
    ctx.db.run(
      'UPDATE workspaces SET github_login = ? WHERE id = ?',
      repo.ownerLogin,
      p.workspace_id,
    );
  if (state !== p.github_state || repo.fullName !== p.github_full_name)
    ctx.emit('project.created', p.id, p.id);
  if (moved && p.github_state !== 'moved') tellOwners(ctx, p, repo);
}

function tellOwners(ctx: Ctx, p: CheckedProject, repo: OpenedRepository): void {
  for (const { developer_id } of ctx.db.all<{ developer_id: string }>(
    "SELECT developer_id FROM workspace_members WHERE workspace_id = ? AND role = 'owner'",
    p.workspace_id,
  )) {
    const to = { kind: 'human', id: developer_id } as const;
    notifyActor(ctx, {
      project: p.id,
      as: SYSTEM,
      to,
      kind: 'status_update',
      subject: `The repository of "${p.name}" moved to another GitHub account`,
      body: [
        `**${p.github_full_name}** is now **${repo.fullName}**.`,
        '',
        'The project stays in this organization. People who can still push to the repository keep',
        'their access, and nobody new joins through it. Moving the repository back ends this.',
      ].join('\n'),
      requiresAck: false,
      // Once per move, also when a check failed in between.
      clientMessageId: `github-moved-${p.id}-${repo.ownerId}-${actorKey(to)}`,
      via: 'system:github',
    });
  }
}

function loseProject(ctx: Ctx, p: CheckedProject, developerId: string): void {
  const { changes } = ctx.db.run(
    "DELETE FROM project_access WHERE project_id = ? AND developer_id = ? AND source = 'github'",
    p.id,
    developerId,
  );
  if (!changes) return; // an owner without a grant
  releaseClaimsOf(ctx, p.id, developerId, LOST);
  forgetAlways(ctx.db, p.workspace_id, developerId);
  // An AI approved for this project alone must be approved again if access ever returns.
  ctx.db.run(
    `UPDATE credentials SET revoked_at = ?
      WHERE kind = 'agent' AND developer_id = ? AND workspace_id = ? AND revoked_at IS NULL
        AND project_scope IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM json_each(credentials.project_scope) s JOIN project_access a
             ON a.project_id = s.value AND a.developer_id = credentials.developer_id)`,
    iso(ctx),
    developerId,
    p.workspace_id,
  );
  ctx.emit('project.created', p.id, p.id);
}

/** People who came through GitHub leave the organization with their last repository there. */
function letGo(ctx: Ctx, round: Round): void {
  for (const { workspaceId, developerId } of round.denied) {
    if (round.canPush.has(keyOf(workspaceId, developerId))) continue;
    const member = ctx.db.get<{ role: WorkspaceRole }>(
      `SELECT role FROM workspace_members
        WHERE workspace_id = ? AND developer_id = ? AND source = 'github'`,
      workspaceId,
      developerId,
    );
    if (!member) continue;
    const repositories = ctx.db.all<{ id: string; state: GithubLink['state']; granted: number }>(
      `SELECT p.id, p.github_state AS state, a.developer_id IS NOT NULL AS granted
         FROM projects p LEFT JOIN project_access a
           ON a.project_id = p.id AND a.developer_id = ? AND a.source = 'github'
        WHERE p.workspace_id = ? AND p.github_repo_id IS NOT NULL`,
      developerId,
      workspaceId,
    );
    // An owner sees every project, granted or not, so for them it takes an answer about each
    // repository. One that stays unreachable gives nobody access and does not keep them either.
    const mayRemain =
      member.role === 'owner'
        ? repositories.some((r) => r.state !== 'suspended' && !round.checked.has(r.id))
        : repositories.some((r) => r.granted);
    if (!mayRemain) leave(ctx, workspaceId, developerId);
  }
}

function leave(ctx: Ctx, workspaceId: string, developerId: string): void {
  const projects = ctx.db.all<{ id: string }>(
    'SELECT id FROM projects WHERE workspace_id = ?',
    workspaceId,
  );
  for (const p of projects) releaseClaimsOf(ctx, p.id, developerId, LOST);
  removeMember(ctx.db, workspaceId, developerId, iso(ctx));
  for (const p of projects) ctx.emit('project.created', p.id, p.id);
}
