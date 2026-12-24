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
 *
 * "After" always means the order in which *this server* recorded things. An event's `occurredAt`
 * is a claim by the client (any date, any UTC offset) and is for display only: ordering by it let
 * a backdated or offset edit slip in before an approval it really followed.
 */
import {
  type ActivityEvent,
  type ActorRef,
  type EvidenceRef,
  type Handoff,
  type ReviewRequest,
  type Run,
  type TestOutcome,
  sameActor,
} from '@ycs/protocol';
import { type Ctx, doc, docs } from '@ycs/storage';

export interface Change {
  /** When this server recorded the change. Never a client-supplied time. */
  at: string;
  /** Insertion order among activity events, which can share a millisecond (one batch). */
  seq?: number;
  /** A commit sha when the change is a commit; absent for uncommitted observed file edits. */
  sha?: string;
  /** The registered repository, when known (managed implement runs). */
  repositoryId?: string;
  by?: ActorRef;
  /** A managed implement run made this commit, so `by` is its author. */
  byRun?: true;
  /** `by` handed this task over, or received it that way: they are one of its implementers. */
  byImplementer?: true;
  source: string;
}

const SHA = /^[0-9a-f]{7,40}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
export const sameSha = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

/**
 * The time to record on a change, approval, review result or test of a task: now, but always later
 * than everything recorded for that task before. The wall clock alone is not an order: it can be
 * stepped back (NTP, a restored machine), and an edit made after an approval would then carry an
 * earlier time and leave the approval current. Call it inside the transaction that inserts.
 */
export function recordedStamp(ctx: Ctx, taskId: string): string {
  const last = ctx.db.get<{ at: string | null }>(
    `SELECT max(at) AS at FROM (
       SELECT max(json_extract(doc, '$.receivedAt')) AS at FROM events WHERE task_id = ?1
       UNION ALL SELECT max(recorded_at) FROM evidence WHERE task_id = ?1
       UNION ALL SELECT max(created_at) FROM approvals WHERE task_id = ?1
       UNION ALL SELECT max(rr.created_at) FROM review_results rr
         JOIN reviews r ON r.id = rr.review_id WHERE r.task_id = ?1
       UNION ALL SELECT max(json_extract(doc, '$.updatedAt')) FROM runs
         WHERE task_id = ?1 AND status = 'succeeded')`,
    taskId,
  )?.at;
  const now = ctx.now().getTime();
  return new Date(last ? Math.max(now, Date.parse(last) + 1) : now).toISOString();
}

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
      byRun: true,
      source: `run ${r.id}`,
    });
  }
  for (const e of docs<EvidenceRef>(
    ctx.db.all("SELECT doc FROM evidence WHERE task_id = ? AND kind = 'commit'", taskId),
  ))
    if (SHA.test(e.ref))
      out.push({ at: e.recordedAt, sha: e.ref, by: e.provenance.reportedBy, source: 'evidence' });
  for (const row of ctx.db.all<{ seq: number; doc: string }>(
    "SELECT rowid AS seq, doc FROM events WHERE task_id = ? AND type IN ('commit_created','files_changed') ORDER BY rowid",
    taskId,
  )) {
    const e = JSON.parse(row.doc) as ActivityEvent;
    const by: ActorRef = { kind: 'agent', id: e.agentId };
    const recorded = { at: e.receivedAt, seq: row.seq, by };
    if (e.data.type === 'commit_created')
      out.push({ ...recorded, sha: e.data.sha, source: 'commit event' });
    else if (e.provenance.source === 'observed')
      out.push({ ...recorded, source: 'observed file edit' });
  }
  const implementers = docs<Handoff>(
    ctx.db.all('SELECT doc FROM handoffs WHERE task_id = ?', taskId),
  ).flatMap((h) => (h.to ? [h.from, h.to] : []));
  for (const c of out)
    if (c.by && implementers.some((a) => sameActor(a, c.by!))) c.byImplementer = true;
  return out.sort(compareChanges);
}

/**
 * Recorded order. Within one millisecond, events keep their insertion order; otherwise the order
 * is unknown and an uncommitted edit counts as the later one, so that evidence goes stale rather
 * than staying current by accident.
 */
function compareChanges(a: Change, b: Change): number {
  const byTime = Date.parse(a.at) - Date.parse(b.at);
  if (byTime) return byTime;
  if (a.seq !== undefined && b.seq !== undefined) return a.seq - b.seq;
  return Number(!a.sha) - Number(!b.sha);
}

/**
 * The latest recorded commit, with the full sha and repository from any record of it. Its time is
 * when it became the head: recording the same commit again does not make it newer, so it cannot
 * hide an edit made in between (that edit is not in the commit).
 */
export function implementationHead(changes: Change[]): Change | null {
  const commits = changes.filter((c) => c.sha);
  let i = commits.length - 1;
  if (i < 0) return null;
  while (i > 0 && sameSha(commits[i - 1]!.sha!, commits.at(-1)!.sha!)) i--;
  const head = commits[i]!;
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

/** Uncommitted edits recorded after the head commit (by anyone but `ignore`). */
const editsAfterHead = (changes: Change[], head: Change, ignore?: ActorRef) =>
  changes.filter(
    (c) => !c.sha && compareChanges(c, head) > 0 && !(ignore && c.by && sameActor(c.by, ignore)),
  );

/** Recorded after an approval; the same millisecond counts as after (order unknown). */
const recordedSince = (c: Change, approvedAt: string) => Date.parse(c.at) >= Date.parse(approvedAt);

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
  const edits = editsAfterHead(changes, head, r.reviewer);
  if (edits.length)
    return {
      status: 'outdated',
      latestCommit: latest,
      reason: `${edits[0]!.source} after ${head.sha!.slice(0, 10)}`,
    };
  return { status: 'current', latestCommit: latest };
}

/**
 * Did the reviewer make what is reviewed, whatever the request says about the implementer? A commit
 * was made by the agent whose managed run produced it, otherwise by whoever recorded it first:
 * recording somebody else's commit again does not make it one's own. A short sha can fit several
 * commits, so it counts only while nobody has recorded the full one. A review that names no commit
 * is about all of the task's commits. After a handoff the reviewed commit stands on what both
 * agents made, so neither of them is independent once they have a commit in the task.
 */
export function reviewsOwnWork(
  r: { commit?: string | undefined; reviewer: ActorRef },
  changes: Change[],
): boolean {
  const commits = changes.filter((c) => c.sha);
  const own = (sha: string) => {
    const same = commits.filter((c) => sameSha(c.sha!, sha));
    const full = same.filter((c) => FULL_SHA.test(c.sha!.toLowerCase()));
    const makers = full.filter((c) => c.byRun);
    const by = makers.length ? makers : (full.length ? full : same).slice(0, 1);
    return by.some((c) => !!c.by && sameActor(c.by, r.reviewer));
  };
  const implemented = commits.some(
    (c) => c.byImplementer && sameActor(c.by!, r.reviewer) && own(c.sha!),
  );
  return implemented || (r.commit ? own(r.commit) : commits.some((c) => own(c.sha!)));
}

/**
 * Is this review about code that was replaced: another commit than the task's current one, or no
 * commit and asked for before the current one was recorded? Its results are kept, but they decide
 * nothing, however late they arrive.
 */
export function reviewSuperseded(r: ReviewRequest, changes: Change[]): boolean {
  const head = implementationHead(changes);
  if (!head) return false;
  return r.commit ? !sameSha(head.sha!, r.commit) : Date.parse(r.createdAt) < Date.parse(head.at);
}

/** Is this observed test run pinned to the current implementation? */
export function testPinning(
  test: { outcome: TestOutcome },
  changes: Change[],
): 'current' | 'outdated' | 'unpinned' {
  const head = implementationHead(changes);
  if (!head || !test.outcome.commit || test.outcome.dirty) return 'unpinned';
  if (!sameSha(head.sha!, test.outcome.commit)) return 'outdated';
  return editsAfterHead(changes, head).length ? 'outdated' : 'current';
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
  if (!head) return !changes.some((c) => recordedSince(c, approval.createdAt));
  if (!approval.commit || !sameSha(approval.commit, head.sha!)) return false;
  return !changes.some((c) => !c.sha && recordedSince(c, approval.createdAt));
}
