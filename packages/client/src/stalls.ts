/**
 * Why open runs are not moving, derived from the runs alone (no server change): the client-side
 * answer to "is anything actually happening?" during unattended work.
 *
 * The server does not track worker liveness. A run that stays claimable with no claim, or whose
 * lease has lapsed, therefore means no worker is serving that agent: the commonest stall (a
 * closed terminal, a sleeping laptop).
 */
import type { Run } from '@ycs/protocol';

export type StallKind =
  | 'unclaimed' // claimable, but no worker has claimed it
  | 'lease_lapsed' // claimed, but its worker stopped heartbeating
  | 'needs_owner' // waiting for a person: approval, or a pause only a person lifts
  | 'paused' // paused until a known time (usage or rate limit)
  | 'retrying'; // waiting for its next attempt (backoff)

export interface Stall {
  runId: string;
  taskId: string;
  agentId: string;
  mode: string;
  kind: StallKind;
  /** Since when the run has been in this situation. */
  since: string;
  minutes: number;
  /** One line for a person, naming what would unblock it. */
  why: string;
}

const mins = (from: string, now: Date) =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000));

/** When the run last entered its current status (falls back to its update time). */
function enteredAt(r: Run): string {
  for (let i = r.history.length - 1; i >= 0; i--)
    if (r.history[i]!.to === r.status) return r.history[i]!.at;
  return r.updatedAt ?? r.createdAt;
}

/**
 * The open runs that are waiting, and why. Runs that are working normally (a live lease) are left
 * out. `unclaimedAfterMinutes` is how long a claimable run may wait before it counts as unclaimed
 * (workers poll with backoff, so a short wait is normal).
 */
export function stalledRuns(
  runs: readonly Run[],
  now: Date,
  o: { unclaimedAfterMinutes?: number; name?: (agentId: string) => string } = {},
): Stall[] {
  const after = o.unclaimedAfterMinutes ?? 5;
  const name = o.name ?? ((id: string) => id);
  const out: Stall[] = [];
  const t = now.toISOString();
  for (const r of runs) {
    const base = {
      runId: r.id,
      taskId: r.taskId,
      agentId: r.agent.id,
      mode: r.mode ?? 'task',
    };
    const who = name(r.agent.id);
    if (r.status === 'awaiting_approval') {
      const since = enteredAt(r);
      out.push({
        ...base,
        kind: 'needs_owner',
        since,
        minutes: mins(since, now),
        why: `waiting for the owner's approval to run (ycs run approve ${r.id})`,
      });
    } else if (r.status === 'paused') {
      const since = enteredAt(r);
      const timed = r.pause?.until && ['usage_limit', 'rate_limit'].includes(r.pause.kind);
      out.push({
        ...base,
        kind: timed ? 'paused' : 'needs_owner',
        since,
        minutes: mins(since, now),
        why: timed
          ? `paused (${r.pause!.kind}) until ${r.pause!.until}; it resumes by itself when ${who}'s worker next claims`
          : `paused (${r.pause?.kind ?? 'unknown'}: ${r.pause?.reason ?? 'no reason'}); a person must fix the cause and resume it (ycs run resume ${r.id})`,
      });
    } else if (r.status === 'queued') {
      if (r.runAt > t) {
        out.push({
          ...base,
          kind: 'retrying',
          since: enteredAt(r),
          minutes: mins(enteredAt(r), now),
          why: `next attempt at ${r.runAt}${r.lastError ? ` after ${r.lastError.kind}: ${r.lastError.message}` : ''}`,
        });
        continue;
      }
      const since = enteredAt(r) > r.runAt ? enteredAt(r) : r.runAt;
      if (mins(since, now) < after) continue;
      out.push({
        ...base,
        kind: 'unclaimed',
        since,
        minutes: mins(since, now),
        why: `no worker has claimed it for ${mins(since, now)} min: is a worker running for ${who}? (ycs worker)`,
      });
    } else if (r.status === 'running' && r.lease && r.lease.expiresAt < t) {
      out.push({
        ...base,
        kind: 'lease_lapsed',
        since: r.lease.expiresAt,
        minutes: mins(r.lease.expiresAt, now),
        why: `${who}'s worker (${r.lease.workerId}) stopped heartbeating ${mins(r.lease.expiresAt, now)} min ago; the run resumes from its checkpoint when a worker claims it`,
      });
    }
  }
  return out.sort((a, b) => a.since.localeCompare(b.since));
}
