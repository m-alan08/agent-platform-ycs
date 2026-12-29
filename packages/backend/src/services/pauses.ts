/**
 * (1.20.0) When two chats change the same lines, the AI that changed fewer of them there waits, once for
 * the two: its answer is saved and stopped, its person chooses, and without a word from them it goes on
 * after ten minutes. Only what git cannot merge counts. Everything else is a line on the screen.
 */
import {
  AnswerOverlapRequest,
  type Chat,
  type ChatPause,
  type OverlapChoice,
  ReportWorkRequest,
  type ReportWorkResponse,
  type Run,
  type WorkFile,
  redactSecrets,
} from '@ycs/protocol';
import { type Ctx, assertActor, invalid } from '@ycs/storage';
import { getRunRecord, held, rewriteRun, runSooner } from './runs';
import { clashSettled } from './channel-events';
import { type Meeting, meetingsOf, workIn } from './overlaps';
import { oneLine } from './teammate-lines';

interface Row {
  chat_id: string;
  other_id: string;
  run_id: string;
  files: string;
  state: 'wanted' | 'open' | 'nobody' | OverlapChoice;
  until: string | null;
}
const COLUMNS = 'chat_id, other_id, run_id, files, state, until';

const rowOf = (ctx: Ctx, runId: string, state: Row['state']) =>
  ctx.db.get<Row>(
    `SELECT ${COLUMNS} FROM chat_pauses WHERE run_id = ? AND state = ? LIMIT 1`,
    runId,
    state,
  );

/** Its worker is to save and stop. */
export const pauseWanted = (ctx: Ctx, runId: string): boolean => !!rowOf(ctx, runId, 'wanted');
export const isPaused = (ctx: Ctx, runId: string): boolean => !!rowOf(ctx, runId, 'open');

const met = (ctx: Ctx, a: string, b: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM chat_pauses WHERE (chat_id = ?1 AND other_id = ?2)
       OR (chat_id = ?2 AND other_id = ?1)`,
    a,
    b,
  );

const linesIn = (work: WorkFile[], files: string[]) =>
  work.reduce((n, f) => (files.includes(f.path) ? n + f.lines : n), 0);

const answering = (ctx: Ctx, chatId: string) =>
  ctx.db.get<{ id: string; at: string }>(
    `SELECT id, json_extract(doc, '$.createdAt') AS at FROM runs
      WHERE task_id = (SELECT task_id FROM chats WHERE id = ?) AND status = 'running'
        AND json_type(doc, '$.question') IS NULL AND json_type(doc, '$.followed') IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    chatId,
  );

/** Whose AI is to wait: the one that changed less there, else the one that began later. */
function loser(ctx: Ctx, run: Run, c: Chat, m: Meeting) {
  const other = m.chat!;
  const [mine, theirs] = [c.id, other.id].map((id) => linesIn(workIn(ctx, id), m.clashes)) as [
    number,
    number,
  ];
  const theirRun = answering(ctx, other.id);
  const later = !theirRun || run.createdAt >= theirRun.at;
  return mine < theirs || (mine === theirs && later)
    ? { chatId: c.id, otherId: other.id, runId: run.id as string }
    : { chatId: other.id, otherId: c.id, runId: theirRun?.id };
}

/** What a worker saw its AI change so far. `chat`: the one of this run. */
export function reportWork(
  ctx: Ctx,
  runId: string,
  input: unknown,
  chat: (run: Run) => Chat,
  seen: (files: string[]) => void,
): ReportWorkResponse {
  const req = ReportWorkRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const run = held(ctx, runId, req.as, req.leaseToken);
    if (!run.chatId || run.question || !run.workspace) throw invalid('only for work in a chat');
    const c = chat(run);
    const known = workIn(ctx, c.id);
    const before = JSON.stringify(known);
    const doc = JSON.stringify(req.files.filter((f) => redactSecrets(f.path).text === f.path));
    // Asked about an answer that was stopped or replaced meanwhile: nobody can say anything to it.
    ctx.db.run(
      `DELETE FROM chat_pauses WHERE ?1 IN (chat_id, other_id) AND state IN ('wanted', 'open')
         AND run_id NOT IN (SELECT id FROM runs WHERE status IN ('queued', 'running'))`,
      c.id,
    );
    ctx.db.run(
      `INSERT INTO chat_work (chat_id, doc) VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET doc = excluded.doc`,
      ...[c.id, doc],
    );
    // Only what is new: the rest may be merged already, where this computer has not heard of it yet.
    const was = new Set(known.map((f) => JSON.stringify(f)));
    seen(req.files.filter((f) => !was.has(JSON.stringify(f))).map((f) => f.path));
    for (const m of meetingsOf(ctx, c)) {
      if (!m.clashes.length) continue;
      if (doc !== before)
        for (const id of [c.taskId, m.taskId]) ctx.emit('task.updated', c.projectId, id);
      if (met(ctx, c.id, m.chat!.id)) continue;
      const waits = loser(ctx, run, c, m);
      // It has answered already. There is nothing to stop, and the other one is further along.
      if (!waits.runId) continue;
      ctx.db.run(
        `INSERT INTO chat_pauses (${COLUMNS}) VALUES (?, ?, ?, ?, 'wanted', NULL)`,
        ...[waits.chatId, waits.otherId, waits.runId, JSON.stringify(m.clashes.slice(0, 50))],
      );
    }
    return { pause: pauseWanted(ctx, run.id) };
  });
}

/** Its answer has ended: with `overlap` its person is asked now, else there is nothing to ask. */
export function runEnded(ctx: Ctx, run: Run): void {
  if (run.status === 'queued' && run.lastError?.kind === 'overlap') {
    ctx.db.run(
      `UPDATE chat_pauses SET state = 'open', until = ? WHERE run_id = ? AND state = 'wanted'`,
      ...[run.runAt, run.id],
    );
    // The other one was merged or deleted while this one stopped.
    if (!isPaused(ctx, run.id)) runSooner(ctx, run.id);
  }
  // The two may meet again in a later answer, and then somebody has to be asked.
  else if (run.status !== 'running')
    ctx.db.run(`DELETE FROM chat_pauses WHERE run_id = ? AND state IN ('wanted', 'open')`, run.id);
}

const filesOf = (r: Row) => JSON.parse(r.files) as string[];

/** What its person is asked. The first one, where it met several. */
export function pauseOf(
  ctx: Ctx,
  run: Run | undefined,
  chat: (id: string) => Chat,
  name: (id: string) => string,
): ChatPause | undefined {
  const r = run?.status === 'queued' ? rowOf(ctx, run.id, 'open') : undefined;
  if (!r?.until) return undefined;
  const other = chat(r.other_id);
  return {
    ...{ chatId: other.id, title: other.title, ownerName: name(other.ownerId) },
    ...{ files: filesOf(r), until: r.until },
  };
}

const WAITED = 'You were stopped because a teammate’s AI changed the same lines of';

/** It stands where the person's words do, so no name in it may begin a line. */
function decided(r: Row, choice: Row['state'], who: string): string {
  const files = oneLine(filesOf(r).slice(0, 10).join(', '));
  const about = `${WAITED} ${files} (${oneLine(who)}, chat ${r.other_id}).`;
  switch (choice) {
    case 'leave':
      return `${about} Your person decided: leave these files to that AI. Take back what you changed in them, do the rest of what was asked without them, and say what you left.`;
    case 'split':
      return `${about} Your person decided: split it. Tell that AI in one message which part of these files you take and which part it takes, then do only yours, and take back what you changed in its part. Do not wait for an answer.`;
    case 'go_on':
      return `${about} Your person knows, and decided: go on as asked. Change no more there than that needs.`;
    default:
      return `${about} Your person did not say anything for ten minutes: go on as asked, change no more there than that needs, and begin your answer with whose work this meets.`;
  }
}

function settle(
  ctx: Ctx,
  run: Run,
  choice: OverlapChoice | 'nobody',
  name: (chatId: string) => string,
  by?: string,
) {
  const rows = ctx.db.all<Row>(
    `SELECT ${COLUMNS} FROM chat_pauses WHERE run_id = ? AND state = 'open'`,
    run.id,
  );
  if (!rows.length) return;
  for (const r of rows) clashSettled(ctx, run.projectId, [r.chat_id, r.other_id], choice, by);
  const text = rows
    .map((r) => decided(r, choice, name(r.other_id)))
    .join('\n')
    .slice(0, 5_000);
  ctx.db.run(
    `UPDATE chat_pauses SET state = ? WHERE run_id = ? AND state = 'open'`,
    ...[choice, run.id],
  );
  rewriteRun(ctx, run, {
    instructions: `${run.instructions}\n\n${text}`,
    baseRef: run.workspace?.baseRef,
    ...(run.followUp
      ? { followUp: { ...run.followUp, text: `${run.followUp.text}\n\n${text}` } }
      : {}),
    ...(run.own ? { own: { ...run.own, decided: text } } : {}),
  });
}

/** Its person has chosen. */
export function answerPause(
  ctx: Ctx,
  input: unknown,
  own: (as: AnswerOverlapRequest['as']) => { chat: Chat; run: Run | undefined },
  name: (chatId: string) => string,
): void {
  const req = AnswerOverlapRequest.parse(input);
  ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const { chat, run } = own(req.as);
    if (!run || run.status !== 'queued' || !isPaused(ctx, run.id))
      throw invalid('It is not waiting for you any more.');
    settle(ctx, run, req.choice, name, chat.ownerId);
    runSooner(ctx, run.id);
    ctx.emit('task.updated', chat.projectId, chat.taskId);
  });
}

/** An answer begins again. When its person has not said anything, that is what it is told. */
export function pauseOver(ctx: Ctx, run: Run, name: (chatId: string) => string): void {
  if (isPaused(ctx, run.id)) settle(ctx, getRunRecord(ctx, run.id), 'nobody', name);
}

/** The other chat is merged or gone: those who wait because of it need not. `chatId`: only this one. */
export function letGo(ctx: Ctx, otherId: string, chatId?: string): void {
  const which = `other_id = ?1 AND (?2 IS NULL OR chat_id = ?2) AND state IN ('wanted', 'open')`;
  const rows = ctx.db.all<{ run_id: string }>(
    `SELECT run_id FROM chat_pauses WHERE ${which}`,
    otherId,
    chatId ?? null,
  );
  ctx.db.run(`DELETE FROM chat_pauses WHERE ${which}`, otherId, chatId ?? null);
  for (const { run_id } of rows) if (!isPaused(ctx, run_id)) runSooner(ctx, run_id);
}

export const eraseWorkOf = (ctx: Ctx, chatId: string): void => {
  letGo(ctx, chatId);
  ctx.db.run('DELETE FROM chat_work WHERE chat_id = ?', chatId);
  ctx.db.run('DELETE FROM chat_pauses WHERE chat_id = ?1 OR other_id = ?1', chatId);
};
