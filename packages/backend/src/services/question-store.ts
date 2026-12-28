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
import { type Ctx, iso } from '@ycs/storage';

const DAY_MS = 24 * 3_600_000;

/** What stands in the document. Everything that names another record is a column. */
interface QuestionDoc {
  text: string;
  /** The AI that asks, the run it asked in, and the message that one answered. A person: none. */
  askedBy?: string;
  runId?: string;
  messageId?: string;
  reason?: string;
  /** Allowed, and waiting until the chat's own answer is there, or an AI has room. */
  held?: boolean;
  /** Nobody is asked about it: it starts as soon as an AI of the person can answer. */
  automatic?: boolean;
  /** Its person clicked Allow for this very question. "Always allow" is no such click. */
  clicked?: boolean;
  /** The run in which the asking AI was told how it ended. */
  toldIn?: string;
  answer?: string;
  answeredBy?: string;
  /** Dismissed because its person took it into their own chat. */
  taken?: boolean;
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
  /** A person asked it in this post of a channel. */
  postId?: string;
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
  post_id: string | null;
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
      ...(r.post_id ? { postId: r.post_id } : {}),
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
    postId,
    state,
    at,
    ...rest
  } = q;
  ctx.db.run(
    `INSERT INTO agent_questions (id, project_id, from_chat_id, to_chat_id, from_owner_id,
       to_owner_id, task_id, post_id, state, created_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET task_id = excluded.task_id, state = excluded.state,
       doc = excluded.doc`,
    id,
    projectId,
    fromChatId,
    toChatId,
    fromOwnerId,
    toOwnerId,
    taskId,
    postId ?? null,
    state,
    at,
    JSON.stringify(rest satisfies QuestionDoc),
  );
  return q;
}

/** As if it had never been asked: nothing has begun for it. */
export const forgetQuestion = (ctx: Ctx, id: string) =>
  ctx.db.run('DELETE FROM agent_questions WHERE id = ?', id);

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

export const isOwn = (q: { fromOwnerId: string; toOwnerId: string | null }) =>
  q.fromOwnerId === q.toOwnerId;

/**
 * Whether an AI of this provider may begin this work. ChatGPT begins nothing for a teammate by itself:
 * `yes` is its person's own work, or their click for this very question. Asked wherever work begins.
 */
export const mayAnswerFor = (provider: string, yes: boolean): boolean =>
  yes || provider !== 'codex';

export const providerOf = (ctx: Ctx, agentId: string): string =>
  ctx.db.get<{ provider: string }>(
    `SELECT json_extract(doc, '$.provider') AS provider FROM agents WHERE id = ?`,
    agentId,
  )!.provider;

/** Whether the AI of this run may give the answer it was started for, and somebody still waits for it. */
export function mayAnswer(ctx: Ctx, r: Pick<Run, 'question' | 'agent'>): boolean {
  if (!r.question) return true;
  const [q] = questionsWhere(ctx, 'id = ?', r.question.id);
  return (
    !!q &&
    stateNow(ctx, q) === 'allowed' &&
    mayAnswerFor(providerOf(ctx, r.agent.id), isOwn(q) || !!q.clicked)
  );
}

/** What a teammate writes and what their AIs ask are allowed apart: neither stands for the other. */
const alwaysTable = (q: Question) => (q.postId ? 'question_always_people' : 'question_always');

/** From now on this person's AIs answer that teammate without a click. Only where people sign in. */
export function allowAlways(ctx: Ctx, q: Question): boolean {
  const workspace = workspaceOf(ctx, q.projectId);
  if (!workspace) return false;
  ctx.db.run(
    `INSERT INTO ${alwaysTable(q)} (workspace_id, owner_id, teammate_id, created_at)
     VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    workspace,
    q.toOwnerId,
    q.fromOwnerId,
    iso(ctx),
  );
  return true;
}

/** Between two chats of one person, or from a teammate they always allow. Off is off for both. */
export const needsNoClick = (ctx: Ctx, q: Question): boolean =>
  isOwn(q) ||
  (takesQuestions(ctx, q.toOwnerId!, q.projectId) &&
    !!ctx.db.get(
      `SELECT 1 AS x FROM ${alwaysTable(q)}
        WHERE workspace_id = ? AND owner_id = ? AND teammate_id = ?`,
      workspaceOf(ctx, q.projectId),
      q.toOwnerId,
      q.fromOwnerId,
    ));

/** How many of a day have been given to this person's AIs without asking them. Not their own. */
export const automaticToday = (ctx: Ctx, q: Question): number =>
  ctx.db.get<{ n: number }>(
    `SELECT count(*) AS n FROM agent_questions q JOIN projects p ON p.id = q.project_id
     WHERE q.to_owner_id = ?1 AND q.from_owner_id != ?1 AND q.created_at > ?2 AND q.id != ?3
       AND json_extract(q.doc, '$.automatic') AND p.workspace_id IS ?4`,
    q.toOwnerId,
    new Date(ctx.now().getTime() - DAY_MS).toISOString(),
    q.id,
    workspaceOf(ctx, q.projectId),
  )!.n;

const takesQuestions = (ctx: Ctx, personId: string, projectId: string) =>
  ctx.db.get<{ on: number }>(
    'SELECT questions_on AS "on" FROM person_settings WHERE workspace_id = ? AND developer_id = ?',
    workspaceOf(ctx, projectId) ?? '',
    personId,
  )?.on !== 0;

type Asking = { id: string; projectId: string; repository: string | null; ownerId: string };

/** Whether `chat` waits for `other`, itself or through chats it has asked. */
function waitsFor(ctx: Ctx, chat: string, other: string, seen = new Set<string>()): boolean {
  if (chat === other) return true;
  if (seen.has(chat)) return false;
  seen.add(chat);
  return questionsWhere(ctx, 'from_chat_id = ? AND to_owner_id = from_owner_id', chat).some(
    (q) => !!q.toChatId && isOpen(stateNow(ctx, q)) && waitsFor(ctx, q.toChatId, other, seen),
  );
}

/** Why this chat cannot ask another one of the same person. */
function whyNotAskOwn(ctx: Ctx, from: Asking, to: Asking): string | null {
  if (waitsFor(ctx, to.id, from.id)) return 'That chat waits for an answer from this one.';
  return questionsWhere(ctx, 'from_chat_id = ? AND to_chat_id = ?', from.id, to.id).some((q) =>
    isOpen(stateNow(ctx, q)),
  )
    ? 'That chat already has a question from this one.'
    : null;
}

/** Why this chat cannot ask that one. Null: it can. The answer says nothing about a chat elsewhere. */
export function whyNotAsk(
  ctx: Ctx,
  from: Asking,
  to: Asking | undefined,
  nameOf: (personId: string) => string,
): string | null {
  if (
    !to ||
    to.id === from.id ||
    to.projectId !== from.projectId ||
    to.repository !== from.repository ||
    !inProject(ctx, to.ownerId, to.projectId)
  )
    return 'There is no such chat to ask.';
  if (to.ownerId === from.ownerId) return whyNotAskOwn(ctx, from, to);
  if (!takesQuestions(ctx, to.ownerId, to.projectId))
    return `${nameOf(to.ownerId)} takes no questions.`;
  if (
    questionsWhere(ctx, 'from_chat_id = ? AND to_owner_id = ?', from.id, to.ownerId).some((q) =>
      isOpen(stateNow(ctx, q)),
    )
  )
    return `${nameOf(to.ownerId)} already has a question from this chat.`;
  return tooMany(ctx, from);
}

/** Of all that a person and their AIs ask teammates' AIs, in chats and in channels. */
function tooMany(ctx: Ctx, from: Pick<Asking, 'ownerId' | 'projectId'>): string | null {
  const today = ctx.db.get<{ n: number }>(
    `SELECT count(*) AS n FROM agent_questions q JOIN projects p ON p.id = q.project_id
     WHERE q.from_owner_id = ? AND q.created_at > ? AND q.state != 'not_sent'
       AND q.to_owner_id IS NOT q.from_owner_id
       AND p.workspace_id IS (SELECT workspace_id FROM projects WHERE id = ?)`,
    from.ownerId,
    new Date(ctx.now().getTime() - DAY_MS).toISOString(),
    from.projectId,
  )!.n;
  return today >= MAX_QUESTIONS_PER_DAY
    ? `At most ${MAX_QUESTIONS_PER_DAY} questions a day can be asked.`
    : null;
}

/** Why this person cannot ask that chat's AI in a channel. */
export function whyNotAskThere(ctx: Ctx, me: string, to: Asking): string | null {
  const own = to.ownerId === me;
  // Without sign-in anybody could ask in anybody's name.
  if (!own && !workspaceOf(ctx, to.projectId))
    return 'Only on a shared server can a teammate’s AI be asked.';
  if (!own && !takesQuestions(ctx, to.ownerId, to.projectId))
    return 'This person takes no questions.';
  if (
    questionsWhere(
      ctx,
      'post_id IS NOT NULL AND from_owner_id = ? AND to_chat_id = ?',
      me,
      to.id,
    ).some((q) => isOpen(stateNow(ctx, q)))
  )
    return 'It has not answered your last question yet.';
  return own ? null : tooMany(ctx, { ownerId: me, projectId: to.projectId });
}

// --- what has become of it

export const isOpen = (s: QuestionState) => s === 'waiting' || s === 'allowed';

/** Its time can be over, and people can have left, before anybody writes that down. */
export function stateNow(ctx: Ctx, q: Question): QuestionState {
  if (!isOpen(q.state)) return q.state;
  const late = ctx.now().getTime() - Date.parse(q.at) >= QUESTION_DAYS * DAY_MS;
  const there =
    (q.fromChatId || q.postId) &&
    q.toChatId &&
    inProject(ctx, q.fromOwnerId, q.projectId) &&
    inProject(ctx, q.toOwnerId!, q.projectId);
  return late || !there ? 'expired' : q.state;
}

type NameOf = (ctx: Ctx, kind: 'agent' | 'human', id: string) => string;
/** What the reader can do about it, if it is theirs to decide. */
type CanOf = (ctx: Ctx, q: Question) => Pick<AgentQuestion, 'can' | 'answers'>;

export function questionView(ctx: Ctx, q: Question, nameOf: NameOf, canOf: CanOf): AgentQuestion {
  const person = (id: string) => ({ id, name: nameOf(ctx, 'human', id) });
  const state = stateNow(ctx, q);
  const channel = q.postId
    ? ctx.db.get<{ id: string }>(
        'SELECT conversation_id AS id FROM channel_posts WHERE id = ?',
        q.postId,
      )?.id
    : undefined;
  return {
    id: q.id,
    projectId: q.projectId,
    fromChatId: q.fromChatId,
    toChatId: q.toChatId,
    fromName: q.askedBy ? nameOf(ctx, 'agent', q.askedBy) : nameOf(ctx, 'human', q.fromOwnerId),
    fromOwner: person(q.fromOwnerId),
    toOwner: q.toOwnerId ? person(q.toOwnerId) : null,
    text: q.text,
    state,
    ...(q.reason && ['waiting', 'not_sent'].includes(state) ? { reason: q.reason } : {}),
    ...(q.automatic && state !== 'waiting' ? { automatic: true } : {}),
    ...(state === 'waiting' ? canOf(ctx, q) : {}),
    ...(q.taken ? { taken: true } : {}),
    ...(channel ? { post: { channelId: channel, postId: q.postId! } } : {}),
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
    path: Array<{ id: string; at: string; brought?: string[] }>;
    runs: Run[];
  },
  nameOf: NameOf,
  canOf: CanOf,
): ChatEntry[] {
  const shown = new Set(path.map((m) => m.id));
  // Answers to questions of another version, which came along with a message of this one.
  const brought = new Set(path.flatMap((m) => m.brought ?? []));
  const place = (q: Question, at: string) => {
    if (brought.has(q.id)) return at; // before the message it came with
    const later = afterRun(runs, at) ?? at;
    return path[0] && later < path[0].at ? path[0].at : later;
  };
  return questionsWhere(ctx, 'from_chat_id = ?1 OR to_chat_id = ?1', chatId).flatMap((q) => {
    const state = stateNow(ctx, q);
    const newest = isOpen(state)
      ? all.at(-1)
      : (all.findLast((m) => m.at <= (q.endedAt ?? q.at)) ?? all[0]);
    if (
      !shown.has(q.fromChatId === chatId ? q.messageId! : (newest?.id ?? '')) &&
      !brought.has(q.id)
    )
      return [];
    return [
      { type: 'question' as const, ...questionView(ctx, q, nameOf, canOf), at: place(q, q.at) },
      ...(state === 'answered'
        ? [
            {
              type: 'reply' as const,
              id: q.id,
              received: q.fromChatId === chatId,
              agentName: nameOf(ctx, 'agent', q.answeredBy!),
              owner: { id: q.toOwnerId!, name: nameOf(ctx, 'human', q.toOwnerId!) },
              text: q.answer!,
              at: place(q, q.endedAt!),
            },
          ]
        : []),
    ];
  });
}

/**
 * What comes while the chat's own AI answers stands after that answer, which did not know it: when
 * that was. Undefined when nothing was being answered.
 */
export function afterRun(runs: Run[], at: string): string | undefined {
  const during = runs.find((r) => r.createdAt < at && (endOf(r) ?? '') > at);
  return during && endOf(during);
}

const endOf = (r: Run) =>
  ['succeeded', 'failed', 'cancelled'].includes(r.status) ? r.history.at(-1)?.at : undefined;

/** The questions of this chat that are over, one way or another, before its AI was told so. */
export function endedUntold(ctx: Ctx, chatId: string, runs: Run[]): Question[] {
  return questionsWhere(ctx, 'from_chat_id = ?', chatId).filter(
    (q) =>
      ['answered', 'dismissed', 'expired'].includes(stateNow(ctx, q)) &&
      !runs.some(
        (r) => wasRead(r) && (r.id === q.toldIn || (!!q.endedAt && r.createdAt > q.endedAt)),
      ),
  );
}

/** An AI read what this run says, or still will. Not one that was taken back before it began. */
export const wasRead = (r: Run) =>
  // What is asked in the AI's own app is told nothing of ours.
  !r.followed && (r.status !== 'cancelled' || r.history.some((h) => h.to === 'running'));
