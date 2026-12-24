import type { ConnectionState } from '@ycs/protocol';
import type { Ctx } from '@ycs/storage';

/** Longer than any pause between two questions of a worker, with a slow network on top. */
export const READY_MS = 60_000;

/** (1.16.0) Its worker asked for work, or reported on some, a moment ago. */
export function workerSeen(ctx: Ctx, agentId: string): boolean {
  const r = ctx.db.get<{ seen_at: string }>(
    'SELECT seen_at FROM agent_workers WHERE agent_id = ?',
    agentId,
  );
  return !!r && ctx.now().getTime() - Date.parse(r.seen_at) < READY_MS;
}

/** A worker that waits for work keeps no session alive, but its AI is there. */
export const presence = (ctx: Ctx, agentId: string, session: ConnectionState): ConnectionState =>
  workerSeen(ctx, agentId) ? 'online' : session;
