/**
 * How often the answer to one message of a chat went on by itself after every AI of its person was at
 * its limit. It only ever serves a message the person sent, and not more than `MAX_CONTINUES` times.
 * By itself, so that runs and chats can both use it.
 */
import { MAX_CONTINUES, type Run } from '@ycs/protocol';
import type { Ctx } from '@ycs/storage';
import { ASKED } from './working';

/** The message that this run answers, or goes on answering for another run. */
function messageOf(ctx: Ctx, run: Pick<Run, 'id' | 'taskId'>): string | undefined {
  const row = ctx.db.get<{ key: string }>(
    `SELECT idempotency_key AS key FROM runs
      WHERE task_id = ?1 AND rowid <= (SELECT rowid FROM runs WHERE id = ?2)
        AND substr(idempotency_key, 1, ?3) = ?4
      ORDER BY rowid DESC LIMIT 1`,
    run.taskId,
    run.id,
    ASKED.length,
    ASKED,
  );
  return row?.key.slice(ASKED.length);
}

/** The answer of a chat that waits at a limit of its AI. Not an answer to a teammate's question. */
export const waitsAtLimit = (r: Run): boolean =>
  !!r.chatId && !r.question && r.status === 'paused' && r.pause?.kind === 'usage_limit';

export function continuesOf(ctx: Ctx, run: Pick<Run, 'id' | 'taskId' | 'chatId'>): number {
  const message = run.chatId && messageOf(ctx, run);
  if (!message) return 0;
  return (
    ctx.db.get<{ n: number }>(
      'SELECT n FROM chat_continues WHERE chat_id = ? AND message_id = ?',
      run.chatId!,
      message,
    )?.n ?? 0
  );
}

export const mayContinue = (ctx: Ctx, run: Pick<Run, 'id' | 'taskId' | 'chatId'>): boolean =>
  continuesOf(ctx, run) < MAX_CONTINUES;

/** It goes on by itself now, for the message that `run` answered. */
export function noteContinue(ctx: Ctx, run: Pick<Run, 'id' | 'taskId' | 'chatId'>): void {
  const message = run.chatId && messageOf(ctx, run);
  if (!message) return;
  ctx.db.run(
    `INSERT INTO chat_continues (chat_id, message_id, n) VALUES (?, ?, 1)
     ON CONFLICT(chat_id, message_id) DO UPDATE SET n = n + 1`,
    run.chatId!,
    message,
  );
}
