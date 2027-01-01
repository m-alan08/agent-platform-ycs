/**
 * What is kept of the two things a person lets teammates have by their own choice: lines for the
 * project's guide, and a teammate in one chat. Reads only, and what ends by itself; who may decide is
 * in `shared.ts`.
 */
import { type ChatGuest, LEARNED_OLD_FROM, type LearnedLine, MAX_LEARNED } from '@ycs/protocol';
import type { Run } from '@ycs/protocol';
import { type Ctx, type Principal, currentPrincipal } from '@ycs/storage';
import { inProject } from './question-store';
import { ASKED } from './working';

// --- a teammate in one chat

interface GuestRow {
  chat_id: string;
  developer_id: string;
  can_write: number;
  created_at: string;
}
type ChatRef = { id: string; projectId: string; ownerId: string };

/**
 * Whom the owner let into this chat. Somebody who is not in its project any more is out for good:
 * coming back to the project does not bring them back into the chat.
 */
export function guestOf(ctx: Ctx, c: ChatRef): GuestRow | undefined {
  const r = ctx.db.get<GuestRow>('SELECT * FROM chat_guests WHERE chat_id = ?', c.id);
  if (!r) return undefined;
  if (inProject(ctx, r.developer_id, c.projectId)) return r;
  ctx.db.run('DELETE FROM chat_guests WHERE chat_id = ?', c.id);
  return undefined;
}

/**
 * What this caller is let in for: a person who signed in themselves, never one of their AIs. Without
 * sign-in the server cannot tell people apart, and nobody is a guest.
 */
export function guestRight(
  ctx: Ctx,
  c: ChatRef,
  p: Principal | undefined = currentPrincipal(),
): 'read' | 'write' | undefined {
  if (!p || p.kind !== 'human' || p.developerId === c.ownerId) return undefined;
  const g = guestOf(ctx, c);
  if (g?.developer_id !== p.developerId) return undefined;
  return g.can_write ? 'write' : 'read';
}

/** The same for somebody who says who they are in the request, which was checked against the caller. */
export const guestRightOf = (ctx: Ctx, c: ChatRef, as: { kind: string; id: string }) => {
  if (as.kind !== 'human' || as.id === c.ownerId) return undefined;
  const g = guestOf(ctx, c);
  return g?.developer_id !== as.id
    ? undefined
    : g.can_write
      ? ('write' as const)
      : ('read' as const);
};

/**
 * The teammate whose message this run answers, when it was not the chat's owner who wrote it. Such
 * an answer is given nothing of the owner beyond the chat, and keeps nothing for the owner's memory.
 */
export function guestAsked(
  ctx: Ctx,
  run: Pick<Run, 'id' | 'taskId' | 'chatId'>,
): string | undefined {
  if (!run.chatId) return undefined;
  const runs = ctx.db.all<{ id: string; key: string | null }>(
    'SELECT id, idempotency_key AS key FROM runs WHERE task_id = ? ORDER BY rowid',
    run.taskId,
  );
  const asked = runs
    .slice(0, runs.findIndex((r) => r.id === run.id) + 1)
    .findLast((r) => r.key?.startsWith(ASKED))
    ?.key?.slice(ASKED.length);
  if (!asked) return undefined;
  return (
    ctx.db.get<{ by: string | null }>(
      `SELECT json_extract(doc, '$.by') AS by FROM chat_messages
        WHERE chat_id = ? AND json_extract(doc, '$.id') = ?`,
      run.chatId,
      asked,
    )?.by ?? undefined
  );
}

/** For what is sent as it happens: the caller is let into this chat now. */
export function mayReadChat(ctx: Ctx, chatId: string, p: Principal | undefined): boolean {
  if (!p || p.kind !== 'human') return false;
  const c = ctx.db.get<{ id: string; projectId: string; ownerId: string }>(
    'SELECT id, project_id AS projectId, owner_id AS ownerId FROM chats WHERE id = ?',
    chatId,
  );
  return !!c && !!guestRight(ctx, c, p);
}

export const guestView = (name: (id: string) => string, r: GuestRow): ChatGuest => ({
  id: r.developer_id,
  name: name(r.developer_id),
  write: !!r.can_write,
  at: r.created_at,
});

// --- lines for the project's guide

interface LearnedRow {
  id: string;
  text: string;
  by_id: string;
  created_at: string;
}

/** Newest first. */
export const learnedRows = (ctx: Ctx, projectId: string) =>
  ctx.db.all<LearnedRow>(
    'SELECT id, text, by_id, created_at FROM guide_learned WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    projectId,
    MAX_LEARNED,
  );

/** For the AIs of the project: the lines alone. */
export const learnedFor = (ctx: Ctx, projectId: string): string[] =>
  learnedRows(ctx, projectId).map((r) => r.text);

export function learnedOf(
  ctx: Ctx,
  projectId: string,
  name: (id: string) => string,
): LearnedLine[] {
  const p = currentPrincipal();
  const founder = !p || (p.kind === 'human' && p.role === 'owner');
  const rows = learnedRows(ctx, projectId);
  return rows.map((r, i) => ({
    id: r.id,
    text: r.text,
    by: { id: r.by_id, name: name(r.by_id) },
    at: r.created_at,
    ...(founder || (p.kind === 'human' && p.developerId === r.by_id) ? { removable: true } : {}),
    ...(founder && i >= LEARNED_OLD_FROM ? { old: true } : {}),
  }));
}

/** What the AI of this answer proposes, while its person has not decided. */
export const proposalsIn = (ctx: Ctx, chatId: string): Map<string, string> =>
  new Map(
    ctx.db
      .all<{
        run_id: string;
        text: string;
      }>('SELECT run_id, text FROM guide_proposals WHERE chat_id = ?', chatId)
      .map((r) => [r.run_id, r.text]),
  );
