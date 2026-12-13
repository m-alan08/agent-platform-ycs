import {
  type Developer,
  type Project,
  type Repository,
  CreateProjectRequest,
  UpsertDeveloperRequest,
  newId,
} from '@ycs/protocol';
import { type Ctx, conflict, docs, doc, iso } from '@ycs/storage';

export function createProject(
  ctx: Ctx,
  input: unknown,
): { project: Project; repositories: Repository[] } {
  const req = CreateProjectRequest.parse(input);
  return ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 AS x FROM projects WHERE slug = ?', req.slug))
      throw conflict(`project "${req.slug}" exists`);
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
      'INSERT INTO projects (id, slug, created_at, doc) VALUES (?, ?, ?, ?)',
      project.id,
      project.slug,
      now,
      JSON.stringify(project),
    );
    const repositories = req.repositories.map((r) => addRepository(ctx, project.id, r));
    ctx.emit('project.created', project.id, project.id);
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

export const listProjects = (ctx: Ctx): Project[] =>
  docs<Project>(ctx.db.all('SELECT doc FROM projects ORDER BY created_at ASC'));

export const listRepositories = (ctx: Ctx, projectId: string): Repository[] =>
  docs<Repository>(
    ctx.db.all('SELECT doc FROM repositories WHERE project_id = ? ORDER BY name', projectId),
  );

export function upsertDeveloper(ctx: Ctx, input: unknown): Developer {
  const req = UpsertDeveloperRequest.parse(input);
  return ctx.db.tx(() => {
    const existing = doc<Developer>(
      ctx.db.get('SELECT doc FROM developers WHERE handle = ?', req.handle),
    );
    if (existing) {
      if (req.displayName && req.displayName !== existing.displayName) {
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

export const listDevelopers = (ctx: Ctx): Developer[] =>
  docs<Developer>(ctx.db.all('SELECT doc FROM developers ORDER BY handle'));
