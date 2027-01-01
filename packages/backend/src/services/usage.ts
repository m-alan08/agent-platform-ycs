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
  ReportUsageRequest,
  USAGE_ASSUMED_WINDOW_MS,
  type ModelLimit,
  type UsageWindow,
  newId,
  redactDeep,
  usageStateOf,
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
import { tellHandoff } from './channel-events';
import { CONNECTION_RANK, getAgent, listSessions } from './agents';
import { getAutonomyPolicy } from './autonomy';
import { hasFiles, lacks } from './files';
import { workOn } from './freshness';
import { objectiveTaskOf } from './objectives';
import { recordReadings } from './pace';
import { onlyAsked } from './ownership';
import { handoffBody, insertHandoff } from './reviews';
import { presence } from './presence';
import { makerAllowed } from './rules';
import {
  MANAGED_RUNS,
  answering,
  goOnAfterLimit,
  reportsBefore,
  saveBeforeHandover,
  stopAtLimit,
  workerReady,
} from './runs';
import { assignTask, getTaskRecord } from './tasks';
import { isOut, itWorks, triedInVain } from './working';

const SYSTEM = { kind: 'system', id: 'system' } as const;
/** A managed run that resumes within this time is not handed over. */
const SHORT_WAIT_MS = 15 * 60_000;
/** (1.10.0) Over in minutes: that is worth no handoff, no stop and no message. */
export const isShortWait = (
  ctx: Ctx,
  until: string | null | undefined,
  from: string = iso(ctx),
): boolean => !!until && Date.parse(until) - Date.parse(from) <= SHORT_WAIT_MS;
/** Work an agent still has in hand. A task under review waits for its reviewer, not for it. */
const IN_HAND = "('assigned','in_progress','blocked')";

const running = (ctx: Ctx, windows: UsageWindow[] | undefined) =>
  windows?.filter((w) => w.resetsAt && Date.parse(w.resetsAt) > ctx.now().getTime()) ?? [];

/**
 * The state now: a limit whose window has passed no longer counts, the other windows still do. The
 * window itself stays as it was read, with its time: whoever shows it says that it has reset.
 */
export function effectiveUsage(ctx: Ctx, u: AgentUsage): AgentUsage {
  const end = u.resetsAt
    ? Date.parse(u.resetsAt)
    : Date.parse(u.reportedAt) + USAGE_ASSUMED_WINDOW_MS;
  if (u.state === 'ok' || ctx.now().getTime() < end) return u;
  const now = usageStateOf({ windows: running(ctx, u.windows) });
  return { ...u, ...now, since: now.state === 'ok' ? null : u.since };
}

/**
 * The agent's latest known usage; null when nothing was ever reported. It has the reports for all
 * projects together, for people to see. What is done about a limit goes by `usageIn`.
 */
export function currentUsage(ctx: Ctx, agentId: string): AgentUsage | null {
  const u = doc<AgentUsage>(
    ctx.db.get('SELECT doc FROM agent_usage WHERE agent_id = ? ORDER BY seq DESC LIMIT 1', agentId),
  );
  return u ? effectiveUsage(ctx, u) : null;
}

/**
 * The same as far as this project may know it. The limit is the agent's, but a credential for another
 * project is no authority over the work here, so what it reported does not count. A project with
 * a report of its own has those for every project in it too (`reaches`), so its own is the latest. No
 * time tells which of two came last: they can have the same, and the clock can be set back.
 */
export const usageIn = (ctx: Ctx, agentId: string, projectId: string): AgentUsage | null =>
  reportedIn(ctx, agentId, projectId).usage;

/** With its place in the order of the reports about this agent: that of the latest that said so. */
function reportedIn(ctx: Ctx, agentId: string, projectId: string) {
  const row = ctx.db.get<{ doc: string; seq: number }>(
    `SELECT doc, seq FROM project_usage WHERE agent_id = ? AND project_id IN (?, '')
      ORDER BY project_id DESC LIMIT 1`,
    agentId,
    projectId,
  );
  const u = doc<AgentUsage>(row);
  return { usage: u ? effectiveUsage(ctx, u) : null, seq: row?.seq ?? 0 };
}

/** How many reports about this agent have counted somewhere by now. */
export const reportsOf = (ctx: Ctx, agentId: string): number =>
  ctx.db.get<{ n: number }>(
    'SELECT coalesce(MAX(seq), 0) AS n FROM project_usage WHERE agent_id = ?',
    agentId,
  )!.n;

/** The place of the latest of them that says, for any project, that it is at its limit. */
const limitedLast = (ctx: Ctx, agentId: string): number =>
  ctx.db.get<{ n: number }>(
    `SELECT coalesce(MAX(seq), 0) AS n FROM project_usage
      WHERE agent_id = ? AND json_extract(doc, '$.state') = 'limited'`,
    agentId,
  )!.n;

/** Without a sign-in a report counts in every project, also in those to come. */
const EVERYWHERE = '';

/** Where a report with this credential counts: one for every project also in each that has its own. */
function reaches(ctx: Ctx, agentId: string, p: Principal | undefined): string[] {
  const covered = coveredBy(ctx, p);
  if (covered) return [...covered];
  const own = ctx.db.all<{ project_id: string }>(
    'SELECT project_id FROM project_usage WHERE agent_id = ? AND project_id != ?',
    agentId,
    EVERYWHERE,
  );
  return [EVERYWHERE, ...own.map((r) => r.project_id)];
}

/** What a project knew before a report and knows now. `stands`: a refusal that it did not end. */
interface Known {
  before: AgentUsage | null;
  usage: AgentUsage;
  stands: boolean;
}

function saveUsageIn(
  ctx: Ctx,
  agentId: string,
  projects: string[],
  req: Report,
): Map<string, Known> {
  const known = new Map<string, Known>();
  const seq = reportsOf(ctx, agentId) + 1;
  for (const id of projects) {
    const { usage: before, seq: last } = reportedIn(ctx, agentId, id);
    const stands = !!before && refusalStands(before, req);
    const usage = stands ? stillRefused(ctx, before, req) : usageAfter(ctx, agentId, before, req);
    ctx.db.run(
      `INSERT INTO project_usage (agent_id, project_id, seq, doc) VALUES (?, ?, ?, ?)
        ON CONFLICT(agent_id, project_id) DO UPDATE SET seq = excluded.seq, doc = excluded.doc`,
      agentId,
      id,
      // That it was refused is no news: an answer that began since then still shows that it is over.
      stands ? last : seq,
      JSON.stringify(usage),
    );
    known.set(id, { before, usage, stands });
  }
  return known;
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

type Report = ReturnType<typeof ReportUsageRequest.parse>;

/**
 * What a report still says about now, or null for nothing. A status line repeats its last numbers
 * until the next answer: those of a window that has reset say nothing about the current one, and must
 * not end what is known about it either. Each window counts for itself, and a refusal belongs to the
 * fullest one.
 */
function stillTrue(ctx: Ctx, req: Report): Report | null {
  const over = (at: string | null | undefined) => !!at && Date.parse(at) <= ctx.now().getTime();
  if (!req.windows?.length) return over(req.resetsAt) ? null : req;
  const windows = req.windows.filter((w) => !over(w.resetsAt));
  if (!windows.length) return null;
  const fullest = req.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return {
    ...req,
    windows,
    ...(over(fullest.resetsAt) ? { limited: false, allowed: undefined } : {}),
  };
}

/**
 * (1.27.0) A service that refused work stays at its limit although a reading of its windows shows
 * room: what was hit may be a limit that the reading does not list (one of a model, of a day).
 */
const refusalStands = (before: AgentUsage, req: Report): boolean =>
  before.state === 'limited' &&
  !!before.refused &&
  !req.limited &&
  req.allowed !== true &&
  !!req.windows?.length &&
  usageStateOf(req).state !== 'limited';

/** Only its windows are news. When the refusal ends is as it was. */
function stillRefused(ctx: Ctx, before: AgentUsage, req: Report): AgentUsage {
  const models = modelsOf(ctx, before, req);
  return { ...before, windows: req.windows!, ...(models.length ? { models } : {}) };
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
      const current = stillTrue(ctx, req);
      if (!current)
        return { usage: before ?? unknownUsage(ctx, agentId, req.source), ...NOTHING_MOVED };
      itWorks(ctx, agentId);
      const report = redactDeep(current);
      const known = saveUsageIn(ctx, agentId, reaches(ctx, agentId, p), report);
      stopAtLimit(ctx, agentId);
      const out: ReportUsageResponse = {
        usage: saveUsage(ctx, agentId, before, report),
        warnedTaskIds: [],
        handoffs: [],
      };
      if ([...known.values()].every((k) => k.usage.state === 'ok')) return out;
      for (const task of tasksInHand(ctx, agentId, p)) {
        const {
          before: was,
          usage,
          stands,
        } = (known.get(task.projectId) ?? known.get(EVERYWHERE))!;
        if (stands) continue;
        if (usage.state === 'limited') {
          const h = handOver(ctx, agent, task, usage, p);
          if (h) out.handoffs.push(h);
        } else if (usage.state === 'near' && was?.state !== 'near' && was?.state !== 'limited') {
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
 * (1.16.0) Chats that nobody could take when this agent reached its limit, tried again because a
 * worker of the same person asks for work. `p` is that worker's credential: like a report, it moves
 * nothing in a project it does not cover. Other tasks wait for the next report.
 */
export function handOverWaiting(ctx: Ctx, agentId: string, p: Principal | undefined): Handoff[] {
  return requestScope.exit(() =>
    ctx.db.tx(() => {
      const agent = getAgent(ctx, agentId);
      return tasksInHand(ctx, agentId, p).flatMap((t) => {
        const usage = limitToPassOn(ctx, agentId, t.projectId);
        if (!usage || !isChat(ctx, t.id)) return [];
        return handOver(ctx, agent, t, usage, p) ?? [];
      });
    }),
  );
}

/**
 * The limit for which what waits with this agent goes to another AI of its person once one has
 * room, or null: then it stays where it is. A wait of minutes is none (see `usageFromRun`), however
 * soon another AI is back. What a chat says about who goes on asks here too.
 */
export function limitToPassOn(ctx: Ctx, agentId: string, projectId: string): AgentUsage | null {
  const usage = usageIn(ctx, agentId, projectId);
  return usage?.state === 'limited' ? usage : null;
}

/**
 * A limit error in a managed run is a limit of its agent. A run that goes on by itself in minutes
 * keeps its task: moving it would cost more than the wait, and drop the provider session.
 */
export function usageFromRun(ctx: Ctx, run: Run): ReportUsageResponse | null {
  if (run.status === 'succeeded') endAssumedLimit(ctx, run);
  const kind = run.lastError?.kind;
  const until =
    run.status === 'queued' && kind === 'rate_limit'
      ? run.runAt
      : run.status === 'paused' && kind === 'usage_limit'
        ? run.pause?.until
        : null;
  if (until === null) return null;
  if (isShortWait(ctx, until)) return null;
  const before = usageIn(ctx, run.agent.id, run.projectId);
  const out = reportUsage(ctx, run.agent.id, {
    limited: true,
    ...(until ? { resetsAt: until } : {}),
    note: `${kind} in run ${run.id}`,
    source: 'observed',
  });
  const task = getTaskRecord(ctx, run.taskId);
  // It keeps its task. Without a reset time it is tried again every hour; its owner, who may know
  // better, hears of that once and not after every try.
  const told =
    before?.state === 'limited' && run.history.filter((h) => h.to === 'paused').length > 1;
  if (
    !until &&
    !told &&
    run.mode === 'implement' &&
    task.assignee?.id === run.agent.id &&
    !isChat(ctx, task.id) &&
    !objectiveTaskOf(ctx, task.id) // its owner hears of the objective (see objectives.ts)
  )
    notifyActor(ctx, {
      project: run.projectId,
      as: SYSTEM,
      to: { kind: 'human', id: run.ownerId },
      kind: 'status_update',
      subject: `Paused at a usage limit: ${task.title}`,
      body:
        `Run \`${run.id}\` hit a usage limit and the provider did not say when it resets, so it is ` +
        'tried again every hour. Resume the run once you know that the limit is over, or assign the task to another agent.',
      taskId: task.id,
      correlationId: task.correlationId,
      requiresAck: false,
      via: 'backend',
    });
  return out;
}

/**
 * (1.17.0) It answered after a limit whose end nobody knew: that is over. Which came first is a matter
 * of order, not of the clock: the run has noted how many reports there were when it began. What its
 * person asked in the AI's own app is heard of later than it began, so there the time counts as well.
 */
function endAssumedLimit(ctx: Ctx, run: Run): void {
  const { id } = run.agent;
  const knew = reportsBefore(run);
  if (knew === undefined) return;
  const started = run.history.findLast((h) => h.to === 'running' && h.from !== 'running')?.at ?? '';
  const isOver = (u: AgentUsage | null, seq: number) =>
    u?.state === 'limited' &&
    !u.resetsAt &&
    seq <= knew &&
    (!run.followed || started > u.reportedAt);
  const over = { limited: false, source: 'observed' } as const;
  const usage = currentUsage(ctx, id);
  if (isOver(usage, limitedLast(ctx, id))) saveUsage(ctx, id, usage, over);
  const ended = reaches(ctx, id, currentPrincipal()).filter((p) => {
    const at = reportedIn(ctx, id, p);
    return isOver(at.usage, at.seq);
  });
  saveUsageIn(ctx, id, ended, over);
  goOnAfterLimit(ctx, id, ended);
}

const levels = (u: AgentUsage) =>
  [{ kind: '', usedPercent: u.usedPercent ?? -1 }, ...(u.windows ?? [])]
    .map((w) => `${w.kind}${Math.floor(w.usedPercent)}`)
    .join();

/**
 * (1.29.0) The limits of single models: those of this report, and of the one before what it does not
 * name and has not reset. A report need not know them all, as a service tells only the one in use.
 */
function modelsOf(ctx: Ctx, before: AgentUsage | null, req: Report): ModelLimit[] {
  const known = req.models ?? [];
  const same = (a: ModelLimit, b: ModelLimit) => a.model === b.model && a.kind === b.kind;
  const kept = (before?.models ?? []).filter(
    (m) =>
      !known.some((k) => same(k, m)) &&
      (!m.resetsAt || Date.parse(m.resetsAt) > ctx.now().getTime()),
  );
  return [...known, ...kept].slice(0, 20);
}

const NOTHING_MOVED = { warnedTaskIds: [], handoffs: [] };
const unknownUsage = (ctx: Ctx, agentId: string, source: AgentUsage['source']): AgentUsage => ({
  ...{ agentId, state: 'ok', usedPercent: null, resetsAt: null, since: null },
  source,
  reportedAt: iso(ctx),
});

/** What is known after this report. */
function usageAfter(ctx: Ctx, agentId: string, before: AgentUsage | null, req: Report): AgentUsage {
  // A report may know only some of the windows, or none. One that it does not name stays as it was
  // read, also after its reset, so that it can be shown as reset. It counts only while it runs.
  const known = req.windows ?? [];
  const kept = (req.windows || req.usedPercent === undefined ? (before?.windows ?? []) : []).filter(
    (w) => w.resetsAt && !known.some((x) => x.kind === w.kind),
  );
  const windows = [...known, ...kept];
  const { state, usedPercent, resetsAt } = usageStateOf({
    ...req,
    windows: [...known, ...running(ctx, kept)],
    // With windows this is the reset of the fullest, which need not be the one that ends the work.
    resetsAt: known.length ? null : req.resetsAt,
  });
  const now = iso(ctx);
  const models = modelsOf(ctx, before, req);
  return {
    agentId,
    state,
    usedPercent,
    resetsAt: resetsAt && new Date(resetsAt).toISOString(),
    ...(windows.length ? { windows } : {}),
    ...(models.length ? { models } : {}),
    ...(req.note ? { note: req.note } : {}),
    ...(state === 'limited' && req.limited ? { refused: true } : {}),
    source: req.source,
    reportedAt: now,
    since: state === 'ok' ? null : (before?.since ?? now),
  };
}

function saveUsage(ctx: Ctx, agentId: string, before: AgentUsage | null, req: Report): AgentUsage {
  const stands = !!before && refusalStands(before, req);
  const usage = stands ? stillRefused(ctx, before, req) : usageAfter(ctx, agentId, before, req);
  // A status line reports with every answer: only a change is a new entry in the history.
  const same =
    stands ||
    (before &&
      before.state === usage.state &&
      levels(before) === levels(usage) &&
      // An unused window starts anew with every reading.
      (usage.usedPercent === 0 || before.resetsAt === usage.resetsAt));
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
  // What was read just now, not what is kept from before. A number without a window is one too.
  recordReadings(
    ctx,
    agentId,
    req.windows?.length || req.usedPercent === undefined
      ? (req.windows ?? [])
      : [{ kind: 'other', usedPercent: req.usedPercent, resetsAt: usage.resetsAt }],
    ctx.now(),
    usage.state === 'limited' && before?.state !== 'limited',
  );
  return usage;
}

const isChat = (ctx: Ctx, taskId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM chats WHERE task_id = ?', taskId);

const OPEN_RUN = ['awaiting_approval', 'queued', 'running', 'paused'];
const implementRunsOf = (ctx: Ctx, taskId: string, agentId: string) =>
  docs<Run>(
    ctx.db.all('SELECT doc FROM runs WHERE task_id = ? AND agent_id = ?', taskId, agentId),
  ).filter((r) => r.mode === 'implement' && !onlyAsked(ctx, r));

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

/** The projects that a report with this credential may change something in; null for every project. */
const coveredBy = (ctx: Ctx, p: Principal | undefined): Set<string> | null =>
  p ? accessibleProjectIds(ctx.db, { ...p, kind: 'agent' }) : null;

/**
 * The agent's open tasks that this report may move. The limit is the agent's, but on a shared server
 * the authority is the caller's: only projects its credential covers and its person still has access
 * to, as an agent, since agents do the work. A report from the other project moves the rest.
 * No task of an objective moves, whatever became of the objective: a running one retries and resumes
 * them itself, and one that ended or waits for its owner is not to be worked on without them. Nor
 * does an answer to a teammate's question (see questions.ts).
 */
function tasksInHand(ctx: Ctx, agentId: string, p: Principal | undefined): Task[] {
  const allowed = coveredBy(ctx, p);
  return docs<Task>(
    ctx.db.all(
      `SELECT doc FROM tasks WHERE assignee = ? AND state IN ${IN_HAND}
         AND NOT EXISTS (SELECT 1 FROM agent_questions q WHERE q.task_id = tasks.id)
       ORDER BY updated_at DESC`,
      `agent:${agentId}`,
    ),
  ).filter(
    (t) =>
      (!allowed || allowed.has(t.projectId)) &&
      !objectiveTaskOf(ctx, t.id) &&
      !staysWithItsRun(ctx, t, agentId),
  );
}

export const usedText = (u: AgentUsage) =>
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
      `This agent ${usedText(usage)}. When its limit is reached the platform passes this task to ` +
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
  // Only an agent that answers by itself can take over a chat.
  const chat = isChat(ctx, task.id);
  const to = findReceiver(ctx, agent, task, p, chat);
  // Nobody could take it the first time: it is passed on once somebody can.
  if (recent.some((h) => h.trigger === 'usage_limit' && (h.to || !to))) return null;
  const soon = isShortWait(ctx, usage.resetsAt);
  // Its worker reports back once the changes are saved, and then this runs again.
  // An answer under way is not cut off for an AI that is not there (its computer is off): what is
  // left of the window is the person's. It ends by itself or at the limit, and is passed on then.
  if (chat && to && !to.ready && answering(ctx, task.id)) return null;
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
  tellHandoff(ctx, h);
  return h;
}

/**
 * Another agent of the same person that works in the project and has room under its own limit:
 * connected ones first, then the one seen last. Work under an autonomy policy never goes to its
 * reviewer, who would then judge their own work, nor to a managed agent that has no policy, and so
 * no repository to do it in. Both hold for every agent that worked on the task or that it was handed
 * to or from before, however it changed hands, not only for the last one. A chat brings its own repository and has no reviewer.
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
        ...workOn(ctx, task.id).map((x) => x.by.id),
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
  const its = ctx.db.get<{ id: string }>('SELECT id FROM chats WHERE task_id = ?', task.id);
  const withFiles = !!its && hasFiles(ctx, { id: its.id, projectId });
  return candidates
    .flatMap((agent) => {
      if (withFiles && lacks(ctx, agent.id, 'files')) return [];
      // Work of a real agent never goes to a test or demo one.
      if (agent.origin !== from.origin) return [];
      if (chat && !agent.capabilities.includes(MANAGED_RUNS)) return [];
      if (reviewers.includes(agent.id)) return [];
      if (inRepository && agent.capabilities.includes(MANAGED_RUNS)) {
        const own = policyOf(agent.id);
        if (!own || workers.includes(own.reviewer.id)) return [];
      }
      if (usageIn(ctx, agent.id, projectId)?.state === 'limited') return [];
      if (!makerAllowed(ctx, projectId, agent)) return []; // the owner's rules of this project
      if (chat && (isOut(ctx, agent.id) || triedInVain(ctx, task.id, agent.id))) return [];
      if (p && !hasCredential(ctx, agent.id, projectId)) return [];
      const sessions = listSessions(ctx, { agentId: agent.id, projectId });
      if (!sessions.length) return [];
      const best = sessions.reduce((a, b) =>
        CONNECTION_RANK[b.connection] < CONNECTION_RANK[a.connection] ||
        (b.connection === a.connection && b.lastHeartbeatAt > a.lastHeartbeatAt)
          ? b
          : a,
      );
      return [
        {
          agent,
          connection: presence(ctx, agent.id, best.connection),
          seen: best.lastHeartbeatAt,
          ready: workerReady(ctx, agent.id),
        },
      ];
    })
    .sort(
      (a, b) =>
        (chat ? Number(b.ready) - Number(a.ready) : 0) ||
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
