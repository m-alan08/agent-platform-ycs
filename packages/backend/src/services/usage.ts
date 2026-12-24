/**
 * (1.10.0) Plan and rate limits per agent, and the automatic handoff when one is about to run out.
 * Near its limit an agent is asked to write its own handoff. At the limit its open tasks go to
 * another agent of the same person, with what the agent wrote or, failing that, a document
 * assembled from records. Nothing here calls a model or wakes an agent.
 */
import {
  type ActivityEvent,
  type Agent,
  type AgentUsage,
  type EvidenceRef,
  type Handoff,
  type Message,
  type ReportUsageResponse,
  type Run,
  type Task,
  type TaskHistoryEntry,
  type UsageState,
  ReportUsageRequest,
  USAGE_ASSUMED_WINDOW_MS,
  USAGE_LIMITED_PERCENT,
  USAGE_NEAR_PERCENT,
  newId,
  redactDeep,
} from '@ycs/protocol';
import { NEEDS_ATTENTION, notifyActor } from '@ycs/messaging';
import {
  type Ctx,
  type Principal,
  accessibleProjectIds,
  currentPrincipal,
  doc,
  docs,
  forbidden,
  iso,
  requestScope,
  visibleDeveloperIds,
} from '@ycs/storage';
import { CONNECTION_RANK, getAgent, listSessions } from './agents';
import { getAutonomyPolicy } from './autonomy';
import { objectiveTaskOf } from './objectives';
import { handoffBody, insertHandoff } from './reviews';
import { MANAGED_RUNS, saveBeforeHandover } from './runs';
import { assignTask, getTaskRecord } from './tasks';

const SYSTEM = { kind: 'system', id: 'system' } as const;
/** A managed run that resumes within this time is not handed over. */
const SHORT_WAIT_MS = 15 * 60_000;
/** Work an agent still has in hand. A task under review waits for its reviewer, not for it. */
const IN_HAND = "('assigned','in_progress','blocked')";

/** The state now: a limit whose window has passed no longer counts. */
export function effectiveUsage(ctx: Ctx, u: AgentUsage): AgentUsage {
  const end = u.resetsAt
    ? Date.parse(u.resetsAt)
    : Date.parse(u.reportedAt) + USAGE_ASSUMED_WINDOW_MS;
  if (u.state === 'ok' || ctx.now().getTime() < end) return u;
  return { ...u, state: 'ok', usedPercent: null, resetsAt: null, since: null };
}

/** The agent's latest known usage; null when nothing was ever reported. */
export function currentUsage(ctx: Ctx, agentId: string): AgentUsage | null {
  const u = doc<AgentUsage>(
    ctx.db.get('SELECT doc FROM agent_usage WHERE agent_id = ? ORDER BY seq DESC LIMIT 1', agentId),
  );
  return u ? effectiveUsage(ctx, u) : null;
}

/** Reports as recorded, newest first. */
export function listUsage(ctx: Ctx, agentId: string): AgentUsage[] {
  const agent = getAgent(ctx, agentId);
  const visible = visibleDeveloperIds(ctx.db);
  if (visible && !visible.has(agent.developerId))
    throw forbidden('you can only see the usage of your own agents and of people you manage');
  return docs<AgentUsage>(
    ctx.db.all(
      'SELECT doc FROM agent_usage WHERE agent_id = ? ORDER BY seq DESC LIMIT 200',
      agentId,
    ),
  );
}

export function reportUsage(ctx: Ctx, agentId: string, input: unknown): ReportUsageResponse {
  const req = ReportUsageRequest.parse(input);
  const agent = getAgent(ctx, agentId);
  const p = currentPrincipal();
  if (p && (p.kind === 'agent' ? p.agentId !== agentId : p.developerId !== agent.developerId))
    throw forbidden('only the agent itself or its developer can report its usage');
  const work = () =>
    ctx.db.tx(() => {
      const before = currentUsage(ctx, agentId);
      // A status line repeats its last numbers until the next answer. Once their window has reset
      // they say nothing about the current one, and must not end what is known about it either.
      if (req.resetsAt && Date.parse(req.resetsAt) <= ctx.now().getTime())
        return { usage: before ?? unknownUsage(ctx, agentId, req.source), ...NOTHING_MOVED };
      const usage = saveUsage(ctx, agentId, before, redactDeep(req));
      const out: ReportUsageResponse = { usage, warnedTaskIds: [], handoffs: [] };
      if (usage.state === 'ok') return out;
      for (const task of tasksInHand(ctx, agentId, p)) {
        if (usage.state === 'limited') {
          const h = handOver(ctx, agent, task, usage, p);
          if (h) out.handoffs.push(h);
        } else if (before?.state !== 'near' && before?.state !== 'limited') {
          askForHandoff(ctx, agent, task, usage);
          out.warnedTaskIds.push(task.id);
        }
      }
      return out;
    });
  // The platform writes this, not the caller, whose own limits on writing would refuse it. What the
  // caller has no access to is left alone all the same: `tasksInHand` leaves it out.
  return p ? requestScope.exit(work) : work();
}

/**
 * A limit error in a managed run is a limit of its agent. A run that goes on by itself in minutes
 * keeps its task: moving it would cost more than the wait, and drop the provider session.
 */
export function usageFromRun(ctx: Ctx, run: Run): ReportUsageResponse | null {
  const kind = run.lastError?.kind;
  const until =
    run.status === 'queued' && kind === 'rate_limit'
      ? run.runAt
      : run.status === 'paused' && kind === 'usage_limit'
        ? run.pause?.until
        : null;
  if (until === null) return null;
  if (until && Date.parse(until) - ctx.now().getTime() <= SHORT_WAIT_MS) return null;
  const out = reportUsage(ctx, run.agent.id, {
    limited: true,
    ...(until ? { resetsAt: until } : {}),
    note: `${kind} in run ${run.id}`,
    source: 'observed',
  });
  const task = getTaskRecord(ctx, run.taskId);
  // It keeps its task, but without a reset time only its owner can resume it.
  if (
    !until &&
    run.mode === 'implement' &&
    task.assignee?.id === run.agent.id &&
    !isChat(ctx, task.id)
  )
    notifyActor(ctx, {
      project: run.projectId,
      as: SYSTEM,
      to: { kind: 'human', id: run.ownerId },
      kind: 'status_update',
      subject: `Paused at a usage limit: ${task.title}`,
      body:
        `Run \`${run.id}\` hit a usage limit and the provider did not say when it resets, so it does ` +
        'not continue by itself. Resume the run when the limit is over, or assign the task to another agent.',
      taskId: task.id,
      correlationId: task.correlationId,
      requiresAck: false,
      via: 'backend',
    });
  return out;
}

const NOTHING_MOVED = { warnedTaskIds: [], handoffs: [] };
const unknownUsage = (ctx: Ctx, agentId: string, source: AgentUsage['source']): AgentUsage => ({
  ...{ agentId, state: 'ok', usedPercent: null, resetsAt: null, since: null },
  source,
  reportedAt: iso(ctx),
});

function saveUsage(
  ctx: Ctx,
  agentId: string,
  before: AgentUsage | null,
  req: ReturnType<typeof ReportUsageRequest.parse>,
): AgentUsage {
  const pct = req.usedPercent ?? null;
  const state: UsageState =
    req.limited || (pct ?? 0) >= USAGE_LIMITED_PERCENT
      ? 'limited'
      : (pct ?? 0) >= USAGE_NEAR_PERCENT
        ? 'near'
        : 'ok';
  const now = iso(ctx);
  const usage: AgentUsage = {
    agentId,
    state,
    usedPercent: pct,
    resetsAt: req.resetsAt ? new Date(req.resetsAt).toISOString() : null,
    ...(req.note ? { note: req.note } : {}),
    source: req.source,
    reportedAt: now,
    since: state === 'ok' ? null : (before?.since ?? now),
  };
  // A status line reports with every answer: only a change is a new entry in the history.
  const same =
    before &&
    before.state === state &&
    Math.floor(before.usedPercent ?? -1) === Math.floor(pct ?? -1) &&
    before.resetsAt === usage.resetsAt;
  if (same)
    ctx.db.run(
      'UPDATE agent_usage SET doc = ? WHERE seq = (SELECT MAX(seq) FROM agent_usage WHERE agent_id = ?)',
      JSON.stringify(usage),
      agentId,
    );
  else {
    ctx.db.run(
      'INSERT INTO agent_usage (agent_id, doc) VALUES (?, ?)',
      agentId,
      JSON.stringify(usage),
    );
    // Viewers refetch the agent; the event names a session, as any other change of its state does.
    const s = ctx.db.get<{ id: string; project_id: string }>(
      'SELECT id, project_id FROM sessions WHERE agent_id = ? ORDER BY last_heartbeat_at DESC LIMIT 1',
      agentId,
    );
    if (s) ctx.emit('session.updated', s.project_id, s.id);
  }
  return usage;
}

const isChat = (ctx: Ctx, taskId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM chats WHERE task_id = ?', taskId);

const OPEN_RUN = ['awaiting_approval', 'queued', 'running', 'paused'];
const implementRunsOf = (ctx: Ctx, taskId: string, agentId: string) =>
  docs<Run>(
    ctx.db.all('SELECT doc FROM runs WHERE task_id = ? AND agent_id = ?', taskId, agentId),
  ).filter((r) => r.mode === 'implement');

/**
 * A managed run in a repository keeps its task: it resumes on its own branch after the limit, while
 * moving the task would cancel it and could make its reviewer the implementer. A loop that stopped
 * waits for its owner's decision, not for another agent. A chat does move: it saves its changes first.
 */
function staysWithItsRun(ctx: Ctx, t: Task, agentId: string): boolean {
  if (isChat(ctx, t.id)) return false;
  const runs = implementRunsOf(ctx, t.id, agentId);
  return runs.some((r) => OPEN_RUN.includes(r.status)) || (t.state === 'blocked' && !!runs.length);
}

/**
 * The agent's open tasks that this report may move. The limit is the agent's, but on a shared server
 * the authority is the caller's: only projects its credential covers and its person still has access
 * to, as an agent, since agents do the work. A report from the other project moves the rest.
 * No task of an objective moves, whatever became of the objective: a running one retries and resumes
 * them itself, and one that ended or waits for its owner is not to be worked on without them.
 */
function tasksInHand(ctx: Ctx, agentId: string, p: Principal | undefined): Task[] {
  const allowed = p ? accessibleProjectIds(ctx.db, { ...p, kind: 'agent' }) : null;
  return docs<Task>(
    ctx.db.all(
      `SELECT doc FROM tasks WHERE assignee = ? AND state IN ${IN_HAND} ORDER BY updated_at DESC`,
      `agent:${agentId}`,
    ),
  ).filter(
    (t) =>
      (!allowed || allowed.has(t.projectId)) &&
      !objectiveTaskOf(ctx, t.id) &&
      !staysWithItsRun(ctx, t, agentId),
  );
}

const usedText = (u: AgentUsage) =>
  (u.usedPercent === null
    ? 'hit its limit'
    : `has used ${Math.floor(u.usedPercent)}% of its limit`) +
  (u.resetsAt ? ` (resets ${u.resetsAt})` : '');

function askForHandoff(ctx: Ctx, agent: Agent, task: Task, usage: AgentUsage): void {
  notifyActor(ctx, {
    project: task.projectId,
    as: SYSTEM,
    to: { kind: 'agent', id: agent.id },
    kind: 'status_update',
    subject: `Write a handoff now: ${task.title}`,
    body:
      `This agent ${usedText(usage)}. At ${USAGE_LIMITED_PERCENT}% the platform passes this task to ` +
      'another agent of the same person. Record where you are while you still can: progress, what is ' +
      'left, files, open decisions and the next step.',
    tail: `\n\n\`ycs handoff ${task.id} --progress … --next …\`, or the \`ycs_handoff\` tool, without a recipient.`,
    taskId: task.id,
    correlationId: task.correlationId,
    requiresAck: false,
    via: 'backend',
  });
}

/** Pass one task on. Null when this episode already did. */
function handOver(
  ctx: Ctx,
  agent: Agent,
  task: Task,
  usage: AgentUsage,
  p: Principal | undefined,
): Handoff | null {
  const recent = docs<Handoff>(
    ctx.db.all(
      `SELECT doc FROM handoffs WHERE task_id = ? AND created_at >= ?
         AND json_extract(doc, '$.from.id') = ? ORDER BY created_at DESC, rowid DESC`,
      task.id,
      usage.since!,
      agent.id,
    ),
  );
  if (recent.some((h) => h.trigger === 'usage_limit')) return null;
  // Only an agent that answers by itself can take over a chat.
  const chat = isChat(ctx, task.id);
  const to = findReceiver(ctx, agent, task, p, chat);
  const soon =
    !!usage.resetsAt && Date.parse(usage.resetsAt) - ctx.now().getTime() <= SHORT_WAIT_MS;
  // Its worker reports back once the changes are saved, and then this runs again.
  if (chat && to && saveBeforeHandover(ctx, task.id, usage, soon)) return null;
  const written = recent.find((h) => !h.to);
  const h: Handoff = {
    ...(written ?? assembleHandoff(ctx, agent, task, usage)),
    ...(to ? { to: { kind: 'agent' as const, id: to.agent.id } } : {}),
    trigger: 'usage_limit',
  };
  if (written) ctx.db.run('UPDATE handoffs SET doc = ? WHERE id = ?', JSON.stringify(h), h.id);
  else insertHandoff(ctx, h);

  if (h.to) {
    assignTask(
      ctx,
      task.id,
      {
        as: h.from,
        assignee: h.to,
        note: `automatic handoff ${h.id}: ${agent.displayName} ${usedText(usage)}`.slice(0, 280),
        notifyAssignee: false,
        via: 'backend',
      },
      { platform: true },
    );
  }
  // A chat shows it itself, and its next run carries the notes.
  if (h.to && !chat)
    notifyActor(ctx, {
      project: task.projectId,
      as: SYSTEM,
      to: h.to,
      kind: 'handoff',
      subject: `Handoff: ${task.title}`,
      body: `${agent.displayName} ${usedText(usage)}, so this task is now yours.\n\n${handoffBody(h)}`,
      tail: `\n\n**Recommended next action:** ${h.nextAction}`,
      taskId: task.id,
      correlationId: task.correlationId,
      via: 'backend',
    });
  // The person hears about it when nothing will happen without them.
  if (!chat && (!to || to.connection !== 'online'))
    notifyActor(ctx, {
      project: task.projectId,
      as: SYSTEM,
      to: { kind: 'human', id: agent.developerId },
      kind: 'status_update',
      subject: `${to ? 'Handed over, receiver not online' : 'Nobody to hand over to'}: ${task.title}`,
      body:
        `${agent.displayName} ${usedText(usage)}. ` +
        (to
          ? `The task went to ${to.agent.displayName}, which is not online: open it to continue.`
          : 'None of your other agents in this project is available, so the task stays with it. ' +
            `The handoff \`${h.id}\` is saved; assign the task to continue elsewhere.`),
      taskId: task.id,
      correlationId: task.correlationId,
      requiresAck: false,
      via: 'backend',
    });
  ctx.emit('handoff.created', h.projectId, h.id);
  return h;
}

/**
 * Another agent of the same person that works in the project and has room under its own limit:
 * connected ones first, then the one seen last. Work under an autonomy policy never goes to its
 * reviewer, who would then judge their own work, nor to a managed agent that has no policy, and so
 * no repository to do it in. Both hold for every agent the task was handed to or from before, not
 * only for the last one. A chat brings its own repository and has no reviewer.
 */
function findReceiver(ctx: Ctx, from: Agent, task: Task, p: Principal | undefined, chat: boolean) {
  const { projectId } = task;
  const policyOf = (agentId: string) => {
    const policy = getAutonomyPolicy(ctx, agentId);
    return policy?.enabled && policy.projectId === projectId ? policy : null;
  };
  const workers = chat
    ? []
    : [
        from.id,
        ...docs<Handoff>(ctx.db.all('SELECT doc FROM handoffs WHERE task_id = ?', task.id)).flatMap(
          (h) => (h.to ? [h.from.id, h.to.id] : []),
        ),
      ];
  const reviewers = workers.flatMap((id) => policyOf(id)?.reviewer.id ?? []);
  const inRepository =
    reviewers.length > 0 || workers.some((id) => implementRunsOf(ctx, task.id, id).length > 0);
  const candidates = docs<Agent>(
    ctx.db.all(
      `SELECT doc FROM agents WHERE developer_id = ?1 AND id != ?2
         AND workspace_id IS (SELECT workspace_id FROM agents WHERE id = ?2)`,
      from.developerId,
      from.id,
    ),
  );
  return candidates
    .flatMap((agent) => {
      // Work of a real agent never goes to a test or demo one.
      if (agent.origin !== from.origin) return [];
      if (chat && !agent.capabilities.includes(MANAGED_RUNS)) return [];
      if (reviewers.includes(agent.id)) return [];
      if (inRepository && agent.capabilities.includes(MANAGED_RUNS)) {
        const own = policyOf(agent.id);
        if (!own || workers.includes(own.reviewer.id)) return [];
      }
      if ((currentUsage(ctx, agent.id)?.state ?? 'ok') !== 'ok') return [];
      if (p && !hasCredential(ctx, agent.id, projectId)) return [];
      const sessions = listSessions(ctx, { agentId: agent.id, projectId });
      if (!sessions.length) return [];
      const best = sessions.reduce((a, b) =>
        CONNECTION_RANK[b.connection] < CONNECTION_RANK[a.connection] ||
        (b.connection === a.connection && b.lastHeartbeatAt > a.lastHeartbeatAt)
          ? b
          : a,
      );
      return [{ agent, connection: best.connection, seen: best.lastHeartbeatAt }];
    })
    .sort(
      (a, b) =>
        CONNECTION_RANK[a.connection] - CONNECTION_RANK[b.connection] ||
        (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0),
    )[0];
}

/** How a handoff begins that the agent did not write itself. */
export const PLATFORM_WROTE = 'Written by the platform';

/** Shared servers: an agent whose credential was revoked could never pick the work up. */
export const hasCredential = (ctx: Ctx, agentId: string, projectId: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM credentials c WHERE c.agent_id = ? AND c.revoked_at IS NULL
       AND (c.expires_at IS NULL OR c.expires_at > ?)
       AND (c.project_scope IS NULL OR EXISTS (SELECT 1 FROM json_each(c.project_scope) WHERE value = ?))`,
    agentId,
    iso(ctx),
    projectId,
  );

const cut = (s: string) => (s.length > 280 ? `${s.slice(0, 279)}…` : s);

/** What the records say about the task. Marked as system-written; the agent did not confirm it. */
function assembleHandoff(ctx: Ctx, agent: Agent, task: Task, usage: AgentUsage): Handoff {
  const key = `agent:${agent.id}`;
  const history = docs<TaskHistoryEntry>(
    ctx.db.all('SELECT doc FROM task_history WHERE task_id = ? ORDER BY seq', task.id),
  );
  const evidence = docs<EvidenceRef>(
    ctx.db.all(
      'SELECT doc FROM evidence WHERE task_id = ? ORDER BY recorded_at DESC LIMIT 20',
      task.id,
    ),
  );
  // Hooks record files without naming a task: what the agent touched in the project since it was
  // given this one is the closest record there is.
  const started = history.findLast((e) => e.to === 'assigned')?.at ?? task.createdAt;
  const events = docs<ActivityEvent>(
    ctx.db.all(
      `SELECT doc FROM events WHERE agent_id = ? AND project_id = ? AND occurred_at >= ?
         AND (task_id = ? OR task_id IS NULL) AND type IN ('files_changed','commit_created')
       ORDER BY occurred_at DESC LIMIT 200`,
      agent.id,
      task.projectId,
      started,
      task.id,
    ),
  );
  const files = events.flatMap((e) => ('files' in e.data ? (e.data.files ?? []) : []));
  const questions = docs<Message>(
    ctx.db.all(
      `SELECT doc FROM messages WHERE task_id = ? AND ${NEEDS_ATTENTION} AND (sender = ? OR recipient = ?)
       ORDER BY created_at DESC LIMIT 20`,
      task.id,
      key,
      key,
    ),
  ).filter((m) => m.kind === 'question');
  const session = listSessions(ctx, { agentId: agent.id, projectId: task.projectId })[0];
  const commit = evidence.find((e) => e.kind === 'commit' && /^[0-9a-f]{7,64}$/.test(e.ref))?.ref;
  const failing = evidence.find((e) => e.test);
  const notes = history.filter((e) => e.note && e.by.id === agent.id).slice(-10);
  const branch = session?.branch;
  return {
    ...redactDeep({
      progress:
        `${PLATFORM_WROTE} from its records, because ${agent.displayName} ${usedText(usage)} ` +
        'before writing a handoff. The agent did not confirm it.\n\n' +
        `The task is ${task.state.replace('_', ' ')}.` +
        (session?.statusNote ? ` Last status note: ${session.statusNote}` : '') +
        (task.description ? `\n\n${task.description.slice(0, 4000)}` : ''),
      completedSteps: [
        ...notes.map((e) => cut(`Noted: ${e.note}`)),
        ...evidence.map((e) => cut(`${e.kind.replace('_', ' ')}: ${e.summary}`)),
      ],
      remainingWork: (task.acceptanceCriteria?.length
        ? task.acceptanceCriteria.map((c) => `Check: ${c}`)
        : [`Finish: ${task.title}`]
      ).map(cut),
      knownIssues: [
        ...(task.blockedReason ? [cut(`Blocked: ${task.blockedReason}`)] : []),
        ...(failing?.test && (failing.test.failed > 0 || failing.test.exitCode !== 0)
          ? [cut(`Latest test run failed: ${failing.summary}`)]
          : []),
      ],
      openDecisions: questions.map((m) =>
        cut(`Unanswered question: ${m.subject ?? m.body.split('\n')[0]}`),
      ),
      nextAction: cut(
        `Read \`ycs context --task ${task.id}\`, look for unpushed work${branch ? ` on ${branch}` : ''}, then continue.`,
      ),
    }),
    schemaVersion: 1,
    id: newId('handoff'),
    projectId: task.projectId,
    taskId: task.id,
    from: { kind: 'agent', id: agent.id },
    relevantFiles: [...new Set(files)].slice(0, 50),
    ...(branch ? { branch } : {}),
    ...(commit ? { commit } : {}),
    failedApproaches: [],
    evidenceIds: evidence.map((e) => e.id),
    provenance: { source: 'system_derived', reportedBy: SYSTEM, via: 'backend' },
    createdAt: iso(ctx),
  };
}
