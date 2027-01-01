/**
 * The owner's rules of a project: which makers' AIs are used in it, and paths whose changes wait
 * for the owner's yes before a pull request. Held on the server, for every maker's AI alike.
 *
 * They hold where Agentycs does the work: which AI answers a chat or takes one over, and pull
 * requests opened through it. A person's own folder and GitHub itself are not seen from here.
 */
import {
  type Chat,
  type OwnerLook,
  type OwnerLookRow,
  type ProjectRules,
  type Run,
  ApproveOwnerLookRequest,
  MAKER_NAME,
  OWNER_LOOK_PATHS,
  SetProjectRulesRequest,
  makerOf,
  normalizeClaimPath,
  protectedMatches,
} from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  conflict,
  currentPrincipal,
  doc,
  docs,
  forbidden,
  iso,
  projectScope,
  resolveProject,
} from '@ycs/storage';
import { isShown } from './channel-ais';
import { changedIn, chatRecord, chatRunsNow, nameOf } from './chats';
import { isFounder } from './files';

type Saved = Pick<ProjectRules, 'blockedMakers' | 'ownerPaths'> & { by?: string; at?: string };
type Made = { provider: string; app?: string | undefined };

/** A chat that nobody wrote in for this long is not looked at for the owner's list. */
const LOOKS_DAYS = 30;
const LOOKS_MOST = 200;

const saved = (ctx: Ctx, projectId: string) =>
  doc<Saved>(ctx.db.get('SELECT doc FROM project_rules WHERE project_id = ?', projectId));

export function rulesOf(ctx: Ctx, projectId: string): ProjectRules {
  const r = saved(ctx, projectId);
  return {
    blockedMakers: r?.blockedMakers ?? [],
    ownerPaths: r?.ownerPaths ?? [],
    ...(r?.by ? { setBy: { id: r.by, name: nameOf(ctx, 'human', r.by) } } : {}),
    ...(r?.at ? { at: r.at } : {}),
  };
}

export const getRules = (ctx: Ctx, project: string): ProjectRules =>
  rulesOf(ctx, resolveProject(ctx, project).id);

export function setRules(ctx: Ctx, project: string, input: unknown): ProjectRules {
  const req = SetProjectRulesRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const { id } = resolveProject(ctx, project);
    if (req.as.kind !== 'human' || !isFounder())
      throw forbidden('Only the owner of the organization sets these rules.');
    const next: Saved = {
      blockedMakers: [...new Set(req.blockedMakers)],
      ownerPaths: [...new Set(req.ownerPaths.map(normalizeClaimPath))].filter(Boolean),
      by: req.as.id,
      at: iso(ctx),
    };
    ctx.db.run(
      `INSERT INTO project_rules (project_id, doc) VALUES (?, ?)
       ON CONFLICT (project_id) DO UPDATE SET doc = excluded.doc`,
      id,
      JSON.stringify(next),
    );
    ctx.emit('project.created', id, id); // whoever has the project open reads again
    return rulesOf(ctx, id);
  });
}

// --- which makers

/** Whether an AI of this maker is used in the project. */
export const makerAllowed = (ctx: Ctx, projectId: string, a: Made): boolean => {
  const blocked = saved(ctx, projectId)?.blockedMakers;
  return !blocked?.length || !blocked.includes(makerOf(a));
};

const NOT_HERE = (name: string) =>
  `The owner does not allow ${name} in this repository. Choose another AI.`;

/** A refusal in plain words when the AI that was asked for is of a maker that is not used here. */
export function assertMakerAllowed(ctx: Ctx, projectId: string, agentId: string | undefined) {
  const a = agentId
    ? doc<Made>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', agentId))
    : undefined;
  if (a && !makerAllowed(ctx, projectId, a)) throw forbidden(NOT_HERE(MAKER_NAME[makerOf(a)]));
}

/** Why none of this person's AIs can answer here, when the rules are the reason. Else null. */
export function onlyBlockedHere(ctx: Ctx, projectId: string, developerId: string): string | null {
  const blocked = docs<Made>(
    ctx.db.all('SELECT doc FROM agents WHERE developer_id = ?', developerId),
  ).filter((a) => !makerAllowed(ctx, projectId, a));
  if (!blocked.length) return null;
  const names = [...new Set(blocked.map((a) => MAKER_NAME[makerOf(a)]))];
  return `The owner does not allow ${names.join(' or ')} in this repository, and no other AI of yours can answer here yet.`;
}

// --- paths that wait for the owner

const isOwnerOf = (ctx: Ctx, projectId: string, developerId: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM workspace_members m JOIN projects p ON p.workspace_id = m.workspace_id
      WHERE p.id = ? AND m.developer_id = ? AND m.role = 'owner'`,
    projectId,
    developerId,
  );

/** The newest changes of the chat as they are, or will be, on GitHub. */
function newestCommit(ctx: Ctx, runs: Run[]): string | null {
  for (const r of runs.toReversed()) {
    const pushed = ctx.db.get<{ c: string }>(
      'SELECT commit_id AS c FROM run_pushes WHERE run_id = ?',
      r.id,
    );
    if (pushed) return pushed.c;
  }
  for (const r of runs.toReversed()) {
    const ws = r.status === 'succeeded' ? r.result?.workspace : r.checkpoint?.workspace;
    if (ws?.commit && ws.commit !== ws.baseCommit) return ws.commit;
  }
  return null;
}

/**
 * What of this chat's changes waits for the owner, or has their yes. Undefined: nothing does. An
 * owner's own chat waits for nobody. Only the files that its worker reported are known here.
 */
export function ownerLookOf(ctx: Ctx, c: Chat): OwnerLook | undefined {
  const paths = saved(ctx, c.projectId)?.ownerPaths;
  if (!paths?.length || isOwnerOf(ctx, c.projectId, c.ownerId)) return undefined;
  const touched = [...new Set(protectedMatches(changedIn(ctx, c), paths))].sort();
  if (!touched.length) return undefined;
  const commit = newestCommit(ctx, chatRunsNow(ctx, c));
  if (!commit) return undefined;
  const yes = ctx.db.get<{ by_id: string; at: string }>(
    'SELECT by_id, at FROM owner_looks WHERE chat_id = ? AND commit_id = ?',
    c.id,
    commit,
  );
  return {
    paths: touched.slice(0, OWNER_LOOK_PATHS),
    ...(touched.length > OWNER_LOOK_PATHS ? { more: touched.length - OWNER_LOOK_PATHS } : {}),
    ...(yes
      ? { state: 'approved', by: nameOf(ctx, 'human', yes.by_id), at: yes.at }
      : { state: 'waiting' }),
  };
}

const listed = (l: Pick<OwnerLook, 'paths' | 'more'>) =>
  `${l.paths.slice(0, 3).join(', ')}${l.paths.length + (l.more ?? 0) > 3 ? ' and more' : ''}`;

/** Before a pull request is opened through Agentycs. */
export function assertOwnerLook(ctx: Ctx, c: Chat): void {
  const look = ownerLookOf(ctx, c);
  if (look?.state === 'waiting')
    throw conflict(`This waits for the owner’s yes: the changes touch ${listed(look)}.`);
}

/** An owner's yes to the chat's changes as they are now. Nobody else can give it. */
export function approveOwnerLook(ctx: Ctx, chatId: string, input: unknown): OwnerLook {
  const { as } = ApproveOwnerLookRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const c = chatRecord(ctx, chatId);
    const p = currentPrincipal();
    if (as.kind !== 'human' || !isFounder() || (p && !isOwnerOf(ctx, c.projectId, as.id)))
      throw forbidden('Only the owner of the organization can say yes to this.');
    const look = ownerLookOf(ctx, c);
    if (!look) throw conflict('Nothing in this chat waits for the owner.');
    if (look.state === 'approved') return look;
    const commit = newestCommit(ctx, chatRunsNow(ctx, c))!;
    ctx.db.run(
      `INSERT INTO owner_looks (chat_id, commit_id, by_id, at, paths) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      ...[c.id, commit, as.id, iso(ctx), JSON.stringify(look.paths)],
    );
    ctx.emit('task.updated', c.projectId, c.taskId);
    return ownerLookOf(ctx, c)!;
  });
}

/** Chats of a project whose changes wait for the owner, newest first. */
export function waitingLooks(ctx: Ctx, projectId: string): Array<{ chat: Chat; look: OwnerLook }> {
  if (!saved(ctx, projectId)?.ownerPaths.length) return [];
  const since = new Date(ctx.now().getTime() - LOOKS_DAYS * 24 * 3_600_000).toISOString();
  return docs<Chat>(
    ctx.db.all(
      `SELECT doc FROM chats WHERE project_id = ? AND updated_at >= ? AND ${isShown()}
       ORDER BY updated_at DESC LIMIT ?`,
      ...[projectId, since, LOOKS_MOST],
    ),
  ).flatMap((chat) => {
    const look = ownerLookOf(ctx, chat);
    return look?.state === 'waiting' ? [{ chat, look }] : [];
  });
}

/** For an owner's "Needs you": every chat of their organization that waits for their yes. */
export function listOwnerLooks(ctx: Ctx): OwnerLookRow[] {
  if (!isFounder()) throw forbidden('Only the owner of the organization reads this.');
  const scope = projectScope(ctx.db, 'id');
  return ctx.db
    .all<{ id: string }>(
      `SELECT id FROM projects WHERE ${scope.sql} AND id IN (SELECT project_id FROM project_rules)`,
      ...scope.params,
    )
    .flatMap(({ id }) => waitingLooks(ctx, id))
    .map(({ chat, look }) => ({
      chatId: chat.id,
      projectId: chat.projectId,
      title: chat.title,
      ownerName: nameOf(ctx, 'human', chat.ownerId),
      paths: look.paths,
      ...(look.more ? { more: look.more } : {}),
    }));
}
