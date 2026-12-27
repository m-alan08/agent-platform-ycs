import {
  type Developer,
  type GithubLink,
  type Project,
  type Repository,
  CreateProjectRequest,
  UpsertDeveloperRequest,
  newId,
} from '@ycs/protocol';
import { type ProjectAccessEntry, ProjectAccessRequest } from '@ycs/protocol';
import {
  type Ctx,
  accessibleProjectIds,
  conflict,
  currentPrincipal,
  docs,
  doc,
  forbidden,
  forgetAlways,
  grantProject,
  invalid,
  iso,
  notFound,
  resolveProject,
} from '@ycs/storage';

export function createProject(
  ctx: Ctx,
  input: unknown,
): { project: Project; repositories: Repository[] } {
  const req = CreateProjectRequest.parse(input);
  const principal = currentPrincipal();
  if (principal?.kind === 'agent') {
    throw forbidden('projects are an explicit human allowlist: agents cannot create them');
  }
  return ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 AS x FROM projects WHERE slug = ?', req.slug))
      throw conflict(`project "${req.slug}" exists`);
    const out = insertProject(ctx, req, principal?.workspaceId ?? null);
    if (principal)
      grantProject(
        ctx.db,
        out.project.id,
        principal.developerId,
        principal.developerId,
        out.project.createdAt,
      );
    ctx.emit('project.created', out.project.id, out.project.id);
    return out;
  });
}

/** Store a project whose slug is free. Sharing it, and then telling streams, is up to the caller. */
export function insertProject(
  ctx: Ctx,
  req: ReturnType<typeof CreateProjectRequest.parse>,
  workspaceId: string | null,
): { project: Project; repositories: Repository[] } {
  const names = req.repositories.map((r) => r.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw invalid(`repository "${twice}" is listed twice`);
  return ctx.db.tx(() => {
    const now = iso(ctx);
    const project: Project = {
      schemaVersion: 1,
      id: newId('project'),
      slug: req.slug,
      name: req.name,
      ...(req.description ? { description: req.description } : {}),
      createdAt: now,
    };
    ctx.db.run(
      'INSERT INTO projects (id, slug, created_at, doc, workspace_id) VALUES (?, ?, ?, ?, ?)',
      project.id,
      project.slug,
      now,
      JSON.stringify(project),
      workspaceId,
    );
    const repositories = req.repositories.map((r) => addRepository(ctx, project.id, r));
    return { project, repositories };
  });
}

export function addRepository(
  ctx: Ctx,
  projectId: string,
  r: { name: string; remoteUrl?: string | undefined; defaultBranch?: string | undefined },
): Repository {
  const repo: Repository = {
    schemaVersion: 1,
    id: newId('repository'),
    projectId,
    name: r.name,
    ...(r.remoteUrl ? { remoteUrl: r.remoteUrl } : {}),
    ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}),
    createdAt: iso(ctx),
  };
  ctx.db.run(
    'INSERT INTO repositories (id, project_id, name, doc) VALUES (?, ?, ?, ?)',
    repo.id,
    projectId,
    repo.name,
    JSON.stringify(repo),
  );
  return repo;
}

const GITHUB_COLUMNS = 'github_full_name, github_state, github_checked_at';
interface GithubColumns {
  github_full_name: string | null;
  github_state: GithubLink['state'] | null;
  github_checked_at: string | null;
}
/** (1.11.0) The repository behind a project, and whether access could be confirmed lately. */
export const githubLinkOf = (r: GithubColumns): { github?: GithubLink } =>
  r.github_full_name && r.github_state && r.github_checked_at
    ? {
        github: {
          fullName: r.github_full_name,
          state: r.github_state,
          checkedAt: r.github_checked_at,
        },
      }
    : {};

export function listProjects(ctx: Ctx): Project[] {
  const all = ctx.db
    .all<{ doc: string } & GithubColumns>(
      `SELECT doc, ${GITHUB_COLUMNS} FROM projects ORDER BY created_at ASC`,
    )
    .map((r) => ({ ...(JSON.parse(r.doc) as Project), ...githubLinkOf(r) }));
  const ids = accessibleProjectIds(ctx.db);
  return ids ? all.filter((p) => ids.has(p.id)) : all;
}

/** Who can see a project (shared servers). Any developer with access may view the list. */
export function listProjectAccess(ctx: Ctx, project: string): ProjectAccessEntry[] {
  return accessEntries(ctx, resolveProject(ctx, project).id);
}

function accessEntries(ctx: Ctx, projectId: string): ProjectAccessEntry[] {
  return ctx.db
    .all<{ developer_id: string; created_at: string; doc: string }>(
      `SELECT a.developer_id, a.created_at, d.doc FROM project_access a
         JOIN developers d ON d.id = a.developer_id WHERE a.project_id = ? ORDER BY a.created_at`,
      projectId,
    )
    .map((r) => {
      const d = JSON.parse(r.doc) as Developer;
      return {
        developerId: d.id,
        handle: d.handle,
        displayName: d.displayName,
        grantedAt: r.created_at,
      };
    });
}

/**
 * Explicit project sharing: a human with access may grant it to another member of the same
 * workspace. Taking it away is for the person themselves, whoever let them in, the project's
 * creator (who let themselves in) and workspace owners: a guest cannot lock out the others. The
 * last member cannot be removed (the project would be orphaned).
 */
export function setProjectAccess(ctx: Ctx, project: string, input: unknown) {
  const principal = currentPrincipal();
  if (!principal) throw forbidden('project sharing applies to shared servers (auth required)');
  if (principal.kind !== 'human') throw forbidden('only humans can change project sharing');
  const req = ProjectAccessRequest.parse(input);
  const p = resolveProject(ctx, project);
  return ctx.db.tx(() => {
    const dev = ctx.db.get<{ id: string }>(
      `SELECT d.id FROM developers d JOIN workspace_members m ON m.developer_id = d.id
        WHERE (d.handle = ? OR d.id = ?) AND m.workspace_id = ?`,
      req.developer,
      req.developer,
      principal.workspaceId,
    );
    if (!dev) throw notFound('workspace member', req.developer);
    if (req.revoke) {
      const count = ctx.db.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM project_access WHERE project_id = ?',
        p.id,
      )!.n;
      if (count <= 1) throw conflict('cannot remove the last developer with access');
      const letInBy = (id: string) =>
        ctx.db.get<{ granted_by: string | null }>(
          'SELECT granted_by FROM project_access WHERE project_id = ? AND developer_id = ?',
          p.id,
          id,
        )?.granted_by;
      const me = principal.developerId;
      if (
        ![dev.id, letInBy(dev.id)].includes(me) &&
        letInBy(me) !== me &&
        principal.role !== 'owner'
      )
        throw forbidden(
          'only the person themselves, whoever shared the project with them, its creator or a workspace owner can remove their access',
        );
      ctx.db.run(
        'DELETE FROM project_access WHERE project_id = ? AND developer_id = ?',
        p.id,
        dev.id,
      );
      forgetAlways(ctx.db, principal.workspaceId, dev.id);
    } else {
      grantProject(ctx.db, p.id, dev.id, principal.developerId, iso(ctx));
    }
    ctx.emit('project.created', p.id, p.id);
    // Not through the access check: a person who just gave up their own access gets the answer too.
    return accessEntries(ctx, p.id);
  });
}

export const listRepositories = (ctx: Ctx, projectId: string): Repository[] =>
  docs<Repository>(
    ctx.db.all('SELECT doc FROM repositories WHERE project_id = ? ORDER BY name', projectId),
  );

export function upsertDeveloper(ctx: Ctx, input: unknown): Developer {
  const req = UpsertDeveloperRequest.parse(input);
  const principal = currentPrincipal();
  if (principal) {
    // Shared servers: identities come from invites. A developer may only update their own name.
    const self = doc<Developer>(
      ctx.db.get('SELECT doc FROM developers WHERE id = ?', principal.developerId),
    )!;
    if (req.handle !== self.handle) {
      throw forbidden(`authenticated as "${self.handle}"; cannot act as developer "${req.handle}"`);
    }
  }
  return ctx.db.tx(() => {
    const existing = doc<Developer>(
      ctx.db.get('SELECT doc FROM developers WHERE handle = ?', req.handle),
    );
    if (existing) {
      // An agent registers with its developer's handle, but the name is the person's to change.
      if (
        req.displayName &&
        req.displayName !== existing.displayName &&
        principal?.kind !== 'agent'
      ) {
        const updated = { ...existing, displayName: req.displayName };
        ctx.db.run(
          'UPDATE developers SET doc = ? WHERE id = ?',
          JSON.stringify(updated),
          existing.id,
        );
        return updated;
      }
      return existing;
    }
    const dev: Developer = {
      schemaVersion: 1,
      id: newId('developer'),
      handle: req.handle,
      displayName: req.displayName ?? req.handle,
      createdAt: iso(ctx),
    };
    ctx.db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      dev.id,
      dev.handle,
      JSON.stringify(dev),
    );
    return dev;
  });
}

export function listDevelopers(ctx: Ctx): Developer[] {
  const principal = currentPrincipal();
  if (!principal) return docs<Developer>(ctx.db.all('SELECT doc FROM developers ORDER BY handle'));
  return docs<Developer>(
    ctx.db.all(
      `SELECT d.doc FROM developers d JOIN workspace_members m ON m.developer_id = d.id
        WHERE m.workspace_id = ? ORDER BY d.handle`,
      principal.workspaceId,
    ),
  );
}
