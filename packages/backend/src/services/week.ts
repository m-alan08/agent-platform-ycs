/**
 * The week of each repository, for the owner of the organization: what was merged, what is stuck and
 * who waits on whom. Every line is a record of the server: no AI is asked, and nothing is judged.
 * The numbers are of a repository as a whole, never of a person.
 */
import type { Chat, ChatListItem, TeamWeek, WeekPullRequest, WeekRepository } from '@ycs/protocol';
import { type Ctx, doc, docs, forbidden, iso } from '@ycs/storage';
import { isShown } from './channel-ais';
import { listChats, nameOf } from './chats';
import { isFounder } from './files';
import type { SavedPullRequest } from './pushes';
import { waitingLooks } from './rules';
import { listProjects } from './workspace';

const DAY = 24 * 3_600_000;
const WEEK_DAYS = 7;
/** A pull request that is open, or changes that are nowhere else, for longer than this are named. */
const STUCK_DAYS = 3;
const TREND_DAYS = 28;
/** Changes on one computer in a chat that is older than this are not looked for. */
const LOCAL_DAYS = 90;
/** Of each kind, in each repository. */
const MOST = 50;

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = xs.toSorted((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const waitingWhy = (c: ChatListItem) =>
  c.status.asks
    ? ('asks' as const)
    : c.status.paused
      ? ('overlap' as const)
      : c.status.state === 'unavailable' || c.status.computer === 'signed_out'
        ? ('sign_in' as const)
        : null;

export function teamWeek(ctx: Ctx): TeamWeek {
  if (!isFounder()) throw forbidden('Only the owner of the organization reads this.');
  const now = ctx.now().getTime();
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const person = (id: string) => nameOf(ctx, 'human', id);
  // With their state as the chat list has it: the newest of everybody.
  const listed = listChats(ctx);
  return {
    from: ago(WEEK_DAYS),
    to: iso(ctx),
    repositories: listProjects(ctx).map((p): WeekRepository => {
      const pulls = ctx.db
        .all<{ chat: string; name: string; pr: string; doc: string }>(
          `SELECT b.chat_id AS chat, b.name, b.pull_request AS pr, c.doc FROM chat_branches b
             JOIN chats c ON c.id = b.chat_id
            WHERE c.project_id = ? AND b.pull_request IS NOT NULL AND ${isShown('c.id')}`,
          p.id,
        )
        .map((r) => {
          const pr = JSON.parse(r.pr) as SavedPullRequest;
          const chat = JSON.parse(r.doc) as Chat;
          // One from before its opening was kept: the line that told of it in the channel.
          const openedAt =
            pr.openedAt ??
            ctx.db.get<{ at: string }>(
              'SELECT created_at AS at FROM channel_posts WHERE event_key = ?',
              `pr:${chat.id}:${pr.number}`,
            )?.at;
          const line = (at: string): WeekPullRequest => {
            const ai = ctx.db.get<{ a: string }>(
              `SELECT agent_id AS a FROM run_pushes WHERE chat_id = ? AND branch = ?
                ORDER BY rowid DESC LIMIT 1`,
              ...[chat.id, r.name],
            );
            return {
              ...{ chatId: chat.id, title: chat.title, person: person(chat.ownerId) },
              ...{ number: pr.number, url: pr.url, at },
              ai: ai ? nameOf(ctx, 'agent', ai.a) : null,
            };
          };
          return { pr, openedAt, line };
        });
      const mergedSince = (days: number) =>
        pulls.filter((x) => x.pr.state === 'merged' && (x.pr.mergedAt ?? '') >= ago(days));
      const hours = mergedSince(TREND_DAYS).flatMap((x) =>
        x.openedAt ? [(Date.parse(x.pr.mergedAt!) - Date.parse(x.openedAt)) / 3_600_000] : [],
      );
      const mid = median(hours);
      const since = (c: ChatListItem) =>
        ctx.db.get<{ at: string | null }>(
          `SELECT json_extract(doc, '$.updatedAt') AS at FROM runs WHERE task_id = ?
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          c.taskId,
        )?.at ?? c.updatedAt;
      return {
        projectId: p.id,
        name: p.name,
        merged: mergedSince(WEEK_DAYS)
          .map((x) => x.line(x.pr.mergedAt!))
          .sort((a, b) => b.at.localeCompare(a.at))
          .slice(0, MOST),
        openLong: pulls
          .filter((x) => x.pr.state === 'open' && !!x.openedAt && x.openedAt < ago(STUCK_DAYS))
          .map((x) => x.line(x.openedAt!))
          .sort((a, b) => a.at.localeCompare(b.at))
          .slice(0, MOST),
        waiting: [
          ...listed.flatMap((c) => {
            const why = c.projectId === p.id ? waitingWhy(c) : null;
            return why
              ? [
                  {
                    ...{ chatId: c.id, title: c.title, person: c.ownerName },
                    ...{ why, on: c.ownerName, since: since(c) },
                  },
                ]
              : [];
          }),
          ...waitingLooks(ctx, p.id).map(({ chat: c }) => ({
            ...{ chatId: c.id, title: c.title, person: person(c.ownerId) },
            ...{ why: 'owner' as const, on: 'the owner', since: c.updatedAt },
          })),
        ]
          .sort((a, b) => a.since.localeCompare(b.since))
          .slice(0, MOST),
        handovers: ctx.db
          .all<{ chat: string | null; f: string; t: string; at: string; doc: string }>(
            `SELECT from_chat_id AS chat, from_owner_id AS f, to_owner_id AS t, created_at AS at, doc
               FROM chat_handovers WHERE project_id = ? AND state = 'waiting'
              ORDER BY created_at LIMIT ?`,
            ...[p.id, MOST],
          )
          .map((h) => ({
            chatId: h.chat,
            title: (JSON.parse(h.doc) as { title: string }).title,
            ...{ from: person(h.f), to: person(h.t), since: h.at },
          })),
        // One that a person asked in a channel is theirs, not an AI's.
        questions: ctx.db
          .all<{ chat: string | null; f: string; t: string | null; at: string }>(
            `SELECT from_chat_id AS chat, from_owner_id AS f, to_owner_id AS t, created_at AS at
               FROM agent_questions
              WHERE project_id = ? AND state IN ('waiting', 'allowed') AND post_id IS NULL
                AND from_owner_id IS NOT to_owner_id
                AND (from_chat_id IS NULL OR ${isShown('from_chat_id')})
              ORDER BY created_at LIMIT ?`,
            ...[p.id, MOST],
          )
          .map((q) => ({
            chatId: q.chat,
            ...{ from: person(q.f), to: q.t ? person(q.t) : null, since: q.at },
          })),
        local: localOnly(ctx, p.id, ago(LOCAL_DAYS), ago(STUCK_DAYS)).map((c) => ({
          ...{ chatId: c.id, title: c.title, person: person(c.ownerId), since: c.updatedAt },
        })),
        fourWeeks: {
          opened: pulls.filter((x) => (x.openedAt ?? '') >= ago(TREND_DAYS)).length,
          merged: mergedSince(TREND_DAYS).length,
          medianHoursToMerge: mid === null ? null : Math.round(mid * 10) / 10,
        },
      };
    }),
  };
}

interface Workspace {
  commit?: string;
  baseCommit?: string;
  changedFiles?: string[];
}

/**
 * Chats whose newest changes were never seen on GitHub, and that nobody wrote in since `until`:
 * the push failed or waits, or the project is no repository on GitHub. The oldest first.
 */
function localOnly(ctx: Ctx, projectId: string, from: string, until: string): Chat[] {
  return docs<Chat>(
    ctx.db.all(
      `SELECT doc FROM chats WHERE project_id = ? AND updated_at >= ? AND updated_at < ?
         AND ${isShown()} ORDER BY updated_at LIMIT 500`,
      ...[projectId, from, until],
    ),
  )
    .filter((c) => {
      const push = ctx.db.get<{ state: string }>(
        'SELECT state FROM run_pushes WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1',
        c.id,
      );
      if (push) return push.state !== 'pushed';
      // Nothing was ever to be pushed: what its newest answer with a working copy left behind.
      const ws = doc<Workspace>(
        ctx.db.get(
          `SELECT json_extract(doc, '$.result.workspace') AS doc FROM runs
            WHERE task_id = ? AND json_extract(doc, '$.chatId') = ?
              AND json_type(doc, '$.result.workspace.commit') = 'text'
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          ...[c.taskId, c.id],
        ),
      );
      return !!ws?.commit && ws.commit !== ws.baseCommit && !!ws.changedFiles?.length;
    })
    .slice(0, MOST);
}
