/**
 * (1.21.0) An answer in a chat needs one request to begin and one to end. Each request takes as long as
 * the way to the server and back, so what a worker used to ask for and to report one by one comes with
 * its run, and is done with its answer.
 */
import {
  CompleteRunRequest,
  type Message,
  type Run,
  type RunBrief,
  canTransition,
  evidenceAfter,
  redactSecrets,
  taskAfter,
} from '@ycs/protocol';
import { type Ctx, assertActor, docs } from '@ycs/storage';
import { ackMessage } from '@ycs/messaging';
import { filesForRun } from './chats';
import { folderHead } from './folders';
import { recordEvidence } from './reviews';
import { getRunRecord, held } from './runs';
import { getTaskRecord, updateTask } from './tasks';

const inChat = (run: Run) => !!(run.chatId || run.question) && run.mode !== 'review';

export function briefFor(ctx: Ctx, runId: string): RunBrief | undefined {
  const run = getRunRecord(ctx, runId);
  if (!inChat(run)) return undefined;
  return {
    task: getTaskRecord(ctx, run.taskId),
    files: filesForRun(ctx, run.id),
    ...(run.chatId && !run.workspace ? { folder: folderHead(ctx, run) } : {}),
  };
}

/** What a worker would do after the answer, in the same transaction as the answer. */
export function settled(ctx: Ctx, runId: string, input: unknown): unknown {
  const req = CompleteRunRequest.parse(input);
  const output = req.result?.output;
  if (!req.settle || req.outcome !== 'succeeded' || !output) return input;
  const { as } = req;
  assertActor(ctx, as);
  const run = held(ctx, runId, as, req.leaseToken);
  if (!inChat(run)) return input;
  if (output.acknowledged)
    for (const m of docs<Message>(
      ctx.db.all(
        `SELECT doc FROM messages WHERE task_id = ? AND recipient = ?
         AND state NOT IN ('acknowledged', 'failed')`,
        run.taskId,
        `agent:${as.id}`,
      ),
    ))
      if (m.kind === 'delegation' || m.id === run.messageId)
        ackMessage(ctx, m.id, { as, note: `accepted by managed run ${run.id}`, via: 'worker' });

  const workspace = req.result?.workspace;
  const { target, reason: why } = taskAfter(output, workspace, !!run.chatId);
  const reason = redactSecrets(why).text;
  const { state } = getTaskRecord(ctx, run.taskId);
  // Both name the run: what it did counts for nothing once it was stopped.
  const from = { as, via: 'worker', leaseToken: req.leaseToken };
  const move = (change: object) => updateTask(ctx, run.taskId, { ...from, ...change });
  if (target && state !== target && !(target === 'completed' && state === 'verified')) {
    if (state === 'assigned' || (state === 'blocked' && target === 'completed'))
      move({ state: 'in_progress' });
    // Somebody may have closed it meanwhile. The answer stands all the same.
    if (canTransition(getTaskRecord(ctx, run.taskId).state, target))
      move({
        state: target,
        note: `managed run ${run.id}: ${reason.slice(0, 180)}`,
        ...(target === 'blocked' ? { blockedReason: reason.slice(0, 200) } : {}),
      });
  }

  const provider = req.result?.provider ?? 'unknown';
  const evidenceIds = evidenceAfter(run.id, output, provider, workspace).map(
    (e) =>
      ctx.db.get<{ id: string }>(
        `SELECT id FROM evidence WHERE task_id = ? AND json_extract(doc, '$.ref') = ?`,
        run.taskId,
        e.ref,
      )?.id ??
      recordEvidence(ctx, {
        ...{ ...from, project: run.projectId, taskId: run.taskId, source: 'observed' },
        ...e,
        summary: redactSecrets(e.summary).text.slice(0, 200),
      }).id,
  );
  return workspace
    ? { ...req, result: { ...req.result, workspace: { ...workspace, evidenceIds } } }
    : req;
}
