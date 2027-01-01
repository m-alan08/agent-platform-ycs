/**
 * Questions between AIs. An answer in a chat can ask the AI behind a teammate's chat in the same
 * repository. Nothing runs until that person allows it, once or always for this teammate: then one of
 * their own AIs answers, once and only by reading, and the chat that asked goes on by itself on its
 * own person's plan. Two chats of the same person ask each other without that.
 *
 * The answer is a task of its own with runs, so limits, leases and access work as they always do and
 * the person's own chat is left alone. Every step is worked out from what is stored, so it can be
 * taken by whoever comes by next: a finished run, a worker that asks for work, or the hourly tidying.
 */
import {
  type AgentQuestion,
  AllowQuestionRequest,
  type Chat,
  type Run,
  type Task,
  MAX_QUESTIONS,
  MAX_QUESTIONS_PER_DAY,
  type PersonMemory,
  QuestionActionRequest,
  UpdatePersonMemoryRequest,
  newId,
  redactSecrets,
  withoutLocalPaths,
} from '@ycs/protocol';
import {
  iso,
  resolveProject,
  type Ctx,
  AppError,
  assertActor,
  conflict,
  currentPrincipal,
  doc,
  forbidden,
  invalid,
  notFound,
  projectScope,
  requestScope,
} from '@ycs/storage';
import { tellQuestion } from './channel-events';
import { threadBefore } from './channels';
import { stampIn } from './chat-order';
import {
  NOTHING_YET,
  saveChat,
  answererOf,
  answerersOf,
  askedIn,
  canDecide,
  chatRecord,
  goOnWith,
  newestMessageId,
  isAnswering,
  nameOf,
  readingOf,
} from './chats';
import { lacks } from './files';
import { chooseModel, limitModel } from './models';
import { updatePersonMemory } from './person-memory';
import {
  type Question,
  allowAlways,
  automaticToday,
  byPerson,
  forgetQuestion,
  isOpen,
  isOwn,
  needsNoClick,
  questionView,
  questionsWhere,
  saveQuestion,
  stateNow,
  whyNotAsk,
  whyNotAskThere,
  workspaceOf,
} from './question-store';
import { keepPlace, placeOfAi } from './channel-ais';
import { cancelRun, createRun, isLapsed, workerReady } from './runs';
import { assignTask, createTask, getTaskRecord, transition, updateTask } from './tasks';
import { usageIn } from './usage';

/** An answer that comes later than this waits for the person who asked for the work. */
const GOES_ON_MS = 24 * 3_600_000;
/** A computer that only restarts keeps its question. */
const WAITED_MS = 60_000;
/** Leaves room for the line that says something is missing. The whole chat lies beside the AI. */
const MAX_READING = 19_000;

const human = (id: string) => ({ kind: 'human' as const, id });
const view = (ctx: Ctx, q: Question) => questionView(ctx, q, nameOf, canDecide);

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
  tellQuestion(ctx, q);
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
      const q: Question = {
        id: newId('question'),
        projectId: c.projectId,
        fromChatId: c.id,
        toChatId: reason ? null : to!.id,
        fromOwnerId: c.ownerId,
        toOwnerId: reason ? null : to!.ownerId,
        taskId: null,
        state: reason ? 'not_sent' : 'waiting',
        at: stampIn(ctx, c, ...(reason ? [] : [to!])),
        text: redactSecrets(text).text,
        askedBy: run.agent.id,
        runId: run.id,
        messageId,
        ...(reason ? { reason } : {}),
      };
      changed(ctx, q);
      if (!reason && needsNoClick(ctx, q)) changed(ctx, startByItself(ctx, q));
    }
  });
}

/**
 * A person asks in a channel. Their own AI answers at once, a teammate's when its person says so. The
 * same answer as for an AI's question: once, only by reading, in the thread. Nothing goes on after it.
 */
export function askFromPost(
  ctx: Ctx,
  post: { id: string; projectId: string; text: string },
  me: string,
  chatId: string,
): void {
  const c = chatRecord(ctx, chatId);
  const reason = whyNotAskThere(ctx, me, c);
  const q: Question = {
    id: newId('question'),
    ...{ projectId: post.projectId, postId: post.id, fromChatId: null, toChatId: c.id },
    ...{ fromOwnerId: me, toOwnerId: c.ownerId, taskId: null },
    ...{ state: reason ? 'not_sent' : 'waiting', at: stampIn(ctx, c), text: post.text },
    ...(reason ? { reason } : {}),
  };
  changed(ctx, q);
  if (!reason && needsNoClick(ctx, q)) changed(ctx, startByItself(ctx, q));
}

/**
 * A person asks from their own chat the AI behind a teammate's chat in the same repository. It waits
 * for that person like a question of an AI. The answer stands in both chats, and nothing goes on by
 * itself after it: the person asked, so the person reads it. Refused where it cannot be asked.
 */
export function askFromChat(ctx: Ctx, c: Chat, to: Chat, text: string): AgentQuestion {
  const own = to.ownerId === c.ownerId;
  // Without sign-in anybody could ask in anybody's name.
  if (!own && !workspaceOf(ctx, c.projectId))
    throw conflict('Only on a shared server can a teammate’s AI be asked.');
  const reason = whyNotAsk(ctx, c, to, (id) => nameOf(ctx, 'human', id));
  if (reason) throw conflict(reason);
  const q: Question = {
    id: newId('question'),
    ...{ projectId: c.projectId, fromChatId: c.id, toChatId: to.id },
    ...{ fromOwnerId: c.ownerId, toOwnerId: to.ownerId, taskId: null },
    ...{ state: 'waiting', at: stampIn(ctx, c, to), text: redactSecrets(text).text },
    messageId: newestMessageId(ctx, c),
  };
  changed(ctx, q);
  return needsNoClick(ctx, q) ? changed(ctx, startByItself(ctx, q)) : view(ctx, q);
}

/**
 * Where this AI answers when it is asked in a channel by its name alone. Everybody who asks it in this
 * project shares it. It is its person's, like every chat, and only they decide about it.
 */
export function placeFor(ctx: Ctx, projectId: string, agentId: string): string {
  const there = placeOfAi(ctx, projectId, agentId);
  if (there) return there;
  const { developer_id: owner } = ctx.db.get<{ developer_id: string }>(
    'SELECT developer_id FROM agents WHERE id = ?',
    agentId,
  )!;
  return asPerson(ctx, owner, projectId, () => {
    const now = iso(ctx);
    const title = `Asked in ${resolveProject(ctx, projectId).name}`;
    const task = createTask(ctx, {
      project: projectId,
      as: human(owner),
      title,
      assignee: { kind: 'agent', id: agentId },
      notifyAssignee: false,
      via: 'chat',
    });
    const id = newId('chat');
    // With several nobody has said which one is meant.
    const [repository, another] = ctx.db.all<{ name: string }>(
      'SELECT name FROM repositories WHERE project_id = ? LIMIT 2',
      projectId,
    );
    saveChat(ctx, {
      ...{ schemaVersion: 1, id, projectId, taskId: task.id, ownerId: owner, title },
      ...{ repository: (!another && repository?.name) || null, createdAt: now, updatedAt: now },
    });
    keepPlace(ctx, projectId, agentId, id);
    return id;
  });
}

/** Its post was changed. What nobody has decided is asked anew, so that they allow what they see. */
export function askAnew(ctx: Ctx, postId: string, text: string): void {
  const [q] = questionsWhere(ctx, `post_id = ? AND state = 'waiting'`, postId);
  if (!q || q.text === text) return;
  if (q.taskId) end(ctx, q, 'expired');
  else forgetQuestion(ctx, q.id);
  askFromPost(ctx, { id: postId, projectId: q.projectId, text }, q.fromOwnerId, q.toChatId!);
}

/** Its post was deleted, and what it said goes with it. An answer that is there stays. */
export function endQuestionOf(ctx: Ctx, postId: string): void {
  for (const q of questionsWhere(ctx, 'post_id = ?', postId)) {
    const erased = { ...q, text: 'Deleted' };
    if (isOpen(q.state)) end(ctx, erased, 'expired');
    else changed(ctx, erased);
  }
}

/** Nobody can read an answer in this channel any more. */
export function endQuestionsIn(ctx: Ctx, channelId: string): void {
  for (const q of questionsWhere(
    ctx,
    `state IN ('waiting', 'allowed')
       AND post_id IN (SELECT id FROM channel_posts WHERE conversation_id = ?)`,
    channelId,
  ))
    end(ctx, q, 'expired');
}

// --- without a click

const NOBODY = 'None of your AIs can answer this yet.';

/**
 * Nobody is asked about this one. It never fails: what no AI can answer now waits, where its person
 * sees it, and starts by itself once another of their AIs can (`step`). It is saved by the caller.
 */
function startByItself(ctx: Ctx, q: Question): Question {
  const { reason: _before, ...asked } = q;
  if (!isOwn(q) && automaticToday(ctx, q) >= MAX_QUESTIONS_PER_DAY)
    return {
      ...asked,
      reason: `Your AIs have answered ${MAX_QUESTIONS_PER_DAY} questions by themselves today.`,
    };
  const auto: Question = { ...asked, automatic: true };
  try {
    return whole(ctx, () =>
      asPerson(ctx, q.toOwnerId!, q.projectId, () => begin(ctx, { ...auto })),
    );
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return { ...auto, reason: e.message };
  }
}

/** All of it or nothing, within a transaction that goes on either way. */
function whole<T>(ctx: Ctx, fn: () => T): T {
  ctx.db.raw.exec('SAVEPOINT question');
  try {
    const out = fn();
    ctx.db.raw.exec('RELEASE question');
    return out;
  } catch (e) {
    ctx.db.raw.exec('ROLLBACK TO question; RELEASE question');
    throw e;
  }
}

/** Not one that could not start for it before: that needs its person. */
function begin(ctx: Ctx, q: Question): Question {
  const c = chatRecord(ctx, q.toChatId!);
  const ai = answererOf(ctx, q, c, (a) => !failedOn(ctx, q, a.id));
  if (!ai) throw conflict(NOBODY);
  q.state = 'allowed';
  if (isAnswering(ctx, c) || ai.usage?.state === 'limited') q.held = true;
  else startAnswer(ctx, q, c, ai.id);
  return q;
}

/** No longer without a click: what has not begun waits for its person again. */
function askAgain(ctx: Ctx, personId: string): void {
  for (const q of questionsWhere(
    ctx,
    `to_owner_id = ? AND state IN ('waiting', 'allowed')`,
    personId,
  ))
    if (q.automatic && !needsNoClick(ctx, q)) takeBack(ctx, q);
}

function takeBack(ctx: Ctx, q: Question): void {
  if (q.state === 'allowed' && !q.held) {
    if (!['queued', 'paused'].includes(runOf(ctx, q)?.status ?? '')) return;
  }
  if (!q.held) stopAnswer(ctx, q);
  const { automatic: _automatic, held: _held, ...asked } = q;
  changed(ctx, { ...asked, state: 'waiting' });
}

/** A person's settings. Who may ask without a click is among them, so waiting questions follow. */
export function updateOwnSettings(ctx: Ctx, personId: string, input: unknown): PersonMemory {
  return ctx.db.tx(() => {
    const now = updatePersonMemory(ctx, personId, input);
    const { askAgain: teammate, questions } = UpdatePersonMemoryRequest.parse(input);
    if (teammate || questions === false) askAgain(ctx, personId);
    return now;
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
    const always = !!AllowQuestionRequest.parse(input).always && !isOwn(q);
    const state = stateNow(ctx, q);
    if (!isOpen(state) && state !== 'answered') throw over();
    // Also when another window has allowed this one already.
    if (always && !(currentPrincipal() && allowAlways(ctx, q)))
      throw conflict('Only on a shared server can a teammate always be allowed.');
    const out = state === 'waiting' ? allowNow(ctx, q, always) : view(ctx, q); // a second click
    if (always) allowOthers(ctx, q);
    return out;
  });
}

function allowNow(ctx: Ctx, q: Question, always: boolean): AgentQuestion {
  const { reason: _reason, automatic: _automatic, ...asked } = q;
  const allowed: Question = { ...asked, state: 'allowed' };
  const started = asPerson(ctx, q.toOwnerId!, q.projectId, () => {
    const c = chatRecord(ctx, q.toChatId!);
    const ai = answererOf(ctx, allowed, c);
    if (!ai) return false;
    if (isAnswering(ctx, c)) allowed.held = true;
    else startAnswer(ctx, allowed, c, ai.id);
    return true;
  });
  if (started) return changed(ctx, allowed);
  // What is always allowed starts by itself as soon as one can.
  if (always) return changed(ctx, { ...asked, automatic: true, reason: NOBODY });
  throw conflict(NOBODY);
}

/** What else this teammate has asked and nobody has decided. */
function allowOthers(ctx: Ctx, { id, fromOwnerId, toOwnerId, postId, askedBy }: Question): void {
  for (const q of questionsWhere(
    ctx,
    `state = 'waiting' AND id != ? AND from_owner_id = ? AND to_owner_id = ?`,
    id,
    fromOwnerId,
    toOwnerId,
  ))
    if (
      byPerson(q) === byPerson({ postId, askedBy }) &&
      stateNow(ctx, q) === 'waiting' &&
      needsNoClick(ctx, q)
    )
      changed(ctx, startByItself(ctx, q));
}

export function dismissQuestion(ctx: Ctx, id: string, input: unknown): AgentQuestion {
  return ctx.db.tx(() => {
    const q = decidedBy(ctx, id, input);
    return isOpen(stateNow(ctx, q)) ? end(ctx, q, 'dismissed') : view(ctx, q);
  });
}

/** Its person asks their own AI, in their own words. Nothing starts here. */
export function takeQuestion(ctx: Ctx, id: string, input: unknown): AgentQuestion {
  return ctx.db.tx(() => {
    const q = decidedBy(ctx, id, input);
    if (q.taken) return view(ctx, q); // a second click
    const state = stateNow(ctx, q);
    if (state === 'allowed') throw conflict('Your AI is answering this already.');
    if (state !== 'waiting') throw over();
    const { automatic: _automatic, ...asked } = q;
    return end(ctx, { ...asked, taken: true }, 'dismissed');
  });
}

// --- answering

/** `q` is saved by the caller. */
function startAnswer(ctx: Ctx, q: Question, c: Chat, agentId: string): void {
  const as = human(c.ownerId);
  const agent = { kind: 'agent' as const, id: agentId };
  let task: Task;
  delete q.held;
  // (1.27.0) Who was asked is the AI of that chat. Another one at it is said in the thread, with why.
  const asked = q.instead?.from ?? getTaskRecord(ctx, c.taskId).assignee?.id;
  if (!asked || asked === agentId) delete q.instead;
  else if (q.instead) q.instead.to = agentId;
  else {
    const usage = usageIn(ctx, asked, c.projectId);
    q.instead = {
      from: asked,
      to: agentId,
      limit: usage?.state === 'limited',
      ...(usage?.state === 'limited' && usage.resetsAt ? { until: usage.resetsAt } : {}),
    };
  }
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
      // An AI that asks is named: its person did not.
      title: q.askedBy
        ? `Question from ${nameOf(ctx, 'human', q.fromOwnerId)}’s ${nameOf(ctx, 'agent', q.askedBy)}`
        : `Question from ${nameOf(ctx, 'human', q.fromOwnerId)}`,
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
      instructions: kept.join('\n\n') || NOTHING_YET,
      idempotencyKey: `question:${q.id}:${tries}`,
      via: 'chat',
    },
    {
      chat: {
        question: {
          id: q.id,
          chatId: c.id,
          text: (q.postId ? threadBefore(ctx, q.postId) : '') + q.text,
        },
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
  const chats = [q.fromChatId, q.toChatId].flatMap((id) => (id ? chatRecord(ctx, id) : []));
  return changed(ctx, { ...q, ...answer, state, endedAt: stampIn(ctx, ...chats) });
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
  if (q.automatic && (q.held || q.state === 'waiting')) {
    if (!needsNoClick(ctx, q)) return (takeBack(ctx, q), false);
    const ai = answererOf(ctx, q, c, (a) => !failedOn(ctx, q, a.id));
    if (!ai || ai.usage?.state === 'limited' || isAnswering(ctx, c)) return false;
    delete q.reason;
    changed(ctx, begin(ctx, q));
    return true;
  }
  if (q.held) {
    const ai = isAnswering(ctx, c) ? undefined : answererOf(ctx, q, c);
    if (!ai) return false;
    startAnswer(ctx, q, c, ai.id);
    changed(ctx, q);
    return true;
  }
  const run = runOf(ctx, q);
  if (!run) return (end(ctx, q, 'expired'), false);
  const output = run.result?.output;
  if (run.status === 'succeeded' && output) {
    const text = output.reply?.trim() || output.summary;
    end(ctx, q, 'answered', { answer: withoutLocalPaths(text), answeredBy: run.agent.id });
    return false;
  }
  if (run.status === 'cancelled') return (end(ctx, q, 'dismissed'), false);
  if (run.status === 'failed') return (end(ctx, q, 'expired'), false);
  // Its worker started again without what locks this AI in.
  const cannot = lacks(ctx, run.agent.id, 'questions');
  const gone =
    (isLapsed(ctx, run) && !workerReady(ctx, run.agent.id)) ||
    (run.status === 'queued' &&
      (cannot ||
        // Refused for so long that another one is quicker.
        Date.parse(run.runAt) - ctx.now().getTime() > WAITED_MS ||
        (ctx.now().getTime() - Date.parse(run.createdAt) > WAITED_MS &&
          !workerReady(ctx, run.agent.id))));
  if (run.status !== 'paused' && !gone) return false;
  // At its limit, not signed in, or its computer is off: another AI of the same person takes it.
  const other = answerersOf(ctx, q).find(
    (a) =>
      a.id !== run.agent.id &&
      (a.ready || cannot) &&
      a.usage?.state !== 'limited' &&
      !failedOn(ctx, q, a.id),
  );
  if (other) {
    // The thread says so: who was asked is not who answers.
    const limit = run.pause?.kind === 'usage_limit';
    q.instead = {
      from: q.instead?.from ?? run.agent.id,
      to: other.id,
      limit: q.instead?.limit ?? limit,
      ...(q.instead?.until
        ? { until: q.instead.until }
        : limit && run.pause?.until
          ? { until: run.pause.until }
          : {}),
    };
    startAnswer(ctx, q, c, other.id);
    changed(ctx, q);
    return true;
  }
  const failed = run.status === 'paused' && ['auth', 'unavailable'].includes(run.pause?.kind ?? '');
  if (failed || (cannot && run.status === 'queued')) {
    // Only the person can help. They see why, and can allow it again.
    stopAnswer(ctx, q);
    changed(ctx, {
      ...q,
      ...(needsNoClick(ctx, q) ? { automatic: true } : {}),
      state: 'waiting',
      reason: failed
        ? `${nameOf(ctx, 'agent', run.agent.id)} could not start. Check that it is installed and signed in on your computer.`
        : NOBODY,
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
    ? questionsWhere(
        ctx,
        `(state = 'allowed' OR (state = 'waiting' AND json_extract(doc, '$.automatic')))
         AND to_owner_id = ?`,
        personId,
      )
    : questionsWhere(ctx, `state IN ('waiting', 'allowed')`);
  for (const { id } of open)
    try {
      const answered = ctx.db.tx(() => {
        const q = recordOf(ctx, id);
        if (stateNow(ctx, q) === 'expired') end(ctx, q, 'expired');
        else if (q.state === 'allowed' || q.automatic)
          started = asPerson(ctx, q.toOwnerId!, q.projectId, () => step(ctx, q)) || started;
        const now = recordOf(ctx, id);
        return now.state === 'answered' ? now.fromChatId : null;
      });
      // By itself: when the chat cannot go on, the answer is there all the same.
      if (answered) goOn(ctx, answered);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      console.warn(`[ycs] question ${id}: ${e.message}`);
    }
  if (!personId) goOnLate(ctx);
  return started;
}

/** Chats that a stopped server left waiting although their answer had come. */
function goOnLate(ctx: Ctx): void {
  for (const { id } of ctx.db.all<{ id: string }>(
    `SELECT DISTINCT from_chat_id AS id FROM agent_questions
     WHERE state = 'answered' AND from_chat_id IS NOT NULL AND json_extract(doc, '$.endedAt') > ?`,
    new Date(ctx.now().getTime() - GOES_ON_MS).toISOString(),
  ))
    try {
      goOn(ctx, id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      console.warn(`[ycs] chat ${id}: ${e.message}`);
    }
}

/** The chat that asked goes on with the replies it has not used, if there are any. */
function goOn(ctx: Ctx, chatId: string): void {
  const now = ctx.now().getTime();
  ctx.db.tx(() => {
    const c = chatRecord(ctx, chatId);
    asPerson(ctx, c.ownerId, c.projectId, () =>
      goOnWith(
        ctx,
        c,
        (q) =>
          Date.parse(q.endedAt!) - Date.parse(q.at) <= GOES_ON_MS &&
          now - Date.parse(q.endedAt!) <= GOES_ON_MS,
      ),
    );
  });
}

/** An answer in a chat is done: replies may have come while it was written. */
export function goOnAfter(ctx: Ctx, run: Run): void {
  if (run.chatId) goOn(ctx, run.chatId);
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
