import type { Ctx } from '@ycs/storage';

/** Whose chat it is. By itself, so that runs and chats can both ask without knowing each other. */
export const chatOwner = (ctx: Ctx, chatId: string | undefined): string | undefined =>
  chatId
    ? ctx.db.get<{ owner_id: string }>('SELECT owner_id FROM chats WHERE id = ?', chatId)?.owner_id
    : undefined;
