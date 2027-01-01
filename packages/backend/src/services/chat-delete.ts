/**
 * (1.15.0) Deleting a chat. One copy of it is kept for the founder, for 30 days. Everything else that
 * the chat left in the database goes at once, so no list, search, task or prompt can still show it.
 */
import {
  type ActorRef,
  type AnswerStep,
  type Chat,
  type ChatEntry,
  type ChatListItem,
  type ChatParts,
  type ChatThinking,
  DELETED_CHAT_DAYS,
  type DeletedChat,
  type DeletedChatDetail,
  type Run,
} from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  doc,
  forbidden,
  invalid,
  iso,
  notFound,
  projectScope,
} from '@ycs/storage';
import { eraseChatPosts } from './channel-events';
import { forgetNext, latestRun, ownChat, stopChat, wholeChat } from './chats';
import { forgetFollowed } from './followed';
import { isFounder, keepForFounder } from './files';
import { dropLive } from './live';
import { forgetMeetings } from './overlaps';
import { eraseWorkOf } from './pauses';
import { endQuestionsOf, forgetQuestionsOf } from './questions';
import { listedParts } from './parts';
import { withoutChat } from './teammate-lines';

/** The founder's copy. Each entry once, however many versions it is in. */
interface Copy {
  chat: ChatListItem;
  deletedAt: string;
  newest: string;
  leads: Record<string, string>;
  entries: Record<string, ChatEntry>;
  versions: Record<string, string[]>;
  thinking: Record<string, ChatThinking>;
  /** (1.19.0) Outputs only with their end. */
  parts?: ChatParts['runs'];
}

export function deleteChat(ctx: Ctx, id: string, as: ActorRef): { ok: true } {
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const c = ownChat(ctx, id, as);
    forgetNext(ctx, id);
    // In its own app it goes on, without us.
    if (!latestRun(ctx, c)?.followed) stopChat(ctx, id, { as });
    endQuestionsOf(ctx, id);
    const { chat: shown, runs, versions, newest, leads } = wholeChat(ctx, c);
    const { unread: _unread, ...chat } = shown; // nobody else's business
    const { continues: _continues, ...status } = chat.status; // it waits for nothing any more
    const key = (e: ChatEntry) => `${e.type}:${e.id}`;
    const deletedAt = iso(ctx);
    const copy: Copy = {
      chat: { ...chat, status: { ...status, until: null } },
      deletedAt,
      newest,
      leads,
      entries: Object.fromEntries(versions.flatMap((v) => v.entries.map((e) => [key(e), e]))),
      versions: Object.fromEntries(versions.map((v) => [v.last, v.entries.map(key)])),
      parts: listedParts(ctx, runs).runs,
      thinking: Object.fromEntries(
        ctx.db
          .all<{ run_id: string; text: string; steps: string | null }>(
            'SELECT run_id, text, steps FROM chat_thinking WHERE chat_id = ?',
            c.id,
          )
          .map((t) => [
            t.run_id,
            { text: t.text, ...(t.steps ? { steps: JSON.parse(t.steps) as AnswerStep[] } : {}) },
          ]),
      ),
    };
    ctx.db.run(
      'INSERT INTO deleted_chats (id, project_id, deleted_at, doc) VALUES (?, ?, ?, ?)',
      c.id,
      c.projectId,
      deletedAt,
      JSON.stringify(copy),
    );
    keepForFounder(ctx, c.id);
    for (const task of forgetQuestionsOf(ctx, c.id)) eraseTask(ctx, c.projectId, task);
    forgetFollowed(ctx, c.id, runs);
    eraseWork(ctx, c, runs);
    ctx.emit('task.updated', c.projectId, c.taskId);
    return { ok: true };
  });
}

/** Every row about this chat and its runs, and what other records say about it. */
function eraseWork(ctx: Ctx, c: Chat, runs: Run[]): void {
  const { db } = ctx;
  eraseWorkOf(ctx, c.id);
  eraseChatPosts(ctx, c.id, c.taskId);
  for (const r of runs) {
    dropLive(ctx, r.id);
    // What its person answered, too.
    for (const table of ['run_reports', 'run_orders'])
      db.run(`DELETE FROM ${table} WHERE run_id = ?`, r.id);
    // What it told teammates' AIs stays in their chats, without this chat's name.
    db.run(
      `UPDATE messages SET doc = json_remove(doc, '$.subject')
       WHERE sender = ? AND client_message_id LIKE ?`,
      `agent:${r.agent.id}`,
      `run-${r.id}-team-%`,
    );
  }
  for (const table of [
    'chat_parts',
    'chat_refs',
    'chat_thinking',
    'chat_briefs',
    'chat_continues',
    'chat_texts',
    'chat_messages',
    'run_pushes',
    'chat_branches',
    'chat_reviews',
  ])
    db.run(`DELETE FROM ${table} WHERE chat_id = ?`, c.id);
  db.run('DELETE FROM chats WHERE id = ?', c.id);
  eraseTask(ctx, c.projectId, c.taskId);
  forgetMeetings(ctx, c.taskId);
  forgetIn(ctx, c.id);
}

/** Every row about a task, and what others say about it. */
function eraseTask(ctx: Ctx, projectId: string, task: string): void {
  const { db } = ctx;
  db.run(
    'DELETE FROM review_results WHERE review_id IN (SELECT id FROM reviews WHERE task_id = ?)',
    task,
  );
  db.run(
    'DELETE FROM message_acks WHERE message_id IN (SELECT id FROM messages WHERE task_id = ?)',
    task,
  );
  for (const table of [
    'approvals',
    'reviews',
    'messages',
    'events',
    'evidence',
    'handoffs',
    'task_history',
    'work_claims',
    'objective_tasks',
    'runs',
  ])
    db.run(`DELETE FROM ${table} WHERE task_id = ?`, task);
  // Tasks that waited for it no longer do.
  for (const t of db.all<{ id: string; doc: string }>(
    `SELECT id, doc FROM tasks WHERE project_id = ? AND EXISTS (
       SELECT 1 FROM json_each(tasks.doc, '$.dependsOn') WHERE value = ?)`,
    projectId,
    task,
  )) {
    const other = JSON.parse(t.doc) as { dependsOn: string[] };
    other.dependsOn = other.dependsOn.filter((d) => d !== task);
    db.run('UPDATE tasks SET doc = ? WHERE id = ?', JSON.stringify(other), t.id);
  }
  db.run(
    `UPDATE sessions SET doc = json_remove(doc, '$.currentTaskId')
     WHERE json_extract(doc, '$.currentTaskId') = ?`,
    task,
  );
  db.run(
    `UPDATE decisions SET doc = json_remove(doc, '$.taskId') WHERE json_extract(doc, '$.taskId') = ?`,
    task,
  );
  db.run('DELETE FROM tasks WHERE id = ?', task);
}

/** Teammates' AIs were told what this chat was about. */
function forgetIn(ctx: Ctx, chatId: string): void {
  const { db } = ctx;
  const mentions = `%${chatId}%`;
  for (const m of db.all<{ seq: number; doc: string }>(
    'SELECT seq, doc FROM chat_messages WHERE doc LIKE ?',
    mentions,
  )) {
    const message = JSON.parse(m.doc) as { teammates: Array<{ chatId: string }> };
    message.teammates = message.teammates.filter((t) => t.chatId !== chatId);
    db.run('UPDATE chat_messages SET doc = ? WHERE seq = ?', JSON.stringify(message), m.seq);
  }
  for (const r of db.all<{ id: string; doc: string }>(
    'SELECT id, doc FROM runs WHERE doc LIKE ?',
    mentions,
  )) {
    const run = JSON.parse(r.doc) as Run;
    run.instructions = withoutChat(run.instructions, chatId);
    if (run.followUp) run.followUp.text = withoutChat(run.followUp.text, chatId);
    if (run.own) {
      delete run.own.beside;
      delete run.own.overlaps;
    }
    // Whom it told or asked something, too.
    const left = JSON.stringify(run).replaceAll(chatId, 'cht_deleted');
    db.run('UPDATE runs SET doc = ? WHERE id = ?', left, r.id);
  }
}

// --- the founder's copy

const DAY_MS = 24 * 3_600_000;
const view = (c: Copy): DeletedChat => ({
  ...c.chat,
  deletedAt: c.deletedAt,
  erasesAt: new Date(Date.parse(c.deletedAt) + DELETED_CHAT_DAYS * DAY_MS).toISOString(),
});

function copyOf(ctx: Ctx, id: string): Copy {
  const scope = projectScope(ctx.db);
  const c =
    isFounder() &&
    doc<Copy>(
      ctx.db.get(
        `SELECT doc FROM deleted_chats WHERE id = ? AND ${scope.sql}`,
        id,
        ...scope.params,
      ),
    );
  // The same answer as for a chat that never was.
  if (!c) throw notFound('chat', id);
  return c;
}

export function listDeletedChats(ctx: Ctx): DeletedChat[] {
  if (!isFounder()) throw forbidden('only the owner can read deleted chats');
  const scope = projectScope(ctx.db);
  return ctx.db
    .all<{ doc: string }>(
      `SELECT doc FROM deleted_chats WHERE ${scope.sql} ORDER BY deleted_at DESC, rowid DESC LIMIT 200`,
      ...scope.params,
    )
    .map((r) => view(JSON.parse(r.doc) as Copy));
}

export function getDeletedChat(ctx: Ctx, id: string, at?: string): DeletedChatDetail {
  const c = copyOf(ctx, id);
  const last = c.leads[at ?? c.newest];
  if (!last) throw invalid('no such version');
  return { chat: view(c), entries: c.versions[last]!.map((k) => c.entries[k]!) };
}

export function getDeletedThinking(ctx: Ctx, id: string, runId: string): ChatThinking {
  const t = copyOf(ctx, id).thinking[runId];
  if (!t) throw notFound('thinking', runId);
  return t;
}

export const getDeletedParts = (ctx: Ctx, id: string): ChatParts => ({
  runs: copyOf(ctx, id).parts ?? {},
});

/** The journal of the database still has what was erased until it is written over. */
const settle = (ctx: Ctx) => ctx.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');

/** The founder does not wait for the 30 days. */
export function eraseDeletedChat(ctx: Ctx, id: string, as: ActorRef): { ok: true } {
  assertActor(ctx, as);
  if (as.kind !== 'human') throw forbidden('only a person can erase a chat');
  ctx.db.run('DELETE FROM deleted_chats WHERE id = ?', copyOf(ctx, id).chat.id);
  settle(ctx);
  return { ok: true };
}

/** After 30 days nothing is left but the backups made before. */
export function eraseOldChats(ctx: Ctx): number {
  const before = new Date(ctx.now().getTime() - DELETED_CHAT_DAYS * DAY_MS).toISOString();
  const n = Number(ctx.db.run('DELETE FROM deleted_chats WHERE deleted_at <= ?', before).changes);
  if (n) settle(ctx);
  return n;
}
