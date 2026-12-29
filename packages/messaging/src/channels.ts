/**
 * (1.23.0) Posts in channels. The text is a message like any other; `channel_posts` has its number, its
 * thread and what it tells of.
 */
import {
  type ActorRef,
  type Conversation,
  type PostMention,
  type Message,
  AUTO_CHANNEL,
  MAX_POSTS_PER_HOUR,
  actorKey,
  newId,
} from '@ycs/protocol';
import { type Ctx, AppError, conflict, doc, forbidden, iso } from '@ycs/storage';

export function upsertConversation(
  ctx: Ctx,
  projectId: string,
  kind: 'direct' | 'channel',
  key: string,
  title: string,
  participants: ActorRef[],
): Conversation {
  const existing = doc<Conversation>(
    ctx.db.get(
      'SELECT doc FROM conversations WHERE project_id = ? AND kind = ? AND key = ?',
      projectId,
      kind,
      key,
    ),
  );
  if (existing) return existing;
  const conv: Conversation = {
    schemaVersion: 1,
    id: newId('conversation'),
    projectId,
    kind,
    title,
    participants,
    createdAt: iso(ctx),
  };
  ctx.db.run(
    'INSERT INTO conversations (id, project_id, kind, key, doc) VALUES (?, ?, ?, ?, ?)',
    conv.id,
    projectId,
    kind,
    key,
    JSON.stringify(conv),
  );
  return conv;
}

/** The channel that a project has by itself. Made when it is first needed. */
export const autoChannel = (ctx: Ctx, projectId: string): Conversation =>
  upsertConversation(ctx, projectId, 'channel', AUTO_CHANNEL, `#${AUTO_CHANNEL}`, []);

export const keyOfChannel = (ctx: Ctx, id: string) =>
  ctx.db.get<{ key: string; archived_at: string | null }>(
    `SELECT key, archived_at FROM conversations WHERE id = ? AND kind = 'channel'`,
    id,
  );

/** Where `as` posts by the channel's short name. A person's first post still makes a channel. */
export function channelFor(ctx: Ctx, projectId: string, key: string, as: ActorRef): Conversation {
  const there = doc<Conversation>(
    ctx.db.get(
      `SELECT doc FROM conversations WHERE project_id = ? AND kind = 'channel' AND key = ?`,
      projectId,
      key,
    ),
  );
  if (!there && key !== AUTO_CHANNEL && as.kind === 'agent')
    throw forbidden(`There is no channel "${key}". Only people add channels.`);
  if (there && keyOfChannel(ctx, there.id)!.archived_at)
    throw conflict('This channel is archived.');
  const hour = new Date(ctx.now().getTime() - 3_600_000).toISOString();
  const sent = ctx.db.get<{ n: number }>(
    'SELECT count(*) AS n FROM channel_sends WHERE sender = ? AND created_at > ?',
    actorKey(as),
    hour,
  )!.n;
  if (as.kind !== 'system' && sent >= MAX_POSTS_PER_HOUR)
    throw new AppError('rate_limited', `At most ${MAX_POSTS_PER_HOUR} posts an hour.`, 429);
  return (
    there ??
    (key === AUTO_CHANNEL
      ? autoChannel(ctx, projectId)
      : upsertConversation(ctx, projectId, 'channel', key, `#${key}`, [as]))
  );
}

export interface PostRow {
  seq: number;
  id: string;
  conversation_id: string;
  root_id: string | null;
  sender: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  mentions: string | null;
  tell_ais: number;
  event_key: string | null;
  event: string | null;
}

export const postRow = (ctx: Ctx, id: string) =>
  ctx.db.get<PostRow>('SELECT * FROM channel_posts WHERE id = ?', id);

/** Its number and its thread. An answer to something elsewhere begins its own. */
export function numberPost(ctx: Ctx, m: Message): void {
  const parent = m.inReplyTo ? postRow(ctx, m.inReplyTo) : undefined;
  const root = parent?.conversation_id === m.conversationId ? (parent.root_id ?? parent.id) : null;
  ctx.db.run(
    `INSERT INTO channel_posts (id, conversation_id, root_id, sender, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    m.id,
    m.conversationId,
    root,
    actorKey(m.from),
    m.createdAt,
  );
  if (m.from.kind !== 'system') {
    ctx.db.run(
      'DELETE FROM channel_sends WHERE created_at < ?',
      new Date(ctx.now().getTime() - 24 * 3_600_000).toISOString(),
    );
    ctx.db.run(
      'INSERT INTO channel_sends (post_id, sender, client_id, created_at) VALUES (?, ?, ?, ?)',
      ...[m.id, actorKey(m.from), m.clientMessageId ?? null, m.createdAt],
    );
  }
  if (root)
    for (const { sender } of ctx.db.all<{ sender: string }>(
      `SELECT DISTINCT sender FROM channel_posts
        WHERE (id = ?1 OR root_id = ?1) AND sender LIKE 'human:%' AND deleted_at IS NULL`,
      root,
    ))
      notice(ctx, m, sender.slice('human:'.length));
}

/** This person is to see it. Not the one who wrote it. */
export function notice(ctx: Ctx, m: Pick<Message, 'id' | 'from' | 'conversationId'>, to: string) {
  if (m.from.kind === 'human' && m.from.id === to) return;
  ctx.db.run(
    `INSERT INTO channel_notices (post_id, developer_id, conversation_id) VALUES (?, ?, ?)
     ON CONFLICT DO NOTHING`,
    m.id,
    to,
    m.conversationId,
  );
}

export function setMentions(ctx: Ctx, m: Message, mentions: PostMention[]): void {
  ctx.db.run(
    'UPDATE channel_posts SET mentions = ? WHERE id = ?',
    mentions.length ? JSON.stringify(mentions) : null,
    m.id,
  );
  // Taken back before they looked. Who wrote in the thread hears of it anyway.
  ctx.db.run(
    `DELETE FROM channel_notices WHERE post_id = ?1 AND seen_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM channel_posts r JOIN channel_posts p ON p.id = ?1
        WHERE p.root_id IS NOT NULL AND (r.id = p.root_id OR r.root_id = p.root_id)
          AND r.deleted_at IS NULL AND r.sender = 'human:' || channel_notices.developer_id)`,
    m.id,
  );
  for (const x of mentions) if ('personId' in x) notice(ctx, m, x.personId);
}

/** Its text goes. What others wrote below it stays, under a head that says it was deleted. */
export function erasePost(ctx: Ctx, id: string): void {
  const { db } = ctx;
  const row = postRow(ctx, id);
  if (!row) return;
  db.run('DELETE FROM messages WHERE id = ?', id);
  db.run('DELETE FROM channel_notices WHERE post_id = ?', id);
  db.run('DELETE FROM channel_post_chats WHERE post_id = ?', id);
  const answered = (head: string) =>
    !!db.get('SELECT 1 AS x FROM channel_posts WHERE root_id = ? LIMIT 1', head);
  if (answered(id))
    db.run(
      `UPDATE channel_posts SET deleted_at = ?, mentions = NULL, event = NULL, event_key = NULL
        WHERE id = ?`,
      iso(ctx),
      id,
    );
  else {
    db.run('DELETE FROM channel_posts WHERE id = ?', id);
    const head = row.root_id && postRow(ctx, row.root_id);
    if (head && head.deleted_at && !answered(head.id))
      db.run('DELETE FROM channel_posts WHERE id = ?', head.id);
  }
}
