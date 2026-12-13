/**
 * Freshness of verification evidence (protocol 1.4.0). A review or test run covers the code as it
 * was at one point. When the task records a newer change, that review or test no longer speaks for
 * the current code, so it must not establish verification of it.
 *
 * Git ancestry is not available to the backend, so "newer" means "recorded later". This is
 * deliberately conservative: when in doubt, ask for a re-review or a re-run, never assume.
 */
import {
  type ActivityEvent,
  type ActorRef,
  type EvidenceRef,
  type Handoff,
  type ReviewRequest,
  type TestOutcome,
  sameActor,
} from '@ycs/protocol';
import { type Ctx, docs } from '@ycs/storage';

export interface Change {
  at: string;
  /** A commit sha when the change is a commit; absent for uncommitted observed file edits. */
  sha?: string;
  by?: ActorRef;
  source: string;
}

const SHA = /^[0-9a-f]{7,40}$/;
export const sameSha = (a: string, b: string) =>
  a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

/** Every commit or observed edit recorded for a task, oldest first. */
export function taskChanges(ctx: Ctx, taskId: string): Change[] {
  const out: Change[] = [];
  for (const e of docs<EvidenceRef>(
    ctx.db.all("SELECT doc FROM evidence WHERE task_id = ? AND kind = 'commit'", taskId),
  ))
    if (SHA.test(e.ref))
      out.push({ at: e.recordedAt, sha: e.ref, by: e.provenance.reportedBy, source: 'evidence' });
  for (const e of docs<ActivityEvent>(
    ctx.db.all(
      "SELECT doc FROM events WHERE task_id = ? AND type IN ('commit_created','files_changed')",
      taskId,
    ),
  )) {
    const by: ActorRef = { kind: 'agent', id: e.agentId };
    if (e.data.type === 'commit_created')
      out.push({ at: e.occurredAt, sha: e.data.sha, by, source: 'commit event' });
    else if (e.provenance.source === 'observed')
      out.push({ at: e.occurredAt, by, source: 'observed file edit' });
  }
  for (const r of docs<ReviewRequest>(
    ctx.db.all('SELECT doc FROM reviews WHERE task_id = ?', taskId),
  ))
    if (r.commit)
      out.push({ at: r.createdAt, sha: r.commit, by: r.implementer, source: 'review request' });
  for (const h of docs<Handoff>(ctx.db.all('SELECT doc FROM handoffs WHERE task_id = ?', taskId)))
    if (h.commit) out.push({ at: h.createdAt, sha: h.commit, by: h.from, source: 'handoff' });
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export const latestCommit = (changes: Change[]) =>
  [...changes].reverse().find((c) => c.sha)?.sha ?? null;

/** Changes after `at` that differ from `commit` (uncommitted edits always differ). */
function newerChanges(changes: Change[], at: string, commit?: string, ignore?: ActorRef) {
  return changes.filter(
    (c) =>
      c.at > at &&
      !(ignore && c.by && sameActor(c.by, ignore)) &&
      !(commit && c.sha && sameSha(c.sha, commit)),
  );
}

export interface Freshness {
  status: 'current' | 'outdated' | 'unpinned';
  latestCommit: string | null;
  reason?: string;
}

/** Is this review request still about the task's current code? */
export function reviewFreshness(r: ReviewRequest, changes: Change[]): Freshness {
  const latest = latestCommit(changes);
  if (!r.taskId) return { status: r.commit ? 'current' : 'unpinned', latestCommit: latest };
  // The reviewer's own edits (e.g. a suggested patch) do not invalidate their review.
  const newer = newerChanges(changes, r.createdAt, r.commit, r.reviewer);
  if (!newer.length) return { status: r.commit ? 'current' : 'unpinned', latestCommit: latest };
  const first = newer[0]!;
  return {
    status: 'outdated',
    latestCommit: latest,
    reason: first.sha
      ? `${first.source} recorded ${first.sha.slice(0, 7)} after this review was requested${r.commit ? ` for ${r.commit.slice(0, 7)}` : ''}`
      : `${first.source} after this review was requested`,
  };
}

/** Is the latest test run about the task's current code? */
export function testOutdated(
  test: { at: string; outcome: TestOutcome },
  changes: Change[],
): boolean {
  return (
    newerChanges(changes, test.at, test.outcome.dirty ? undefined : test.outcome.commit).length > 0
  );
}
