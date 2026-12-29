/**
 * The order of a chat. The clock alone is none: what falls into one millisecond has the same time, and
 * it can be set back. So whatever comes into a chat is recorded later than all that is there (`stampIn`),
 * and what is known to have led to something else stands before it, whatever their times say (`inOrder`).
 */
import type { Chat, ChatEntry, Run } from '@ycs/protocol';
import type { Ctx } from '@ycs/storage';
import { recordedStamp } from './freshness';
import { ASKED } from './working';

/**
 * The time to record on what comes into these chats now: always later than everything in them. An AI is
 * told what came after its last answer began, so news with an earlier time would never reach it, and
 * with a later one again and again. Call it inside the transaction that inserts.
 */
export function stampIn(ctx: Ctx, ...chats: Array<Pick<Chat, 'id' | 'taskId'>>): string {
  const times = chats.map((c) => {
    const last = ctx.db.get<{ at: string | null }>(
      `SELECT max(at) AS at FROM (
         SELECT max(json_extract(doc, '$.at')) AS at FROM chat_messages WHERE chat_id = ?1
         UNION ALL SELECT seen_at FROM chats WHERE id = ?1
         UNION ALL SELECT max(created_at) FROM messages WHERE task_id = ?2
         UNION ALL SELECT max(m.created_at) FROM runs r JOIN messages m
           ON m.sender = 'agent:' || r.agent_id AND m.client_message_id >= 'run-' || r.id || '-team-'
             AND m.client_message_id < 'run-' || r.id || '-team.' WHERE r.task_id = ?2
         UNION ALL SELECT max(m.created_at) FROM channel_post_chats h
           JOIN channel_posts p ON p.root_id = h.post_id AND p.tell_ais = 1
           JOIN messages m ON m.id = p.id WHERE h.chat_id = ?1
         UNION ALL SELECT max(max(created_at, coalesce(json_extract(doc, '$.endedAt'), '')))
           FROM agent_questions WHERE from_chat_id = ?1 OR to_chat_id = ?1)`,
      c.id,
      c.taskId,
    )?.at;
    return Math.max(
      Date.parse(recordedStamp(ctx, c.taskId)),
      last ? Date.parse(last) + 1 : -Infinity,
    );
  });
  return new Date(Math.max(ctx.now().getTime(), ...times)).toISOString();
}

/** The same for what is said about a task, when that is a chat's. Otherwise the clock is enough. */
export function stampAbout(ctx: Ctx, taskId: unknown): string | undefined {
  if (typeof taskId !== 'string') return undefined;
  const c = ctx.db.get<{ id: string }>('SELECT id FROM chats WHERE task_id = ?', taskId);
  return c && stampIn(ctx, { id: c.id, taskId });
}

/** What is recorded about how an entry came into the chat. */
export interface Cause {
  /** The run that said it. */
  by?: string | undefined;
  /** The run that was under way when it came, and did not know it. */
  during?: string | undefined;
  /** The run that was told it. */
  told?: string | undefined;
  /** The message that it came along with, from another version of the chat. */
  along?: string | undefined;
  /** The question that it answers. */
  question?: ChatEntry;
}

interface Place {
  at: string;
  rank: number;
}
const RANK = { message: 0, switch: 1, agent_message: 2, answer: 3, question: 4, reply: 5 };
/** Between two of the messages and answers, and between one of them and what belongs to it. */
const [NEXT, BESIDE] = [0.01, 0.001];

const compare = (a: Place, b: Place) => a.at.localeCompare(b.at) || a.rank - b.rank;
const shifted = (p: Place, by: number): Place => ({ at: p.at, rank: p.rank + by });

/** The entries of one version of a chat, as one led to the other, and by their times beyond that. */
export function inOrder(
  entries: ChatEntry[],
  path: Array<{ id: string }>,
  runs: Run[],
  causes: Map<ChatEntry, Cause>,
): ChatEntry[] {
  const { line, spans } = lineOf(entries, path, runs);
  // Within one millisecond, what a message caused comes after it.
  const rankOf = (e: ChatEntry) => (e.type === 'answer' && e.unfinished ? 0.5 : RANK[e.type]);
  const place = new Map(entries.map((e): [ChatEntry, Place] => [e, { at: e.at, rank: rankOf(e) }]));
  // A message comes after the answers before it and before its own. The end of an answer may be
  // recorded a little ahead of the clock.
  let before: Place = { at: '', rank: 0 };
  for (const e of line) {
    if (compare(place.get(e)!, before) <= 0) place.set(e, shifted(before, NEXT));
    before = place.get(e)!;
  }
  // The rest stands beside them: not before what it came from, nor after what already knew it. Answers
  // to questions come last, after all that the run said that asked.
  const [replies, others] = [true, false].map((is) =>
    entries.filter((e) => !!causes.get(e)?.question === is),
  ) as [ChatEntry[], ChatEntry[]];
  const saidWith = (question: ChatEntry) => {
    const run = causes.get(question)?.by;
    return run ? others.filter((e) => causes.get(e)?.by === run) : [question];
  };
  for (const e of [...others, ...replies]) {
    const cause = causes.get(e);
    if (!cause) continue;
    const { by, during, told, along, question } = cause;
    const after = spans.get(by ?? during ?? '');
    const from = [...(question ? saidWith(question) : []), after && line[after.end - 1]];
    const to = along
      ? line.find((x) => x.type === 'message' && x.id === along)
      : told
        ? line[spans.get(told)?.start ?? -1]
        : by && after
          ? line[after.end]
          : undefined;
    for (const x of from)
      if (x && compare(place.get(e)!, place.get(x)!) <= 0)
        place.set(e, shifted(place.get(x)!, BESIDE));
    if (to && compare(place.get(e)!, place.get(to)!) >= 0)
      place.set(e, shifted(place.get(to)!, -BESIDE));
  }
  return [...others, ...replies].sort((a, b) => compare(place.get(a)!, place.get(b)!));
}

/** Each message with what its runs left, and where in this line each run begins and ends. */
function lineOf(entries: ChatEntry[], path: Array<{ id: string }>, runs: Run[]) {
  const of = new Map<string, Run[]>(path.map((m) => [m.id, []]));
  const left = new Map<string, ChatEntry[]>(runs.map((r) => [r.id, []]));
  for (const e of entries) if (e.type === 'switch' || e.type === 'answer') left.get(e.id)?.push(e);
  // As in `versionOf`: a run that goes on for another one has the same message.
  let asked = path[0]?.id ?? '';
  for (const r of runs) {
    if (r.idempotencyKey?.startsWith(ASKED)) asked = r.idempotencyKey.slice(ASKED.length);
    of.get(asked)?.push(r);
  }
  const line: ChatEntry[] = [];
  const spans = new Map<string, { start: number; end: number }>();
  for (const m of entries.filter((e) => e.type === 'message')) {
    const begin = line.push(m) - 1;
    for (const r of of.get(m.id)!) {
      // The first one was asked for with the message itself.
      const start = r.idempotencyKey?.startsWith(ASKED) ? begin : line.length;
      line.push(...left.get(r.id)!);
      spans.set(r.id, { start, end: line.length });
    }
  }
  return { line, spans };
}
