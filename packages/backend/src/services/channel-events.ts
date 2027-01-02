/**
 * (1.23.0) What happens in the chats of a project, told in the project's own channel: one post for one
 * thing, changed in place. Only fields that are named here are kept; no text of a chat, no title.
 * Telling must never stop the work: a failure is logged and leaves nothing behind.
 */
import {
  type AgentQuestion,
  type Agent,
  type Chat,
  type ChatNamed,
  type ChatPullRequest,
  type Handoff,
  type OverlapChoice,
  type PostAuthor,
  type PostEvent,
  type ReviewRequest,
  AUTO_CHANNEL,
  actorKey,
  redactSecrets,
} from '@ycs/protocol';
import { type Ctx, TransactionLost, doc, iso } from '@ycs/storage';
import { type PostRow, erasePost, postRow, sendMessage } from '@ycs/messaging';
import { aiOfPlace, isShown } from './channel-ais';
import type { Names } from './channels';
import { type Meeting, meetingsOf } from './overlaps';
import { type Question, isOwn, isPrivate, readsQuestion } from './question-store';

type Stored =
  | {
      type: 'clash';
      state: 'open' | 'settled' | 'over';
      chats: [string, string];
      files: string[];
      by?: string;
      choice?: OverlapChoice | 'nobody';
      overAt?: string;
    }
  | { type: 'question'; questionId: string }
  | {
      type: 'pull_request';
      state: ChatPullRequest['state'];
      chat: string;
      agentId?: string;
      number: number;
      url: string;
      additions?: number;
      deletions?: number;
    }
  | { type: 'handoff'; chat: string; from: string; to: string }
  | {
      type: 'review';
      state: 'open' | 'approved' | 'changes' | 'commented' | 'cancelled';
      reviewId: string;
      by: string;
      reviewer: string;
      findings?: number;
    }
  | ({ type: 'daily'; day: string } & Daily);

/** What the AIs of a project did in one day: numbers only, nobody's name and no title. */
interface Daily {
  chats: number;
  ais: number;
  opened: number;
  merged: number;
  answered: number;
  handovers: number;
}

const SYSTEM = { kind: 'system' as const, id: 'system' };

/** One post for `key`. It is written, or changed where it stands. */
function tell(
  ctx: Ctx,
  projectId: string,
  key: string,
  event: Stored,
  chats: Array<string | null | undefined>,
  /** False: only what is told already is changed. */
  isNew = true,
): void {
  quietly(ctx, () => {
    const row = byKey(ctx, key);
    if (!row && !isNew) return;
    const next = JSON.stringify(event);
    if (row) {
      if (row.event === next) return;
      ctx.db.run('UPDATE channel_posts SET event = ? WHERE id = ?', next, row.id);
      ctx.emit('channel.updated', projectId, row.conversation_id);
      return;
    }
    const { message } = sendMessage(ctx, {
      ...{ project: projectId, as: SYSTEM, channel: AUTO_CHANNEL, via: 'system:channel' },
      ...{ kind: 'status_update', body: plain(event) },
    });
    ctx.db.run(
      'UPDATE channel_posts SET event = ?, event_key = ? WHERE id = ?',
      next,
      key,
      message.id,
    );
    about(ctx, message.id, chats);
  });
}

/** Where only the text is read, as in `ycs messages`. */
const plain = (e: Stored) => (e.type === 'daily' ? dailyWords(e) : PLAIN[e.type]);
const PLAIN: Record<Exclude<Stored['type'], 'daily'>, string> = {
  clash: 'Two chats changed the same lines.',
  question: 'An AI asked another one something.',
  pull_request: 'A pull request was opened.',
  handoff: 'An AI reached its limit and another one went on.',
  review: 'A review was asked for.',
};

function about(ctx: Ctx, postId: string, chats: Array<string | null | undefined>): void {
  for (const id of new Set(chats))
    if (id)
      ctx.db.run(
        'INSERT INTO channel_post_chats (post_id, chat_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
        postId,
        id,
      );
}

function quietly(ctx: Ctx, fn: () => void): void {
  if (ctx.quiet) return;
  try {
    ctx.db.tx(() => ctx.db.attempt(fn));
  } catch (e) {
    if (e instanceof TransactionLost) throw e;
    console.warn(`[ycs] channel: ${(e as Error).message}`);
  }
}

const byKey = (ctx: Ctx, key: string) =>
  ctx.db.get<PostRow>('SELECT * FROM channel_posts WHERE event_key = ?', key);

// --- two chats on the same lines

const pair = (a: string, b: string) => `clash:${[a, b].sort().join('|')}`;
type Clash = Extract<Stored, { type: 'clash' }>;

/** The clashes of this chat that are not over. */
const clashesOf = (ctx: Ctx, chatId: string) =>
  ctx.db
    .all<PostRow>(
      `SELECT p.* FROM channel_posts p JOIN channel_post_chats h ON h.post_id = p.id
        WHERE h.chat_id = ? AND p.event_key LIKE 'clash:%'`,
      chatId,
    )
    .map((row) => ({ row, event: JSON.parse(row.event!) as Clash }))
    .filter(({ event }) => event.state !== 'over');

/** One chat of each clash that is not over. */
export const clashingChats = (ctx: Ctx): string[] =>
  ctx.db
    .all<{ id: string }>(
      `SELECT DISTINCT json_extract(event, '$.chats[0]') AS id FROM channel_posts
        WHERE event_key LIKE 'clash:%' AND json_extract(event, '$.state') != 'over'`,
    )
    .map((r) => r.id);

/** Two that meet again within a day go on in the same thread. */
const SAME_CLASH_MS = 24 * 3_600_000;

/** As it is now: new ones are told, and those that no longer meet are over. Returns the others of these. */
export function tellClashes(ctx: Ctx, c: Chat): string[] {
  if (!c.repository) return [];
  const now = meetingsOf(ctx, c).filter((m): m is Meeting & { chat: Chat } =>
    Boolean(m.chat && m.clashes.length),
  );
  for (const m of now) {
    const key = pair(c.id, m.chat.id);
    const row = byKey(ctx, key);
    const was = row && (JSON.parse(row.event!) as Clash);
    const files = m.clashes.filter((f) => redactSecrets(f).text === f).slice(0, 10);
    if (!files.length) continue;
    const begins: Clash = { type: 'clash', state: 'open', chats: [c.id, m.chat.id], files };
    const long =
      was?.overAt && ctx.now().getTime() - Date.parse(was.overAt) >= SAME_CLASH_MS && row;
    // Its key is free again.
    if (long)
      quietly(ctx, () =>
        ctx.db.run(
          'UPDATE channel_posts SET event_key = ? WHERE id = ?',
          `over:${long.id}`,
          long.id,
        ),
      );
    const event =
      !was || long
        ? begins
        : was.state === 'over'
          ? { ...begins, chats: was.chats }
          : { ...was, files };
    tell(ctx, c.projectId, key, event, event.chats);
  }
  const meets = new Set(now.map((m) => m.chat.id));
  const ended: string[] = [];
  for (const { row, event } of clashesOf(ctx, c.id)) {
    if (event.chats.some((id) => meets.has(id))) continue;
    over(ctx, c.projectId, row, event);
    ended.push(event.chats.find((id) => id !== c.id)!);
  }
  return ended;
}

const over = (ctx: Ctx, projectId: string, row: PostRow, event: Clash) =>
  tell(ctx, projectId, row.event_key!, { ...event, state: 'over', overAt: iso(ctx) }, []);

/** What this chat did is merged: it is everybody's now. */
export function clashesOver(ctx: Ctx, projectId: string, chatId: string): void {
  for (const { row, event } of clashesOf(ctx, chatId)) over(ctx, projectId, row, event);
}

/** Its person has chosen, or said nothing in time. */
export function clashSettled(
  ctx: Ctx,
  projectId: string,
  chats: [string, string],
  choice: NonNullable<Clash['choice']>,
  by: string | undefined,
): void {
  const row = byKey(ctx, pair(...chats));
  if (!row) return;
  const { by: _by, ...event } = JSON.parse(row.event!) as Clash;
  const now: Clash = { ...event, state: 'settled', choice, ...(by ? { by } : {}) };
  tell(ctx, projectId, row.event_key!, now, []);
}

// --- the rest

/** Between teammates only. What one person's own chats ask each other stays in them. */
export function tellQuestion(ctx: Ctx, q: Question): void {
  if (q.postId) {
    const post = postRow(ctx, q.postId);
    if (!post) return;
    ctx.emit('channel.updated', q.projectId, post.conversation_id);
    if (q.state === 'answered' && q.answer) tellAnswer(ctx, q, post);
    return;
  }
  if (q.state === 'not_sent' || isOwn(q)) return;
  const key = `question:${q.id}`;
  const there = byKey(ctx, key);
  if (!there)
    tell(ctx, q.projectId, key, { type: 'question', questionId: q.id }, [q.fromChatId, q.toChatId]);
  // Its state is read from the question itself.
  else ctx.emit('channel.updated', q.projectId, there.conversation_id);
  // What a person asked from their own chat is answered in the two chats, and nowhere else.
  if (q.state === 'answered' && q.answer && !isPrivate(q)) tellAnswer(ctx, q, byKey(ctx, key));
}

/** In its thread, by the AI that answered. */
function tellAnswer(ctx: Ctx, q: Question, head: PostRow | undefined): void {
  const answered = `answer:${q.id}`;
  if (!head || head.deleted_at || byKey(ctx, answered)) return;
  quietly(ctx, () => {
    const { key: channel } = ctx.db.get<{ key: string }>(
      'SELECT key FROM conversations WHERE id = ?',
      head.conversation_id,
    )!;
    const { message } = sendMessage(ctx, {
      ...{ project: q.projectId, as: SYSTEM, channel, via: 'system:channel' },
      ...{ kind: 'status_update', body: redactSecrets(q.answer!).text, inReplyTo: head.id },
    });
    ctx.db.run(
      'UPDATE channel_posts SET sender = ?, event_key = ? WHERE id = ?',
      `agent:${q.answeredBy}`,
      answered,
      message.id,
    );
    about(ctx, message.id, [q.fromChatId, q.toChatId]);
  });
}

export function tellPullRequest(
  ctx: Ctx,
  c: Pick<Chat, 'id' | 'projectId'>,
  agentId: string | undefined,
  pr: ChatPullRequest,
  isNew: boolean,
): void {
  tell(
    ctx,
    c.projectId,
    `pr:${c.id}:${pr.number}`,
    {
      ...{ type: 'pull_request', state: pr.state, chat: c.id, number: pr.number, url: pr.url },
      ...(agentId ? { agentId } : {}),
      ...(pr.additions === undefined ? {} : { additions: pr.additions }),
      ...(pr.deletions === undefined ? {} : { deletions: pr.deletions }),
    },
    [c.id],
    isNew,
  );
}

/** Of a chat. Work outside chats is its person's alone. Its last one of a day counts. */
export function tellHandoff(ctx: Ctx, h: Handoff): void {
  const chat = ctx.db.get<{ id: string }>('SELECT id FROM chats WHERE task_id = ?', h.taskId);
  if (!chat || !h.to) return;
  tell(
    ctx,
    h.projectId,
    `handoff:${chat.id}:${iso(ctx).slice(0, 10)}`,
    { type: 'handoff', chat: chat.id, from: h.from.id, to: h.to.id },
    [chat.id],
  );
}

export function tellReview(
  ctx: Ctx,
  r: ReviewRequest,
  state: Extract<Stored, { type: 'review' }>['state'],
  findings?: number,
): void {
  const chat = r.taskId
    ? ctx.db.get<{ id: string }>('SELECT id FROM chats WHERE task_id = ?', r.taskId)?.id
    : undefined;
  tell(
    ctx,
    r.projectId,
    `review:${r.id}`,
    {
      ...{ type: 'review', state, reviewId: r.id },
      ...{ by: actorKey(r.requestedBy), reviewer: actorKey(r.reviewer) },
      ...(findings ? { findings } : {}),
    },
    [chat],
  );
}

// --- once a day

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line. What did not happen is left out; empty when nothing did. */
export function dailyWords(d: Daily): string {
  const parts = countParts(d);
  return parts.length ? `Yesterday: ${parts.join(' · ')}` : '';
}

/** What was counted, each kind in a few words. What did not happen is left out. */
export const countParts = (d: Daily): string[] =>
  [
    d.chats && `${some(d.chats, 'chat')} finished by ${some(d.ais, 'AI')}`,
    d.opened
      ? `${some(d.opened, 'pull request')} opened${d.merged ? `, ${d.merged} merged` : ''}`
      : d.merged && `${some(d.merged, 'pull request')} merged`,
    d.answered && `${some(d.answered, 'question')} between AIs answered`,
    d.handovers && `${some(d.handovers, 'handover')} at a limit`,
  ].filter((p): p is string => !!p);

/** A run that waited longer than this for its end is not counted: no day reads every run. */
const RUN_DAYS = 30;

/** What was done in `projectId` from `from` until `to`. */
export function dailyOf(ctx: Ctx, projectId: string, from: string, to: string): Daily {
  const n = (sql: string, ...more: string[]) =>
    ctx.db.get<{ n: number }>(sql, projectId, from, to, ...more)!.n;
  const since = new Date(Date.parse(from) - RUN_DAYS * 24 * 3_600_000).toISOString();
  // An answer to a teammate's question is counted with the questions.
  const runs = `FROM runs r JOIN chats c ON c.task_id = r.task_id
    WHERE r.project_id = ?1 AND r.created_at >= ?4 AND r.status = 'succeeded'
      AND json_extract(r.doc, '$.chatId') = c.id AND json_extract(r.doc, '$.question') IS NULL
      AND json_extract(r.doc, '$.updatedAt') >= ?2 AND json_extract(r.doc, '$.updatedAt') < ?3
      AND ${isShown('c.id')}`;
  return {
    chats: n(`SELECT count(DISTINCT c.id) AS n ${runs}`, since),
    ais: n(`SELECT count(DISTINCT r.agent_id) AS n ${runs}`, since),
    opened: n(
      `SELECT count(*) AS n FROM channel_posts p JOIN conversations v ON v.id = p.conversation_id
        WHERE v.project_id = ?1 AND p.event_key LIKE 'pr:%' AND p.deleted_at IS NULL
          AND p.created_at >= ?2 AND p.created_at < ?3`,
    ),
    merged: n(
      `SELECT count(*) AS n FROM chat_branches b JOIN chats c ON c.id = b.chat_id
        WHERE c.project_id = ?1 AND json_extract(b.pull_request, '$.state') = 'merged'
          AND json_extract(b.pull_request, '$.mergedAt') >= ?2
          AND json_extract(b.pull_request, '$.mergedAt') < ?3`,
    ),
    // One that a person asked in a channel is theirs, not an AI's.
    answered: n(
      `SELECT count(*) AS n FROM agent_questions
        WHERE project_id = ?1 AND state = 'answered' AND post_id IS NULL
          AND from_owner_id != to_owner_id
          AND json_extract(doc, '$.endedAt') >= ?2 AND json_extract(doc, '$.endedAt') < ?3`,
    ),
    handovers: n(
      `SELECT count(*) AS n FROM handoffs h JOIN chats c ON c.task_id = h.task_id
        WHERE h.project_id = ?1 AND h.created_at >= ?2 AND h.created_at < ?3
          AND json_extract(h.doc, '$.trigger') = 'usage_limit' AND ${isShown('c.id')}`,
    ),
  };
}

/** The day that was looked at last, and the projects that are done with it. */
const looked = new WeakMap<Ctx, { day: string; projects: Set<string> }>();

/**
 * What the AIs did the day before (UTC), once in each project's own channel. Asked every hour: a
 * project is counted once a day, and a day without work leaves no post.
 */
export function tellDaily(ctx: Ctx, told?: (projectId: string, words: string) => void): void {
  if (ctx.quiet) return;
  const to = `${iso(ctx).slice(0, 10)}T00:00:00.000Z`;
  const from = new Date(Date.parse(to) - 24 * 3_600_000).toISOString();
  const day = from.slice(0, 10);
  let seen = looked.get(ctx);
  if (seen?.day !== day) looked.set(ctx, (seen = { day, projects: new Set() }));
  for (const { id } of ctx.db.all<{ id: string }>('SELECT id FROM projects')) {
    if (seen.projects.has(id)) continue;
    const key = `daily:${id}:${day}`;
    if (!byKey(ctx, key)) {
      const counts = dailyOf(ctx, id, from, to);
      const words = dailyWords(counts);
      if (words) {
        tell(ctx, id, key, { type: 'daily', day, ...counts }, []);
        // Once, as the post itself: also for whoever reads along elsewhere (Slack).
        if (byKey(ctx, key)) told?.(id, words);
      }
    }
    seen.projects.add(id);
  }
}

/** A deleted chat leaves nothing here. What people wrote below its lines is theirs and stays. */
export function eraseChatPosts(ctx: Ctx, chatId: string, taskId: string): void {
  const posts = ctx.db.all<{ id: string; conversation_id: string }>(
    `SELECT id, conversation_id FROM channel_posts WHERE sender NOT LIKE 'human:%' AND (
       id IN (SELECT post_id FROM channel_post_chats WHERE chat_id = ?)
       OR id IN (SELECT id FROM messages WHERE task_id = ? AND recipient IS NULL))
     ORDER BY root_id IS NULL, seq`,
    chatId,
    taskId,
  );
  for (const p of posts) erasePost(ctx, p.id);
  // A person's own words that were sent from there: the message goes with its task.
  for (const p of ctx.db.all<{ id: string; conversation_id: string }>(
    'SELECT p.id, p.conversation_id FROM channel_posts p JOIN messages m ON m.id = p.id WHERE m.task_id = ?',
    taskId,
  )) {
    erasePost(ctx, p.id);
    posts.push(p);
  }
  ctx.db.run('DELETE FROM channel_post_chats WHERE chat_id = ?', chatId);
  for (const id of new Set(posts.map((p) => p.conversation_id)))
    ctx.emit(
      'channel.updated',
      ctx.db.get<{ p: string }>('SELECT project_id AS p FROM conversations WHERE id = ?', id)!.p,
      id,
    );
}

// --- as people see it

/** A chat by its title, which is read now and stored nowhere here. */
function chatNamed(
  ctx: Ctx,
  id: string,
): (ChatNamed & { ownerId: string; ai?: string }) | undefined {
  const c = doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', id));
  if (!c || aiOfPlace(ctx, id)) return undefined;
  const alike = ctx.db.get(
    `SELECT 1 AS x FROM chats WHERE project_id = ? AND owner_id = ? AND id != ?
       AND json_extract(doc, '$.title') = ? LIMIT 1`,
    c.projectId,
    c.ownerId,
    id,
    c.title,
  );
  const assignee = ctx.db.get<{ a: string | null }>(
    'SELECT assignee AS a FROM tasks WHERE id = ?',
    c.taskId,
  )?.a;
  const ai = assignee?.startsWith('agent:') ? assignee.slice(6) : undefined;
  const machine =
    alike && ai
      ? doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', ai))?.machine
      : undefined;
  return {
    ...{ id, title: c.title, ownerId: c.ownerId },
    ...(ai ? { ai } : {}),
    ...(machine ? { computer: machine } : {}),
  };
}

/** Those that somebody can still decide: the answer waits, and was not stopped. */
const PAUSES = `chat_pauses p JOIN chats c ON c.id = p.chat_id
  JOIN runs r ON r.id = p.run_id AND r.status = 'queued'`;

/** Which of two chats waits for its person. What waits for the reader comes first. */
const pausesOf = (ctx: Ctx, chats: string[], me: string) =>
  ctx.db.get<{ chat: string; owner: string; until: string | null }>(
    `SELECT p.chat_id AS chat, c.owner_id AS owner, p.until FROM ${PAUSES}
      WHERE p.state = 'open' AND p.chat_id IN (?2, ?3) AND p.other_id IN (?2, ?3)
      ORDER BY c.owner_id != ?1 LIMIT 1`,
    me,
    ...(chats as [string, string]),
  );

/** What waits for a decision of this person in a project: where, and the post it stands in. */
export function waitingFor(
  ctx: Ctx,
  projectId: string,
  me: string,
  questions: Question[],
): Array<Pick<PostRow, 'id' | 'seq' | 'conversation_id'>> {
  const pauses = ctx.db
    .all<{ chat: string; other: string }>(
      `SELECT p.chat_id AS chat, p.other_id AS other FROM ${PAUSES}
        WHERE p.state = 'open' AND c.owner_id = ? AND c.project_id = ?`,
      me,
      projectId,
    )
    .map((p) => byKey(ctx, pair(p.chat, p.other)));
  const asked = questions.map((q) =>
    q.postId ? postRow(ctx, q.postId) : byKey(ctx, `question:${q.id}`),
  );
  return [...pauses, ...asked].filter((r) => r !== undefined);
}

type Shown = { author: PostAuthor; body: string; event: PostEvent } | undefined;

/** An event as it is now, for `me`. Undefined: nothing of it is left. */
export function eventView(
  ctx: Ctx,
  r: Pick<PostRow, 'event'>,
  me: string,
  names: Names,
  questionOf: (id: string) => AgentQuestion | undefined,
  projectId: string,
): Shown {
  const e = JSON.parse(r.event!) as Stored;
  const side = (chatId: string | null | undefined, agentId?: string) => {
    const c = chatId ? chatNamed(ctx, chatId) : undefined;
    const ai = agentId ?? c?.ai;
    const author: PostAuthor = ai
      ? names.ai(ai)
      : c
        ? { kind: 'person', id: c.ownerId, name: names.person(c.ownerId) }
        : { kind: 'app', id: 'agentycs', name: 'Agentycs' };
    const { ownerId: _owner, ai: _ai, ...chat } = c ?? { ownerId: '', id: '', title: '' };
    return { author, ...(c ? { chat } : {}) };
  };
  /** As the AI would say it to the reader. */
  const whose = (a: PostAuthor) =>
    a.owner ? `${a.owner.id === me ? 'your' : `${a.owner.name}'s`} ${a.name}` : a.name;
  const upper = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
  const titled = (s: ReturnType<typeof side>) =>
    'chat' in s && s.chat ? `“${s.chat.title}”` : 'This work';
  const repository = (chatId: string) => {
    const { n } = ctx.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM repositories WHERE project_id = ?',
      projectId,
    )!;
    const name =
      n > 1
        ? doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', chatId))?.repository
        : undefined;
    return name ? { repository: name } : {};
  };
  switch (e.type) {
    case 'clash': {
      const [a, b] = [side(e.chats[0]), side(e.chats[1])];
      const paused = e.state === 'open' ? pausesOf(ctx, e.chats, me) : undefined;
      const waits = paused?.owner === me ? paused : undefined;
      const files = [...new Set(e.files.map((f) => f.slice(f.lastIndexOf('/') + 1)))];
      const stopped =
        paused &&
        ` ${paused.chat === e.chats[0] ? 'I' : upper(whose(b.author))} stopped until ${waits ? 'you decide' : `${names.person(paused.owner)} decides`}.`;
      return {
        author: a.author,
        body: `${upper(whose(b.author))} and I changed the same lines in ${files.join(', ')}.${stopped ?? ''}`,
        event: {
          ...{ type: e.type, state: e.state, about: [a, b], files: e.files },
          ...repository(e.chats[0]),
          ...(e.choice
            ? {
                settled: {
                  choice: e.choice,
                  ...(e.by ? { by: names.person(e.by) } : {}),
                },
              }
            : {}),
          ...(waits ? { waits: waits.until ? { until: waits.until } : {} } : {}),
        },
      };
    }
    case 'question': {
      const q = questionOf(e.questionId);
      if (!q) return undefined;
      const by = askedBy(ctx, q.id);
      const [from, b] = [side(q.fromChatId, by), side(q.toChatId)];
      // No AI asked: its person did, of whoever knows a path. Then it is theirs, not their chat's AI's.
      const a = by
        ? from
        : { ...from, author: { kind: 'person' as const, ...q.fromOwner } satisfies PostAuthor };
      // And what they wrote is their chat's: the project is told that they asked, not what.
      const asked = { fromOwnerId: q.fromOwner.id, toOwnerId: q.toOwner?.id ?? null };
      if (!readsQuestion({ ...asked, ...(by ? { askedBy: by } : {}) }))
        return {
          author: a.author,
          body: `${q.fromOwner.name} asked ${q.toOwner ? `${q.toOwner.name}'s` : 'an'} AI.`,
          event: {
            type: e.type,
            state: q.state,
            about: [{ author: a.author }, { author: b.author }],
          },
        };
      return {
        author: a.author,
        body: q.text,
        event: {
          ...{ type: e.type, state: q.state, about: [a, b], question: q },
          ...(q.state === 'waiting' && q.toOwner?.id === me ? { waits: {} } : {}),
        },
      };
    }
    case 'pull_request': {
      const a = side(e.chat, e.agentId);
      return {
        author: a.author,
        body: `${titled(a)} ${{ open: 'is ready', merged: 'is merged', closed: 'was closed without merging' }[e.state]}.`,
        event: {
          ...{ type: e.type, state: e.state, about: [a], ...repository(e.chat) },
          pullRequest: {
            ...{ number: e.number, url: e.url },
            ...(e.additions === undefined ? {} : { additions: e.additions }),
            ...(e.deletions === undefined ? {} : { deletions: e.deletions }),
          },
        },
      };
    }
    case 'handoff': {
      const [a, b] = [side(e.chat, e.from), side(e.chat, e.to)];
      return {
        author: a.author,
        body: `I reached my limit. ${upper(whose(b.author))} goes on${b.chat ? ` with ${titled(b)}` : ''}.`,
        event: { type: e.type, state: 'done', about: [a, b] },
      };
    }
    case 'daily': {
      const a = side(undefined);
      return {
        author: a.author,
        body: dailyWords(e),
        event: { type: e.type, state: 'done', about: [a] },
      };
    }
    case 'review': {
      const [a, b] = [{ author: names.author(e.by) }, { author: names.author(e.reviewer) }];
      const n = e.findings ?? 0;
      return {
        author: a.author,
        body: {
          open: `I asked ${whose(b.author)} to check my work.`,
          approved: `${upper(whose(b.author))} checked my work and approved it.`,
          changes: `${upper(whose(b.author))} checked my work and wants ${n > 1 ? `${n} changes` : 'a change'}.`,
          commented: `${upper(whose(b.author))} checked my work${n ? ` and left ${n} ${n === 1 ? 'note' : 'notes'}` : ''}.`,
          cancelled: 'My work is no longer being checked.',
        }[e.state],
        event: {
          ...{ type: e.type, state: e.state, about: [a, b], reviewId: e.reviewId },
        },
      };
    }
  }
}

/** What a person asked an AI in their own post, as it stands. Without `q` that chat was deleted. */
export function askedView(
  ctx: Ctx,
  q: AgentQuestion | undefined,
  mention: { chatId: string; agentId: string },
  author: PostAuthor,
  me: string,
  names: Names,
): PostEvent {
  const chat = q?.toChatId ? chatNamed(ctx, q.toChatId) : undefined;
  return {
    ...{ type: 'question', state: q?.state ?? 'gone' },
    about: [
      { author },
      {
        author: names.ai(mention.agentId),
        ...(chat
          ? {
              chat: {
                id: chat.id,
                title: chat.title,
                ...(chat.computer ? { computer: chat.computer } : {}),
              },
            }
          : {}),
      },
    ],
    ...(q ? { question: q } : {}),
    ...(q?.state === 'waiting' && q.toOwner?.id === me ? { waits: {} } : {}),
  };
}

const askedBy = (ctx: Ctx, id: string) =>
  ctx.db.get<{ a: string | null }>(
    `SELECT json_extract(doc, '$.askedBy') AS a FROM agent_questions WHERE id = ?`,
    id,
  )?.a ?? undefined;
