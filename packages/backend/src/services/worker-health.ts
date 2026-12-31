/**
 * Per-worker health monitoring: records worker heartbeats, last errors, and live active run counts
 * so operators and dashboards can distinguish healthy workers from degraded or offline ones.
 */
import { type WorkerHealth, type WorkerHealthStatus, redactSecrets } from '@ycs/protocol';
import { type Ctx, currentPrincipal, iso } from '@ycs/storage';
import { READY_MS } from './presence';

/** Beyond this without a heartbeat a worker is considered offline rather than degraded. */
export const WORKER_OFFLINE_MS = READY_MS * 3;

export function recordWorkerSeen(ctx: Ctx, agentId: string, workerId: string): void {
  const now = iso(ctx);
  ctx.db.run(
    `INSERT INTO worker_health (agent_id, worker_id, last_seen_at) VALUES (?, ?, ?)
     ON CONFLICT(agent_id, worker_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    agentId,
    workerId.slice(0, 120),
    now,
  );
}

export function recordWorkerError(
  ctx: Ctx,
  agentId: string,
  workerId: string,
  message: string,
): void {
  const now = iso(ctx);
  const redacted = redactSecrets(message).text.slice(0, 300);
  ctx.db.run(
    `INSERT INTO worker_health (agent_id, worker_id, last_seen_at, last_error, last_error_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(agent_id, worker_id) DO UPDATE SET
       last_error = excluded.last_error,
       last_error_at = excluded.last_error_at`,
    agentId,
    workerId.slice(0, 120),
    now,
    redacted,
    now,
  );
}

interface WorkerHealthRow {
  agent_id: string;
  developer_id: string | null;
  worker_id: string;
  last_seen_at: string;
  last_error: string | null;
  last_error_at: string | null;
  active_runs: number;
}

/**
 * Those of the caller's organization. What went wrong can name files and projects that a colleague
 * has no access to, so only the AI's own person reads it, and not with a credential for some projects.
 */
export function listWorkerHealth(ctx: Ctx, filter: { agentId?: string } = {}): WorkerHealth[] {
  const nowMs = ctx.now().getTime();
  const me = currentPrincipal();
  const params: string[] = [];
  const only: string[] = [];
  if (me) {
    only.push(
      'a.workspace_id = ? AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.developer_id = a.developer_id AND m.workspace_id = a.workspace_id)',
    );
    params.push(me.workspaceId);
  }
  if (filter.agentId) {
    only.push('w.agent_id = ?');
    params.push(filter.agentId);
  }
  const rows = ctx.db.all<WorkerHealthRow>(
    `SELECT w.agent_id, a.developer_id, w.worker_id, w.last_seen_at, w.last_error, w.last_error_at,
       (SELECT COUNT(*) FROM runs r
        WHERE r.agent_id = w.agent_id
          AND r.status = 'running'
          AND json_extract(r.doc, '$.lease.workerId') = w.worker_id) AS active_runs
     FROM worker_health w JOIN agents a ON a.id = w.agent_id
     ${only.length ? `WHERE ${only.join(' AND ')}` : ''}
     ORDER BY w.last_seen_at DESC`,
    ...params,
  );
  return rows.map((r) => {
    const theirs = !me || (me.developerId === r.developer_id && !me.projectScope);
    const ageMs = nowMs - Date.parse(r.last_seen_at);
    const status: WorkerHealthStatus =
      ageMs < READY_MS ? 'healthy' : ageMs < WORKER_OFFLINE_MS ? 'degraded' : 'offline';
    return {
      agentId: r.agent_id,
      workerId: r.worker_id,
      status,
      lastSeenAt: r.last_seen_at,
      activeRuns: Number(r.active_runs ?? 0),
      ...(theirs && r.last_error ? { lastError: r.last_error } : {}),
      ...(theirs && r.last_error_at ? { lastErrorAt: r.last_error_at } : {}),
    };
  });
}
