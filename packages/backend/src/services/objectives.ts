/**
 * Objectives (protocol 1.9.0): one objective from a person, decomposed by a planner agent, carried
 * out under the owner's autonomy policies within limits the person set. See docs/autonomy.md.
 *
 * Bounds: the plan is validated against the limits and the policies (task count, one dependency on
 * an earlier task, assignees with an enabled policy, scope inside that policy, no protected path);
 * at most `maxConcurrentRuns` tasks are in flight; past `deadline` no run is claimed and running
 * runs are asked to stop; fix rounds are capped. No route changes the limits after creation, and
 * agents can neither create nor cancel objectives. Nothing is verified without the person and
 * nothing is merged.
 */
import {
  type Agent,
  type Objective,
  type ObjectiveDetail,
  type ObjectiveTask,
  type Run,
  type Task,
  CancelObjectiveRequest,
  CreateObjectiveRequest,
  ObjectiveLimits,
  canTransition,
  isVerifiable,
  newId,
  normalizeClaimPath,
  protectedMatches,
  sameActor,
} from '@ycs/protocol';
import { assertNoSecrets, sendMessage } from '@ycs/messaging';
import {
  type Ctx,
  assertActor,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
} from '@ycs/storage';
import {
  cancelHold,
  commitProblem,
  fixRounds,
  getAutonomyPolicy,
  lastImplementRun,
  policyWorkspace,
  within,
} from './autonomy';
import { MANAGED_RUNS, MAX_INSTRUCTIONS, createRun, openRunCount, stopRunsForTasks } from './runs';
import { createTask, getTaskRecord, transition, verificationFor } from './tasks';

const SYSTEM = { kind: 'system', id: 'system' } as const;
/**
 * Independently reviewed: an approving review pinned to the task's current commit and repository.
 * The worker marking its own task completed, or an approval that names no commit, is not enough to
 * start dependents or to report progress. Only the reviewer the owner chose in the autonomy policy,
 * or a person, can approve here: work goes on without the owner on the strength of it.
 */
function reviewed(ctx: Ctx, t: Task): boolean {
  if (!['completed', 'verified'].includes(t.state)) return false;
  // The implementer the objective planned with: its assignee can hand the task to somebody else.
  const implementer = objectiveTaskOf(ctx, t.id)?.entry?.assignee;
  const p = implementer ? getAutonomyPolicy(ctx, implementer.id) : null;
  const v = verificationFor(
    ctx,
    t,
    (by) => by.kind === 'human' || (!!p && sameActor(by, p.reviewer)),
  );
  return (
    v.independentReview === 'approve' && !v.reviewOutdated && !v.reviewUnpinned && !!v.latestCommit
  );
}

/** Finished work whose code changed after its review: nobody but a reviewer can continue it. */
const changedSinceReview = (ctx: Ctx, t: Task): boolean =>
  ['completed', 'verified'].includes(t.state) &&
  !reviewed(ctx, t) &&
  !!verificationFor(ctx, t).reviewOutdated;

function agentDoc(ctx: Ctx, id: string): Agent {
  const a = doc<Agent>(ctx.db.get('SELECT doc FROM agents WHERE id = ?', id));
  if (!a) throw notFound('agent', id);
  return a;
}

export function getObjectiveRecord(ctx: Ctx, id: string): Objective {
  const o = doc<Objective>(ctx.db.get('SELECT doc FROM objectives WHERE id = ?', id));
  if (!o) throw notFound('objective', id);
  return o;
}

function save(ctx: Ctx, o: Objective, insert = false) {
  const next = { ...o, updatedAt: iso(ctx) };
  if (insert)
    ctx.db.run(
      'INSERT INTO objectives (id, project_id, status, created_at, doc) VALUES (?, ?, ?, ?, ?)',
      next.id,
      next.projectId,
      next.status,
      next.createdAt,
      JSON.stringify(next),
    );
  else
    ctx.db.run(
      'UPDATE objectives SET status = ?, doc = ? WHERE id = ?',
      next.status,
      JSON.stringify(next),
      next.id,
    );
  ctx.emit('objective.updated', next.projectId, next.id);
  return next;
}

/** The objective owning a task, with the task's plan entry (null for the planning task). */
export function objectiveTaskOf(
  ctx: Ctx,
  taskId: string,
): { objective: Objective; entry: ObjectiveTask | null } | null {
  const row = ctx.db.get(
    'SELECT objective_id AS id FROM objective_tasks WHERE task_id = ?',
    taskId,
  ) as { id: string } | undefined;
  if (!row) return null;
  const objective = getObjectiveRecord(ctx, row.id);
  return { objective, entry: objective.tasks.find((t) => t.taskId === taskId) ?? null };
}

function tell(ctx: Ctx, o: Objective, subject: string, body: string) {
  sendMessage(ctx, {
    project: o.projectId,
    as: SYSTEM,
    to: o.createdBy,
    kind: 'status_update',
    subject: `${subject}: ${o.title}`.slice(0, 200),
    body: body.slice(0, 20_000),
  });
}

const allTaskIds = (o: Objective) => [o.planningTaskId, ...o.tasks.map((t) => t.taskId)];

/** Stop the objective: no new runs, open runs stopped, the person told why. */
function stop(ctx: Ctx, o: Objective, status: 'blocked' | 'cancelled', reason: string): Objective {
  const stopped = stopRunsForTasks(
    ctx,
    allTaskIds(o),
    `objective ${status}: ${reason}`.slice(0, 280),
  );
  const next = save(ctx, { ...o, status, statusReason: reason.slice(0, 2000) });
  if (status === 'blocked')
    tell(
      ctx,
      next,
      'Needs you',
      `The objective **${o.title}** (\`${o.id}\`) stopped: ${reason}\n\n${stopped ? `${stopped} open run(s) were stopped. ` : ''}Nothing was merged. Cancel it, or create a new objective with what you want changed.`,
    );
  return next;
}

/**
 * Called on every claim and heartbeat of a run: may it continue? Runs outside objectives always
 * may. A finished, cancelled or blocked objective, or one past its deadline, stops its runs.
 */
export function objectiveAllowsRun(ctx: Ctx, taskId: string): boolean {
  const owned = objectiveTaskOf(ctx, taskId);
  if (!owned) return true;
  const o = owned.objective;
  if (!['planning', 'running', 'ready_for_approval'].includes(o.status)) return false;
  if (iso(ctx) > o.deadline) {
    // (1.9.2) The limit bounds the agents' time, not the owner's: an objective ready for
    // approval stays so, and only its (unexpected) runs are refused.
    if (o.status === 'ready_for_approval') return false;
    stop(
      ctx,
      o,
      'blocked',
      `the duration limit of ${o.limits.maxDurationMinutes} minutes was reached`,
    );
    return false;
  }
  return true;
}

function implementers(ctx: Ctx, projectId: string) {
  return docs<{ implementer: { id: string } }>(ctx.db.all('SELECT doc FROM autonomy_policies'))
    .map((d) => getAutonomyPolicy(ctx, d.implementer.id)!)
    .filter((p) => p.enabled && p.projectId === projectId);
}

function planningInstructions(ctx: Ctx, o: Objective): string {
  const pols = implementers(ctx, o.projectId);
  const text = [
    `Objective from the project owner: ${o.title}`,
    '',
    o.description,
    '',
    `Decompose this objective into at most ${o.limits.maxTasks} implementation task(s) and return them as output.plan.tasks. Do not implement anything yourself.`,
    '',
    'Implementing agents you may assign (assignee = the id):',
    ...pols.map(
      (p) =>
        `- ${p.implementer.id} (${agentDoc(ctx, p.implementer.id).displayName}): repository ${p.repository}, scope ${p.scope.join(', ')}, test "${p.test}"; never touch ${p.protectedPaths.join(', ')}`,
    ),
    '',
    'For each task give: key (short, lowercase, unique), title, description, 1-10 acceptance criteria a reviewer or the test can check, dependsOn ([] or the key of ONE earlier task; the dependent task starts after that task is reviewed, and from its branch when both are in the same repository), assignee, and scope (files, or directories ending in "/", inside that agent\'s scope).',
    'Prefer few, independent tasks. If the objective cannot be done within these limits and scopes, return outcome "blocked" and explain in the summary.',
  ].join('\n');
  // Never shortened silently: the planner would plan for something else than was asked.
  const over = text.length - MAX_INSTRUCTIONS;
  if (over > 0)
    throw invalid(
      `the objective's description is ${over} characters too long to send to the planner with its instructions; shorten it`,
    );
  return text;
}

export function createObjective(ctx: Ctx, input: unknown): Objective {
  const req = CreateObjectiveRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const project = resolveProject(ctx, req.project);
    const planner = agentDoc(ctx, req.planner.id);
    if (planner.developerId !== req.as.id)
      throw forbidden('an objective is created by the owner of its planning agent');
    if (!planner.capabilities.includes(MANAGED_RUNS))
      throw invalid('the planner must be a managed agent (capability managed_runs)');
    const pols = implementers(ctx, project.id);
    if (!pols.length)
      throw invalid('no enabled autonomy policy in this project: set one first (ycs run autonomy)');
    if (pols.some((p) => agentDoc(ctx, p.implementer.id).developerId !== req.as.id))
      throw forbidden(
        'every implementing agent in this project must belong to the objective owner',
      );
    assertNoSecrets({ title: req.title, description: req.description });
    const now = iso(ctx);
    const limits = ObjectiveLimits.parse(req.limits);
    const planning = createTask(ctx, {
      project: project.id,
      as: req.as,
      title: `Plan: ${req.title}`.slice(0, 200),
      description: 'Decompose the objective into tasks (planning run; nothing is implemented).',
      assignee: { kind: 'agent', id: planner.id },
      notifyAssignee: false,
      via: 'objective',
    });
    let o: Objective = {
      schemaVersion: 1,
      id: newId('objective'),
      projectId: project.id,
      title: req.title,
      description: req.description,
      createdBy: req.as,
      planner: { kind: 'agent', id: planner.id },
      limits,
      status: 'planning',
      planningTaskId: planning.id,
      tasks: [],
      deadline: new Date(Date.parse(now) + limits.maxDurationMinutes * 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    };
    o = save(ctx, o, true);
    ctx.db.run(
      'INSERT INTO objective_tasks (task_id, objective_id) VALUES (?, ?)',
      planning.id,
      o.id,
    );
    createRun(ctx, {
      as: req.as, // the owner, in person: approves the planner's (repository-free) run
      taskId: planning.id,
      agent: { kind: 'agent', id: planner.id },
      mode: 'plan',
      instructions: planningInstructions(ctx, o),
      idempotencyKey: `objective:${o.id}:plan`,
      via: 'objective',
    });
    return o;
  });
}

/** Validate the planner's (untrusted) plan against the limits and policies; null if acceptable. */
function planProblem(ctx: Ctx, o: Objective, run: Run): string | null {
  const out = run.result?.output ?? run.checkpoint?.output;
  if (!out || out.outcome !== 'completed' || !out.plan)
    return `the planner returned no plan (${out?.outcome ?? 'no output'}): ${out?.summary?.slice(0, 500) ?? ''}`;
  const tasks = out.plan.tasks;
  if (tasks.length > o.limits.maxTasks)
    return `the plan has ${tasks.length} tasks; the limit is ${o.limits.maxTasks}`;
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.key)) return `duplicate task key "${t.key}"`;
    const dep = t.dependsOn[0];
    if (dep !== undefined && !seen.has(dep))
      return `task "${t.key}" depends on "${dep}", which is not an earlier task`;
    seen.add(t.key);
    const p = getAutonomyPolicy(ctx, t.assignee);
    if (!p?.enabled || p.projectId !== o.projectId)
      return `task "${t.key}" is assigned to ${t.assignee}, which has no enabled autonomy policy in this project`;
    const outside = t.scope.filter((s) => !within(s, p.scope));
    if (outside.length)
      return `task "${t.key}" asks for ${outside.join(', ')}, outside its assignee's scope (${p.scope.join(', ')})`;
    const prot = protectedMatches(t.scope, p.protectedPaths);
    if (prot.length) return `task "${t.key}" asks for protected paths: ${prot.join(', ')}`;
    try {
      assertNoSecrets({
        title: t.title,
        description: t.description,
        criteria: t.acceptanceCriteria.join('\n'),
      });
    } catch {
      return `task "${t.key}" contains what looks like a credential`;
    }
  }
  return null;
}

function acceptPlan(ctx: Ctx, o0: Objective, run: Run): Objective {
  const problem = planProblem(ctx, o0, run);
  if (problem) return stop(ctx, o0, 'blocked', `the plan was not accepted: ${problem}`);
  const plan = (run.result?.output ?? run.checkpoint?.output)!.plan!;
  const byKey = new Map<string, string>();
  const entries: ObjectiveTask[] = [];
  for (const t of plan.tasks) {
    const dep = t.dependsOn[0] ? byKey.get(t.dependsOn[0])! : null;
    const task = createTask(ctx, {
      project: o0.projectId,
      as: o0.planner,
      title: t.title,
      description: `${t.description}\n\nPart of objective ${o0.id}: ${o0.title}`.slice(0, 20_000),
      acceptanceCriteria: t.acceptanceCriteria,
      assignee: { kind: 'agent', id: t.assignee },
      dependsOn: dep ? [dep] : [],
      notifyAssignee: false,
      via: 'objective',
    });
    byKey.set(t.key, task.id);
    ctx.db.run('INSERT INTO objective_tasks (task_id, objective_id) VALUES (?, ?)', task.id, o0.id);
    entries.push({
      key: t.key,
      taskId: task.id,
      assignee: { kind: 'agent', id: t.assignee },
      scope: t.scope.map(normalizeClaimPath),
      dependsOn: dep,
    });
  }
  const o = save(ctx, { ...o0, status: 'running', tasks: entries });
  tell(
    ctx,
    o,
    'Plan accepted',
    `The planner split **${o.title}** into ${entries.length} task(s); they start as their dependencies are reviewed, at most ${o.limits.maxConcurrentRuns} at a time, until ${o.deadline}.\n\n${plan.tasks.map((t, i) => `${i + 1}. ${t.title} → ${t.assignee}${t.dependsOn[0] ? ` (after ${t.dependsOn[0]})` : ''}`).join('\n')}`,
  );
  return o;
}

/**
 * Why a task whose dependency is reviewed does not start by itself, or null: the dependency's work
 * was cancelled and its owner has not decided since, or its commit is not finished work that
 * passed the policy's test.
 */
function dependencyProblem(ctx: Ctx, o: Objective, taskId: string): string | null {
  const held = cancelHold(ctx, taskId);
  if (held) {
    const dep = o.tasks.find((t) => t.taskId === taskId)!;
    const branch = lastImplementRun(ctx, taskId, dep.assignee.id)?.result?.workspace?.branch;
    return `run ${held.run} of the task it depends on was cancelled${branch ? ` (that task's reviewed work is on \`${branch}\`)` : ''}`;
  }
  const p = getAutonomyPolicy(ctx, o.tasks.find((t) => t.taskId === taskId)!.assignee.id);
  return p
    ? commitProblem(ctx, p, taskId, verificationFor(ctx, getTaskRecord(ctx, taskId)).latestCommit)
    : null; // reported when the run is requested
}

function startTaskRun(ctx: Ctx, o: Objective, e: ObjectiveTask): string | null {
  const p = getAutonomyPolicy(ctx, e.assignee.id);
  if (!p?.enabled) return `the autonomy policy of ${e.assignee.id} is no longer enabled`;
  let baseRef: string | undefined;
  if (e.dependsOn) {
    const dep = o.tasks.find((t) => t.taskId === e.dependsOn)!;
    const prior = lastImplementRun(ctx, dep.taskId, dep.assignee.id);
    // A branch exists only in its own repository: across repositories only the order is kept.
    if (prior?.workspace?.repository === p.repository) baseRef = prior.result?.workspace?.branch;
  }
  const run = createRun(ctx, {
    // Requested by the policy's reviewer, so it passes the policy gate (repository, scope, test
    // and protected paths apply) and the implementer reports back to its reviewer.
    as: p.reviewer,
    taskId: e.taskId,
    agent: p.implementer,
    mode: 'implement',
    workspace: policyWorkspace(p, baseRef, e.scope),
    idempotencyKey: `objective:${o.id}:${e.taskId}`,
    via: 'objective',
  });
  return run.status === 'awaiting_approval'
    ? `the run for task ${e.key} is not covered by the autonomy policy`
    : null;
}

/**
 * Move the objective forward: start ready tasks within the concurrency limit, report progress,
 * and settle its status. Event-driven (run completions, review results, approvals); never polls.
 */
export function advanceObjective(ctx: Ctx, id: string): Objective {
  return ctx.db.tx(() => {
    let o = getObjectiveRecord(ctx, id);
    if (!['running', 'ready_for_approval'].includes(o.status)) return o;
    const tasks = new Map<string, Task>(
      o.tasks.map((e) => [e.taskId, getTaskRecord(ctx, e.taskId)]),
    );
    // A task that needs further work is the agents' work again, and so is the deadline.
    if (
      o.status === 'ready_for_approval' &&
      !o.tasks.every((e) => reviewed(ctx, tasks.get(e.taskId)!))
    ) {
      o = save(ctx, { ...o, status: 'running' });
      const changed = o.tasks.filter((e) => changedSinceReview(ctx, tasks.get(e.taskId)!));
      if (changed.length)
        tell(
          ctx,
          o,
          'Changed after review',
          `Code was recorded after its review, so **${o.title}** (\`${o.id}\`) is no longer ready for approval:\n\n${changed
            .map((e) => {
              const t = tasks.get(e.taskId)!;
              return `- ${t.title} (\`${t.id}\`), now at \`${verificationFor(ctx, t).latestCommit ?? '?'}\``;
            })
            .join(
              '\n',
            )}\n\nLook at the current commits and approve them to complete the objective, by ${o.deadline}.`,
        );
    }
    // (1.9.2) Only agent work is cut off at the deadline; the owner's approvals still count.
    if (o.status === 'running' && iso(ctx) > o.deadline)
      return stop(
        ctx,
        o,
        'blocked',
        `the duration limit of ${o.limits.maxDurationMinutes} minutes was reached`,
      );
    let inFlight = o.tasks.filter((e) => openRunCount(ctx, e.taskId) > 0).length;
    let started = 0;
    const waiting: string[] = [];
    for (const e of o.tasks) {
      if (inFlight >= o.limits.maxConcurrentRuns) break;
      const t = tasks.get(e.taskId)!;
      if (!['assigned', 'unassigned'].includes(t.state)) continue;
      if (ctx.db.get('SELECT 1 AS x FROM runs WHERE task_id = ? LIMIT 1', e.taskId)) continue;
      if (e.dependsOn && !reviewed(ctx, tasks.get(e.dependsOn)!)) continue;
      const wait = e.dependsOn ? dependencyProblem(ctx, o, e.dependsOn) : null;
      if (wait) {
        waiting.push(`${t.title} (\`${e.taskId}\`): ${wait}`);
        continue;
      }
      const problem = startTaskRun(ctx, o, e);
      if (problem) return stop(ctx, o, 'blocked', problem);
      inFlight++;
      started++;
    }
    const wasReady = o.tasks.every((e) => (o.reportedReviewed ?? []).includes(e.taskId));
    // Progress: each task the first time it is independently reviewed.
    const done = o.tasks.filter((e) => reviewed(ctx, tasks.get(e.taskId)!));
    const reported = new Set(o.reportedReviewed ?? []);
    const fresh = done.filter((e) => !reported.has(e.taskId));
    if (fresh.length) {
      o = save(ctx, { ...o, reportedReviewed: done.map((e) => e.taskId) });
      if (done.length < o.tasks.length)
        tell(
          ctx,
          o,
          'Progress',
          `${done.length} of ${o.tasks.length} task(s) independently reviewed. Just now: ${fresh.map((e) => tasks.get(e.taskId)!.title).join('; ')}.${waiting.length ? `\n\nNot started, because it needs your decision:\n${waiting.map((w) => `- ${w}`).join('\n')}\n\nTo continue, start a run of that task yourself, based on that branch if there is one.` : ''}`,
        );
    }
    const approved = o.tasks.filter((e) =>
      isVerifiable(verificationFor(ctx, tasks.get(e.taskId)!)),
    );
    if (approved.length === o.tasks.length) {
      o = save(ctx, {
        ...o,
        status: 'completed',
        statusReason: 'every task approved by the owner',
      });
      tell(ctx, o, 'Completed', 'Every task has your current approval. Merging stays with you.');
      return o;
    }
    if (done.length === o.tasks.length) {
      if (o.status !== 'ready_for_approval') {
        // "Implemented and tested" is said of every task, so it must be known of every task.
        const unproven = o.tasks.flatMap((e) => {
          const p = getAutonomyPolicy(ctx, e.assignee.id);
          const { latestCommit } = verificationFor(ctx, tasks.get(e.taskId)!);
          const why = p && commitProblem(ctx, p, e.taskId, latestCommit);
          return why ? [`${tasks.get(e.taskId)!.title}: ${why}`] : [];
        });
        // A commit made by hand after that was not tested by the loop: its owner was told and decides.
        if (unproven.length && wasReady) return o;
        if (unproven.length) return stop(ctx, o, 'blocked', unproven.join('; '));
        o = save(ctx, { ...o, status: 'ready_for_approval' });
        tell(
          ctx,
          o,
          'Ready for your approval',
          `Every task was implemented, tested and independently reviewed without anyone relaying steps. Nothing is verified or merged until you approve each commit:\n\n${o.tasks
            .map((e) => {
              const r = lastImplementRun(ctx, e.taskId, e.assignee.id);
              return `- ${tasks.get(e.taskId)!.title} (\`${e.taskId}\`): \`${r?.result?.workspace?.commit ?? '?'}\`${r?.result?.workspace?.branch ? ` on \`${r.result.workspace.branch}\`` : ''}, ${fixRounds(ctx, e.taskId)} fix round(s)`;
            })
            .join('\n')}`,
        );
      }
      return o;
    }
    // The owner can still start what waits for them, until the deadline. So can work that was ready
    // and then changed: its owner was told, and decides.
    const awaitsReview =
      wasReady && o.tasks.some((e) => changedSinceReview(ctx, tasks.get(e.taskId)!));
    if (!inFlight && !started && !waiting.length && !awaitsReview) {
      const stuck = o.tasks
        .filter((e) => tasks.get(e.taskId)!.state === 'blocked')
        .map((e) => `${tasks.get(e.taskId)!.title} (${tasks.get(e.taskId)!.state})`);
      return stop(
        ctx,
        o,
        'blocked',
        `no task can continue${stuck.length ? `; blocked: ${stuck.join('; ')}` : ''}`,
      );
    }
    return o;
  });
}

/** After any run of an objective's task finishes (and after its review loop step). */
export function afterObjectiveRun(ctx: Ctx, run: Run): void {
  const owned = objectiveTaskOf(ctx, run.taskId);
  if (!owned) return;
  const o = owned.objective;
  if (run.mode === 'plan') {
    if (o.status !== 'planning') return;
    ctx.db.tx(() => {
      if (run.status === 'succeeded') {
        const next = acceptPlan(ctx, o, run);
        const t = getTaskRecord(ctx, o.planningTaskId);
        if (canTransition(t.state, 'completed'))
          transition(ctx, t, 'completed', SYSTEM, 'plan accepted');
        if (next.status === 'running') advanceObjective(ctx, next.id);
      } else if (run.status === 'failed' || run.status === 'cancelled')
        stop(ctx, o, 'blocked', `the planning run ${run.status}: ${run.lastError?.message ?? ''}`);
    });
    return;
  }
  advanceObjective(ctx, o.id);
}

export function advanceForTask(ctx: Ctx, taskId: string): void {
  const owned = objectiveTaskOf(ctx, taskId);
  if (owned && owned.entry) advanceObjective(ctx, owned.objective.id);
}

/**
 * After a commit or an observed edit was recorded for a task: an objective that was ready for
 * approval may not be any more. Others notice at their next step.
 */
export function afterCodeChange(ctx: Ctx, taskId: string): void {
  const o = objectiveTaskOf(ctx, taskId)?.objective;
  if (o?.status === 'ready_for_approval') advanceObjective(ctx, o.id);
}

/**
 * (1.9.3) After a task's owner changed (its former agent's open runs were revoked). A planning task
 * has no plan entry, so `advanceForTask` skips it, and a `planning` objective does not advance:
 * when its plan run was revoked, it takes the same step as a cancelled plan run (it stops and says
 * so). Every other task of an objective advances as usual.
 */
export function afterOwnershipChange(ctx: Ctx, taskId: string): void {
  const owned = objectiveTaskOf(ctx, taskId);
  if (!owned) return;
  if (owned.entry) {
    advanceObjective(ctx, owned.objective.id);
    return;
  }
  const o = owned.objective;
  if (o.status !== 'planning' || taskId !== o.planningTaskId) return;
  if (openRunCount(ctx, taskId) > 0) return; // the plan run was not revoked (e.g. same owner)
  const last = doc<Run>(
    ctx.db.get(
      "SELECT doc FROM runs WHERE task_id = ? AND json_extract(doc, '$.mode') = 'plan' ORDER BY rowid DESC LIMIT 1",
      taskId,
    ),
  );
  if (last?.status === 'cancelled') afterObjectiveRun(ctx, last);
}

export function cancelObjective(ctx: Ctx, id: string, input: unknown): Objective {
  const req = CancelObjectiveRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const o = getObjectiveRecord(ctx, id);
    if (o.createdBy.id !== req.as.id)
      throw forbidden('only the person who created it can cancel it');
    if (['completed', 'cancelled'].includes(o.status)) throw invalid(`objective is ${o.status}`);
    return stop(ctx, o, 'cancelled', req.reason ?? 'cancelled by the owner');
  });
}

export function getObjective(ctx: Ctx, id: string): ObjectiveDetail {
  const o = getObjectiveRecord(ctx, id);
  const rows = o.tasks.map((e) => {
    const t = getTaskRecord(ctx, e.taskId);
    const v = verificationFor(ctx, t);
    return {
      key: e.key,
      taskId: e.taskId,
      title: t.title,
      state: t.state,
      openRuns: openRunCount(ctx, e.taskId),
      fixRounds: fixRounds(ctx, e.taskId),
      latestCommit: v.latestCommit ?? null,
      reviewed: reviewed(ctx, t),
      humanApproved: isVerifiable(v),
    };
  });
  const runs = docs<Run>(
    ctx.db.all(
      `SELECT doc FROM runs WHERE task_id IN (${allTaskIds(o)
        .map(() => '?')
        .join(', ')})`,
      ...allTaskIds(o),
    ),
  );
  const count = (k: (r: Run) => string) =>
    runs.reduce<Record<string, number>>((a, r) => ((a[k(r)] = (a[k(r)] ?? 0) + 1), a), {});
  // Running time: from each attempt's start to its end (or now, while it runs).
  let runMs = 0;
  for (const r of runs) {
    let start: number | null = null;
    for (const h of r.history) {
      if (h.to === 'running') start ??= Date.parse(h.at);
      else if (start !== null) {
        runMs += Date.parse(h.at) - start;
        start = null;
      }
    }
    if (start !== null) runMs += Date.parse(iso(ctx)) - start;
  }
  const usage = {
    runs: runs.length,
    byMode: count((r) => r.mode ?? 'task'),
    byStatus: count((r) => r.status),
    attempts: runs.reduce((n, r) => n + r.attempts, 0),
    runSeconds: Math.round(runMs / 1000),
    providers: [
      ...new Set(
        runs.map((r) => (r.result as { provider?: string } | undefined)?.provider).filter(Boolean),
      ),
    ] as string[],
    minutesLeft: Math.max(0, Math.floor((Date.parse(o.deadline) - Date.parse(iso(ctx))) / 60_000)),
  };
  return {
    objective: o,
    progress: {
      usage,
      tasks: rows,
      reviewed: rows.filter((r) => r.reviewed).length,
      approved: rows.filter((r) => r.humanApproved).length,
      total: rows.length,
      openRuns: rows.reduce((n, r) => n + r.openRuns, 0) + openRunCount(ctx, o.planningTaskId),
    },
  };
}

export function listObjectives(ctx: Ctx, query: { project?: string }): Objective[] {
  if (!query.project) throw invalid('project is required');
  const project = resolveProject(ctx, query.project);
  return docs<Objective>(
    ctx.db.all(
      'SELECT doc FROM objectives WHERE project_id = ? ORDER BY created_at DESC LIMIT 100',
      project.id,
    ),
  );
}

const AGENT_PHASES = ['planning', 'running'];

/**
 * (1.9.2) Stop every objective whose agents' time is up, even when no worker is active to notice
 * (an offline worker, a run nobody claims). Returns how many were stopped.
 */
export function expireOverdueObjectives(ctx: Ctx): number {
  return ctx.db.tx(() => {
    const now = iso(ctx);
    const overdue = docs<Objective>(
      ctx.db.all(
        `SELECT doc FROM objectives WHERE status IN (${AGENT_PHASES.map(() => '?').join(', ')})`,
        ...AGENT_PHASES,
      ),
    ).filter((o) => now > o.deadline);
    for (const o of overdue)
      stop(
        ctx,
        o,
        'blocked',
        `the duration limit of ${o.limits.maxDurationMinutes} minutes was reached`,
      );
    return overdue.length;
  });
}

/**
 * (1.9.2) The earliest deadline among objectives whose agents are still at work, or could be again:
 * one ready for approval runs again when a reviewer asks for changes before its deadline.
 */
export function nextObjectiveDeadline(ctx: Ctx): string | null {
  const now = iso(ctx);
  const ds = docs<Objective>(
    ctx.db.all(
      `SELECT doc FROM objectives WHERE status IN (${AGENT_PHASES.map(() => '?').join(', ')}, 'ready_for_approval')`,
      ...AGENT_PHASES,
    ),
  )
    .filter((o) => o.status !== 'ready_for_approval' || o.deadline >= now)
    .map((o) => o.deadline);
  return ds.length ? ds.sort()[0]! : null;
}
