/**
 * Structured, append-only execution log for managed runs. Every entry is secret-redacted before
 * persistence so operators can inspect crash recovery, retries, timeouts, and budget enforcement
 * safely after the fact.
 */
import { type RunEvent, type RunEventLevel, redactDeep, redactSecrets } from '@ycs/protocol';
import { type Ctx, iso, projectScope } from '@ycs/storage';

export interface RunEventInput {
  runId: string;
  projectId: string;
  level?: RunEventLevel;
  event: string;
  attempt: number;
  workerId?: string;
  message?: string;
  data?: Record<string, unknown>;
}

interface RunEventRow {
  seq: number;
  run_id: string;
  project_id: string;
  at: string;
  level: RunEventLevel;
  event: string;
  attempt: number;
  worker_id: string | null;
  message: string | null;
  data: string | null;
}

export function recordRunEvent(ctx: Ctx, input: RunEventInput): void {
  const message = input.message ? redactSecrets(input.message).text.slice(0, 500) : null;
  const data = input.data ? JSON.stringify(redactDeep(input.data)) : null;
  ctx.db.run(
    `INSERT INTO run_events (run_id, project_id, at, level, event, attempt, worker_id, message, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.runId,
    input.projectId,
    iso(ctx),
    input.level ?? 'info',
    input.event.slice(0, 80),
    input.attempt,
    input.workerId ? input.workerId.slice(0, 120) : null,
    message,
    data,
  );
}

export function listRunEvents(
  ctx: Ctx,
  runId: string,
  opts: { sinceSeq?: number; limit?: number } = {},
): RunEvent[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 1000));
  const since = Math.max(0, opts.sinceSeq ?? 0);
  const scope = projectScope(ctx.db);
  const rows = ctx.db.all<RunEventRow>(
    `SELECT seq, run_id, project_id, at, level, event, attempt, worker_id, message, data
     FROM run_events
     WHERE run_id = ? AND seq > ? AND ${scope.sql}
     ORDER BY seq ASC
     LIMIT ?`,
    runId,
    since,
    ...scope.params,
    limit,
  );
  return rows.map((r) => ({
    seq: r.seq,
    runId: r.run_id,
    projectId: r.project_id,
    at: r.at,
    level: r.level,
    event: r.event,
    attempt: r.attempt,
    ...(r.worker_id ? { workerId: r.worker_id } : {}),
    ...(r.message ? { message: r.message } : {}),
    ...(r.data ? { data: JSON.parse(r.data) as Record<string, unknown> } : {}),
  }));
}
