/**
 * (1.17.0) Which AIs can take over a chat: not one that could not start, and none that had its turn at
 * the same message in vain. Without this two AIs would hand a chat back and forth.
 */
import type { Run } from '@ycs/protocol';
import { type Ctx, docs, iso } from '@ycs/storage';

/** The run that a person's message asked for. */
export const ASKED = 'chat:';
/** The note on a run that ended because its task went to another agent. */
export const REASSIGNED = 'task reassigned';
/** That one, and the others for which the server ends the runs of whoever had the task. */
export const TAKEN_AWAY: readonly string[] = [REASSIGNED, 'task unassigned', 'task transferred'];

/** Without any sign of life it may be tried again after this. */
const AGAIN_MS = 10 * 60_000;
/** A limit that nobody knows the end of is tried again after this. */
export const LIMIT_AGAIN_MS = 60 * 60_000;

const ago = (ctx: Ctx, ms: number) => new Date(ctx.now().getTime() - ms).toISOString();

/** It is signed out, or its program is missing. */
export function couldNotStart(ctx: Ctx, agentId: string): void {
  ctx.db.run(
    `INSERT INTO agent_problems (agent_id, since) VALUES (?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET since = excluded.since`,
    agentId,
    iso(ctx),
  );
}

/** It answered, or its worker read something that only a signed-in one gives. */
export const itWorks = (ctx: Ctx, agentId: string): void =>
  void ctx.db.run('DELETE FROM agent_problems WHERE agent_id = ?', agentId);

/** It could not start a moment ago, and nothing has shown since that it can. */
export const isOut = (ctx: Ctx, agentId: string): boolean =>
  !!ctx.db.get(
    'SELECT 1 AS x FROM agent_problems WHERE agent_id = ? AND since > ?',
    agentId,
    ago(ctx, AGAIN_MS),
  );

/** For a paused run in SQL: its AI could not start, and may now. Takes one parameter. */
export const MAY_START = `json_extract(doc, '$.chatId') IS NOT NULL
  AND json_extract(doc, '$.pause.kind') IN ('auth', 'unavailable')
  AND json_extract(doc, '$.lastError.kind') = json_extract(doc, '$.pause.kind')
  AND NOT EXISTS (SELECT 1 FROM agent_problems p WHERE p.agent_id = runs.agent_id AND p.since > ?)`;
export const mayStartSince = (ctx: Ctx) => ago(ctx, AGAIN_MS);

/** Paused because its AI could not start; not because a person switched runs off. */
export const stoppedAtStart = (r: Run): boolean =>
  r.status === 'paused' &&
  (r.pause?.kind === 'auth' || r.pause?.kind === 'unavailable') &&
  r.lastError?.kind === r.pause.kind;

/**
 * This AI had its turn at the newest message of the chat and could not finish it. It gets another one
 * only when something has changed: it works again, or its limit is over.
 */
export function triedInVain(ctx: Ctx, taskId: string, agentId: string): boolean {
  const runs = docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE task_id = ? AND json_extract(doc, '$.chatId') IS NOT NULL ORDER BY rowid`,
      taskId,
    ),
  );
  const last = runs
    .slice(runs.findLastIndex((r) => r.idempotencyKey?.startsWith(ASKED)))
    .findLast((r) => r.agent.id === agentId);
  if (!last || last.status === 'succeeded') return false;
  const kind = last.lastError?.kind;
  if (kind === 'auth' || kind === 'unavailable')
    return !!ctx.db.get('SELECT 1 AS x FROM agent_problems WHERE agent_id = ?', agentId);
  const end = last.history.at(-1);
  if (kind !== 'usage_limit' && kind !== 'rate_limit' && end?.note !== REASSIGNED) return false;
  return last.pause?.until
    ? last.pause.until > iso(ctx)
    : !!end && end.at > ago(ctx, LIMIT_AGAIN_MS);
}
