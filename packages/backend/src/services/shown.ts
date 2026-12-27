/**
 * (1.21.0) The files that an AI named in an answer. What it just made comes by itself. Anything else
 * comes only when the person whose chat it is asks for it, from the computer where it lies.
 */
import {
  type ActorRef,
  type ChatFile,
  LATE_FILES_MS,
  type RefKey,
  ReportRefsRequest,
  type Run,
  ShowRefRequest,
  type ShowJob,
  placeOfRef,
} from '@ycs/protocol';
import { type Ctx, assertActor, conflict, iso, notFound } from '@ycs/storage';
import { ownChat } from './chats';
import { partOf, reportOf, tell } from './parts';
import { workerSeen } from './presence';
import { type RefRow, keepRef } from './ref-states';
import { getRunRecord, held } from './runs';

/** A worker that was given one and said nothing gets it again after this long, this often. */
const AGAIN_MS = 60_000;
const TRIES = 3;

const wantedRow = (ctx: Ctx, runId: string, key: RefKey) => {
  const { partId, refId } = placeOfRef(key);
  return ctx.db.get<RefRow>(
    'SELECT * FROM chat_refs WHERE run_id = ? AND part_id = ? AND ref_id = ? AND wanted = 1',
    ...[runId, partId, refId],
  );
};

/** Its worker has the answer, had it a moment ago, or its person asked for just these. */
export function mayBring(
  ctx: Ctx,
  runId: string,
  as: { kind: 'agent'; id: string },
  leaseToken: string | undefined,
  keys: RefKey[],
): Run {
  const run = getRunRecord(ctx, runId);
  if (run.agent.id === as.id && run.status !== 'running') {
    if (keys.length && keys.every((k) => wantedRow(ctx, runId, k))) return run;
    const ended = Date.parse(run.updatedAt);
    const late = ctx.now().getTime() - ended < LATE_FILES_MS;
    if (leaseToken && late && reportOf(ctx, runId)?.token === leaseToken) return run;
  }
  return held(ctx, runId, as, leaseToken ?? '');
}

function told(ctx: Ctx, run: Run, partIds: Iterable<string>) {
  tell(
    ctx,
    run,
    [...new Set(partIds)].flatMap((id) => {
      const set = partOf(ctx, run.id, id);
      return set ? [{ set }] : [];
    }),
  );
}

export function broughtRefs(ctx: Ctx, run: Run, keys: RefKey[], file: ChatFile): void {
  const at = keys.map(placeOfRef);
  for (const p of at)
    keepRef(ctx, { ...p, runId: run.id, chatId: run.chatId! }, { state: 'here', file: file.id });
  told(
    ctx,
    run,
    at.map((p) => p.partId),
  );
}

export function reportRefs(ctx: Ctx, runId: string, input: unknown): { ok: true } {
  const { as, leaseToken, refs } = ReportRefsRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const keys = refs.map((r) => `${r.partId}:${r.refId}`);
    const run = mayBring(ctx, runId, as, leaseToken, keys);
    if (!run.chatId) throw notFound('answer', runId);
    for (const { partId, refId, state, why } of refs)
      keepRef(
        ctx,
        { runId, chatId: run.chatId, partId, refId },
        { state, ...(why ? { why } : {}) },
      );
    told(
      ctx,
      run,
      refs.map((r) => r.partId),
    );
    return { ok: true };
  });
}

/** `away`: its computer is off. The file comes once it is on. */
export function showRef(ctx: Ctx, chatId: string, input: unknown): { ok: true; away?: true } {
  const { as, runId, partId, refId } = ShowRefRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as as ActorRef);
    ownChat(ctx, chatId, as);
    const run = getRunRecord(ctx, runId);
    const part = run.chatId === chatId ? partOf(ctx, runId, partId) : undefined;
    const ref = part?.kind === 'text' ? part.refs?.find((r) => r.id === refId) : undefined;
    if (!ref || ref.kind !== 'file') throw notFound('file', refId);
    // Clicked twice, or in two windows.
    if (ref.state === 'here' || ref.state === 'coming') return { ok: true };
    if (ref.state !== 'ask') throw conflict('This file cannot be shown.');
    keepRef(ctx, { runId, chatId, partId, refId }, { state: 'coming', wanted: true });
    told(ctx, run, [partId]);
    // Its worker may be waiting for work.
    ctx.emit('run.updated', run.projectId, run.id);
    return { ok: true, ...(workerSeen(ctx, run.agent.id) ? {} : { away: true as const }) };
  });
}

export const waitsToShow = (ctx: Ctx, runId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM chat_refs WHERE run_id = ? AND wanted = 1 LIMIT 1', runId);

/** What this agent's worker is to bring next, if anything. */
export function nextShow(ctx: Ctx, agentId: string): ShowJob | null {
  const before = new Date(ctx.now().getTime() - AGAIN_MS).toISOString();
  const r = ctx.db.get<RefRow>(
    `SELECT x.* FROM chat_refs x JOIN runs r ON r.id = x.run_id
     WHERE x.wanted = 1 AND r.agent_id = ? AND (x.handed_at IS NULL OR x.handed_at < ?)
     ORDER BY x.rowid LIMIT 1`,
    agentId,
    before,
  );
  if (!r) return null;
  const at = { runId: r.run_id, chatId: r.chat_id, partId: r.part_id, refId: r.ref_id };
  if (r.tries >= TRIES) {
    keepRef(ctx, at, { state: 'ask' });
    told(ctx, getRunRecord(ctx, r.run_id), [r.part_id]);
    return null;
  }
  ctx.db.run(
    `UPDATE chat_refs SET tries = tries + 1, handed_at = ?
     WHERE run_id = ? AND part_id = ? AND ref_id = ?`,
    ...[iso(ctx), r.run_id, r.part_id, r.ref_id],
  );
  return at;
}
