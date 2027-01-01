/**
 * (1.19.0) An answer as the AI's own program gives it: from its worker to the database and at once to
 * everybody who has the chat open. And the other way, what its person answers and wants while it is
 * under way.
 */
import {
  AgentSetup,
  AnswerAskRequest,
  type ChatPart,
  type ChatParts,
  MAX_PARTS,
  type PartChange,
  type PartOf,
  ReportPartsRequest,
  type ReportPartsResponse,
  type Run,
  type RunOrder,
  RunOrdersRequest,
  SAID,
  type RunOrdersResponse,
  SetChatModeRequest,
  changePart,
  cleanPart,
  stepOfPart,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  AppError,
  type Ctx,
  assertActor,
  currentPrincipal,
  forbidden,
  invalid,
  notFound,
} from '@ycs/storage';
import { getAgent } from './agents';
import {
  chatRecord,
  chatRunsNow,
  giveNext,
  ownChat,
  runsOfVersion,
  readNext,
  saveChat,
} from './chats';
import { keepSteps, peopleOnly } from './live';
import { assertMode, closeParts, listedParts, partOf, put, reportOf, setupOf, tell } from './parts';
import { withRefs } from './ref-states';
import { getRunRecord, held, rewriteRun } from './runs';
import { itWorks } from './working';

export function reportParts(ctx: Ctx, id: string, input: unknown): ReportPartsResponse {
  const req = ReportPartsRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const run = held(ctx, id, req.as, req.leaseToken);
    if (!run.chatId || run.question) throw forbidden('only an answer in a chat has parts');
    const stop = run.cancelRequested ? { cancelRequested: true as const } : {};
    const before = reportOf(ctx, id);
    const same = before?.token === req.leaseToken;
    const seen = same ? before.seq : 0;
    if (!req.whole) {
      if (same && req.seq <= seen) return { ok: true, took: true, ...stop };
      if (req.seq !== seen + 1) return { ok: true, took: false, ...stop };
    }
    // Another attempt goes on below what the one before it has left.
    if (before?.token && !same) closeParts(ctx, run);
    const there = new Map<string, ChatPart | undefined>();
    const get = (pid: string) => {
      if (!there.has(pid)) there.set(pid, partOf(ctx, id, pid));
      return there.get(pid);
    };
    let count = ctx.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM chat_parts WHERE run_id = ?',
      id,
    )!.n;
    const told: PartChange[] = [];
    const touched = new Set<string>();
    for (const c of req.changes) {
      const pid = 'set' in c ? c.set.id : c.append.id;
      const was = get(pid);
      let next = changePart(was, c);
      if (!next) return { ok: true, took: false, ...stop };
      // Words of its person: only those that were given to it, as they were written, and once.
      if (next.kind === 'said' || was?.kind === 'said') {
        if (was || next.kind !== 'said') continue;
        const text = readNext(ctx, run, pid.slice(SAID.length));
        if (text === undefined || !pid.startsWith(SAID)) continue;
        next = { id: pid, kind: 'said', at: next.at, text };
      }
      if (!was && ++count > MAX_PARTS && next.kind !== 'said') continue;
      // What its person has answered here is not open again because the worker does not know it yet.
      if (next.kind === 'ask' && next.state === 'open' && was?.kind === 'ask' && was.answer)
        next = was;
      const clean = withRefs(ctx, id, cleanPart(next));
      const asSent = JSON.stringify(clean) === JSON.stringify(next);
      there.set(pid, clean);
      touched.add(pid);
      told.push(asSent && 'append' in c ? c : { set: clean });
    }
    for (const pid of touched) put(ctx, run, there.get(pid)!);
    ctx.db.run(
      `INSERT INTO run_reports (run_id, token, seq, rev) VALUES (?, ?, ?, 0)
       ON CONFLICT(run_id) DO UPDATE SET token = excluded.token, seq = excluded.seq`,
      id,
      req.leaseToken,
      req.seq,
    );
    tell(ctx, run, told);
    const now = touched.size ? there.get([...touched].at(-1)!) : undefined;
    const steps = [...touched].flatMap((pid) => stepOfPart(there.get(pid)!) ?? []);
    if (now) keepSteps(ctx, run, now.kind, steps);
    // The lists show that it waits.
    if (told.some((c) => 'set' in c && c.set.kind === 'ask'))
      ctx.emit('run.updated', run.projectId, run.id);
    return { ok: true, took: true, ...stop };
  });
}

// --- reading

export function getParts(ctx: Ctx, chatId: string, version?: string): ChatParts {
  peopleOnly();
  return listedParts(ctx, runsOfVersion(ctx, chatRecord(ctx, chatId), version));
}

export function getPart(ctx: Ctx, chatId: string, runId: string, id: string): ChatPart {
  peopleOnly();
  const run = getRunRecord(ctx, runId);
  const p = run.chatId === chatRecord(ctx, chatId).id && partOf(ctx, runId, id);
  if (!p) throw notFound('part', id);
  return p;
}

// --- what the person wants while it is under way

const order = (ctx: Ctx, run: Run, o: Record<string, unknown>) => {
  ctx.db.run('INSERT INTO run_orders (run_id, doc) VALUES (?, ?)', run.id, JSON.stringify(o));
  ctx.emit('run.updated', run.projectId, run.id);
};

const over = () => new AppError('conflict', 'No longer needed.', 409);

/** Exactly what was offered can be answered. */
function checkAnswer(ask: PartOf<'ask'>, a: Pick<AnswerAskRequest, 'option' | 'answers'>) {
  const no = ask.options?.find((o) => o.id === a.option)?.kind === 'no';
  if (a.option !== undefined && !ask.options?.some((o) => o.id === a.option))
    throw invalid('That is not one of the answers.');
  if (ask.options?.length && a.option === undefined) throw invalid('Choose an answer.');
  const known = new Set(ask.questions?.map((q) => q.id));
  for (const q of Object.keys(a.answers ?? {}))
    if (!known.has(q)) throw invalid('That was not asked.');
  if (no) return;
  for (const q of ask.questions ?? []) {
    const given = (a.answers?.[q.id] ?? []).filter((x) => x.trim());
    if (!given.length && !q.optional) throw invalid(`Answer first: ${q.text}`);
    if (given.length > 1 && !q.many) throw invalid(`Only one answer fits: ${q.text}`);
    if (q.choices && !q.other && given.some((g) => !q.choices!.some((c) => c.id === g)))
      throw invalid(`Choose one of the answers: ${q.text}`);
  }
}

export function answerAsk(ctx: Ctx, chatId: string, askId: string, input: unknown): { ok: true } {
  const { as, runId, ...answer } = AnswerAskRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    ownChat(ctx, chatId, as);
    const run = getRunRecord(ctx, runId);
    if (run.chatId !== chatId) throw notFound('run', runId);
    const ask = partOf(ctx, runId, askId);
    if (ask?.kind !== 'ask') throw notFound('question', askId);
    if (ask.state !== 'open' || run.status !== 'running' || run.cancelRequested) throw over();
    assertNoSecrets({
      note: answer.note,
      answer: Object.values(answer.answers ?? {})
        .flat()
        .join('\n'),
    });
    checkAnswer(ask, answer);
    const set: ChatPart = { ...ask, state: 'answered', answer };
    put(ctx, run, set);
    tell(ctx, run, [{ set }]);
    order(ctx, run, { kind: 'answer', askId, answer });
    // An answer such as "yes, and accept edits" holds for the chat, like a choice in the menu.
    const mode = /^mode:(.+)$/.exec(answer.option ?? '')?.[1];
    if (mode && setupOf(ctx, run.agent.id)?.modes.some((m) => m.id === mode)) {
      const c = chatRecord(ctx, chatId);
      saveChat(ctx, { ...c, modes: { ...c.modes, [run.agent.id]: mode } });
      keepMode(ctx, run.id, mode);
      ctx.emit('task.updated', c.projectId, c.taskId);
    }
    return { ok: true };
  });
}

/** For an answer that has not begun, or that begins again: it was told the mode when it was asked for. */
function keepMode(ctx: Ctx, runId: string, mode: string): void {
  const run = getRunRecord(ctx, runId);
  if (!run.own) return;
  rewriteRun(ctx, run, {
    instructions: run.instructions,
    baseRef: run.workspace?.baseRef,
    ...(run.followUp ? { followUp: run.followUp } : {}),
    own: { ...run.own, mode },
  });
}

/** For this chat from now on, and for the answer under way. */
export function setChatMode(ctx: Ctx, chatId: string, input: unknown): { ok: true } {
  const { as, agentId, mode } = SetChatModeRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const c = ownChat(ctx, chatId, as);
    if (getAgent(ctx, agentId).developerId !== c.ownerId) throw forbidden('that is not your AI');
    assertMode(ctx, agentId, mode);
    saveChat(ctx, { ...c, modes: { ...c.modes, [agentId]: mode } });
    const run = chatRunsNow(ctx, c).at(-1);
    if (
      run?.agent.id === agentId &&
      run.own &&
      ['queued', 'paused', 'running'].includes(run.status)
    ) {
      keepMode(ctx, run.id, mode);
      if (run.status === 'running') order(ctx, run, { kind: 'mode', mode });
    }
    ctx.emit('task.updated', c.projectId, c.taskId);
    return { ok: true };
  });
}

/** For the worker that holds the run. */
export function ordersFor(ctx: Ctx, id: string, input: unknown): RunOrdersResponse {
  const req = RunOrdersRequest.parse(input);
  assertActor(ctx, req.as);
  const run = held(ctx, id, req.as, req.leaseToken);
  // Once it was asked to stop, nothing its person wanted before reaches it, however often it asks.
  if (run.cancelRequested) return { orders: [], cancelRequested: true };
  if (req.takesMore)
    ctx.db.tx(() => {
      const say = giveNext(ctx, run);
      if (say) order(ctx, run, { kind: 'say', ...say });
    });
  return {
    orders: ctx.db
      .all<{ n: number; doc: string }>(
        'SELECT n, doc FROM run_orders WHERE run_id = ? AND n > ? ORDER BY n',
        id,
        req.after,
      )
      .map((o) => ({ n: o.n, ...(JSON.parse(o.doc) as object) }) as RunOrder)
      // One that began it anew with an older app would not know what this is.
      .filter((o) => o.kind !== 'say' || req.takesMore),
    cancelRequested: false,
  };
}

// --- what the program of an AI offers

export function reportSetup(ctx: Ctx, agentId: string, input: unknown): { ok: true } {
  const setup = AgentSetup.parse(input);
  getAgent(ctx, agentId);
  const p = currentPrincipal();
  if (p && (p.kind !== 'agent' || p.agentId !== agentId))
    throw forbidden('only the agent itself can say what it offers');
  ctx.db.run(
    `INSERT INTO agent_setups (agent_id, doc) VALUES (?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET doc = excluded.doc`,
    agentId,
    JSON.stringify(setup),
  );
  if (setup.commands.length) itWorks(ctx, agentId);
  return { ok: true };
}

/** Names of a person's own commands are nobody else's business. */
export function getSetup(ctx: Ctx, agentId: string): AgentSetup {
  const p = currentPrincipal();
  if (p && p.developerId !== getAgent(ctx, agentId).developerId)
    throw forbidden('only its person can see this');
  return setupOf(ctx, agentId) ?? { own: false, modes: [], commands: [] };
}
