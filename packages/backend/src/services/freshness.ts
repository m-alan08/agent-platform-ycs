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
  type TaskHistoryEntry,
  type TestOutcome,
  type WorkClaim,
  actorKey,
  sameActor,
} from '@ycs/protocol';
import { type Ctx, type Row, doc, docs } from '@ycs/storage';
import { isToStop } from './runs';

export type FirstRecord = NonNullable<EvidenceRef['firstRecorded']>;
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
  /** The start of that run, as `n` in `commit_records`. Not there when it began before that table. */
  began?: number;
  /** Who may have made this commit, by the records of the whole project. */
  first?: Maker[];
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

/** A row of `commit_records`, which the database itself adds with every record that names a commit. */
interface CommitRecord {
  n: number;
  sha: string;
  actor: string;
  at: string;
  source: string;
  /** It was there before that table was. */
  earlier: number;
}

/**
 * Whether `a` is known to be older than `b`: by the order in which they were added, never by a time. Of
 * what was there before the table, only the order within one source is known; a run ends after it was added.
 */
const olderRecord = (a: CommitRecord, b: CommitRecord): boolean =>
  a.earlier !== b.earlier
    ? a.earlier > b.earlier
    : a.n < b.n && (!a.earlier || (a.source === b.source && a.source !== 'runs'));

const NAMED = ['reviews', 'handoffs'];

/** Who may have made a commit. `n` is not there when it was recorded before the table was. */
interface Maker extends FirstRecord {
  n?: number;
}

/**
 * Who recorded this commit first in the project, whatever for: as far as the records tell, its maker.
 * More than one when they leave that open, and then none of them is independent of it. A record counts
 * as later only when an older one names the commit at least as exactly: a short sha stands for every
 * commit that begins with it. It is taken for another one only when the same person or agent had recorded
 * that one in full before. Whoever asks for a review of their commit or hands a task over with one only
 * names it: that can make them a maker, and keeps nobody else from being one.
 */
export function firstRecords(ctx: Ctx, projectId: string, commit: string): Maker[] {
  const sha = commit.toLowerCase();
  if (!SHA.test(sha)) return [];
  const beginnings = Array.from({ length: sha.length - 6 }, (_, i) => sha.slice(0, 7 + i));
  const fields = 'SELECT n, sha, actor, at, source, earlier FROM commit_records';
  const rows = ctx.db.all<CommitRecord & Row>(
    `${fields} WHERE project_id = ?1 AND sha IN (SELECT value FROM json_each(?2))
     UNION ALL ${fields} WHERE project_id = ?1 AND sha > ?3 AND sha < ?3 || 'g' ORDER BY n`,
    projectId,
    JSON.stringify(beginnings),
    sha,
  );
  const ofAnother = (r: CommitRecord) =>
    FULL_SHA.test(sha) &&
    r.sha !== sha &&
    ctx.db
      .all<CommitRecord & Row>(
        `${fields} WHERE project_id = ? AND sha > ? AND sha < ? || 'g' AND actor = ?`,
        ...[projectId, r.sha, r.sha, r.actor],
      )
      .some((x) => FULL_SHA.test(x.sha) && x.sha !== sha && olderRecord(x, r));
  const records = rows.filter((r) => !ofAnother(r));
  const first = records.filter(
    (r) =>
      !records.some(
        (x) => !NAMED.includes(x.source) && olderRecord(x, r) && x.sha.startsWith(r.sha),
      ),
  );
  return first
    .filter((r, i) => first.findIndex((x) => x.actor === r.actor) === i)
    .map((r) => {
      const [kind, id] = r.actor.split(':');
      return { by: { kind, id } as ActorRef, at: r.at, ...(r.earlier ? {} : { n: r.n }) };
    });
}

/** Who had recorded this commit before `by` does so now. Null: nobody, or they were first themself. */
export function recordedBefore(
  ctx: Ctx,
  projectId: string,
  sha: string,
  by: ActorRef,
): FirstRecord | null {
  const other = firstRecords(ctx, projectId, sha).find((f) => !sameActor(f.by, by));
  return other ? { by: other.by, at: other.at } : null;
}

/** The database lists a plain sha itself. A reference can also be a link or a sentence that names some. */
export function recordNamed(
  ctx: Ctx,
  e: { id: string; projectId: string; ref: string; recordedAt: string },
  by: ActorRef,
): void {
  for (const sha of new Set(e.ref.toLowerCase().match(/\b[0-9a-f]{7,40}\b/g)))
    ctx.db.run(
      `INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
         SELECT ?1, ?2, ?3, ?4, 'evidence', ?5
           WHERE NOT EXISTS (SELECT 1 FROM commit_records WHERE source_id = ?5 AND sha = ?2)`,
      ...[e.projectId, sha, actorKey(by), e.recordedAt, e.id],
    );
}

/**
 * The task's evidence and events that speak for its work. A worker records its commit and its tests
 * before it reports the run, so they are there also when the run was stopped meanwhile, or when its
 * success was refused; and the agent or its hooks can report while a run goes on, or after it was
 * stopped (`duringRunId`). They are kept, and nothing is built on them. Only a failed test still counts,
 * unless it is about a commit that only such runs have: stopping a run must not hide what is wrong with
 * the current one, whoever else had recorded that before. An edit of files counts too: it adds no work,
 * it only says that the commit may not be all.
 */
export function countedRecords(
  ctx: Ctx,
  taskId: string,
): { evidence: EvidenceRef[]; events: Array<{ seq: number; event: ActivityEvent }> } {
  const runs = docs<Run>(ctx.db.all('SELECT doc FROM runs WHERE task_id = ?', taskId));
  const over = new Set<string>();
  for (const r of runs)
    if (
      r.cancelRequested ||
      r.status === 'cancelled' ||
      r.status === 'failed' ||
      (r.status === 'running' && isToStop(ctx, r))
    )
      over.add(r.id);
  // Recorded before evidence named its run: with every run that lists it, and one that stands is enough.
  const listedBy = (id: string) =>
    runs.filter((r) => r.result?.workspace?.evidenceIds?.includes(id));
  const evidence = docs<EvidenceRef>(
    ctx.db.all('SELECT doc FROM evidence WHERE task_id = ? ORDER BY recorded_at', taskId),
  );
  const events = ctx.db
    .all<{ seq: number; doc: string }>(
      `SELECT rowid AS seq, doc FROM events WHERE task_id = ?
         AND type IN ('commit_created', 'files_changed', 'test_run') ORDER BY rowid`,
      taskId,
    )
    .map((row) => ({ seq: row.seq, event: JSON.parse(row.doc) as ActivityEvent }));
  const left = (e: { id: string; workerRunId?: string; duringRunId?: string }) => {
    const run = e.workerRunId ?? e.duringRunId;
    if (run) return over.has(run);
    const listed = listedBy(e.id);
    return listed.length > 0 && listed.every((r) => over.has(r.id));
  };
  const commits = (which: (e: Parameters<typeof left>[0]) => boolean) => [
    ...evidence.filter((e) => e.kind === 'commit' && which(e)).map((e) => e.ref),
    ...events.flatMap(({ event: e }) =>
      e.data.type === 'commit_created' && which(e) ? [e.data.sha] : [],
    ),
  ];
  const theirs = commits(left);
  const standing = [
    ...commits((e) => !left(e)),
    ...runs.flatMap((r) => (r.status === 'succeeded' && madeCommit(r)) || []),
  ];
  const objects = (t: TestOutcome | undefined) => {
    if (!t || (t.failed === 0 && t.exitCode === 0)) return false;
    const about = (shas: string[]) => shas.some((c) => t.commit && sameSha(c, t.commit));
    return !about(theirs) || about(standing);
  };
  return {
    evidence: evidence.filter((e) => !left(e) || objects(e.test)),
    events: events.filter(
      ({ event: e }) =>
        !left(e) ||
        e.data.type === 'files_changed' ||
        (e.data.type === 'test_run' && objects(e.data.test)),
    ),
  };
}

/**
 * The time to record on a change, approval, review result or test of a task, and on each step in its
 * history and in that of its runs: now, but always later than everything recorded for that task before.
 * The wall clock alone is not an order: several requests fall into one millisecond, and it can be stepped
 * back (NTP, a restored machine). An edit made after an approval would then carry an earlier time and
 * leave the approval current, and giving a task to an agent again would not count as after its stop.
 * Call it inside the transaction that inserts.
 */
export function recordedStamp(ctx: Ctx, taskId: string): string {
  const last = ctx.db.get<{ at: string | null }>(
    `SELECT max(at) AS at FROM (
       SELECT max(json_extract(doc, '$.receivedAt')) AS at FROM events WHERE task_id = ?1
       UNION ALL SELECT max(recorded_at) FROM evidence WHERE task_id = ?1
       UNION ALL SELECT max(created_at) FROM approvals WHERE task_id = ?1
       UNION ALL SELECT max(rr.created_at) FROM review_results rr
         JOIN reviews r ON r.id = rr.review_id WHERE r.task_id = ?1
       UNION ALL SELECT max(json_extract(doc, '$.updatedAt')) FROM runs WHERE task_id = ?1
       UNION ALL SELECT max(json_extract(h.value, '$.at'))
         FROM runs r, json_each(r.doc, '$.history') h WHERE r.task_id = ?1
       UNION ALL SELECT max(json_extract(doc, '$.at')) FROM task_history WHERE task_id = ?1
       UNION ALL SELECT max(created_at) FROM work_claims WHERE task_id = ?1)`,
    taskId,
  )?.at;
  const now = ctx.now().getTime();
  return new Date(last ? Math.max(now, Date.parse(last) + 1) : now).toISOString();
}

/** The commit with which a run changed the task's code, if it did. */
function madeCommit(r: Run): string | null {
  const ws = r.mode === 'implement' ? r.result?.workspace : undefined;
  return ws?.commit && ws.commit !== ws.baseCommit && r.workspace ? ws.commit : null;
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
    const sha = madeCommit(r);
    if (!sha) continue;
    const repo = doc<{ id: string }>(
      ctx.db.get(
        'SELECT doc FROM repositories WHERE project_id = ? AND name = ?',
        r.projectId,
        r.workspace!.repository,
      ),
    );
    const began = ctx.db.get<{ n: number }>(
      "SELECT n FROM commit_records WHERE source_id = ? AND sha = '' ORDER BY n",
      r.id,
    )?.n;
    out.push({
      at: r.updatedAt,
      sha,
      ...(began ? { began } : {}),
      ...(repo ? { repositoryId: repo.id } : {}),
      by: { kind: 'agent', id: r.agent.id },
      byRun: true,
      source: `run ${r.id}`,
    });
  }
  const { evidence, events } = countedRecords(ctx, taskId);
  for (const e of evidence)
    if (e.kind === 'commit' && SHA.test(e.ref))
      out.push({ at: e.recordedAt, sha: e.ref, by: e.provenance.reportedBy, source: 'evidence' });
  for (const { seq, event: e } of events) {
    const by: ActorRef = { kind: 'agent', id: e.agentId };
    const recorded = { at: e.receivedAt, seq, by };
    if (e.data.type === 'commit_created')
      out.push({ ...recorded, sha: e.data.sha, source: 'commit event' });
    else if (e.data.type === 'files_changed' && e.provenance.source === 'observed')
      out.push({ ...recorded, source: 'observed file edit' });
  }
  const implementers = docs<Handoff>(
    ctx.db.all('SELECT doc FROM handoffs WHERE task_id = ?', taskId),
  ).flatMap((h) => (h.to ? [h.from, h.to] : []));
  for (const c of out)
    if (c.by && implementers.some((a) => sameActor(a, c.by!))) c.byImplementer = true;
  const commits = out.filter((c) => c.sha);
  if (commits.length) {
    const { project_id: project } = ctx.db.get<{ project_id: string }>(
      'SELECT project_id FROM tasks WHERE id = ?',
      taskId,
    )!;
    const makers = new Map(
      [...new Set(commits.map((c) => c.sha!))].map((x) => [x, firstRecords(ctx, project, x)]),
    );
    for (const c of commits) c.first = makers.get(c.sha!)!;
  }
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
 * agents made, so neither of them is independent once they have a commit in the task. Whoever had
 * recorded the commit before for something else in the project made it as much as who did so here.
 */
export function reviewsOwnWork(
  r: { commit?: string | undefined; reviewer: ActorRef },
  changes: Change[],
  /** Of `r.commit`, looked up now: nobody may have recorded it here. */
  elsewhere: Maker[] = [],
): boolean {
  const commits = changes.filter((c) => c.sha);
  const own = (sha: string) => makersOf(commits, sha).some((by) => sameActor(by, r.reviewer));
  const implemented = commits.some(
    (c) => c.byImplementer && sameActor(c.by!, r.reviewer) && own(c.sha!),
  );
  if (implemented) return true;
  return r.commit
    ? makersOf(commits, r.commit, elsewhere).some((by) => sameActor(by, r.reviewer))
    : commits.some((c) => own(c.sha!));
}

function makersOf(commits: Change[], sha: string, elsewhere: Maker[] = []): ActorRef[] {
  const same = commits.filter((c) => sameSha(c.sha!, sha));
  const full = same.filter((c) => FULL_SHA.test(c.sha!.toLowerCase()));
  const known = full.length ? full : same;
  const runs = full.filter((c) => c.byRun);
  // A run cannot have made what was on record before it began: its agent went over to that commit.
  // What somebody records while it works is the run's own, or they could take it away from its maker.
  // Where the order is unknown it counts as before: somebody else can review it, its maker cannot.
  const before = (f: Maker) => runs.every((r) => !r.began || !f.n || f.n < r.began);
  return [
    ...(runs.length ? runs : known.slice(0, 1)).map((c) => c.by),
    ...[...elsewhere, ...known.flatMap((c) => c.first ?? [])].filter(before).map((f) => f.by),
  ].filter((by) => !!by);
}

/** Something somebody did for the task. `began` also stands for what follows from it. */
export interface Work {
  by: ActorRef;
  at: string;
  kind: 'commit' | 'began' | 'edit';
}
const UNDER_WAY: readonly string[] = ['in_progress', 'review_requested', 'completed'];

/**
 * Who worked on the task, from its whole history and not only since the last change of hands: the
 * makers of its commits; whoever it was assigned to while its work was under way; the agent of a run
 * that was started, also one that was taken away; whoever declared a scope for it, or was seen
 * changing files. Being assigned to it alone is no work.
 */
export function workOn(ctx: Ctx, taskId: string, changes = taskChanges(ctx, taskId)): Work[] {
  const out: Work[] = [];
  const history = docs<TaskHistoryEntry>(
    ctx.db.all('SELECT doc FROM task_history WHERE task_id = ? ORDER BY seq', taskId),
  );
  for (const h of history) {
    if (h.from === h.to || !UNDER_WAY.includes(h.to)) continue;
    // Entries from before the assignee was kept: whoever reported it, unless a reviewer sent it back.
    const sentBack = h.from === 'review_requested' && h.to === 'in_progress';
    const by = h.assignee ?? (h.by.kind === 'agent' && !sentBack ? h.by : null);
    if (by) out.push({ by, at: h.at, kind: 'began' });
  }
  for (const r of docs<Run>(ctx.db.all('SELECT doc FROM runs WHERE task_id = ?', taskId))) {
    const at = r.history.find((h) => h.to === 'running')?.at;
    if (at && r.mode !== 'review' && r.mode !== 'plan')
      out.push({ by: r.agent, at, kind: 'began' });
  }
  const claims = docs<WorkClaim>(
    ctx.db.all('SELECT doc FROM work_claims WHERE task_id = ? ORDER BY rowid', taskId),
  );
  // A transfer hands the scope on: the receiver did not declare it.
  const handedOn = (c: WorkClaim) =>
    claims.some(
      (x) =>
        x.releasedAt === c.createdAt && x.releaseReason === `transferred to ${actorKey(c.owner)}`,
    );
  for (const c of claims)
    if (!handedOn(c)) out.push({ by: c.owner, at: c.createdAt, kind: 'began' });
  const commits = changes.filter((c) => c.sha);
  for (const c of changes)
    if (c.sha)
      out.push(
        ...makersOf(commits, c.sha).map((by) => ({ by, at: c.at, kind: 'commit' as const })),
      );
    else if (c.by) {
      const had = history.some((h) => sameActor(h.assignee, c.by) && h.at <= c.at);
      out.push({ by: c.by, at: c.at, kind: had ? 'began' : 'edit' });
    }
  return out;
}

/**
 * Had they worked on the task themself when they said this about it, or by now? Then they are not
 * independent, whoever has the task today. What somebody begins after their verdict does not take it
 * back, and a patch that the reviewer suggests while reviewing is no work of theirs. A commit of
 * theirs counts whenever it was recorded: it can have been made long before.
 */
export function workedBefore(
  work: Work[],
  who: ActorRef,
  verdict?: { asked: string; said: string },
): boolean {
  const until = { commit: null, began: verdict?.said, edit: verdict?.asked };
  return work.some((w) => {
    const end = until[w.kind];
    return sameActor(w.by, who) && (!end || Date.parse(w.at) <= Date.parse(end));
  });
}

/** Whether what this reviewer said then is a verdict on work they had a part in. */
export const judgedOwnTask = (
  ctx: Ctx,
  r: Pick<ReviewRequest, 'reviewer' | 'createdAt'> & { taskId?: string | undefined },
  said: string,
  changes?: Change[],
): boolean =>
  !!r.taskId &&
  workedBefore(workOn(ctx, r.taskId, changes), r.reviewer, { asked: r.createdAt, said });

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
