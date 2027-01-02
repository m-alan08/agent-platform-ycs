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
import { type Ctx, iso, readsChatsOf } from '@ycs/storage';
import { aiOfPlace } from './channel-ais';
import type { Cause } from './chat-order';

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
  /** The run in which the asking AI was told how it ended. */
  toldIn?: string;
  answer?: string;
  answeredBy?: string;
  /** Another AI took the answer over from the one first at it. */
  instead?: { from: string; to: string; limit: boolean; until?: string };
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

/** Whether the answer this run was started for is still allowed, and somebody waits for it. */
export function mayAnswer(ctx: Ctx, r: Pick<Run, 'question'>): boolean {
  if (!r.question) return true;
  const [q] = questionsWhere(ctx, 'id = ?', r.question.id);
  return !!q && stateNow(ctx, q) === 'allowed';
}

/** What a teammate writes and what their AIs ask are allowed apart: neither stands for the other. */
export const byPerson = (q: Pick<Question, 'postId' | 'askedBy'>) => !!q.postId || !q.askedBy;

/**
 * What a person typed in their own chat for a teammate's AI, and its answer, are of those two chats:
 * for the two of them and for the owner of the organization. What an AI asks by itself, and what a
 * person writes in a channel, the project sees.
 */
export const isPrivate = (q: Pick<Question, 'postId' | 'askedBy'>) => !q.postId && !q.askedBy;
/** Whether the caller reads what this question and its answer say. */
export const readsQuestion = (
  q: Pick<Question, 'postId' | 'askedBy'> & { fromOwnerId: string; toOwnerId: string | null },
) => !isPrivate(q) || readsChatsOf(q.fromOwnerId) || (!!q.toOwnerId && readsChatsOf(q.toOwnerId));

const alwaysTable = (q: Question) => (byPerson(q) ? 'question_always_people' : 'question_always');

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

/** A question asked in a channel shows there how it stands: whoever looks is told to read it again. */
export function tellChannelOf(ctx: Ctx, questionId: string): void {
  const at = ctx.db.get<{ project: string; channel: string }>(
    `SELECT q.project_id AS project, p.conversation_id AS channel
       FROM agent_questions q JOIN channel_posts p ON p.id = q.post_id WHERE q.id = ?`,
    questionId,
  );
  if (at) ctx.emit('channel.updated', at.project, at.channel);
}

/** Nothing where both have one name, as the same AI on two computers has: it would say nothing. */
function insteadOf(ctx: Ctx, q: Question, nameOf: NameOf): Pick<AgentQuestion, 'instead'> {
  if (!q.instead) return {};
  const [fromName, toName] = [q.instead.from, q.instead.to].map((id) => nameOf(ctx, 'agent', id));
  if (fromName === toName) return {};
  return {
    instead: {
      fromName: fromName!,
      toName: toName!,
      limit: q.instead.limit,
      ...(q.instead.until ? { until: q.instead.until } : {}),
    },
  };
}

/** Whether a computer has the answer in hand now. One whose lease ran out has not. */
function workOf(ctx: Ctx, q: Question): 'queued' | 'working' {
  const at = ctx.db.get<{ x: number }>(
    `SELECT 1 AS x FROM runs WHERE task_id = ? AND status = 'running' AND lease_expires_at >= ?
       AND json_extract(doc, '$.question.id') = ? LIMIT 1`,
    ...[q.taskId, ctx.now().toISOString(), q.id],
  );
  return at ? 'working' : 'queued';
}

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
    toChatId: q.toChatId && !aiOfPlace(ctx, q.toChatId) ? q.toChatId : null,
    fromName: q.askedBy ? nameOf(ctx, 'agent', q.askedBy) : nameOf(ctx, 'human', q.fromOwnerId),
    fromOwner: person(q.fromOwnerId),
    toOwner: q.toOwnerId ? person(q.toOwnerId) : null,
    text: q.text,
    state,
    ...(q.reason && ['waiting', 'not_sent'].includes(state) ? { reason: q.reason } : {}),
    ...(q.automatic && state !== 'waiting' ? { automatic: true } : {}),
    ...(state === 'waiting' ? canOf(ctx, q) : {}),
    ...(q.taken ? { taken: true } : {}),
    ...(state === 'allowed' ? { work: workOf(ctx, q) } : {}),
    ...(['allowed', 'answered'].includes(state) ? insteadOf(ctx, q, nameOf) : {}),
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
): Array<[ChatEntry, Cause]> {
  const shown = new Set(path.map((m) => m.id));
  const here = new Set(runs.map((r) => r.id));
  /** By its time, unless it is known what it came from or with. */
  const placed = (at: string, cause: Cause) => {
    if (cause.by || cause.along) return { at, cause };
    const during = runDuring(runs, at);
    const later = during?.end ?? at;
    return {
      at: path[0] && later < path[0].at ? path[0].at : later,
      cause: { ...cause, during: during?.id },
    };
  };
  return questionsWhere(ctx, 'from_chat_id = ?1 OR to_chat_id = ?1', chatId).flatMap(
    (q): Array<[ChatEntry, Cause]> => {
      const state = stateNow(ctx, q);
      const newest = isOpen(state)
        ? all.at(-1)
        : (all.findLast((m) => m.at <= (q.endedAt ?? q.at)) ?? all[0]);
      const asked = q.fromChatId === chatId;
      // The answer to a question of another version, which came along with a message of this one.
      const along = path.find((m) => m.brought?.includes(q.id))?.id;
      if (!shown.has(asked ? q.messageId! : (newest?.id ?? '')) && !along) return [];
      const known = (runId: string | undefined) =>
        asked && !along && runId && here.has(runId) ? runId : undefined;
      const put = placed(q.at, { along, by: known(q.runId) });
      const question: ChatEntry = {
        type: 'question',
        ...questionView(ctx, q, nameOf, canOf),
        at: put.at,
      };
      if (state !== 'answered') return [[question, put.cause]];
      const came = placed(q.endedAt!, { along, told: known(q.toldIn) });
      const reply: ChatEntry = {
        type: 'reply',
        id: q.id,
        received: asked,
        agentName: nameOf(ctx, 'agent', q.answeredBy!),
        owner: { id: q.toOwnerId!, name: nameOf(ctx, 'human', q.toOwnerId!) },
        text: q.answer!,
        at: came.at,
      };
      return [
        [question, put.cause],
        [reply, { ...came.cause, question }],
      ];
    },
  );
}

/**
 * When a run was asked for, in the order of its chat (`stampIn`). `createdAt` is what the clock said,
 * for how long it has waited. Only the last steps of a run are kept, so the first can be gone.
 */
export const askedAt = (r: Run) => (r.history[0]?.from === null ? r.history[0].at : r.createdAt);

/**
 * What comes while the chat's own AI answers stands after that answer, which did not know it: the run,
 * and when it ended. Undefined when nothing was being answered.
 */
export function runDuring(runs: Run[], at: string): { id: string; end: string } | undefined {
  const r = runs.find((x) => askedAt(x) < at && (endOf(x) ?? '') >= at);
  return r && { id: r.id, end: endOf(r)! };
}

const endOf = (r: Run) =>
  ['succeeded', 'failed', 'cancelled'].includes(r.status) ? r.history.at(-1)?.at : undefined;

/** The questions of this chat that are over, one way or another, before its AI was told so. */
export function endedUntold(ctx: Ctx, chatId: string, runs: Run[]): Question[] {
  return questionsWhere(ctx, 'from_chat_id = ?', chatId).filter(
    (q) =>
      ['answered', 'dismissed', 'expired'].includes(stateNow(ctx, q)) &&
      !runs.some(
        (r) => wasRead(r) && (r.id === q.toldIn || (!!q.endedAt && askedAt(r) > q.endedAt)),
      ),
  );
}

/** An AI read what this run says, or still will. Not one that was taken back before it began. */
export const wasRead = (r: Run) =>
  // What is asked in the AI's own app is told nothing of ours.
  !r.followed && (r.status !== 'cancelled' || r.history.some((h) => h.to === 'running'));
