/**
 * What follows from an answer in a chat, beyond the chat itself. Each part is noted with the run in
 * the same moment as the answer, and struck out in the same transaction that does it. So a server
 * that stops in between does the rest when it starts again, and nothing twice.
 *
 * To add a part: its name in `OWED` (runs.ts), and what it does here.
 */
import type { Run } from '@ycs/protocol';
import { type Ctx, AppError } from '@ycs/storage';
import { ZodError } from 'zod';
import { deliverTeamMessages } from './chats';
import { deliverQuestions, goOnAfter } from './questions';
import { type Owed, getRunRecord, owedBy, runsThatOwe, settleOwed } from './runs';

const PARTS: Record<Owed, (ctx: Ctx, run: Run) => void> = {
  news: deliverTeamMessages,
  questions: deliverQuestions,
  goOn: goOnAfter,
};

export function afterAnswer(ctx: Ctx, runId: string): void {
  for (const part of owedBy(ctx, runId))
    try {
      ctx.db.tx(() => {
        PARTS[part](ctx, getRunRecord(ctx, runId));
        settleOwed(ctx, runId, part);
      });
    } catch (e) {
      if (!(e instanceof AppError || e instanceof ZodError)) throw e;
      // Refused, not interrupted: the answer stands, and trying again would change nothing.
      console.warn(`[ycs] ${part}: ${e.message}`);
      settleOwed(ctx, runId, part);
    }
}

/** What a server that stopped left undone. */
export function afterRestart(ctx: Ctx): void {
  for (const id of runsThatOwe(ctx)) afterAnswer(ctx, id);
}
