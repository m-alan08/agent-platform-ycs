/**
 * (1.17.0) The live part of the team page: what every AI does now, what waits and for whom, and what
 * AIs told each other. A chat shows this to everyone in its project, so here it shows to the same
 * people. A task outside a chat shows only with a person whose work the caller may see. The rest is
 * left out in the queries themselves, so that neither a number nor a gap tells of it.
 */
import {
  type Message,
  type Run,
  type TeamExchange,
  type TeamWork,
  QUESTION_DAYS,
  redactSecrets,
} from '@ycs/protocol';
import {
  type Ctx,
  type Principal,
  accessibleProjectIds,
  iso,
  visibleDeveloperIds,
  readsChatsOf,
} from '@ycs/storage';
import { computerNote } from '../computers/known';
import { aiOfPlace, isShown } from './channel-ais';
import { nameOf } from './chats';
import { currentStep } from './live';
import { isPaused } from './pauses';
import { type Question, questionsWhere, stateNow } from './question-store';
import { workerReady } from './runs';

const MAX_WORK = 100;
const MAX_EXCHANGES = 50;
const MAX_TEXT = 300;
const MAX_STEP = 120;

/** Credentials go first: half of one would not be recognized. */
const short = (text: string, max: number) => {
  const t = redactSecrets(text).text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** Many lines are about the same few people and AIs. */
function once<T>(of: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>();
  return (key) => {
    if (!known.has(key)) known.set(key, of(key));
    return known.get(key)!;
  };
}

const readable = (ctx: Ctx, p: Principal) =>
  JSON.stringify([...(accessibleProjectIds(ctx.db, p) ?? [])]);

interface RunRow {
  doc: string;
  agent: string;
  lease: string | null;
  chat_id: string | null;
  chat_owner: string | null;
  chat_title: string | null;
  task_title: string;
  project: string;
}

/** Where a run stands, for somebody who looks at the whole team. */
function stateOf(ctx: Ctx, r: Run, lease: string | null): Pick<TeamWork, 'state' | 'until'> {
  const now = iso(ctx);
  if (r.status === 'awaiting_approval') return { state: 'waiting' };
  if (r.status === 'running' && lease && lease >= now) return { state: 'working' };
  if (r.status === 'paused') {
    if (r.pause?.kind !== 'usage_limit' && r.pause?.kind !== 'rate_limit')
      return { state: 'signed_out' };
    const { until } = r.pause;
    if (!until || until > now) return { state: 'limited', ...(until ? { until } : {}) };
  }
  // Its AI and a teammate's changed the same lines.
  if (r.status === 'queued' && isPaused(ctx, r.id)) return { state: 'waiting' };
  if (r.status === 'queued' && r.lastError?.kind === 'rate_limit' && r.runAt > now)
    return { state: 'limited', until: r.runAt };
  // It waits to be taken: also one whose computer went to sleep in the middle of it, and one whose
  // limit is over.
  if (computerNote(ctx, { ...r, status: 'queued' }).computer === 'signed_out')
    return { state: 'signed_out' };
  return { state: workerReady(ctx, r.agent.id) ? 'queued' : 'offline' };
}

/** Everything an AI has in hand, and every question that waits for a person. */
export function teamWork(ctx: Ctx, p: Principal): TeamWork[] {
  const projects = readable(ctx, p);
  const name = once((id) => nameOf(ctx, 'human', id));
  const rows = ctx.db.all<RunRow>(
    `SELECT r.doc, a.doc AS agent, r.lease_expires_at AS lease,
            CASE WHEN ${isShown('c.id')} THEN c.id END AS chat_id, c.owner_id AS chat_owner,
            json_extract(c.doc, '$.title') AS chat_title, json_extract(t.doc, '$.title') AS task_title,
            json_extract(p.doc, '$.name') AS project
       FROM agents a JOIN runs r ON r.agent_id = a.id
       JOIN projects p ON p.id = r.project_id JOIN tasks t ON t.id = r.task_id
       LEFT JOIN chats c
         ON c.id = coalesce(json_extract(r.doc, '$.chatId'), json_extract(r.doc, '$.question.chatId'))
      WHERE a.workspace_id = ?1
        AND r.status IN ('awaiting_approval', 'queued', 'running', 'paused')
        AND r.project_id IN (SELECT value FROM json_each(?2))
        AND json_extract(r.doc, '$.cancelRequested') IS NOT 1
        AND (c.id IS NOT NULL
          OR (json_extract(r.doc, '$.chatId') IS NULL AND json_extract(r.doc, '$.question') IS NULL
            AND a.developer_id IN (SELECT value FROM json_each(?3))))
      ORDER BY r.status = 'running' AND r.lease_expires_at >= ?4 DESC, r.created_at DESC
      LIMIT ${MAX_WORK}`,
    p.workspaceId,
    projects,
    JSON.stringify([...(visibleDeveloperIds(ctx.db, p) ?? [])]),
    iso(ctx),
  );
  const work = rows.map((row): TeamWork => {
    const r = JSON.parse(row.doc) as Run;
    const a = JSON.parse(row.agent) as { developerId: string; app?: TeamWork['app'] };
    const state = stateOf(ctx, r, row.lease);
    // The live answer is for people (services/live.ts), and an answer to a question has none: its
    // task says whose it is.
    const step =
      state.state !== 'working'
        ? null
        : r.question
          ? row.task_title
          : p.kind === 'human'
            ? currentStep(ctx, r.id)
            : null;
    return {
      id: r.id,
      personId: a.developerId,
      personName: name(a.developerId),
      agentId: r.agent.id,
      agentName: nameOf(ctx, 'agent', r.agent.id),
      ...(a.app ? { app: a.app } : {}),
      // A link only to a chat that the caller may open: a teammate sees the title, not the chat.
      chatId: row.chat_owner && readsChatsOf(row.chat_owner, p) ? row.chat_id : null,
      title: row.chat_title ?? row.task_title,
      projectName: row.project,
      ...state,
      step: step && short(step, MAX_STEP),
      ...(state.state === 'waiting' ? { waitsFor: name(r.ownerId) } : {}),
      since: r.history.findLast((h) => h.to === r.status)?.at ?? r.createdAt,
    };
  });
  return [...work, ...waitingQuestions(ctx, projects, name)]
    .sort(
      (a, b) =>
        Number(b.state === 'working') - Number(a.state === 'working') ||
        b.since.localeCompare(a.since),
    )
    .slice(0, MAX_WORK);
}

function waitingQuestions(ctx: Ctx, projects: string, name: (id: string) => string): TeamWork[] {
  const from = new Date(ctx.now().getTime() - QUESTION_DAYS * 24 * 3_600_000).toISOString();
  const waiting = questionsWhere(
    ctx,
    `rowid IN (SELECT rowid FROM agent_questions WHERE state = 'waiting' AND created_at > ?
       AND from_chat_id IS NOT NULL AND to_chat_id IS NOT NULL
       -- What a person asked themselves is no work of an AI, and is theirs (question-store.ts).
       AND json_extract(doc, '$.askedBy') IS NOT NULL
       AND project_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT ${MAX_WORK})`,
    from,
    projects,
  ).filter((q) => stateNow(ctx, q) === 'waiting');
  const chats = new Map(
    ctx.db
      .all<{ id: string; title: string; project: string }>(
        `SELECT c.id, json_extract(c.doc, '$.title') AS title, json_extract(p.doc, '$.name') AS project
           FROM chats c JOIN projects p ON p.id = c.project_id
          WHERE c.id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(waiting.map((q) => q.fromChatId)),
      )
      .map((c) => [c.id, c]),
  );
  return waiting.map((q) => ({
    id: q.id,
    personId: q.fromOwnerId,
    personName: name(q.fromOwnerId),
    agentId: q.askedBy!,
    agentName: nameOf(ctx, 'agent', q.askedBy!),
    chatId: readsChatsOf(q.fromOwnerId) ? q.fromChatId : null,
    title: chats.get(q.fromChatId!)!.title,
    projectName: chats.get(q.fromChatId!)!.project,
    state: 'waiting' as const,
    step: null,
    waitsFor: name(q.toOwnerId!),
    since: q.at,
  }));
}

/** Questions and news between AIs, as the chats of these projects show them. */
export function teamExchanges(ctx: Ctx, p: Principal): TeamExchange[] {
  const projects = readable(ctx, p);
  const human = once((id) => nameOf(ctx, 'human', id));
  const agent = once((id) => nameOf(ctx, 'agent', id));
  const person = (id: string) => ({ id, name: human(id) });
  const questions = questionsWhere(
    ctx,
    `rowid IN (SELECT rowid FROM agent_questions
       WHERE project_id IN (SELECT value FROM json_each(?1)) AND post_id IS NULL
         -- What a person typed in their own chat is for the two of them and the owner (isPrivate).
         AND (json_extract(doc, '$.askedBy') IS NOT NULL OR ?2 = 'owner' OR ?3 IN (from_owner_id, to_owner_id))
       ORDER BY created_at DESC LIMIT ${MAX_EXCHANGES})`,
    projects,
    p.kind === 'human' ? p.role : '',
    p.developerId,
  ).map((q: Question): TeamExchange => ({
    id: q.id,
    kind: 'question',
    fromName: q.askedBy ? agent(q.askedBy) : human(q.fromOwnerId),
    fromOwner: person(q.fromOwnerId),
    toOwner: q.toOwnerId ? person(q.toOwnerId) : null,
    fromChatId: q.fromChatId,
    toChatId: q.toChatId && !aiOfPlace(ctx, q.toChatId) ? q.toChatId : null,
    text: short(q.text, MAX_TEXT),
    state: stateNow(ctx, q),
    ...(q.answer ? { answer: short(q.answer, MAX_TEXT) } : {}),
    at: q.at,
  }));
  return [...questions, ...news(ctx, projects, agent, person)]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_EXCHANGES);
}

/** A message from one AI to another about a chat belongs to the chat it was for. */
function news(
  ctx: Ctx,
  projects: string,
  agent: (id: string) => string,
  person: (id: string) => { id: string; name: string },
): TeamExchange[] {
  const rows = ctx.db.all<{ doc: string; to_chat: string; from_owner: string; to_owner: string }>(
    `SELECT m.doc, c.id AS to_chat, f.developer_id AS from_owner, c.owner_id AS to_owner
       FROM messages m JOIN chats c ON c.task_id = m.task_id
       JOIN agents f ON f.id = substr(m.sender, 7)
      WHERE m.project_id IN (SELECT value FROM json_each(?)) AND m.sender LIKE 'agent:%'
        AND m.recipient LIKE 'agent:%'
        AND json_extract(m.doc, '$.kind') <> 'handoff'
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${MAX_EXCHANGES}`,
    projects,
  );
  const said = rows.map((r) => ({ ...r, m: JSON.parse(r.doc) as Message }));
  const runOf = (m: Message) => /^run-(.+)-team-\d+$/.exec(m.clientMessageId ?? '')?.[1];
  // A chat that was deleted since is not named: its runs are gone with it.
  const chatOf = new Map(
    ctx.db
      .all<{ run: string; chat: string }>(
        `SELECT r.id AS run, c.id AS chat FROM runs r JOIN chats c ON c.task_id = r.task_id
          WHERE r.id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(said.flatMap(({ m }) => runOf(m) ?? [])),
      )
      .map((x) => [x.run, x.chat]),
  );
  return said.map(({ m, to_chat, from_owner, to_owner }) => ({
    id: m.id,
    kind: 'news',
    fromName: agent(m.from.id),
    fromOwner: person(from_owner),
    toOwner: person(to_owner),
    fromChatId: chatOf.get(runOf(m) ?? '') ?? null,
    toChatId: to_chat,
    text: short(m.body, MAX_TEXT),
    at: m.createdAt,
  }));
}
