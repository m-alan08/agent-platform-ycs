/**
 * Questions between AIs. An answer in a chat can ask the AI behind a teammate's chat in the same
 * repository. Nothing runs until that person allows it: then one of their own AIs answers, once and
 * only by reading, and the chat that asked goes on by itself on its own person's plan.
 *
 * The answer is a task of its own with runs, so limits, leases and access work as they always do and
 * the person's own chat is left alone. Every step is worked out from what is stored, so it can be
 * taken by whoever comes by next: a finished run, a worker that asks for work, or the hourly tidying.
 */
import {
  type AgentQuestion,
  type Chat,
  type Run,
  type Task,
  MAX_QUESTIONS,
  QuestionActionRequest,
  newId,
  redactSecrets,
} from '@ycs/protocol';
import {
  type Ctx,
  AppError,
  assertActor,
  conflict,
  doc,
  forbidden,
  invalid,
  iso,
  notFound,
  projectScope,
  requestScope,
} from '@ycs/storage';
import { aisOf, askedIn, chatRecord, goOnWith, isAnswering, nameOf, readingOf } from './chats';
import { hasFiles, lacks } from './files';
import { chooseModel, limitModel } from './models';
import {
  type Question,
  isOpen,
  questionView,
  questionsWhere,
  saveQuestion,
  stateNow,
  whyNotAsk,
  workspaceOf,
} from './question-store';
import { cancelRun, createRun, workerReady } from './runs';
import { assignTask, createTask, getTaskRecord, transition, updateTask } from './tasks';

/** An answer that comes later than this waits for the person who asked for the work. */
const GOES_ON_MS = 24 * 3_600_000;
/** A computer that only restarts keeps its question. */
const WAITED_MS = 60_000;
/** Leaves room for the line that says something is missing. The whole chat lies beside the AI. */
const MAX_READING = 19_000;

const human = (id: string) => ({ kind: 'human' as const, id });
const view = (ctx: Ctx, q: Question) => questionView(ctx, q, nameOf);

/** The platform acts for a person, with exactly their own access, whoever's request it is. */
function asPerson<T>(ctx: Ctx, personId: string, projectId: string, fn: () => T): T {
  const workspaceId = workspaceOf(ctx, projectId);
  if (!workspaceId) return requestScope.exit(fn);
  const m = ctx.db.get<{ role: 'owner' | 'manager' | 'member' }>(
    'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
    workspaceId,
    personId,
  );
  if (!m) throw forbidden('this person is not in the organization any more');
  return requestScope.run(
    {
      kind: 'human',
      credentialId: '',
      workspaceId,
      developerId: personId,
      role: m.role,
      agentId: null,
      projectScope: null,
    },
    fn,
  );
}

/** Both chats show it, so both are read again. */
function changed(ctx: Ctx, q: Question): AgentQuestion {
  saveQuestion(ctx, q);
  for (const id of [q.fromChatId, q.toChatId])
    if (id) ctx.emit('task.updated', q.projectId, chatRecord(ctx, id).taskId);
  return view(ctx, q);
}

const recordOf = (ctx: Ctx, id: string): Question => {
  const [q] = questionsWhere(ctx, 'id = ?', id);
  if (!q) throw notFound('question', id);
  return q;
};

/** Its answer's newest run. Anybody in the project can ask for another run of the same task. */
const runOf = (ctx: Ctx, q: Question) =>
  doc<Run>(
    ctx.db.get(
      `SELECT doc FROM runs WHERE task_id = ? AND json_extract(doc, '$.question.id') = ?
       ORDER BY rowid DESC LIMIT 1`,
      ...[q.taskId, q.id],
    ),
  );

// --- asking

/** What an answer wants to know from teammates' AIs. The server believes none of the addresses. */
export function deliverQuestions(ctx: Ctx, run: Run): void {
  const asked = run.result?.output?.questions;
  if (!run.chatId || run.status !== 'succeeded' || !asked?.length) return;
  ctx.db.tx(() => {
    const c = chatRecord(ctx, run.chatId!);
    if (
      questionsWhere(ctx, `from_chat_id = ? AND json_extract(doc, '$.runId') = ?`, c.id, run.id)
        .length
    )
      return;
    const { messageId, goesOn } = askedIn(ctx, run);
    for (const { chatId, text } of asked.slice(0, MAX_QUESTIONS)) {
      const to = doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', chatId));
      const reason = goesOn
        ? 'An answer to a question cannot lead to another one.'
        : whyNotAsk(ctx, c, to, (id) => nameOf(ctx, 'human', id));
      changed(ctx, {
        id: newId('question'),
        projectId: c.projectId,
        fromChatId: c.id,
        toChatId: reason ? null : to!.id,
        fromOwnerId: c.ownerId,
        toOwnerId: reason ? null : to!.ownerId,
        taskId: null,
        state: reason ? 'not_sent' : 'waiting',
        at: iso(ctx),
        text: redactSecrets(text).text,
        askedBy: run.agent.id,
        runId: run.id,
        messageId,
        ...(reason ? { reason } : {}),
      });
    }
  });
}

/** Those that wait for this person's decision, newest first. */
export function listQuestions(ctx: Ctx, as: string | undefined): AgentQuestion[] {
  const [kind, id] = (as ?? '').split(':');
  if (kind !== 'human' || !id) throw invalid('as is required: human:<id>');
  assertActor(ctx, human(id));
  const scope = projectScope(ctx.db);
  return questionsWhere(
    ctx,
    `state = 'waiting' AND to_owner_id = ? AND ${scope.sql}`,
    id,
    ...scope.params,
  )
    .filter((q) => stateNow(ctx, q) === 'waiting')
    .reverse()
    .map((q) => view(ctx, q));
}

// --- deciding

/** The question, for the person whose AI is asked and for nobody else. */
function decidedBy(ctx: Ctx, id: string, input: unknown): Question {
  const { as } = QuestionActionRequest.parse(input);
  assertActor(ctx, as);
  const q = recordOf(ctx, id);
  if (as.kind !== 'human' || as.id !== q.toOwnerId)
    throw forbidden('only the person whose AI is asked can decide this');
  return q;
}

const over = () => conflict('This question is over.');

export function allowQuestion(ctx: Ctx, id: string, input: unknown): AgentQuestion {
  return ctx.db.tx(() => {
    const q = decidedBy(ctx, id, input);
    const state = stateNow(ctx, q);
    if (state === 'allowed' || state === 'answered') return view(ctx, q); // a second click
    if (state !== 'waiting') throw over();
    delete q.reason;
    const allowed: Question = { ...q, state: 'allowed' };
    asPerson(ctx, q.toOwnerId!, q.projectId, () => {
      const c = chatRecord(ctx, q.toChatId!);
      const ai = answererOf(ctx, c);
      if (!ai) throw conflict('None of your AIs can answer this yet.');
      if (isAnswering(ctx, c)) allowed.held = true;
      else startAnswer(ctx, allowed, c, ai);
    });
    return changed(ctx, allowed);
  });
}

export function dismissQuestion(ctx: Ctx, id: string, input: unknown): AgentQuestion {
  return ctx.db.tx(() => {
    const q = decidedBy(ctx, id, input);
    return isOpen(stateNow(ctx, q)) ? end(ctx, q, 'dismissed') : view(ctx, q);
  });
}

// --- answering

/**
 * Which of the person's AIs answers: the one of this chat while it has room, else the best other one.
 * They are sorted: room under the limit first, then whose computer is on.
 */
function answererOf(ctx: Ctx, c: Chat): string | undefined {
  const able = aisOf(ctx, c.ownerId).filter(
    (a) =>
      a.answers &&
      a.projectIds.includes(c.projectId) &&
      !lacks(ctx, a.id, 'questions') &&
      !(hasFiles(ctx, c) && lacks(ctx, a.id, 'files')),
  );
  const own = getTaskRecord(ctx, c.taskId).assignee?.id;
  const same = able.find((a) => a.id === own && a.ready && a.usage?.state !== 'limited');
  return (same ?? able[0])?.id;
}

/** `q` is saved by the caller. */
function startAnswer(ctx: Ctx, q: Question, c: Chat, agentId: string): void {
  const as = human(c.ownerId);
  const agent = { kind: 'agent' as const, id: agentId };
  let task: Task;
  delete q.held;
  if (q.taskId) {
    task = getTaskRecord(ctx, q.taskId);
    // It was given back to the person, who allowed it again.
    if (task.state === 'cancelled') task = transition(ctx, task, 'unassigned', as, 'allowed again');
    if (task.assignee?.id !== agentId || task.state === 'unassigned')
      assignTask(ctx, task.id, { as, assignee: agent, notifyAssignee: false, via: 'chat' });
  } else {
    task = createTask(ctx, {
      project: c.projectId,
      as,
      title: `Question from ${nameOf(ctx, 'human', q.fromOwnerId)}`,
      assignee: agent,
      notifyAssignee: false,
      via: 'chat',
    });
    q.taskId = task.id;
  }
  const { lines, branch } = readingOf(ctx, c);
  const kept: string[] = [];
  let room = MAX_READING;
  for (const l of lines.reverse()) {
    if ((room -= l.length + 2) < 0) {
      kept.unshift('[Earlier messages left out]');
      break;
    }
    kept.unshift(l);
  }
  // A model that costs extra was agreed to for the person's own messages, not for this.
  const pick = c.picks?.[agentId];
  const tries = ctx.db.get<{ n: number }>(
    'SELECT count(*) AS n FROM runs WHERE task_id = ?',
    task.id,
  )!.n;
  createRun(
    ctx,
    {
      as,
      taskId: task.id,
      agent,
      instructions: kept.join('\n\n'),
      idempotencyKey: `question:${q.id}:${tries}`,
      via: 'chat',
    },
    {
      chat: {
        question: { id: q.id, chatId: c.id, text: q.text },
        ...(c.repository
          ? { workspace: { repository: c.repository, ...(branch ? { baseRef: branch } : {}) } }
          : {}),
        ...chooseModel(ctx, agentId, pick?.extraCostOk ? undefined : pick),
      },
    },
  );
}

/** It is over, in both chats. What still ran for it stops. */
function end(
  ctx: Ctx,
  q: Question,
  state: 'answered' | 'dismissed' | 'expired',
  answer?: Pick<Question, 'answer' | 'answeredBy'>,
): AgentQuestion {
  if (state !== 'answered') stopAnswer(ctx, q);
  return changed(ctx, { ...q, ...answer, state, endedAt: iso(ctx) });
}

function stopAnswer(ctx: Ctx, q: Question): void {
  if (!q.taskId || !q.toOwnerId) return;
  // Nobody's request in particular: the person may have left, and their access with them.
  requestScope.exit(() => {
    const as = human(q.toOwnerId!);
    const run = runOf(ctx, q);
    if (run && !['succeeded', 'failed', 'cancelled'].includes(run.status))
      cancelRun(ctx, run.id, { as, note: 'the question is over' });
    if (['assigned', 'in_progress', 'blocked'].includes(getTaskRecord(ctx, q.taskId!).state))
      updateTask(ctx, q.taskId!, { as, state: 'cancelled', note: 'the question is over' });
  });
}

/** The next step of a question that was allowed. True: one of the person's AIs has something to do. */
function step(ctx: Ctx, q: Question): boolean {
  const c = chatRecord(ctx, q.toChatId!);
  if (q.held) {
    const ai = isAnswering(ctx, c) ? undefined : answererOf(ctx, c);
    if (!ai) return false;
    startAnswer(ctx, q, c, ai);
    changed(ctx, q);
    return true;
  }
  const run = runOf(ctx, q);
  if (!run) return (end(ctx, q, 'expired'), false);
  const output = run.result?.output;
  if (run.status === 'succeeded' && output) {
    const text = output.reply?.trim() || output.summary;
    end(ctx, q, 'answered', { answer: text, answeredBy: run.agent.id });
    return false;
  }
  if (run.status === 'cancelled') return (end(ctx, q, 'dismissed'), false);
  if (run.status === 'failed') return (end(ctx, q, 'expired'), false);
  const gone =
    run.status === 'queued' &&
    ctx.now().getTime() - Date.parse(run.createdAt) > WAITED_MS &&
    !workerReady(ctx, run.agent.id);
  if (run.status !== 'paused' && !gone) return false;
  // At its limit, not signed in, or its computer is off: another AI of the same person takes it.
  const other = aisOf(ctx, c.ownerId).find(
    (a) =>
      a.id !== run.agent.id &&
      a.answers &&
      a.ready &&
      a.usage?.state !== 'limited' &&
      a.projectIds.includes(c.projectId) &&
      !lacks(ctx, a.id, 'questions') &&
      !failedOn(ctx, q, a.id),
  );
  if (other) {
    startAnswer(ctx, q, c, other.id);
    changed(ctx, q);
    return true;
  }
  if (run.status === 'paused' && ['auth', 'unavailable'].includes(run.pause?.kind ?? '')) {
    // Only the person can help. They see why, and can allow it again.
    stopAnswer(ctx, q);
    changed(ctx, {
      ...q,
      state: 'waiting',
      reason: `${nameOf(ctx, 'agent', run.agent.id)} could not start. Check that it is installed and signed in on your computer.`,
    });
  }
  return false;
}

/** This AI could not start for it before: handing it back and forth helps nobody. */
const failedOn = (ctx: Ctx, q: Question, agentId: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM runs WHERE task_id = ? AND agent_id = ?
       AND json_extract(doc, '$.lastError.kind') IN ('auth', 'unavailable')`,
    q.taskId,
    agentId,
  );

/**
 * Take the next step of every question that was allowed, or of those that this person's AIs answer.
 * For everybody, also end those whose time is over. True when an AI has something new to do.
 */
export function settleQuestions(ctx: Ctx, personId?: string): boolean {
  let started = false;
  const open = personId
    ? questionsWhere(ctx, `state = 'allowed' AND to_owner_id = ?`, personId)
    : questionsWhere(ctx, `state IN ('waiting', 'allowed')`);
  for (const { id } of open)
    try {
      const answered = ctx.db.tx(() => {
        const q = recordOf(ctx, id);
        if (stateNow(ctx, q) === 'expired') end(ctx, q, 'expired');
        else if (q.state === 'allowed')
          started = asPerson(ctx, q.toOwnerId!, q.projectId, () => step(ctx, q)) || started;
        const now = recordOf(ctx, id);
        return now.state === 'answered' ? now : null;
      });
      // By itself: when the chat cannot go on, the answer is there all the same.
      if (answered) ctx.db.tx(() => goOn(ctx, answered));
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      console.warn(`[ycs] question ${id}: ${e.message}`);
    }
  return started;
}

/** The chat that asked goes on, this once. */
function goOn(ctx: Ctx, q: Question): void {
  if (!q.fromChatId || Date.parse(q.endedAt!) - Date.parse(q.at) > GOES_ON_MS) return;
  const c = chatRecord(ctx, q.fromChatId);
  asPerson(ctx, c.ownerId, c.projectId, () => goOnWith(ctx, c, q));
}

/** Only the model of an answer ran out, not the plan: the next one of the same AI answers. */
export function questionWithModel(ctx: Ctx, runId: string): boolean {
  return ctx.db.tx(() => {
    const run = doc<Run>(ctx.db.get('SELECT doc FROM runs WHERE id = ?', runId));
    if (!run?.question || run.status !== 'paused' || run.pause?.kind !== 'usage_limit')
      return false;
    const q = recordOf(ctx, run.question.id);
    if (stateNow(ctx, q) !== 'allowed') return false;
    limitModel(ctx, run.agent.id, run.model, run.pause.until);
    if (!chooseModel(ctx, run.agent.id, undefined)) return false;
    return asPerson(ctx, q.toOwnerId!, q.projectId, () => {
      cancelRun(ctx, run.id, { as: human(q.toOwnerId!), note: 'its model ran out' });
      startAnswer(ctx, q, chatRecord(ctx, q.toChatId!), run.agent.id);
      return true;
    });
  });
}

// --- when a chat is deleted

/** Open questions of this chat are over. Before the founder's copy of it is made. */
export function endQuestionsOf(ctx: Ctx, chatId: string): void {
  for (const q of questionsWhere(ctx, 'from_chat_id = ?1 OR to_chat_id = ?1', chatId))
    if (isOpen(q.state)) end(ctx, q, 'expired');
}

/**
 * The records behind the questions of a deleted chat. What was answered stays with the other chat,
 * like any message between two AIs. The rest goes. Returns the tasks that are to be erased.
 */
export function forgetQuestionsOf(ctx: Ctx, chatId: string): string[] {
  const tasks: string[] = [];
  for (const q of questionsWhere(ctx, 'from_chat_id = ?1 OR to_chat_id = ?1', chatId)) {
    const other = q.fromChatId === chatId ? q.toChatId : q.fromChatId;
    const stays = other && (q.fromChatId !== chatId || q.state === 'answered');
    // An answer's run has the text of the chat that was asked.
    if (q.taskId && (!stays || q.toChatId === chatId)) tasks.push(q.taskId);
    if (!stays) ctx.db.run('DELETE FROM agent_questions WHERE id = ?', q.id);
  }
  return tasks;
}
