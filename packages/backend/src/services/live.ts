/**
 * (1.14.0) Answers while they are written. Held in memory only: a restart loses nothing, because
 * every report carries everything so far. What is left of an answer that ends without its worker
 * saying so is kept from here.
 */
import {
  type AnswerStep,
  type ChatPart,
  type ChatLive,
  MAX_STEPS,
  type ReportLiveRequest,
  type Run,
  redactSecrets,
  stepText,
} from '@ycs/protocol';
import { type Ctx, currentPrincipal, forbidden, iso } from '@ycs/storage';

type Kept = ChatLive & { seq: number; token: string };
const byServer = new WeakMap<Ctx['db'], Map<string, Kept>>();
const all = (ctx: Ctx) => {
  let m = byServer.get(ctx.db);
  if (!m) byServer.set(ctx.db, (m = new Map()));
  return m;
};

/** A command or an address can hold a credential. */
export const cleanSteps = (steps: AnswerStep[] = []) =>
  steps.map((s) => ({ ...s, text: redactSecrets(s.text).text.slice(0, 200) }));

/** `run` is held by the caller, which checked the lease. */
export function keepLive(ctx: Ctx, run: Run, req: ReportLiveRequest) {
  const before = all(ctx).get(run.id);
  if (!run.chatId || (before?.token === req.leaseToken && before.seq >= req.seq)) return;
  all(ctx).set(run.id, {
    runId: run.id,
    text: redactSecrets(req.text).text,
    thinking: redactSecrets(req.thinking).text,
    thinkingSeconds: req.thinkingSeconds,
    ...(req.steps ? { steps: cleanSteps(req.steps) } : {}),
    ...(req.now ? { now: cleanSteps([req.now])[0]! } : {}),
    at: iso(ctx),
    seq: req.seq,
    token: req.leaseToken,
  });
  // (1.25.0) With the answer so far, so that a page need not ask for it: one request less for every
  // step. The stream gives it to who may read the chat, and to no agent.
  ctx.emit(
    'chat.live',
    run.projectId,
    run.chatId,
    run.cancelRequested ? undefined : (liveOf(ctx, run.id) ?? undefined),
  );
}

/**
 * (1.19.0) What an answer that comes in parts does now, for those who only see that. The parts have
 * everything else.
 */
export function keepSteps(ctx: Ctx, run: Run, kind: ChatPart['kind'], more: AnswerStep[]) {
  const before = all(ctx).get(run.id);
  const steps = [...(before?.steps ?? []), ...cleanSteps(more)].filter(
    (s, i, a) => s.kind !== a[i - 1]?.kind || s.text !== a[i - 1]?.text,
  );
  all(ctx).set(run.id, {
    runId: run.id,
    text: kind === 'text' ? ' ' : '',
    thinking: kind === 'thinking' ? ' ' : '',
    thinkingSeconds: 0,
    steps: steps.slice(-MAX_STEPS),
    at: iso(ctx),
    seq: 0,
    token: '',
  });
}

/** Thinking is for people. An agent never reads it, its own or another's. */
export function peopleOnly() {
  if (currentPrincipal()?.kind === 'agent') throw forbidden('only people can read this');
}

export function liveOf(ctx: Ctx, runId: string | undefined): ChatLive | null {
  const l = runId && all(ctx).get(runId);
  if (!l) return null;
  const { seq: _s, token: _t, ...rest } = l;
  return rest;
}

/** (1.17.0) What it does right now, in a few words. Null when its worker has not said. */
export function currentStep(ctx: Ctx, runId: string): string | null {
  const l = all(ctx).get(runId);
  if (!l) return null;
  if (l.text) return 'Writing the answer';
  const step = l.now ?? l.steps?.at(-1);
  return step ? stepText(step) : l.thinking ? 'Thinking' : null;
}

export const dropLive = (ctx: Ctx, runId: string) => void all(ctx).delete(runId);
