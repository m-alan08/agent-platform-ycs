/**
 * People and organizations as GitHub knows them. A person is GitHub's numeric user id, an
 * organization the account that owns the repositories, a project one repository. Names are only
 * labels: they change, and they can pass to somebody else.
 */
import { randomBytes } from 'node:crypto';
import {
  type ConnectRepoResponse,
  type Developer,
  type GithubRepos,
  type Project,
  type SignInResponse,
  type WorkspaceRole,
  ConnectRepoRequest,
  newId,
} from '@ycs/protocol';
import {
  type Ctx,
  type Principal,
  AppError,
  addMember,
  conflict,
  createWorkspace,
  doc,
  forbidden,
  foundersOf,
  getWorkspace,
  grantProject,
  hashSecret,
  invalid,
  iso,
  issueCredential,
  membershipsOf,
  notFound,
} from '@ycs/storage';
import { DASHBOARD_LABEL, WEB_SESSION_MS } from './session';
import { githubLinkOf, insertProject } from '../services/workspace';
import {
  type Github,
  type GithubRepository,
  type GithubUser,
  type Rights,
  GithubError,
} from './github';

const NO_ORGANIZATION =
  'You are not in an organization yet. None of the repositories you can push to on GitHub is ' +
  'connected. Connect one that you administer, or ask an admin of the repository to do it.';

type SeenRepo = GithubRepository & Rights & { installationId: number };

// --- one-time secrets (login_states)

/**
 * `signin`: the state of a sign-in under way. `link`: permission to link a GitHub account to a
 * developer. `exchange`: the code the dashboard trades for a credential. `setup`: stands for a
 * person without an organization, who can have no credential yet.
 */
interface LoginSecrets {
  /** `app`: the hash of the secret of an app that wants the code. */
  signin: { browser: string; returnTo: string | null; linkTo: string | null; app?: string };
  app: { developerId: string; secret: string };
  link: { developerId: string };
  exchange: { developerId: string };
  setup: { developerId: string };
}
type Use = keyof LoginSecrets;
const LIFETIME_MS: Record<Use, number> = {
  signin: 10 * 60_000,
  link: 10 * 60_000,
  exchange: 60_000,
  // Somebody may have to copy it by hand.
  app: 5 * 60_000,
  setup: 30 * 60_000,
};
const kindOf = (use: Use) => (use === 'signin' ? 'state' : 'code');
const VALID = "id_hash = ? AND kind = ? AND json_extract(doc, '$.use') = ? AND expires_at > ?";

export function newLoginSecret<U extends Use>(ctx: Ctx, use: U, about: LoginSecrets[U]): string {
  const secret = (use === 'setup' ? 'ycs_s_' : '') + randomBytes(32).toString('base64url');
  ctx.db.run('DELETE FROM login_states WHERE expires_at <= ?', iso(ctx));
  ctx.db.run(
    'INSERT INTO login_states (id_hash, kind, expires_at, doc) VALUES (?, ?, ?, ?)',
    hashSecret(secret),
    kindOf(use),
    new Date(ctx.now().getTime() + LIFETIME_MS[use]).toISOString(),
    JSON.stringify({ use, ...about }),
  );
  return secret;
}

export const peekLoginSecret = <U extends Use>(ctx: Ctx, use: U, secret: string) =>
  doc<LoginSecrets[U]>(
    ctx.db.get(
      `SELECT doc FROM login_states WHERE ${VALID}`,
      hashSecret(secret),
      kindOf(use),
      use,
      iso(ctx),
    ),
  );

/** Works once: the row is gone before anything is done with it. */
export const takeLoginSecret = <U extends Use>(ctx: Ctx, use: U, secret: string) =>
  doc<LoginSecrets[U]>(
    ctx.db.get(
      `DELETE FROM login_states WHERE ${VALID} RETURNING doc`,
      hashSecret(secret),
      kindOf(use),
      use,
      iso(ctx),
    ),
  );

// --- people

interface Identity {
  subject: string;
  developer_id: string;
  login: string;
  repos: string;
}
export const identityOf = (ctx: Ctx, developerId: string) =>
  ctx.db.get<Identity>(
    "SELECT * FROM identities WHERE provider = 'github' AND developer_id = ?",
    developerId,
  );

/** Lowercase letters, digits and dashes, at least two; short enough to take a suffix. */
function slugFrom(name: string, prefix: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 56);
  return s.length > 1 ? s : s ? `${prefix}-${s}` : prefix;
}

/** `base`, or with the first free number. The answer says nothing about who has the others. */
function free(
  ctx: Ctx,
  column: 'developers.handle' | 'workspaces.slug' | 'projects.slug',
  base: string,
) {
  const [table, name] = column.split('.');
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!ctx.db.get(`SELECT 1 AS x FROM ${table} WHERE ${name} = ?`, candidate)) return candidate;
  }
}

/**
 * Record a finished GitHub sign-in: find or create the person, or link them to `linkTo`, and let
 * them into what they can push to. Returns the developer id.
 */
export function completeSignIn(
  ctx: Ctx,
  user: GithubUser,
  repos: SeenRepo[],
  linkTo: string | null,
): string {
  return ctx.db.tx(() => {
    const subject = String(user.id);
    const known = ctx.db.get<Identity>(
      "SELECT * FROM identities WHERE provider = 'github' AND subject = ?",
      subject,
    );
    if (linkTo && known && known.developer_id !== linkTo)
      throw conflict(`The GitHub account "${user.login}" already belongs to another person here.`);
    if (linkTo && !known && identityOf(ctx, linkTo))
      throw conflict('Another GitHub account is already linked to you.');
    const developerId = known?.developer_id ?? linkTo ?? createPerson(ctx, user);
    // Only the label changes with the login: the account is the numeric id.
    ctx.db.run(
      `INSERT INTO identities (provider, subject, developer_id, login, created_at, repos)
       VALUES ('github', ?, ?, ?, ?, ?)
       ON CONFLICT (provider, subject) DO UPDATE SET login = excluded.login, repos = excluded.repos`,
      subject,
      developerId,
      user.login,
      iso(ctx),
      JSON.stringify(repos),
    );
    for (const repo of repos) {
      if (!repo.push) continue;
      const project = connectedProject(ctx, repo.id);
      // A repository that moved to another account lets nobody new in.
      if (project && project.github_account_id === repo.ownerId)
        join(ctx, developerId, project, repo);
    }
    return developerId;
  });
}

/** Never matched to an existing person by name: whoever registers a login could take them over. */
function createPerson(ctx: Ctx, user: GithubUser): string {
  const dev: Developer = {
    schemaVersion: 1,
    id: newId('developer'),
    handle: free(ctx, 'developers.handle', slugFrom(user.login, 'gh')),
    displayName: (user.name?.trim() || user.login).slice(0, 80).trim(),
    createdAt: iso(ctx),
  };
  ctx.db.run(
    'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
    dev.id,
    dev.handle,
    JSON.stringify(dev),
  );
  return dev.id;
}

interface ConnectedProject {
  id: string;
  workspace_id: string;
  github_account_id: number;
}
const connectedProject = (ctx: Ctx, repoId: number) =>
  ctx.db.get<ConnectedProject>(
    `SELECT p.id, p.workspace_id, w.github_account_id FROM projects p
       JOIN workspaces w ON w.id = p.workspace_id WHERE p.github_repo_id = ?`,
    repoId,
  );

/**
 * Someone who can push takes part in the project. Existing roles and grants stay as they are,
 * except that an organization without an owner gets the repository's admin.
 */
function join(ctx: Ctx, developerId: string, project: ConnectedProject, rights: Rights): void {
  const { db } = ctx;
  const ws = project.workspace_id;
  const owned = db.get(
    "SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND role = 'owner'",
    ws,
  );
  addMember(db, ws, developerId, 'member', iso(ctx), 'github');
  if (!owned && rights.admin) {
    db.run(
      `UPDATE workspace_members SET role = 'owner', manager_id = NULL
        WHERE workspace_id = ? AND developer_id = ?`,
      ws,
      developerId,
    );
    // An owner manages nobody in particular (setMember does the same).
    db.run(
      'UPDATE workspace_members SET manager_id = NULL WHERE workspace_id = ? AND manager_id = ?',
      ws,
      developerId,
    );
  }
  grantProject(db, project.id, developerId, null, iso(ctx), 'github');
  ctx.emit('project.created', project.id, project.id);
}

// --- dashboard credentials

function issueDashboardCredential(
  ctx: Ctx,
  developerId: string,
  workspaceId: string,
  notAfter?: string | null,
): { token: string; expiresAt: string } {
  const full = new Date(ctx.now().getTime() + WEB_SESSION_MS).toISOString();
  const expiresAt = notAfter && notAfter < full ? notAfter : full;
  const { token } = issueCredential(ctx.db, {
    kind: 'human',
    workspaceId,
    developerId,
    label: DASHBOARD_LABEL,
    nowIso: iso(ctx),
    expiresAt,
    source: 'github',
  });
  return { token, expiresAt };
}

function signInResponse(
  ctx: Ctx,
  developerId: string,
  workspaceId?: string,
  notAfter?: string | null,
): SignInResponse {
  const dev = doc<Developer>(ctx.db.get('SELECT doc FROM developers WHERE id = ?', developerId))!;
  const organizations = membershipsOf(ctx.db, developerId);
  const developer = { id: dev.id, handle: dev.handle, displayName: dev.displayName };
  const at = workspaceId
    ? organizations.find((o) => o.workspace.id === workspaceId)
    : organizations[0];
  if (workspaceId && !at) throw notFound('organization', workspaceId);
  if (!at)
    return {
      token: null,
      expiresAt: null,
      developer,
      organizations,
      reason: NO_ORGANIZATION,
      setupToken: newLoginSecret(ctx, 'setup', { developerId }),
    };
  return {
    ...issueDashboardCredential(ctx, developerId, at.workspace.id, notAfter),
    developer,
    organizations,
  };
}

export function exchangeCode(ctx: Ctx, code: string, workspaceId?: string): SignInResponse | null {
  const found = takeLoginSecret(ctx, 'exchange', code);
  return found ? signInResponse(ctx, found.developerId, workspaceId) : null;
}

/** A session keeps its end when it moves to another organization, or it could go on for ever. */
export function switchOrganization(ctx: Ctx, p: Principal, workspaceId: string): SignInResponse {
  if (p.kind !== 'human') throw forbidden('only a person can switch organizations');
  return ctx.db.tx(() => {
    const own = ctx.db.get<{ source: string; expires_at: string | null }>(
      'SELECT source, expires_at FROM credentials WHERE id = ?',
      p.credentialId,
    )!;
    const session = own.source === 'github';
    const out = signInResponse(ctx, p.developerId, workspaceId, session ? own.expires_at : null);
    if (session)
      ctx.db.run('UPDATE credentials SET revoked_at = ? WHERE id = ?', iso(ctx), p.credentialId);
    return out;
  });
}

// --- repositories

/** Who asks: somebody with a credential, or somebody new with a setup token. */
export interface Caller {
  developerId: string;
  principal: Principal | null;
  setupToken: string | null;
}

function mustHaveGithub(ctx: Ctx, developerId: string): Identity {
  const identity = identityOf(ctx, developerId);
  if (!identity) throw conflict('Link your GitHub account first.');
  return identity;
}

/** As of the last sign-in. Connecting one asks GitHub again. */
export function listRepos(ctx: Ctx, github: Github, developerId: string): GithubRepos {
  const seen = JSON.parse(mustHaveGithub(ctx, developerId).repos) as SeenRepo[];
  const mayPush = seen.filter((r) => r.push);
  const repos = mayPush.map((r) => {
    const project = ctx.db.get<
      { id: string; workspace_id: string } & Parameters<typeof githubLinkOf>[0]
    >('SELECT * FROM projects WHERE github_repo_id = ?', r.id);
    const workspaceId =
      project?.workspace_id ??
      ctx.db.get<{ id: string }>('SELECT id FROM workspaces WHERE github_account_id = ?', r.ownerId)
        ?.id;
    const mine =
      !!project &&
      !!ctx.db.get(
        `SELECT 1 AS x FROM project_access WHERE project_id = ?1 AND developer_id = ?3
         UNION SELECT 1 FROM workspace_members
          WHERE workspace_id = ?2 AND developer_id = ?3 AND role = 'owner'`,
        project.id,
        project.workspace_id,
        developerId,
      );
    const link = mine ? githubLinkOf(project).github : undefined;
    return {
      id: r.id,
      fullName: r.fullName,
      private: r.private,
      admin: r.admin,
      projectId: mine ? project.id : null,
      connected: !!project,
      founders: workspaceId ? foundersOf(ctx.db, workspaceId) : [],
      ...(link ? { link } : {}),
    };
  });
  return {
    repos,
    installUrl: github.installUrl,
    ...(repos.length ? {} : { missing: seen.length ? 'push' : 'app' }),
  };
}

/**
 * Connect a repository, for one of its admins. `callerNow` is asked again after GitHub answered:
 * the credential may have been revoked in the meantime.
 */
export async function connectRepo(
  ctx: Ctx,
  github: Github,
  callerNow: () => Caller,
  input: unknown,
): Promise<ConnectRepoResponse> {
  const req = ConnectRepoRequest.parse(input);
  const me = mustHaveGithub(ctx, callerNow().developerId);
  const notInstalled = () =>
    new AppError(
      'not_found',
      `Agentycs cannot see this repository on GitHub for you. Install the GitHub App on it (${github.installUrl}), then sign in with GitHub again.`,
      404,
      { installUrl: github.installUrl },
    );
  const seen = (JSON.parse(me.repos) as SeenRepo[]).find((r) => r.push && r.id === req.repoId);
  if (!seen) throw notInstalled();
  const repo = await github.open(seen).catch((e: unknown) => {
    throw e instanceof GithubError && (e.status === 404 || e.status === 422) ? notInstalled() : e;
  });
  const rights = await github.rightsOf(repo, { id: Number(me.subject), login: me.login });
  if (!rights.admin)
    throw forbidden('Only an admin of this repository can connect it. Ask a repo admin.');
  const people = await github.rightsIn(repo, whoHasSeen(ctx, repo.id));

  return ctx.db.tx(() => {
    const caller = callerNow();
    const existing = connectedProject(ctx, repo.id);
    const target = existing ?? {
      workspace_id: organizationFor(ctx, repo, req.useCurrentWorkspace ? caller : null),
      github_account_id: repo.ownerId,
    };
    if (target.github_account_id !== repo.ownerId)
      throw conflict(
        'This repository was connected before it moved to another GitHub account. Its organization keeps the project, and nobody new can join it.',
      );
    if (
      existing &&
      req.useCurrentWorkspace &&
      existing.workspace_id !== caller.principal?.workspaceId
    )
      throw conflict('This repository is already connected to another organization.');
    const project = existing ?? {
      ...target,
      id: createRepositoryProject(ctx, repo, target.workspace_id).id,
    };
    // The one who connects comes first: a new organization is theirs.
    join(ctx, caller.developerId, project, rights);
    for (const { subject, developer_id } of ctx.db.all<Identity>(
      "SELECT * FROM identities WHERE provider = 'github'",
    )) {
      const theirs = people.get(Number(subject));
      if (theirs?.push) join(ctx, developer_id, project, theirs);
    }
    if (caller.setupToken) takeLoginSecret(ctx, 'setup', caller.setupToken);
    const { role } = ctx.db.get<{ role: WorkspaceRole }>(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
      project.workspace_id,
      caller.developerId,
    )!;
    return {
      workspace: getWorkspace(ctx.db, project.workspace_id),
      role,
      projectId: project.id,
      created: !existing,
      ...issueDashboardCredential(ctx, caller.developerId, project.workspace_id),
    };
  });
}

/** People who could push to a repository when they last signed in. */
const whoHasSeen = (ctx: Ctx, repoId: number) =>
  ctx.db
    .all<Identity>(
      `SELECT * FROM identities WHERE provider = 'github' AND EXISTS (
         SELECT 1 FROM json_each(repos) r
          WHERE json_extract(r.value, '$.id') = ? AND json_extract(r.value, '$.push'))`,
      repoId,
    )
    .map((i) => ({ id: Number(i.subject), login: i.login }));

/** The organization of the account that owns the repository; `linkFor` brings their own instead. */
function organizationFor(ctx: Ctx, repo: GithubRepository, linkFor: Caller | null): string {
  const { db } = ctx;
  const existing = db.get<{ id: string }>(
    'SELECT id FROM workspaces WHERE github_account_id = ?',
    repo.ownerId,
  );
  let id = existing?.id;
  if (linkFor) {
    const p = linkFor.principal;
    if (!p) throw invalid('You have no organization to connect this repository to.');
    if (p.role !== 'owner')
      throw forbidden('Only an owner can connect a repository to this organization.');
    const own = db.get<{ github_account_id: number | null; github_login: string | null }>(
      'SELECT github_account_id, github_login FROM workspaces WHERE id = ?',
      p.workspaceId,
    )!;
    if (own.github_account_id !== null && own.github_account_id !== repo.ownerId)
      throw conflict(`This organization is already linked to "${own.github_login}" on GitHub.`);
    if (existing && existing.id !== p.workspaceId)
      throw conflict(`"${repo.ownerLogin}" on GitHub already has another organization here.`);
    id = p.workspaceId;
  }
  id ??= createWorkspace(
    db,
    free(ctx, 'workspaces.slug', slugFrom(repo.ownerLogin, 'org')),
    repo.ownerLogin,
    iso(ctx),
  ).id;
  db.run(
    'UPDATE workspaces SET github_account_id = ?, github_login = ? WHERE id = ?',
    repo.ownerId,
    repo.ownerLogin,
    id,
  );
  return id;
}

function createRepositoryProject(
  ctx: Ctx,
  repo: GithubRepository & { installationId: number },
  workspaceId: string,
): Project {
  const name = repo.fullName.split('/')[1]!;
  const slug = free(ctx, 'projects.slug', slugFrom(name, 'repo'));
  const remoteUrl = `https://github.com/${repo.fullName}`;
  const { project } = insertProject(
    ctx,
    { slug, name, repositories: [{ name, remoteUrl }] },
    workspaceId,
  );
  ctx.db.run(
    `UPDATE projects SET github_repo_id = ?, github_full_name = ?, github_installation_id = ?,
            github_checked_at = ?, github_state = 'ok' WHERE id = ?`,
    repo.id,
    repo.fullName,
    repo.installationId,
    iso(ctx),
    project.id,
  );
  return project;
}
