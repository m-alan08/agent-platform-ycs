/**
 * (1.24.0) An AI that is asked in a channel by its name alone. Questions belong to a chat, so it has
 * one for each project, made when it is first asked. It is never shown as a chat: the thread has it all.
 */
import type { Ctx } from '@ycs/storage';

/** For a query on chats: only those that people have. */
export const isShown = (id = 'id') => `${id} NOT IN (SELECT chat_id FROM channel_ais)`;

/** The AI whose place this is, or none for an ordinary chat. */
export const aiOfPlace = (ctx: Ctx, chatId: string): string | undefined =>
  ctx.db.get<{ a: string }>('SELECT agent_id AS a FROM channel_ais WHERE chat_id = ?', chatId)?.a;

export const placeOfAi = (ctx: Ctx, projectId: string, agentId: string): string | undefined =>
  ctx.db.get<{ c: string }>(
    'SELECT chat_id AS c FROM channel_ais WHERE project_id = ? AND agent_id = ?',
    projectId,
    agentId,
  )?.c;

export const keepPlace = (ctx: Ctx, projectId: string, agentId: string, chatId: string) =>
  ctx.db.run(
    'INSERT INTO channel_ais (project_id, agent_id, chat_id) VALUES (?, ?, ?)',
    projectId,
    agentId,
    chatId,
  );
