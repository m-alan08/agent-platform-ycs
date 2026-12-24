/**
 * Questions between AIs: the records, who may be asked, and how they show in a chat. By itself, so
 * that chats can show them without knowing how they are answered (questions.ts).
 */
import {
  type AgentQuestion,
  type ChatEntry,
  MAX_QUESTIONS_PER_DAY,
  QUESTION_DAYS,
  type QuestionState,
  type Run,
} from '@ycs/protocol';
import { type Ctx } from '@ycs/storage';

const DAY_MS = 24 * 3_600_000;

/** What stands in the document. Everything that names another record is a column. */
interface QuestionDoc {
  text: string;
  /** The AI that asks, the run it asked in, and the message that one answered. */
  askedBy: string;
  runId: string;
  messageId: string;
  reason?: string;
  /** Allowed, and waiting until the chat's own answer is there. */
  held?: boolean;
  answer?: string;
  answeredBy?: string;
  endedAt?: string;
}
export interface Question extends QuestionDoc {
  id: string;
  projectId: string;
  fromChatId: string | null;
  toChatId: string | null;
  fromOwnerId: string;
  toOwnerId: string | null;
  taskId: string | null;
  state: QuestionState;
  at: string;
}

interface Row {
  id: string;
  project_id: string;
  from_chat_id: string | null;
  to_chat_id: string | null;
  from_owner_id: string;
  to_owner_id: string | null;
  task_id: string | null;
  state: QuestionState;
  created_at: string;
  doc: string;
}

export function questionsWhere(ctx: Ctx, where: string, ...params: Array<string | null>) {
  return ctx.db
    .all<Row>(`SELECT * FROM agent_questions WHERE ${where} ORDER BY created_at, rowid`, ...params)
    .map((r): Question => ({
      ...(JSON.parse(r.doc) as QuestionDoc),
      id: r.id,
      projectId: r.project_id,
      fromChatId: r.from_chat_id,
      toChatId: r.to_chat_id,
      fromOwnerId: r.from_owner_id,
      toOwnerId: r.to_owner_id,
      taskId: r.task_id,
      state: r.state,
      at: r.created_at,
    }));
}

export function saveQuestion(ctx: Ctx, q: Question): Question {
  const {
    id,
    projectId,
    fromChatId,
    toChatId,
    fromOwnerId,
    toOwnerId,
    taskId,
    state,
    at,
    ...rest
  } = q;
  ctx.db.run(
    `INSERT INTO agent_questions (id, project_id, from_chat_id, to_chat_id, from_owner_id,
       to_owner_id, task_id, state, created_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, state = excluded.state,
       doc = excluded.doc`,
    id,
    projectId,
    fromChatId,
    toChatId,
    fromOwnerId,
    toOwnerId,
    taskId,
    state,
    at,
    JSON.stringify(rest satisfies QuestionDoc),
  );
  return q;
}

// --- who may be asked

export const workspaceOf = (ctx: Ctx, projectId: string) =>
  ctx.db.get<{ workspace_id: string | null }>(
    'SELECT workspace_id FROM projects WHERE id = ?',
    projectId,
  )?.workspace_id ?? null;

/** Still in the organization and in the project. Without sign-in the server knows no membership. */
export function inProject(ctx: Ctx, personId: string, projectId: string): boolean {
  const workspace = workspaceOf(ctx, projectId);
  return (
    !workspace ||
    !!ctx.db.get(
      `SELECT 1 AS x FROM workspace_members m WHERE m.workspace_id = ?1 AND m.developer_id = ?2
         AND (m.role = 'owner' OR EXISTS (
           SELECT 1 FROM project_access a WHERE a.project_id = ?3 AND a.developer_id = ?2))`,
      workspace,
      personId,
      projectId,
    )
  );
}

const takesQuestions = (ctx: Ctx, personId: string, projectId: string) =>
  ctx.db.get<{ on: number }>(
    'SELECT questions_on AS "on" FROM person_settings WHERE workspace_id = ? AND developer_id = ?',
    workspaceOf(ctx, projectId) ?? '',
    personId,
  )?.on !== 0;

type Asking = { id: string; projectId: string; repository: string | null; ownerId: string };

/** Why this chat cannot ask that one. Null: it can. The answer says nothing about a chat elsewhere. */
export function whyNotAsk(
  ctx: Ctx,
  from: Asking,
  to: Asking | undefined,
  nameOf: (personId: string) => string,
): string | null {
  if (
    !to ||
    to.ownerId === from.ownerId ||
    to.projectId !== from.projectId ||
    to.repository !== from.repository ||
    !inProject(ctx, to.ownerId, to.projectId)
  )
    return 'There is no such chat to ask.';
  if (!takesQuestions(ctx, to.ownerId, to.projectId))
    return `${nameOf(to.ownerId)} takes no questions.`;
  if (
    questionsWhere(ctx, 'from_chat_id = ? AND to_owner_id = ?', from.id, to.ownerId).some((q) =>
      isOpen(stateNow(ctx, q)),
    )
  )
    return `${nameOf(to.ownerId)} already has a question from this chat.`;
  const today = ctx.db.get<{ n: number }>(
    `SELECT count(*) AS n FROM agent_questions q JOIN projects p ON p.id = q.project_id
     WHERE q.from_owner_id = ? AND q.created_at > ? AND q.state != 'not_sent'
       AND p.workspace_id IS (SELECT workspace_id FROM projects WHERE id = ?)`,
    from.ownerId,
    new Date(ctx.now().getTime() - DAY_MS).toISOString(),
    from.projectId,
  )!.n;
  return today >= MAX_QUESTIONS_PER_DAY
    ? `At most ${MAX_QUESTIONS_PER_DAY} questions a day can be asked.`
    : null;
}

// --- what has become of it

export const isOpen = (s: QuestionState) => s === 'waiting' || s === 'allowed';

/** Its time can be over, and people can have left, before anybody writes that down. */
export function stateNow(ctx: Ctx, q: Question): QuestionState {
  if (!isOpen(q.state)) return q.state;
  const late = ctx.now().getTime() - Date.parse(q.at) >= QUESTION_DAYS * DAY_MS;
  const there =
    q.fromChatId &&
    q.toChatId &&
    inProject(ctx, q.fromOwnerId, q.projectId) &&
    inProject(ctx, q.toOwnerId!, q.projectId);
  return late || !there ? 'expired' : q.state;
}

type NameOf = (ctx: Ctx, kind: 'agent' | 'human', id: string) => string;

export function questionView(ctx: Ctx, q: Question, nameOf: NameOf): AgentQuestion {
  const person = (id: string) => ({ id, name: nameOf(ctx, 'human', id) });
  const state = stateNow(ctx, q);
  return {
    id: q.id,
    projectId: q.projectId,
    fromChatId: q.fromChatId,
    toChatId: q.toChatId,
    fromName: nameOf(ctx, 'agent', q.askedBy),
    fromOwner: person(q.fromOwnerId),
    toOwner: q.toOwnerId ? person(q.toOwnerId) : null,
    text: q.text,
    state,
    ...(q.reason && ['waiting', 'not_sent'].includes(state) ? { reason: q.reason } : {}),
    at: q.at,
  };
}

/**
 * The questions of a chat, asked and received, in one version of it. In the chat that asked they
 * belong to the message that led to them. In the other one an open question is in the newest version,
 * and later stays in the one that was the newest when it ended.
 */
export function questionEntries(
  ctx: Ctx,
  chatId: string,
  {
    all,
    path,
    runs,
  }: {
    all: Array<{ id: string; at: string }>;
    path: Array<{ id: string; at: string }>;
    runs: Run[];
  },
  nameOf: NameOf,
): ChatEntry[] {
  const shown = new Set(path.map((m) => m.id));
  const place = (at: string) => {
    // What comes while the chat's own AI answers stands after that answer, which did not know it.
    const during = runs.find((r) => r.createdAt < at && (endOf(r) ?? '') > at);
    const later = during ? endOf(during)! : at;
    return path[0] && later < path[0].at ? path[0].at : later;
  };
  return questionsWhere(ctx, 'from_chat_id = ?1 OR to_chat_id = ?1', chatId).flatMap((q) => {
    const state = stateNow(ctx, q);
    const newest = isOpen(state)
      ? all.at(-1)
      : (all.findLast((m) => m.at <= (q.endedAt ?? q.at)) ?? all[0]);
    if (!shown.has(q.fromChatId === chatId ? q.messageId : (newest?.id ?? ''))) return [];
    return [
      { type: 'question' as const, ...questionView(ctx, q, nameOf), at: place(q.at) },
      ...(state === 'answered'
        ? [
            {
              type: 'reply' as const,
              id: q.id,
              received: q.fromChatId === chatId,
              agentName: nameOf(ctx, 'agent', q.answeredBy!),
              owner: { id: q.toOwnerId!, name: nameOf(ctx, 'human', q.toOwnerId!) },
              text: q.answer!,
              at: place(q.endedAt!),
            },
          ]
        : []),
    ];
  });
}

const endOf = (r: Run) =>
  ['succeeded', 'failed', 'cancelled'].includes(r.status) ? r.history.at(-1)?.at : undefined;
