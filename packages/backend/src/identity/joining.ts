/** Who could be in a project and is not yet, and in which organization a channel is (1.24.0). */
import type { ChannelOrganization, Joining, Repository } from '@ycs/protocol';
import {
  type Ctx,
  accessibleProjectIds,
  currentPrincipal,
  forbidden,
  membershipsOf,
  notFound,
  resolveProject,
} from '@ycs/storage';
import { isFounder } from '../services/files';
import { type Github, GITHUB_WEB, GithubError } from './github';

/** Somebody looks at a list that is open. Without an answer by then it comes without names. */
const PATIENCE_MS = 3_000;
const ON_GITHUB =
  /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?(?:www\.)?github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

interface Connected {
  github_repo_id: number | null;
  github_full_name: string;
  github_installation_id: number;
  github_account_id: number;
}

export async function joining(ctx: Ctx, github: Github | null, slugOrId: string): Promise<Joining> {
  const project = resolveProject(ctx, slugOrId);
  if (!isFounder()) throw forbidden('only the founder can see who has not joined');
  const link = ctx.db.get<Connected>(
    `SELECT p.github_repo_id, p.github_full_name, p.github_installation_id, w.github_account_id
       FROM projects p JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.id = ? AND p.github_repo_id IS NOT NULL`,
    project.id,
  );
  const listed = ctx.db
    .all<{ doc: string }>(
      'SELECT doc FROM repositories WHERE project_id = ? ORDER BY rowid',
      project.id,
    )
    // A connected project begins with that repository, perhaps under an earlier name.
    .slice(link ? 1 : 0)
    .flatMap((r) => ON_GITHUB.exec((JSON.parse(r.doc) as Repository).remoteUrl ?? '')?.[1] ?? []);
  const asked = link && github ? await waitingFor(ctx, github, project.id, link) : null;
  const first = asked?.name ?? link?.github_full_name;
  const names = new Map<string, string>();
  for (const name of [...(first ? [first] : []), ...listed])
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  return {
    repositories: [...names.values()].map((name) => ({
      name,
      accessUrl: `${GITHUB_WEB}/${name}/settings/access`,
      ...(name === first && asked?.waiting ? { waiting: asked.waiting } : {}),
    })),
  };
}

/** Null when GitHub refuses, does not answer in time, or not at all. */
async function waitingFor(ctx: Ctx, github: Github, projectId: string, link: Connected) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), PATIENCE_MS)));
  const ask = async () => {
    const repo = await github.open({
      id: link.github_repo_id!,
      fullName: link.github_full_name,
      installationId: link.github_installation_id,
    });
    // It moved to another account, and nobody new joins through it.
    if (repo.ownerId !== link.github_account_id) return { name: repo.fullName };
    const people = await github.collaborators(repo);
    const here = new Set(
      ctx.db
        .all<{ subject: string }>(
          `SELECT i.subject FROM identities i
             JOIN workspace_members m ON m.developer_id = i.developer_id
             JOIN projects p ON p.workspace_id = m.workspace_id
            WHERE i.provider = 'github' AND p.id = ? AND (m.role = 'owner' OR EXISTS (
              SELECT 1 FROM project_access a
               WHERE a.project_id = p.id AND a.developer_id = m.developer_id))`,
          projectId,
        )
        .map((r) => Number(r.subject)),
    );
    const waiting = people
      .filter((p) => p.rights.push && !p.bot && !here.has(p.id))
      .map((p) => p.login)
      .sort((a, b) => a.localeCompare(b));
    return { name: repo.fullName, waiting };
  };
  try {
    return await Promise.race([
      ask().catch((e: unknown) => {
        if (!(e instanceof GithubError)) throw e;
        if (!github.stopping) console.warn(`[ycs] who has not joined: ${e.message}`);
        return null;
      }),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Somebody opens the address of a channel while they are in another of their organizations. One answer
 * for a channel that does not exist and one that is not theirs.
 */
export function organizationOf(ctx: Ctx, channelId: string): ChannelOrganization {
  const p = currentPrincipal();
  const at = ctx.db.get<{ project_id: string; workspace_id: string | null }>(
    `SELECT c.project_id, p.workspace_id FROM conversations c JOIN projects p ON p.id = c.project_id
      WHERE c.id = ? AND c.kind = 'channel'`,
    channelId,
  );
  const role =
    p?.kind === 'human' &&
    membershipsOf(ctx.db, p.developerId).find((m) => m.workspace.id === at?.workspace_id)?.role;
  if (!p || !at?.workspace_id || !role) throw notFound('channel', channelId);
  const there = { ...p, workspaceId: at.workspace_id, role, projectScope: null };
  if (!accessibleProjectIds(ctx.db, there)!.has(at.project_id))
    throw notFound('channel', channelId);
  return { workspaceId: at.workspace_id };
}
