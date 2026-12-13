/**
 * Freshness and pinning of verification evidence (protocol 1.4.0, tightened in 1.7.0).
 *
 * The task's *implementation head* is derived only from recorded changes to the code: commits
 * from managed implement runs (observed by the worker, with their repository), commit evidence,
 * commit events and observed file edits. Review requests and handoffs name commits, but they never
 * move the head (1.7.0): a review request naming an old base must not make itself "current".
 *
 * A review, a test run or a human approval speaks for the implementation only when it is pinned
 * to the head: the same commit (reviews: a full sha) and, when the head's repository is known, the
 * same repository, with no uncommitted edits recorded after it. Anything else is shown, but is
 * outdated or unpinned and carries no weight. When in doubt: re-review, re-run, re-approve.
 */
import {
  type ActivityEvent,
  type ActorRef,
  type EvidenceRef,
  type ReviewRequest,
  type Run,
  type TestOutcome,
  sameActor,
} from '@ycs/protocol';
import { type Ctx, doc, docs } from '@ycs/storage';

export interface Change {
  at: string;
  /** A commit sha when the change is a commit; absent for uncommitted observed file edits. */
  sha?: string;
  /** The registered repository, when known (managed implement runs). */
  repositoryId?: string;
  by?: ActorRef;
  source: string;
}

const SHA = /^[0-9a-f]{7,40}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
export const sameSha = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

/** Every recorded change to the task's code, oldest first. */
export function taskChanges(ctx: Ctx, taskId: string): Change[] {
  const out: Change[] = [];
  for (const r of docs<Run>(
    ctx.db.all(
      "SELECT doc FROM runs WHERE task_id = ? AND status = 'succeeded' AND json_extract(doc, '$.mode') = 'implement'",
      taskId,
    ),
  )) {
    const ws = r.result?.workspace;
    if (!ws?.commit || ws.commit === ws.baseCommit || !r.workspace) continue;
    const repo = doc<{ id: string }>(
      ctx.db.get(
        'SELECT doc FROM repositories WHERE project_id = ? AND name = ?',
        r.projectId,
        r.workspace.repository,
      ),
    );
    out.push({
      at: r.updatedAt,
      sha: ws.commit,
      ...(repo ? { repositoryId: repo.id } : {}),
      by: { kind: 'agent', id: r.agent.id },
      source: `run ${r.id}`,
    });
  }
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
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** The latest recorded commit, with the full sha and repository from any record of it. */
export function implementationHead(changes: Change[]): Change | null {
  const head = [...changes].reverse().find((c) => c.sha);
  if (!head) return null;
  const same = changes.filter((c) => c.sha && sameSha(c.sha, head.sha!));
  const repositoryId = same.find((c) => c.repositoryId)?.repositoryId;
  const full = same.find((c) => FULL_SHA.test(c.sha!.toLowerCase()));
  return {
    ...head,
    sha: (full ?? head).sha!.toLowerCase(),
    ...(repositoryId ? { repositoryId } : {}),
  };
}

export const latestCommit = (changes: Change[]) => implementationHead(changes)?.sha ?? null;

/** Uncommitted edits recorded after `at` (by anyone but `ignore`). */
const editsAfter = (changes: Change[], at: string, ignore?: ActorRef) =>
  changes.filter((c) => !c.sha && c.at > at && !(ignore && c.by && sameActor(c.by, ignore)));

export interface Freshness {
  status: 'current' | 'outdated' | 'unpinned';
  latestCommit: string | null;
  reason?: string;
}

/** Is this review request pinned to the task's current implementation? */
export function reviewFreshness(r: ReviewRequest, changes: Change[]): Freshness {
  const head = implementationHead(changes);
  const latest = head?.sha ?? null;
  if (!r.taskId) return { status: r.commit ? 'current' : 'unpinned', latestCommit: latest };
  if (!r.commit || !FULL_SHA.test(r.commit.toLowerCase()))
    return {
      status: 'unpinned',
      latestCommit: latest,
      reason: r.commit
        ? `names ${r.commit}, not a full commit sha`
        : 'names no commit, so it cannot speak for any implementation',
    };
  if (!head)
    return {
      status: 'unpinned',
      latestCommit: null,
      reason: 'the task records no implementation commit to pin it to',
    };
  if (!sameSha(head.sha!, r.commit))
    return {
      status: 'outdated',
      latestCommit: latest,
      reason: `the implementation is at ${head.sha!.slice(0, 10)} (${head.source}), not ${r.commit.slice(0, 10)}`,
    };
  if (head.repositoryId && r.repositoryId !== head.repositoryId)
    return {
      status: 'unpinned',
      latestCommit: latest,
      reason: r.repositoryId
        ? 'the review names another repository than the implementation'
        : 'the review names no repository; the implementation’s is known',
    };
  // The reviewer's own edits (e.g. a suggested patch) do not invalidate their review.
  const edits = editsAfter(changes, head.at, r.reviewer);
  if (edits.length)
    return {
      status: 'outdated',
      latestCommit: latest,
      reason: `${edits[0]!.source} after ${head.sha!.slice(0, 10)}`,
    };
  return { status: 'current', latestCommit: latest };
}

/** Is this observed test run pinned to the current implementation? */
export function testPinning(
  test: { outcome: TestOutcome },
  changes: Change[],
): 'current' | 'outdated' | 'unpinned' {
  const head = implementationHead(changes);
  if (!head || !test.outcome.commit || test.outcome.dirty) return 'unpinned';
  if (!sameSha(head.sha!, test.outcome.commit)) return 'outdated';
  return editsAfter(changes, head.at).length ? 'outdated' : 'current';
}

/**
 * Does this human approval cover the current implementation? With a recorded commit: the approval
 * names that commit and no uncommitted edit came after it. Without one (non-code work): nothing
 * was recorded after the approval.
 */
export function approvalCurrent(
  approval: { createdAt: string; commit?: string },
  changes: Change[],
): boolean {
  const head = implementationHead(changes);
  if (!head) return !changes.some((c) => c.at > approval.createdAt);
  if (!approval.commit || !sameSha(approval.commit, head.sha!)) return false;
  return !editsAfter(changes, approval.createdAt).length;
}
