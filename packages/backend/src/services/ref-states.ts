/**
 * (1.21.0) What became of the files that an AI named. The part of an answer says what they are; that they
 * are here, or that they will not come, is kept beside it: a file may come after the answer is over,
 * and what its worker sends of the part meanwhile must not undo it.
 */
import type { ChatPart, ChatRef, Run } from '@ycs/protocol';
import { type Ctx, doc } from '@ycs/storage';
import { fileOf } from './files';

export interface RefRow {
  run_id: string;
  part_id: string;
  ref_id: string;
  chat_id: string;
  state: NonNullable<ChatRef['state']>;
  file_id: string | null;
  why: string | null;
  wanted: number;
  tries: number;
  handed_at: string | null;
}

/** The computer went away in the middle: after so long, its person can ask for the file again. */
const LOST_MS = 2 * 60_000;

function isLost(ctx: Ctx, runId: string): boolean {
  const run = doc<Run>(ctx.db.get('SELECT doc FROM runs WHERE id = ?', runId));
  return (
    !!run &&
    !['queued', 'running'].includes(run.status) &&
    ctx.now().getTime() - Date.parse(run.updatedAt) > LOST_MS
  );
}

/** The third plan.md of a chat is kept as "plan (3).md". Its AI calls it plan.md, and so do we. */
const named = (kept: string, name: string) =>
  kept.replace(/ \(\d+\)(\.[^.]+)?$/, '$1').toLowerCase() === name.toLowerCase() ? name : kept;

const isFile = (r: ChatRef) => r.kind === 'file' || r.kind === 'comment';

export function withRefs(ctx: Ctx, runId: string, p: ChatPart): ChatPart {
  if (p.kind !== 'text' || !p.refs?.some(isFile)) return p;
  const rows = new Map(
    ctx.db
      .all<RefRow>('SELECT * FROM chat_refs WHERE run_id = ? AND part_id = ?', runId, p.id)
      .map((r) => [r.ref_id, r]),
  );
  const lost =
    p.refs.some((r) => isFile(r) && !rows.has(r.id) && r.state === 'coming') && isLost(ctx, runId);
  if (!rows.size && !lost) return p;
  return {
    ...p,
    refs: p.refs.map((r) => {
      const row = isFile(r) ? rows.get(r.id) : undefined;
      if (!row) return lost && isFile(r) && r.state === 'coming' ? { ...r, state: 'ask' } : r;
      const { file: _file, why: _why, ...ref } = r;
      const file = row.file_id ? fileOf(ctx, row.file_id) : undefined;
      if (row.state === 'here')
        return file
          ? { ...ref, state: 'here', file: { ...file, name: named(file.name, r.name) } }
          : { ...ref, state: 'gone' };
      return { ...ref, state: row.state, ...(row.why ? { why: row.why } : {}) };
    }),
  };
}

export function keepRef(
  ctx: Ctx,
  at: { runId: string; chatId: string; partId: string; refId: string },
  now: { state: RefRow['state']; file?: string; why?: string; wanted?: boolean },
): void {
  ctx.db.run(
    `INSERT INTO chat_refs (run_id, part_id, ref_id, chat_id, state, file_id, why, wanted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (run_id, part_id, ref_id) DO UPDATE SET state = excluded.state,
       file_id = excluded.file_id, why = excluded.why, wanted = excluded.wanted, tries = 0,
       handed_at = NULL`,
    ...[at.runId, at.partId, at.refId, at.chatId, now.state],
    ...[now.file ?? null, now.why ?? null, now.wanted ? 1 : 0],
  );
}
