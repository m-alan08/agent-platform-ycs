/** (1.23.0) Channels as people see them. For people only: AIs post through `/messages`. */
import {
  type ActorRef,
  type Agent,
  type Channel,
  type ChannelPost,
  type ChannelsView,
  type Chat,
  type Conversation,
  type Developer,
  type CallMention,
  type ChatAi,
  type PostMention,
  type Message,
  type PostAuthor,
  type PostThread,
  type PostsPage,
  type Project,
  type ChannelPerson,
  AUTO_CHANNEL,
  ChannelMineRequest,
  CreateChannelRequest,
  EditPostRequest,
  PostRequest,
  PostsQuery,
  UpdateChannelRequest,
  newId,
  visibleName,
} from '@ycs/protocol';
import {
  type Ctx,
  accessibleProjectIds,
  assertActor,
  conflict,
  currentPrincipal,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  parseActorKey,
  projectScope,
  resolveProject,
} from '@ycs/storage';
import {
  type PostRow,
  assertNoSecrets,
  autoChannel,
  erasePost,
  getMessage,
  postRow,
  sendMessage,
  setMentions,
  upsertConversation,
} from '@ycs/messaging';
import { stampIn } from './chat-order';
import { aiName, aisOf, canDecide, nameOf } from './chats';
import { lacks } from './files';
import { askFromPost, askAnew, endQuestionOf, endQuestionsIn, placeFor } from './questions';
import { askedView, eventView, waitingFor } from './channel-events';
import { inProject, questionView, questionsWhere, stateNow } from './question-store';

interface Place {
  id: string;
  project_id: string;
  key: string;
  archived_at: string | null;
  doc: string;
}

const COLUMNS = 'c.id, c.project_id, c.key, c.archived_at, c.doc';

// --- who asks

function person(ctx: Ctx, as: ActorRef): string {
  if (as.kind !== 'human') throw forbidden('Channels are read and written here by people.');
  assertActor(ctx, as);
  return as.id;
}
const viewer = (ctx: Ctx, query: { as?: string }): string => {
  if (!query.as) throw invalid('as is required: human:<id>');
  return person(ctx, parseActorKey(query.as));
};

/** The same answer for one elsewhere as for none. */
function placeOf(ctx: Ctx, id: string): Place {
  const scope = projectScope(ctx.db, 'c.project_id');
  const c = ctx.db.get<Place>(
    `SELECT ${COLUMNS} FROM conversations c WHERE c.id = ? AND c.kind = 'channel' AND ${scope.sql}`,
    id,
    ...scope.params,
  );
  if (!c) throw notFound('channel', id);
  return c;
}

const isOwner = () => {
  const p = currentPrincipal();
  return !p || p.role === 'owner';
};

// --- names

/** Who looks like somebody else or like Agentycs, or has left, is shown with the name they signed in with. */
export function namesOf(ctx: Ctx) {
  const p = currentPrincipal();
  const look = (d: Developer) => visibleName(d.displayName) || d.handle;
  const all = docs<Developer>(
    p
      ? ctx.db.all(
          `SELECT d.doc FROM developers d JOIN workspace_members m ON m.developer_id = d.id
            WHERE m.workspace_id = ?`,
          p.workspaceId,
        )
      : ctx.db.all('SELECT doc FROM developers'),
  );
  const here = new Set(all.map((d) => d.id));
  const folded = (s: string) => s.normalize('NFKC').toLowerCase();
  const seen = new Map<string, number>([
    ['agentycs', 1],
    ['system', 1],
  ]);
  for (const d of all) seen.set(folded(look(d)), (seen.get(folded(look(d))) ?? 0) + 1);
  const people = new Map<string, string>();
  const ais = new Map<string, Agent | undefined>();
  const personName = (id: string): string => {
    let name = people.get(id);
    if (name === undefined) {
      const d = doc<Developer>(ctx.db.get('SELECT doc FROM developers WHERE id = ?', id));
      name = !d
        ? 'Somebody'
        : !here.has(d.id) || (seen.get(folded(look(d))) ?? 0) > 1 || look(d).endsWith(')')
          ? `${look(d)} (${d.handle})`
          : look(d);
      people.set(id, name);
    }
    return name;
  };
  const ai = (id: string): PostAuthor => {
    if (!ais.has(id))
      ais.set(id, doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', id)));
    const a = ais.get(id);
    if (!a) return { kind: 'ai', id, name: 'An AI' };
    return {
      ...{ kind: 'ai', id, name: visibleName(aiName(a)) || 'An AI', provider: a.provider },
      ...(a.app ? { app: a.app } : {}),
      owner: { id: a.developerId, name: personName(a.developerId) },
    };
  };
  return {
    person: personName,
    ai,
    /** Of `messages.sender`. */
    author(sender: string): PostAuthor {
      const [kind, id] = sender.split(':') as [string, string];
      return kind === 'agent'
        ? ai(id)
        : kind === 'human'
          ? { kind: 'person', id, name: personName(id) }
          : { kind: 'app', id: 'agentycs', name: 'Agentycs' };
    },
  };
}
export type Names = ReturnType<typeof namesOf>;

/** As the repository is called now, also after it was renamed on GitHub. */
function projectName(ctx: Ctx, id: string): string {
  const p = ctx.db.get<{ doc: string; full: string | null }>(
    'SELECT doc, github_full_name AS full FROM projects WHERE id = ?',
    id,
  )!;
  return p.full?.split('/').at(-1) || (JSON.parse(p.doc) as Project).name;
}

// --- what is new

/** What is older than their access counts as read. */
const accessSince = (ctx: Ctx, projectId: string, me: string): string =>
  !currentPrincipal()
    ? ''
    : (ctx.db.get<{ at: string }>(
        `SELECT coalesce(
           (SELECT created_at FROM project_access WHERE project_id = ?1 AND developer_id = ?2),
           (SELECT m.created_at FROM workspace_members m JOIN projects p ON p.workspace_id = m.workspace_id
             WHERE p.id = ?1 AND m.developer_id = ?2), '') AS at`,
        projectId,
        me,
      )?.at ?? '');

function readOf(ctx: Ctx, c: Place, me: string): { seq: number; before: number; muted: boolean } {
  const mine = ctx.db.get<{ seq: number; muted: number }>(
    'SELECT seq, muted FROM channel_reads WHERE conversation_id = ? AND developer_id = ?',
    c.id,
    me,
  );
  const old = ctx.db.get<{ seq: number }>(
    `SELECT seq FROM channel_posts WHERE conversation_id = ? AND created_at <= ?
      ORDER BY created_at DESC, seq DESC LIMIT 1`,
    c.id,
    accessSince(ctx, c.project_id, me),
  );
  const before = old?.seq ?? 0;
  return { seq: Math.max(mine?.seq ?? 0, before), before, muted: !!mine?.muted };
}

const waitingHere = (ctx: Ctx, projectId: string, me: string) =>
  waitingFor(
    ctx,
    projectId,
    me,
    questionsWhere(
      ctx,
      `state = 'waiting' AND to_owner_id = ? AND project_id = ?`,
      me,
      projectId,
    ).filter((q) => stateNow(ctx, q) === 'waiting'),
  );

function channelView(ctx: Ctx, c: Place, me: string): Channel {
  const { seq, before, muted } = readOf(ctx, c, me);
  const conv = JSON.parse(c.doc) as Conversation;
  const auto = c.key === AUTO_CHANNEL;
  const forMe = [
    ...waitingHere(ctx, c.project_id, me).filter((r) => r.conversation_id === c.id),
    ...ctx.db.all<{ id: string; seq: number }>(
      `SELECT p.id, p.seq FROM channel_notices n JOIN channel_posts p ON p.id = n.post_id
        WHERE n.developer_id = ? AND n.conversation_id = ? AND n.seen_at IS NULL AND p.seq > ?`,
      me,
      c.id,
      before,
    ),
  ];
  const next = forMe.sort((a, b) => a.seq - b.seq)[0];
  return {
    id: c.id,
    projectId: c.project_id,
    projectName: projectName(ctx, c.project_id),
    name: conv.title.replace(/^#/, ''),
    auto,
    archived: !!c.archived_at,
    muted,
    unread: !!ctx.db.get(
      `SELECT 1 AS x FROM channel_posts WHERE conversation_id = ? AND root_id IS NULL AND seq > ?
         AND sender LIKE 'human:%' AND sender != ? AND deleted_at IS NULL LIMIT 1`,
      c.id,
      seq,
      `human:${me}`,
    ),
    forYou: forMe.length,
    ...(next ? { next: next.id } : {}),
    yours: !auto && (isOwner() || conv.participants.some((a) => a.id === me)),
  };
}

export function listChannels(ctx: Ctx, query: { as?: string }): ChannelsView {
  const me = viewer(ctx, query);
  const scope = projectScope(ctx.db, 'id');
  const projects = ctx.db
    .all<{ id: string }>(`SELECT id FROM projects WHERE ${scope.sql}`, ...scope.params)
    .map((p) => ({ id: p.id, name: projectName(ctx, p.id) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    projects: projects.map((p) => {
      autoChannel(ctx, p.id);
      const channels = ctx.db
        .all<Place>(
          `SELECT ${COLUMNS} FROM conversations c
            WHERE c.project_id = ? AND c.kind = 'channel' AND c.archived_at IS NULL`,
          p.id,
        )
        .map((c) => channelView(ctx, c, me));
      channels.sort((a, b) => +b.auto - +a.auto || a.name.localeCompare(b.name));
      return { ...p, channels };
    }),
    team: team(ctx, me),
  };
}

/** Everybody the caller shares a project with, themselves first. */
function team(ctx: Ctx, me: string): ChannelPerson[] {
  const p = currentPrincipal();
  const names = namesOf(ctx);
  const scope = projectScope(ctx.db, 'a.project_id');
  const ids = ctx.db
    .all<{ id: string }>(
      p
        ? `SELECT m.developer_id AS id FROM workspace_members m WHERE m.workspace_id = ?
             AND (m.role = 'owner' OR m.developer_id = ? OR EXISTS (
               SELECT 1 FROM project_access a WHERE a.developer_id = m.developer_id AND ${scope.sql}))`
        : 'SELECT id FROM developers',
      ...(p ? [p.workspaceId, me, ...scope.params] : []),
    )
    .map((r) => r.id);
  // Owners are in every project. Of the others only what the caller sees themselves.
  const some = new Map<string, string[]>();
  if (p)
    for (const r of ctx.db.all<{ person: string; project: string }>(
      `SELECT a.developer_id AS person, a.project_id AS project FROM project_access a
         JOIN workspace_members m ON m.developer_id = a.developer_id AND m.workspace_id = ?
        WHERE m.role != 'owner' AND ${scope.sql}`,
      p.workspaceId,
      ...scope.params,
    ))
      some.set(r.person, [...(some.get(r.person) ?? []), r.project]);
  const seen = accessibleProjectIds(ctx.db);
  const where = (a: ChatAi) => answersIn(ctx, a).filter((x) => !seen || seen.has(x));
  return ids
    .map((id) => ({
      id,
      name: names.person(id),
      you: id === me,
      ...(some.has(id) ? { projectIds: some.get(id)! } : {}),
      ais: aisOf(ctx, id)
        .filter((a) => a.answers || a.connection === 'online')
        .map((a) => ({
          ...{
            id: a.id,
            name: visibleName(a.name),
            provider: a.provider,
            connection: a.connection,
          },
          ...(a.app ? { app: a.app } : {}),
          ...(a.usage ? { usage: a.usage.state } : {}),
          ...(a.out ? { out: true } : {}),
          ...(where(a).length ? { answersIn: where(a) } : {}),
        })),
    }))
    .sort((a, b) => +b.you - +a.you || a.name.localeCompare(b.name));
}

// --- the channels themselves

/** The short name that `ycs post` uses. */
function slugOf(name: string): string {
  const s = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.length < 2 ? `channel-${newId('conversation').slice(-6).toLowerCase()}` : s;
}

function assertFree(ctx: Ctx, projectId: string, name: string, not?: string): void {
  const same = (s: string) => s.normalize('NFKC').toLowerCase();
  const names = ctx.db
    .all<{ id: string; doc: string }>(
      `SELECT id, doc FROM conversations WHERE project_id = ? AND kind = 'channel'`,
      projectId,
    )
    .filter((c) => c.id !== not)
    .map((c) => same((JSON.parse(c.doc) as Conversation).title.replace(/^#/, '')));
  if (names.includes(same(name)) || same(name) === AUTO_CHANNEL)
    throw conflict('There is a channel with this name.');
}

export function createChannel(ctx: Ctx, input: unknown): Channel {
  const req = CreateChannelRequest.parse(input);
  return ctx.db.tx(() => {
    const me = person(ctx, req.as);
    const project = resolveProject(ctx, req.project);
    assertNoSecrets({ name: req.name });
    assertFree(ctx, project.id, req.name);
    const taken = (key: string) =>
      !!ctx.db.get(
        `SELECT 1 AS x FROM conversations WHERE project_id = ? AND kind = 'channel' AND key = ?`,
        project.id,
        key,
      );
    const base = slugOf(req.name);
    let key = base;
    for (let n = 2; taken(key); n++) key = `${base}-${n}`;
    const c = upsertConversation(ctx, project.id, 'channel', key, `#${req.name}`, [req.as]);
    ctx.emit('channel.updated', project.id, c.id);
    return channelView(ctx, placeOf(ctx, c.id), me);
  });
}

export function updateChannel(ctx: Ctx, id: string, input: unknown): Channel {
  const req = UpdateChannelRequest.parse(input);
  return ctx.db.tx(() => {
    const me = person(ctx, req.as);
    const c = placeOf(ctx, id);
    const now = channelView(ctx, c, me);
    if (now.auto) throw conflict('This channel comes with the project and stays.');
    if (!now.yours) throw forbidden('Only who added it, or an owner, can change a channel.');
    if (req.name !== undefined) {
      assertNoSecrets({ name: req.name });
      assertFree(ctx, c.project_id, req.name, id);
      const conv = { ...(JSON.parse(c.doc) as Conversation), title: `#${req.name}` };
      ctx.db.run('UPDATE conversations SET doc = ? WHERE id = ?', JSON.stringify(conv), id);
    }
    if (req.archived) endQuestionsIn(ctx, id);
    if (req.archived !== undefined)
      ctx.db.run(
        'UPDATE conversations SET archived_at = ? WHERE id = ?',
        req.archived ? iso(ctx) : null,
        id,
      );
    ctx.emit('channel.updated', c.project_id, id);
    return channelView(ctx, placeOf(ctx, id), me);
  });
}

/** What one person has read, and whether they want to hear of it. Never backwards. */
export function updateMine(ctx: Ctx, id: string, input: unknown): Channel {
  const req = ChannelMineRequest.parse(input);
  return ctx.db.tx(() => {
    const me = person(ctx, req.as);
    const c = placeOf(ctx, id);
    const was = readOf(ctx, c, me);
    const last =
      ctx.db.get<{ seq: number | null }>(
        'SELECT max(seq) AS seq FROM channel_posts WHERE conversation_id = ?',
        id,
      )?.seq ?? 0;
    const seq = Math.max(was.seq, Math.min(req.read ?? 0, last));
    const muted = req.muted ?? was.muted;
    ctx.db.run(
      `INSERT INTO channel_reads (conversation_id, developer_id, seq, muted) VALUES (?, ?, ?, ?)
       ON CONFLICT(conversation_id, developer_id) DO UPDATE SET seq = excluded.seq, muted = excluded.muted`,
      id,
      me,
      seq,
      +muted,
    );
    let seen = 0;
    if (req.seen?.length)
      seen = Number(
        ctx.db.run(
          `UPDATE channel_notices SET seen_at = ? WHERE developer_id = ? AND conversation_id = ?
             AND seen_at IS NULL AND post_id IN (SELECT value FROM json_each(?))`,
          iso(ctx),
          me,
          id,
          JSON.stringify(req.seen),
        ).changes,
      );
    // Their other windows. Nothing changed, nothing said: a page that is open reports often.
    if (seq !== was.seq || muted !== was.muted || seen)
      ctx.emit('channel.updated', c.project_id, id);
    return channelView(ctx, c, me);
  });
}

// --- posts

const POST = `SELECT p.*, m.doc FROM channel_posts p LEFT JOIN messages m ON m.id = p.id`;
type Row = PostRow & { doc: string | null };

const questionAs = (ctx: Ctx, where: string, id: string) =>
  questionsWhere(ctx, where, id)
    .map((q) => questionView(ctx, q, nameOf, canDecide))
    .at(-1);

function postView(ctx: Ctx, r: Row, c: Place, me: string, names: Names): ChannelPost {
  const m = r.deleted_at || !r.doc ? undefined : (JSON.parse(r.doc) as Message);
  const shown =
    m && r.event
      ? eventView(ctx, r, me, names, (id) => questionAs(ctx, 'id = ?', id), c.project_id)
      : undefined;
  const mentions = r.mentions ? (JSON.parse(r.mentions) as PostMention[]) : [];
  const called = mentions.find((x) => 'chatId' in x);
  const event =
    shown?.event ??
    (called && m
      ? askedView(
          ctx,
          questionAs(ctx, 'post_id = ?', r.id),
          called,
          names.author(r.sender),
          me,
          names,
        )
      : undefined);
  const replies =
    r.root_id === null
      ? ctx.db.get<{ n: number; at: string | null }>(
          'SELECT count(*) AS n, max(created_at) AS at FROM channel_posts WHERE root_id = ?',
          r.id,
        )!
      : { n: 0, at: null };
  const sent =
    r.sender === `human:${me}` &&
    ctx.db.get<{ id: string | null }>(
      'SELECT client_id AS id FROM channel_sends WHERE post_id = ?',
      r.id,
    )?.id;
  return {
    ...(sent ? { clientMessageId: sent } : {}),
    ...{ id: r.id, seq: r.seq, channelId: c.id, projectId: c.project_id, rootId: r.root_id },
    author: shown?.author ?? names.author(r.sender),
    body: shown?.body ?? [m?.subject, m?.body].filter(Boolean).join('\n\n'),
    ...(event ? { event } : {}),
    at: r.created_at,
    ...(r.edited_at && m ? { editedAt: r.edited_at } : {}),
    ...(m ? {} : { deleted: true }),
    ...(mentions.length
      ? {
          mentions: mentions.map((x) => ({
            mention: x,
            name: 'personId' in x ? names.person(x.personId) : names.ai(x.agentId).name,
          })),
        }
      : {}),
    ...(replies.n
      ? {
          replies: {
            count: replies.n,
            lastAt: replies.at!,
            faces: ctx.db
              .all<{ sender: string }>(
                `SELECT sender FROM channel_posts WHERE root_id = ? GROUP BY sender
                  ORDER BY max(seq) DESC LIMIT 3`,
                r.id,
              )
              .map((x) => names.author(x.sender)),
          },
        }
      : {}),
    ...(ctx.db.get(
      `SELECT 1 AS x FROM channel_notices n JOIN channel_posts p ON p.id = n.post_id
        WHERE (p.id = ?1 OR p.root_id = ?1) AND n.developer_id = ?2 AND n.seen_at IS NULL LIMIT 1`,
      r.id,
      me,
    )
      ? { forYou: true }
      : {}),
    ...(r.sender === `human:${me}` && m ? { mine: true } : {}),
  };
}

export function listPosts(ctx: Ctx, id: string, query: { as?: string }): PostsPage {
  const me = viewer(ctx, query);
  const q = PostsQuery.parse(query);
  const c = placeOf(ctx, id);
  const where = ['p.conversation_id = ?'];
  const params: Array<string | number> = [id];
  if (q.q) {
    where.push(`p.deleted_at IS NULL AND json_extract(m.doc, '$.body') LIKE ? ESCAPE '\\'`);
    params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
  } else where.push('p.root_id IS NULL');
  if (q.before) {
    where.push('p.seq < ?');
    params.push(q.before);
  }
  const rows = ctx.db.all<Row>(
    `${POST} WHERE ${where.join(' AND ')} ORDER BY p.seq DESC LIMIT ?`,
    ...params,
    q.limit + 1,
  );
  const names = namesOf(ctx);
  return {
    channel: channelView(ctx, c, me),
    posts: rows
      .slice(0, q.limit)
      .reverse()
      .map((r) => postView(ctx, r, c, me, names)),
    more: rows.length > q.limit,
    read: readOf(ctx, c, me).seq,
  };
}

/** A post of this channel, whatever the address says. */
function rowIn(ctx: Ctx, c: Place, postId: string): Row {
  const r = ctx.db.get<Row>(`${POST} WHERE p.id = ? AND p.conversation_id = ?`, postId, c.id);
  if (!r) throw notFound('post', postId);
  return r;
}

export function getThread(
  ctx: Ctx,
  id: string,
  postId: string,
  query: { as?: string },
): PostThread {
  const me = viewer(ctx, query);
  const q = PostsQuery.parse(query);
  const c = placeOf(ctx, id);
  const asked = rowIn(ctx, c, postId);
  const head = asked.root_id ? rowIn(ctx, c, asked.root_id) : asked;
  const rows = ctx.db.all<Row>(
    `${POST} WHERE p.root_id = ? AND p.seq < ? ORDER BY p.seq DESC LIMIT ?`,
    head.id,
    q.before ?? Number.MAX_SAFE_INTEGER,
    q.limit + 1,
  );
  const names = namesOf(ctx);
  const first = postView(ctx, head, c, me, names);
  const { event } = first;
  const inIt = event?.about.some((a) => a.author.id === me || a.author.owner?.id === me);
  return {
    channel: channelView(ctx, c, me),
    head: first,
    ...(event?.type === 'clash' && event.state !== 'over' ? { tellAis: { on: !!inIt } } : {}),
    replies: rows
      .slice(0, q.limit)
      .reverse()
      .map((r) => postView(ctx, r, c, me, names)),
    more: rows.length > q.limit,
  };
}

/** An AI of somebody who is in this project, that answers there. */
function canBeAsked(ctx: Ctx, c: Place, agentId: string): boolean {
  const of = ctx.db.get<{ owner: string }>(
    `SELECT a.developer_id AS owner FROM agents a JOIN projects p ON p.id = ?
      WHERE a.id = ? AND a.workspace_id IS p.workspace_id`,
    c.project_id,
    agentId,
  )?.owner;
  return (
    !!of &&
    inProject(ctx, of, c.project_id) &&
    aisOf(ctx, of).some((a) => a.id === agentId && answersIn(ctx, a).includes(c.project_id))
  );
}

/** Where it can be asked, of the projects its credential reaches. */
const answersIn = (ctx: Ctx, a: ChatAi): string[] =>
  a.answers && !lacks(ctx, a.id, 'questions') ? a.projectIds : [];

/** Only who can read it can be called. An AI is called in one of its person's chats here. */
function checkMentions(ctx: Ctx, c: Place, called: CallMention[]): PostMention[] {
  const ais = called.flatMap((x) => ('agentId' in x ? [JSON.stringify(x)] : []));
  if (new Set(ais).size > 1) throw invalid('Ask one AI at a time.');
  const mentions = called.map((x): PostMention => {
    if ('personId' in x || 'chatId' in x) return x;
    if (!canBeAsked(ctx, c, x.agentId)) throw invalid('That AI cannot be asked here any more.');
    return { chatId: placeFor(ctx, c.project_id, x.agentId), agentId: x.agentId };
  });
  const seen = new Set<string>();
  if (new Set(mentions.flatMap((x) => ('chatId' in x ? [x.chatId] : []))).size > 1)
    throw invalid('Ask one AI at a time.');
  return mentions.filter((x) => {
    const key = JSON.stringify(x);
    if (seen.has(key)) return false;
    seen.add(key);
    if ('personId' in x) {
      if (
        !ctx.db.get('SELECT 1 AS x FROM developers WHERE id = ?', x.personId) ||
        !inProject(ctx, x.personId, c.project_id)
      )
        throw invalid('Somebody you mention is not in this channel.');
      return true;
    }
    const ok = ctx.db.get<{ owner: string }>(
      `SELECT h.owner_id AS owner FROM chats h JOIN agents a ON a.developer_id = h.owner_id
        JOIN projects p ON p.id = h.project_id
        WHERE h.id = ? AND h.project_id = ? AND a.id = ? AND a.workspace_id IS p.workspace_id`,
      x.chatId,
      c.project_id,
      x.agentId,
    );
    if (!ok || !inProject(ctx, ok.owner, c.project_id))
      throw invalid('That chat is not there any more.');
    return true;
  });
}

const MAX_BEFORE = 3_000;

const inOneLine = (body: string) => body.replace(/\s+/g, ' ').slice(0, 1_000);

/** What the thread is about, for an AI that is asked in it. Newest last, and only as much as fits. */
export function threadBefore(ctx: Ctx, postId: string): string {
  const r = postRow(ctx, postId);
  if (!r?.root_id) return '';
  const c = placeOf(ctx, r.conversation_id);
  const names = namesOf(ctx);
  const rows = ctx.db.all<Row>(
    `${POST} WHERE (p.id = ?1 OR p.root_id = ?1) AND p.seq < ?2 AND p.deleted_at IS NULL
      ORDER BY p.root_id IS NOT NULL, p.seq DESC LIMIT 20`,
    r.root_id,
    r.seq,
  );
  let room = MAX_BEFORE;
  const lines: string[] = [];
  for (const x of rows) {
    const p = postView(ctx, x, c, '', names);
    const line = `- ${p.author.name}: ${inOneLine(p.body)}`;
    if ((room -= line.length) < 0) break;
    lines.push(line);
  }
  // The first post comes first, unless it was deleted. The others are the newest that fit.
  const head = rows[0]?.root_id === null ? lines.splice(0, 1) : [];
  const all = [...head, ...lines.reverse()];
  return all.length
    ? `Earlier in this thread of the team's channel:\n${all.join('\n')}\n\nThe question:\n`
    : '';
}

/** What an AI was told of a post goes with it: everybody in the project can read its runs. */
function eraseFromRuns(ctx: Ctx, r: PostRow): void {
  const { body } = doc<Message>(ctx.db.get('SELECT doc FROM messages WHERE id = ?', r.id))!;
  for (const x of ctx.db.all<{ id: string; text: string; own: number }>(
    `SELECT r.id, json_extract(r.doc, '$.question.text') AS text, q.post_id = ?2 AS own
       FROM agent_questions q JOIN runs r ON r.task_id = q.task_id
      WHERE q.post_id IN (SELECT id FROM channel_posts WHERE id = ?1 OR root_id = ?1)
        AND json_type(r.doc, '$.question') IS NOT NULL`,
    r.root_id ?? r.id,
    r.id,
  )) {
    const text = x.own
      ? 'Deleted'
      : x.text.replaceAll(`: ${inOneLine(body)}\n`, () => ': Deleted\n');
    if (text !== x.text)
      ctx.db.run(
        `UPDATE runs SET doc = json_set(doc, '$.question.text', ?) WHERE id = ?`,
        text,
        x.id,
      );
  }
}

/** The chats whose AIs read an answer to this post: below a clash that is not over, and nowhere else. */
function toldBelow(ctx: Ctx, postId: string): Chat[] | undefined {
  const r = postRow(ctx, postId);
  const head = r?.root_id ? postRow(ctx, r.root_id) : r;
  const event = head?.event
    ? (JSON.parse(head.event) as { type: string; state: string })
    : undefined;
  if (event?.type !== 'clash' || event.state === 'over') return undefined;
  return docs<Chat>(
    ctx.db.all(
      `SELECT c.doc FROM channel_post_chats h JOIN chats c ON c.id = h.chat_id WHERE h.post_id = ?`,
      head!.id,
    ),
  );
}

export function post(
  ctx: Ctx,
  id: string,
  input: unknown,
): { post: ChannelPost; duplicate: boolean } {
  const req = PostRequest.parse(input);
  return ctx.db.tx(() => {
    const me = person(ctx, req.as);
    const c = placeOf(ctx, id);
    // Sent again because no answer came. What became of it since then does not matter.
    const sent =
      req.clientMessageId &&
      ctx.db.get<{ id: string }>(
        'SELECT post_id AS id FROM channel_sends WHERE sender = ? AND client_id = ?',
        `human:${me}`,
        req.clientMessageId,
      );
    if (sent) {
      const was = postRow(ctx, sent.id);
      if (!was || was.deleted_at) throw conflict('This post was deleted.');
      if (was.conversation_id !== id) throw conflict('This was sent to another channel already.');
      const row = rowIn(ctx, c, sent.id);
      return { post: postView(ctx, row, c, me, namesOf(ctx)), duplicate: true };
    }
    const mentions = checkMentions(ctx, c, req.mentions);
    if (req.inReplyTo && rowIn(ctx, c, req.inReplyTo).deleted_at)
      throw conflict('This post was deleted.');
    const told = req.tellAis && req.inReplyTo ? toldBelow(ctx, req.inReplyTo) : undefined;
    const { message, duplicate } = sendMessage(
      ctx,
      {
        ...{ project: c.project_id, as: req.as, channel: c.key, body: req.body, via: 'dashboard' },
        ...(req.inReplyTo ? { inReplyTo: req.inReplyTo } : {}),
        ...(req.clientMessageId ? { clientMessageId: req.clientMessageId } : {}),
      },
      // It comes into these chats too, so it is later than all that is there.
      told && stampIn(ctx, ...told),
    );
    if (message.conversationId !== id) throw conflict('This was sent to another channel already.');
    if (!duplicate) {
      setMentions(ctx, message, mentions);
      if (told) ctx.db.run('UPDATE channel_posts SET tell_ais = 1 WHERE id = ?', message.id);
      const called = mentions.find((x) => 'chatId' in x);
      if (called)
        askFromPost(
          ctx,
          { id: message.id, projectId: c.project_id, text: message.body },
          me,
          called.chatId,
        );
    }
    return { post: postView(ctx, rowIn(ctx, c, message.id), c, me, namesOf(ctx)), duplicate };
  });
}

export function editPost(ctx: Ctx, id: string, postId: string, input: unknown): ChannelPost {
  const req = EditPostRequest.parse(input);
  return ctx.db.tx(() => {
    const me = person(ctx, req.as);
    const c = placeOf(ctx, id);
    const r = rowIn(ctx, c, postId);
    if (r.deleted_at) throw conflict('This post was deleted.');
    if (r.sender !== `human:${me}`) throw forbidden('Only who wrote it can change it.');
    if (c.archived_at) throw conflict('This channel is archived.');
    assertNoSecrets({ body: req.body });
    // An AI is asked when it is posted. A change asks no other one, and takes nothing back.
    const asked = (JSON.parse(r.mentions ?? '[]') as PostMention[]).filter((x) => 'chatId' in x);
    const people = req.mentions.filter((x) => 'personId' in x);
    const mentions = [...checkMentions(ctx, c, people), ...asked];
    // They saw its subject as its first line, and may have changed it.
    const { subject: _subject, ...was } = getMessage(ctx, postId);
    const m = { ...was, body: req.body };
    ctx.db.run('UPDATE messages SET doc = ? WHERE id = ?', JSON.stringify(m), postId);
    ctx.db.run('UPDATE channel_posts SET edited_at = ? WHERE id = ?', iso(ctx), postId);
    setMentions(ctx, m, mentions);
    askAnew(ctx, postId, req.body);
    ctx.emit('channel.updated', c.project_id, id);
    return postView(ctx, rowIn(ctx, c, postId), c, me, namesOf(ctx));
  });
}

export function deletePost(
  ctx: Ctx,
  id: string,
  postId: string,
  query: { as?: string },
): { ok: true } {
  return ctx.db.tx(() => {
    const me = viewer(ctx, query);
    const c = placeOf(ctx, id);
    const r = rowIn(ctx, c, postId);
    if (r.sender !== `human:${me}` && !(isOwner() && !r.event_key))
      throw forbidden('Only who wrote it, or an owner, can delete it.');
    if (!r.deleted_at) {
      endQuestionOf(ctx, postId);
      eraseFromRuns(ctx, r);
      erasePost(ctx, postId);
      ctx.emit('channel.updated', c.project_id, id);
    }
    return { ok: true };
  });
}
