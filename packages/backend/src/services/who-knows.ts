/**
 * "Whoever knows this path": the teammate in the project whose chat most recently had changes on
 * GitHub in a file, or under a folder. From the server's own records of what the chats' answers
 * changed and what was pushed, never from git on anybody's computer. Of that chat only its person's
 * name is said, and that they worked there. The question then waits for their Allow like any other.
 */
import {
  type AgentQuestion,
  AskWhoKnowsRequest,
  type Chat,
  RepoPath,
  type Run,
  type WhoKnows,
  normalizeClaimPath,
} from '@ycs/protocol';
import { type Ctx, assertActor, conflict, invalid } from '@ycs/storage';
import { nameOf, ownChat } from './chats';
import { inProject } from './question-store';
import { askFromChat } from './questions';

/** How many pushed answers are looked through, newest first. */
const LOOKED_AT = 2_000;

const touches = (file: string, path: string) =>
  file === path || file.startsWith(path.endsWith('/') ? path : `${path}/`);

/** The chat of a teammate that last had pushed changes there, if there is one. */
export function knowerOf(ctx: Ctx, c: Chat, asked: string): Chat | null {
  const path = normalizeClaimPath(asked.trim());
  if (!c.repository || !RepoPath.safeParse(path).success) return null;
  const rows = ctx.db.all<{ run: string; chat: string }>(
    `SELECT r.doc AS run, c.doc AS chat FROM run_pushes p
       JOIN runs r ON r.id = p.run_id JOIN chats c ON c.id = p.chat_id
      WHERE c.project_id = ? AND c.owner_id != ? AND p.repository = ? AND p.state = 'pushed'
      ORDER BY r.rowid DESC LIMIT ?`,
    ...[c.projectId, c.ownerId, c.repository, LOOKED_AT],
  );
  const out = new Set<string>();
  for (const row of rows) {
    const run = JSON.parse(row.run) as Run;
    const files = (run.result?.workspace ?? run.checkpoint?.workspace)?.changedFiles ?? [];
    if (!files.some((f) => touches(normalizeClaimPath(f), path))) continue;
    const chat = JSON.parse(row.chat) as Chat;
    if (out.has(chat.ownerId)) continue;
    // Somebody who left the project is nobody to ask, and is not named either.
    if (inProject(ctx, chat.ownerId, chat.projectId)) return chat;
    out.add(chat.ownerId);
  }
  return null;
}

const as = (actor: string | undefined) => {
  const [kind, id] = (actor ?? '').split(':');
  if (kind !== 'human' || !id) throw invalid('as is required: human:<id>');
  return { kind, id } as const;
};

/** For the person of this chat only. */
export function whoKnows(
  ctx: Ctx,
  chatId: string,
  actor: string | undefined,
  path: string | undefined,
): WhoKnows {
  const me = as(actor);
  assertActor(ctx, me);
  const c = ownChat(ctx, chatId, me);
  const asked = RepoPath.safeParse(normalizeClaimPath((path ?? '').trim()));
  if (!asked.success) throw invalid('path is required: a file or a folder of the repository');
  const there = knowerOf(ctx, c, asked.data);
  return {
    path: asked.data,
    person: there ? { id: there.ownerId, name: nameOf(ctx, 'human', there.ownerId) } : null,
  };
}

export function askWhoKnows(ctx: Ctx, chatId: string, input: unknown): AgentQuestion {
  const req = AskWhoKnowsRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = ownChat(ctx, chatId, req.as);
    const there = knowerOf(ctx, c, req.path);
    if (!there) throw conflict('Nobody here is known to have worked on that.');
    // Whom they were shown is whom they ask.
    if (there.ownerId !== req.personId)
      throw conflict('Somebody else worked there since. Look again who it is.');
    return askFromChat(ctx, c, there, req.text);
  });
}
