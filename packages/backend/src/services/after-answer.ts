/**
 * What follows from the end of a run: for those whose work it meets, the review loop, its objective,
 * and after an answer in a chat what it has for others. Each part is noted with the run in the same
 * moment as its end, and struck out in the same transaction that does it. So a server that stops in
 * between does the rest when it starts again, and nothing twice.
 *
 * To add a part: its name in `AFTER_END` or `AFTER_ANSWER` (runs.ts), and what it does here.
 */
import type { Run } from '@ycs/protocol';
import { type Ctx, AppError } from '@ycs/storage';
import { ZodError } from 'zod';
import { afterImplementCancelled, afterImplementRun, afterReviewRun } from './autonomy';
import { deliverTeamMessages, workEnded } from './chats';
import { afterObjectiveRun } from './objectives';
import { deliverQuestions, goOnAfter } from './questions';
import { type Owed, getRunRecord, owedBy, runsThatOwe, saidDone, settleOwed } from './runs';

const PARTS: Record<Owed, (ctx: Ctx, run: Run) => void> = {
  // (1.20.0) What it kept, for those whose work it meets.
  overlaps: (ctx, run) => workEnded(ctx, run.id),
  // (1.8.0) The loop's next step; a step that cannot be requested leaves the run as it is.
  autonomy: (ctx, run) => {
    afterImplementRun(ctx, run);
    afterReviewRun(ctx, getRunRecord(ctx, run.id));
    afterImplementCancelled(ctx, getRunRecord(ctx, run.id), saidDone(run));
  },
  // (1.9.0) The objective's next step: accept a plan, start ready tasks, report progress.
  objective: afterObjectiveRun,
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
      // Refused, not interrupted: the end stands, and trying again would change nothing.
      console.warn(`[ycs] ${part}: ${e.message}`);
      settleOwed(ctx, runId, part);
    }
}

/** What a server that stopped left undone. */
export function afterRestart(ctx: Ctx): void {
  for (const id of runsThatOwe(ctx))
    try {
      afterAnswer(ctx, id);
    } catch (e) {
      // It stays owed. The others are not kept waiting for it.
      console.warn(`[ycs] after run ${id}: ${(e as Error).message}`);
    }
}
