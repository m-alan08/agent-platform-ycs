/** (1.15.0) Search in chats. The database keeps the index (see the migration); this only asks it. */
import type { ChannelHit, Chat, ChatHit } from '@ycs/protocol';
import { type Ctx, chatScope, docs, projectScope } from '@ycs/storage';
import { isShown } from './channel-ais';
import { assertMayFilter, nameOf } from './chats';
import { peopleOnly } from './live';

const MAX_HITS = 30;
/** Fewer letters than the index can look up. Titles are searched all the same. */
const MIN_TEXT = 3;

/** A little of the text around the first match. */
function excerptOf(text: string, q: string): string {
  const flat = text.replace(/\s+/g, ' ');
  const at = Math.max(0, flat.toLowerCase().indexOf(q.toLowerCase().replace(/\s+/g, ' ')));
  const from = Math.max(0, at - 30);
  const to = at + q.length + 60;
  return `${from ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

/** Chats that the caller can read, found by title first, then by what is written in them. */
export function searchChats(ctx: Ctx, query: string | undefined, owner?: string): ChatHit[] {
  peopleOnly();
  if (owner) assertMayFilter(owner);
  const q = (query ?? '').trim().slice(0, 200);
  if (!q) return [];
  const scope = projectScope(ctx.db, 'c.project_id');
  const whose = chatScope('c.owner_id');
  scope.sql += ` AND ${whose.sql}`;
  scope.params.push(...whose.params);
  if (owner) {
    scope.sql += ' AND c.owner_id = ?';
    scope.params.push(owner);
  }
  const hit = (c: Chat, excerpt: string | null): ChatHit => ({
    id: c.id,
    projectId: c.projectId,
    title: c.title,
    ownerId: c.ownerId,
    ownerName: nameOf(ctx, 'human', c.ownerId),
    excerpt,
  });
  // SQLite ignores case for plain letters only, and people write "Über".
  const found = docs<Chat>(
    ctx.db.all(
      `SELECT c.doc FROM chats c WHERE ${scope.sql} AND ${isShown('c.id')} ORDER BY c.updated_at DESC`,
      ...scope.params,
    ),
  )
    .filter((c) => c.title.toLowerCase().includes(q.toLowerCase()))
    .slice(0, MAX_HITS)
    .map((c) => hit(c, null));
  if ([...q].length < MIN_TEXT || found.length === MAX_HITS) return found;
  const titles = new Set(found.map((h) => h.id));
  const texts = ctx.db.all<{ doc: string; text: string }>(
    `SELECT c.doc, t.text FROM (
       SELECT t.chat_id, max(t.id) AS id FROM chat_search s JOIN chat_texts t ON t.id = s.rowid
       WHERE chat_search MATCH ? GROUP BY t.chat_id) m
     JOIN chats c ON c.id = m.chat_id JOIN chat_texts t ON t.id = m.id
     WHERE ${scope.sql} AND ${isShown('c.id')} ORDER BY c.updated_at DESC LIMIT ?`,
    // One phrase, taken literally: nothing in it is an operator.
    `"${q.replaceAll('"', '""')}"`,
    ...scope.params,
    MAX_HITS * 2,
  );
  for (const { doc, text } of texts) {
    const c = JSON.parse(doc) as Chat;
    if (!titles.has(c.id) && found.length < MAX_HITS) found.push(hit(c, excerptOf(text, q)));
  }
  return found;
}

const MAX_CHANNEL_HITS = 10;

/**
 * (1.27.0) Messages in the channels of the caller's projects, the newest first. A channel is read by
 * everybody of its project, so the project decides. From three letters on, as for the text of chats.
 */
export function searchChannels(ctx: Ctx, query: string | undefined): ChannelHit[] {
  peopleOnly();
  const q = (query ?? '').trim().slice(0, 200);
  if ([...q].length < MIN_TEXT) return [];
  const scope = projectScope(ctx.db, 'c.project_id');
  return ctx.db
    .all<{
      id: string;
      root_id: string | null;
      channel: string;
      project_id: string;
      title: string;
      body: string;
    }>(
      `SELECT p.id, p.root_id, c.id AS channel, c.project_id,
              json_extract(c.doc, '$.title') AS title, json_extract(m.doc, '$.body') AS body
         FROM channel_posts p JOIN messages m ON m.id = p.id
         JOIN conversations c ON c.id = p.conversation_id
        WHERE c.kind = 'channel' AND c.archived_at IS NULL AND p.deleted_at IS NULL AND ${scope.sql}
          -- News of the app has other words in store than the thread shows.
          AND (p.event IS NULL OR p.sender LIKE 'human:%')
          AND json_extract(m.doc, '$.body') LIKE ? ESCAPE '\\'
        ORDER BY p.seq DESC LIMIT ?`,
      ...scope.params,
      `%${q.replace(/[\\%_]/g, '\\$&')}%`,
      MAX_CHANNEL_HITS,
    )
    .map((r) => ({
      channelId: r.channel,
      channelName: (r.title ?? '').replace(/^#/, ''),
      projectId: r.project_id,
      postId: r.id,
      threadId: r.root_id ?? r.id,
      excerpt: excerptOf(r.body, q),
    }));
}
