/**
 * What an agent may still say about a task once a managed run of it there was stopped.
 *
 * The lease of a run proves who speaks for it, but a worker of an earlier version sends none, and
 * whoever holds the agent's credential can leave it out, or call itself something else than a worker.
 * A cancellation must hold all the same, so the server looks at its own records and not at what the
 * caller says about itself: after a stop, nobody goes on with the task in this agent's name without the
 * lease of a run that is under way, until its person gives the agent the task again.
 *
 * What was said while a run went on, and not under its lease, is kept with that run (`duringRunId`), so
 * that stopping it later covers that too.
 */
import type { ActorRef, Run, TaskHistoryEntry, TaskState } from '@ycs/protocol';
import { actorKey, sameActor } from '@ycs/protocol';
import { AppError, type Ctx, docs } from '@ycs/storage';
import { CANCEL_REQUESTED } from './autonomy';
import { approvalCounts, sameSide } from './ownership';
import { isToStop, leaseLost } from './runs';
import { TAKEN_AWAY } from './working';

/** The entries since it last began: an answer in the AI's own app can go on after it was stopped. */
function sinceStart(r: Run) {
  const began = r.history.findLastIndex((h) => h.to === 'running' && h.from !== 'running');
  // The history keeps the latest entries only, so the beginning can be missing.
  if (began < 0 && r.history[0]?.from === null) return null;
  return { at: Date.parse(r.history[Math.max(began, 0)]!.at), then: r.history.slice(began + 1) };
}

interface Stop {
  /** When it was asked to stop. */
  at: number;
  /** The server ended it because the task went elsewhere: nobody wanted the work to stop. */
  takenAway: boolean;
}

/**
 * Null: it was not stopped, or it had never begun, so nobody is at it. A request without an entry is one
 * of the server from an earlier version, and counts as made just now until the run has ended.
 */
export function stopOf(r: Run): Stop | null {
  const then = sinceStart(r)?.then ?? [];
  // The notes of those two are the server's; others can be the worker's or a person's.
  const requested = (h: Run['history'][number], to: Run['status']) =>
    h.to === to && !!h.note?.startsWith(CANCEL_REQUESTED);
  // The latest request, as a person can ask after the server did; else the end that shows one.
  const asked =
    then.findLast((h) => requested(h, 'running')) ??
    then.find((h) => h.to === 'cancelled' || requested(h, 'failed'));
  if (asked)
    return {
      at: Date.parse(asked.at),
      takenAway: asked.by === 'system:system' && TAKEN_AWAY.includes(asked.note ?? ''),
    };
  return r.cancelRequested ? { at: Infinity, takenAway: false } : null;
}

/**
 * As `stopOf`, also for a run past its own time or budget that nobody has ended yet. That counts as made
 * just now too: its worker is to end, and what comes without a lease can be from there.
 */
export const stopNow = (ctx: Ctx, r: Run): Stop | null =>
  stopOf(r) ??
  (r.status === 'running' && isToStop(ctx, r) ? { at: Infinity, takenAway: false } : null);

/** What this agent has begun for the task, but for reviews: those are about a commit. */
const runsOf = (ctx: Ctx, taskId: string, agentId: string): Run[] =>
  docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE task_id = ? AND agent_id = ?
         AND COALESCE(json_extract(doc, '$.mode'), 'task') != 'review'`,
      taskId,
      agentId,
    ),
  ).filter(sinceStart);

/**
 * Whether the agent was given the task again after that stop: by the person who decides about the task
 * or whose AI it is. When it only had gone elsewhere, whoever had it may hand it back.
 */
function givenAgain(ctx: Ctx, taskId: string, by: ActorRef, stop: Stop): boolean {
  const mayGive = (who: ActorRef) =>
    who.kind === 'human'
      ? approvalCounts(ctx, taskId, who) || sameSide(ctx, who, by)
      : stop.takenAway && !sameActor(who, by);
  return docs<TaskHistoryEntry>(
    ctx.db.all('SELECT doc FROM task_history WHERE task_id = ?', taskId),
  ).some(
    (h) =>
      Date.parse(h.at) > stop.at &&
      (h.to === 'assigned' || h.to === 'in_progress') &&
      // Entries from before the assignee was kept have none.
      (!h.assignee || sameActor(h.assignee, by)) &&
      mayGive(h.by),
  );
}

/**
 * The stopped run that keeps this agent from going on with the task without a lease, or null. While
 * another run of it is under way nothing tells its worker from that of the stopped one, so then only
 * the lease counts. The start of a later run was its owner's decision: once that is over, so is this.
 */
export function heldBackBy(ctx: Ctx, taskId: string, by: ActorRef): Run | null {
  if (by.kind !== 'agent') return null;
  const goingOn: Run[] = [];
  let last: { run: Run; stop: Stop } | undefined;
  for (const run of runsOf(ctx, taskId, by.id)) {
    const stop = stopNow(ctx, run);
    if (!stop) goingOn.push(run);
    else if (!last || stop.at >= last.stop.at) last = { run, stop };
  }
  if (!last) return null;
  const { run, stop } = last;
  if (goingOn.some((r) => r.status === 'running')) return run;
  if (goingOn.some((r) => sinceStart(r)!.at > stop.at)) return null;
  return givenAgain(ctx, taskId, by, stop) ? null : run;
}

/** Somebody paused it, or switched runs off. Its lease ended then, and its worker may not know. */
const wasPaused = (r: Run) =>
  r.history.some((h) => h.to === 'paused' && !!h.by && h.by !== 'system:system');

/**
 * For a worker that shows no lease: one of these runs is under way, and none was stopped or paused, as
 * then only a lease tells whose worker speaks.
 */
export function assertAtWork(ctx: Ctx, runs: Run[]): void {
  if (!runs.some((r) => r.status === 'running')) throw leaseLost();
  if (runs.some((r) => stopNow(ctx, r) || wasPaused(r))) throw leaseLost();
}

/**
 * What a worker tells people about its run cannot be taken back. One of an earlier version has no lease
 * to show, so it needs at least a run of its agent for that task that is under way.
 */
export function assertWorkerAtWork(ctx: Ctx, taskId: string, by: ActorRef): void {
  assertAtWork(ctx, runsOf(ctx, taskId, by.id));
}

/**
 * Refuses what is said without a lease in the name of an agent that was stopped. Whoever says that they
 * are its worker needs a run that is under way, and a lease as soon as one was stopped, whatever the
 * agent itself may do by now: that worker can be the one of the stopped run.
 */
export function assertNotStopped(ctx: Ctx, taskId: string, by: ActorRef, via?: string): void {
  if (by.kind !== 'agent') return;
  if (via === 'worker') {
    const runs = runsOf(ctx, taskId, by.id);
    if (runs.length) assertAtWork(ctx, runs);
    return;
  }
  const run = heldBackBy(ctx, taskId, by);
  if (!run) return;
  throw new AppError(
    'conflict',
    `run ${run.id} of this task was stopped, so its agent does not go on with it by itself. While a run of it is under way only the worker of that run reports for it; otherwise its person first gives it the task again (ycs task assign ${taskId} --to ${actorKey(by)}).`,
    409,
    { run: run.id },
  );
}

/** What takes the task further. Giving it up, or saying that it is blocked, does not. */
export const goesOn = (to: TaskState | undefined): boolean =>
  to === 'in_progress' || to === 'review_requested' || to === 'completed';

/**
 * The run that something counts with which this agent said or did about the task and not under a lease:
 * one that keeps it from going on, else the one under way. Null: it is the agent's own.
 */
export function duringRun(ctx: Ctx, taskId: string, by: ActorRef): string | null {
  if (by.kind !== 'agent') return null;
  const run =
    heldBackBy(ctx, taskId, by) ??
    runsOf(ctx, taskId, by.id)
      .filter((r) => r.status === 'running')
      .sort((a, b) => sinceStart(b)!.at - sinceStart(a)!.at)[0];
  return run?.id ?? null;
}

/** Whether the agent itself, not its worker, said this during the run and before that was stopped. */
export function saidDuring(run: Run, h: TaskHistoryEntry): boolean {
  const from = sinceStart(run)?.at ?? Infinity;
  const at = Date.parse(h.at);
  return (
    !h.workerRunId &&
    sameActor(h.by, run.agent) &&
    at >= from &&
    at <= (stopOf(run)?.at ?? Infinity)
  );
}
