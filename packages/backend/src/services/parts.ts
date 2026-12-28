/**
 * (1.19.0) The parts of answers in the database, and to the pages. By itself, so that runs, chats and
 * the routes can all use it.
 */
import type {
  AgentSetup,
  ChatPart,
  ChatParts,
  ChatPartsEvent,
  PartChange,
  Run,
} from '@ycs/protocol';
import { type Ctx, doc, docs, invalid } from '@ycs/storage';
import { withRefs } from './ref-states';

export interface Report {
  token: string;
  seq: number;
  rev: number;
}
export const reportOf = (ctx: Ctx, runId: string) =>
  ctx.db.get<Report>('SELECT token, seq, rev FROM run_reports WHERE run_id = ?', runId);

export const partOf = (ctx: Ctx, runId: string, id: string) => {
  const p = doc<ChatPart>(
    ctx.db.get('SELECT doc FROM chat_parts WHERE run_id = ? AND id = ?', runId, id),
  );
  return p && withRefs(ctx, runId, p);
};

export const partsOf = (ctx: Ctx, runId: string) =>
  docs<ChatPart>(ctx.db.all('SELECT doc FROM chat_parts WHERE run_id = ? ORDER BY n', runId)).map(
    (p) => withRefs(ctx, runId, p),
  );

export const hasParts = (ctx: Ctx, runId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM chat_parts WHERE run_id = ? LIMIT 1', runId);

/** (1.22.0) What its person wrote during it, in order. */
export const saidIn = (ctx: Ctx, runId: string): string[] =>
  ctx.db
    .all<{ text: string }>(
      `SELECT json_extract(doc, '$.text') AS text FROM chat_parts
       WHERE run_id = ? AND json_extract(doc, '$.kind') = 'said' ORDER BY n`,
      runId,
    )
    .map((x) => x.text);

/** It waits for its person. */
export const asksNow = (ctx: Ctx, runId: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM chat_parts WHERE run_id = ? AND json_extract(doc, '$.kind') = 'ask'
       AND json_extract(doc, '$.state') = 'open' LIMIT 1`,
    runId,
  );

export function put(ctx: Ctx, run: Run, p: ChatPart) {
  ctx.db.run(
    `INSERT INTO chat_parts (run_id, id, n, chat_id, doc)
     VALUES (?1, ?2, (SELECT coalesce(max(n), 0) + 1 FROM chat_parts WHERE run_id = ?1), ?3, ?4)
     ON CONFLICT(run_id, id) DO UPDATE SET doc = excluded.doc`,
    run.id,
    p.id,
    run.chatId!,
    JSON.stringify(p),
  );
}

/** To the pages, with the next number. */
export function tell(ctx: Ctx, run: Run, changes: PartChange[]) {
  if (!changes.length) return;
  const { rev } = ctx.db.get<{ rev: number }>(
    `INSERT INTO run_reports (run_id, token, seq, rev) VALUES (?, '', 0, 1)
     ON CONFLICT(run_id) DO UPDATE SET rev = rev + 1 RETURNING rev`,
    run.id,
  )!;
  const data: ChatPartsEvent = { runId: run.id, rev, changes };
  ctx.emit('chat.parts', run.projectId, run.chatId!, data);
}

/** Nothing of an answer that is over runs or waits any more. */
export function closeParts(ctx: Ctx, run: Run): void {
  const open = docs<ChatPart>(
    ctx.db.all(
      `SELECT doc FROM chat_parts WHERE run_id = ? AND json_extract(doc, '$.state') IN ('open', 'running')
       ORDER BY n`,
      run.id,
    ),
  );
  const changes = open.map((p): PartChange => {
    const set = (
      p.kind === 'ask' ? { ...p, state: 'closed' } : { ...p, state: 'stopped' }
    ) as ChatPart;
    put(ctx, run, set);
    return { set };
  });
  tell(ctx, run, changes);
}

/** So much of an output goes with a list. The rest comes when somebody opens it. */
const LISTED = 2_000;
const short = (p: ChatPart): ChatPart =>
  p.kind === 'tool' && (p.output?.length ?? 0) > LISTED
    ? { ...p, output: p.output!.slice(-LISTED), cut: true }
    : p;

export const listedParts = (ctx: Ctx, runs: Run[]): ChatParts => ({
  runs: Object.fromEntries(
    runs.flatMap((r) => {
      const parts = partsOf(ctx, r.id);
      if (!parts.length && r.status !== 'running') return [];
      return [
        [
          r.id,
          {
            rev: reportOf(ctx, r.id)?.rev ?? 0,
            // What grows is sent whole: the page adds to its end.
            parts: r.status === 'running' ? parts : parts.map(short),
          },
        ],
      ];
    }),
  ),
});

/** What the program of an AI offers, as its worker said. */
export const setupOf = (ctx: Ctx, agentId: string) =>
  doc<AgentSetup>(ctx.db.get('SELECT doc FROM agent_setups WHERE agent_id = ?', agentId));

export function assertMode(ctx: Ctx, agentId: string, mode: string): void {
  if (!setupOf(ctx, agentId)?.modes.some((m) => m.id === mode))
    throw invalid('That mode is not there any more.');
}
