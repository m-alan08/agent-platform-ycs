/** (1.15.0) What every chat of a project is given: instructions and files, by anybody in it. */
import { type ProjectGuide, UpdateProjectGuideRequest } from '@ycs/protocol';
import { type Ctx, AppError, assertActor, forbidden, resolveProject } from '@ycs/storage';
import { assertNoSecrets } from '@ycs/messaging';
import { projectFiles } from './files';
import { learnedOf } from './shared-store';

export const guideOf = (ctx: Ctx, projectId: string) =>
  ctx.db.get<{ instructions: string; version: number }>(
    'SELECT instructions, version FROM project_guides WHERE project_id = ?',
    projectId,
  ) ?? { instructions: '', version: 0 };

export function getGuide(ctx: Ctx, project: string): ProjectGuide {
  const { id } = resolveProject(ctx, project);
  const name = (person: string) =>
    ctx.db.get<{ name: string | null }>(
      "SELECT json_extract(doc, '$.displayName') AS name FROM developers WHERE id = ?",
      person,
    )?.name ?? person;
  const learned = learnedOf(ctx, id, name);
  return {
    ...guideOf(ctx, id),
    files: projectFiles(ctx, id),
    ...(learned.length ? { learned } : {}),
  };
}

export function updateGuide(ctx: Ctx, project: string, input: unknown): ProjectGuide {
  const req = UpdateProjectGuideRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (req.as.kind !== 'human') throw forbidden('only a person can change this');
    const { id } = resolveProject(ctx, project);
    assertNoSecrets({ instructions: req.instructions });
    if (guideOf(ctx, id).version !== req.version)
      throw new AppError('conflict', 'Somebody else changed this in the meantime.', 409);
    ctx.db.run(
      `INSERT INTO project_guides (project_id, instructions, version) VALUES (?, ?, 1)
       ON CONFLICT(project_id) DO UPDATE SET instructions = excluded.instructions, version = version + 1`,
      id,
      req.instructions,
    );
    ctx.emit('project.created', id, id);
    return getGuide(ctx, id);
  });
}
