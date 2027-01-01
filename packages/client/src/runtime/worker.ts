/**
 * Managed-run worker: claims runs for one agent, executes them with a provider executor in a
 * per-run scratch directory, keeps the lease alive, and performs every YCS write with keys derived
 * from the run (not the attempt), so a crash at any point never duplicates a side effect.
 * See docs/runtime.md.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type {
  EarlierChat,
  AgentSetup,
  PushJob,
  Run,
  RunBrief,
  RunCheckpoint,
  RunOutput,
  RunWorkspaceResult,
  ShowJob,
  Task,
  TaskDetail,
} from '@ycs/protocol';
import {
  evidenceAfter,
  LATE_FILES_MS,
  redactDeep,
  refKey,
  requiresFix,
  sameTestFailure,
  settledReview,
  taskAfter,
  testPassed,
  usageStateOf,
} from '@ycs/protocol';
import { Clones } from './clones';
import { type ChatFolder, bringFolder, keepFolder } from './chat-folder';
import { type ChatFiles, fetchChatFiles, withFileIds } from './chat-files';
import { Follower } from './follow/follow';
import type { AppReader } from './follow/reader';
import { sendMadeFiles } from './made-files';
import { type OwnQuestion, type OwnRight } from './own/agreed';
import { ownAnswer } from './own/answer';
import type { ProjectRules } from './own/program';
import { type Named, NamedPlaces, hasSecret, judge, readFileOf } from './own/named';
import { OwnTools } from './own/tools';
import { answerQuestion } from './question';
import { endLeftTrees, forgetTrees } from './process-tree';
import { SpentHere } from './spent';
import { howToLock } from './sandbox';
import { liveReporter } from './live';
import type { UsageReading } from './usage';
import { type YcsClient, YcsApiError } from '../index';
import {
  type ChatRights,
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
  buildNextPrompt,
  buildPrompt,
  buildRepairPrompt,
  spentAtLeast,
  spentTogether,
  buildWorkspacePrompt,
} from './executor';
import {
  type AllowedRepository,
  type Worktree,
  INSTRUCTION_ISOLATION,
  allowedRepository,
  assertPristine,
  captureAndCommit,
  checkoutStatus,
  defaultWorktreeRoot,
  detectConflicts,
  git,
  provisionWorktree,
  redact,
  removeWorktree,
  runTestsOnCommit,
  claudeSettingsOf,
  whatItBrings,
} from './repo';
import { watchWork, workOf } from './work';
import { cloneName, fetchBase, fetchCommit, hasCommit, pushChat } from './push';

export type WorkerPhase =
  'claimed' | 'executed' | 'acknowledged' | 'task_updated' | 'evidence' | 'reviewed' | 'replied';

export { workspaceProblem } from '@ycs/protocol';

export interface WorkerOptions {
  client: YcsClient;
  agentId: string;
  workerId: string;
  executor: Executor;
  /** Parent of per-run scratch directories (kept across attempts so provider sessions resume). */
  workRoot?: string;
  /** Parent of implement/review worktrees (default ~/.local/share/ycs/worktrees). */
  worktreeRoot?: string;
  /** (1.16.0) Where repositories nobody has here are cloned to. Only on a cloud computer. */
  cloneRoot?: string;
  /** For tests: how often those are brought up to date. */
  freshMs?: number;
  /** Test commands run under the OS sandbox where available (default true). */
  sandboxTests?: boolean;
  /** How often to look what an AI has changed so far. Only tests change it. */
  lookMs?: number;
  testTimeoutMs?: number;
  leaseSeconds?: number;
  /** How often a failing test goes back to the AI within a run (default 1; 0: never). */
  maxRepairs?: number;
  /** Stop after this many runs (default: run until aborted). */
  maxRuns?: number;
  /** Stop when nothing is claimable instead of waiting. */
  exitWhenIdle?: boolean;
  /** Between two questions for work: a person who wrote something waits this long at most. */
  idleMs?: number;
  /** While the server cannot be reached the wait doubles, up to this. */
  idleMaxMs?: number;
  /** How long the server may hold a request for work. Default 25, and 0 with `idleMs`. */
  waitSeconds?: number;
  /** After it could not start: how soon to look whether it can again. Longer each time. */
  againMs?: number;
  /** After an answer: how long since the last reading of what is used before the next. Default 60 s. */
  usageAfterAnswerMs?: number;
  /**
   * (1.19.0) What the person agreed to about their own setup, asked before each answer. Absent: every
   * answer is locked in, as before.
   */
  own?: {
    agreed: (right: OwnRight) => boolean | undefined;
    /** Asks them now. Resolves false when nobody can be asked. */
    ask: (q: OwnQuestion, signal: AbortSignal) => Promise<boolean>;
    /** Whether a newer version of its own app keeps its chats in a way that is not understood. */
    odd?: (yes: boolean) => void;
    /** Whether this computer has the internet. Looked at when an answer failed. */
    online?: () => Promise<boolean>;
  };
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** Test hook: throw to simulate the worker dying at this point (no cleanup, no completion). */
  onPhase?: (phase: WorkerPhase, run: Run) => void | Promise<void>;
}

export interface WorkerStats {
  claimed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  leaseLost: number;
  /** The server refused the worker's authority (runs switched off, credential revoked). */
  revoked: number;
  /** The backend was unreachable while finishing; the lease will expire and the run replays. */
  abandoned: number;
}

/** Thrown by onPhase in tests to emulate a process crash: the worker stops without reporting. */
export class SimulatedCrash extends Error {}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    // The listener goes with the timer: an idle worker sleeps thousands of times on one signal.
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener('abort', done);
  });

/**
 * Backend restarting, unreachable or failing internally: worth waiting for, never a reason to give
 * up on a run.
 */
export const isTransient = (e: unknown) =>
  e instanceof YcsApiError && (e.code === 'network_error' || e.status >= 500);

async function retrying<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  tries = 5,
  /** The longest wait between two tries, for one that never gives up. */
  maxMs = Infinity,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e) || i >= tries || signal?.aborted) throw e;
      const cap = Math.min(500 * 2 ** i, maxMs);
      await sleep(Math.round(cap * (0.5 + Math.random() * 0.5)), signal);
    }
  }
}

const isLeaseLost = (e: unknown) =>
  e instanceof YcsApiError &&
  // (1.15.0) Not found: the chat was deleted, and its runs with it.
  ((e.status === 409 && /lease_lost/.test(e.message)) ||
    (e.status === 404 && /\brun\b/.test(e.message)));

/**
 * The server refused this worker's authority outright (1.7.2): managed runs were switched off
 * (403) or the agent's credential was revoked (401). Terminal, unlike a network outage: the
 * executor is stopped and nothing more is committed, tested or submitted.
 */
export const isAuthorityRevoked = (e: unknown) =>
  e instanceof YcsApiError && (e.status === 401 || e.status === 403);

/**
 * A run hears only at a sign of life that it was stopped, and until then its AI works on and uses up
 * the plan. So it gives one this often, however long its lease is.
 */
const BEAT_MAX_MS = 10_000;
/** A request for work that ended after this long was being held. */
const HELD_MS = 5_000;
const MODELS_EVERY_MS = 6 * 3_600_000;
/** How much of the plan is used: often while that decides something, else now and then. */
const USAGE_SOON_MS = 5 * 60_000;
const USAGE_LATER_MS = 30 * 60_000;
/** An answer has used some of it: read anew, and not for every one of many answers in a row. */
const USAGE_AFTER_ANSWER_MS = 60_000;
/** The person may be signing in at this moment. */
const AGAIN_MS = 20_000;
const AGAIN_MAX_MS = 5 * 60_000;
/** Answers of the AI's own program that may be under way: most of them wait for their person. */
const OWN_AT_ONCE = 6;
type FollowsFor = Pick<
  WorkerOptions,
  'client' | 'agentId' | 'workerId' | 'own' | 'workRoot' | 'worktreeRoot' | 'cloneRoot'
>;
/** Which file each name in an answer means. It stays on this computer. */
const placesOf = (o: Pick<WorkerOptions, 'workRoot'>) =>
  new NamedPlaces(join(o.workRoot ?? join(tmpdir(), 'ycs-runs'), 'named'));

const followerOf = (
  o: FollowsFor,
  reader: AppReader,
  signal: AbortSignal,
  log: (line: string) => void,
) =>
  new Follower({
    ...{ client: o.client, agentId: o.agentId, workerId: o.workerId, reader, signal, log },
    agreed: () => o.own?.agreed('follow') === true,
    places: placesOf(o),
    ours: [
      o.workRoot ?? join(tmpdir(), 'ycs-runs'),
      o.worktreeRoot ?? defaultWorktreeRoot(),
      ...(o.cloneRoot ? [o.cloneRoot] : []),
    ],
    ...(o.own?.odd ? { odd: o.own.odd } : {}),
  });

/** (1.19.0) The chats of its own app from before its person switched them on. */
export async function earlierChats(
  o: FollowsFor & Pick<WorkerOptions, 'executor'>,
): Promise<EarlierChat[]> {
  const reader = o.own?.agreed('follow') ? o.executor.chats?.() : undefined;
  if (!reader) return [];
  try {
    return await followerOf(o, reader, AbortSignal.timeout(60_000), () => {}).earlier();
  } finally {
    reader.close?.();
  }
}

/** The provider could not be reached when it was asked whether it makes pictures. */
const DRAWS_AGAIN_MS = 10 * 60_000;

/** A failing test goes back to the session that made the change this often, within the run. */
const MAX_REPAIRS = 1;

export async function runWorker(o: WorkerOptions): Promise<WorkerStats> {
  const stats: WorkerStats = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    leaseLost: 0,
    revoked: 0,
    abandoned: 0,
  };
  const as = { kind: 'agent' as const, id: o.agentId };
  const leaseSeconds = o.leaseSeconds ?? 120;
  const log = o.log ?? (() => {});
  const idleMin = o.idleMs ?? 1_500;
  const idleMax = o.idleMaxMs ?? 30_000;
  let idle = idleMin;
  const waitSeconds = o.exitWhenIdle ? 0 : (o.waitSeconds ?? (o.idleMs === undefined ? 25 : 0));
  // First of all: a worker that was killed here may have left its provider's program running.
  const trees = join(o.workRoot ?? join(tmpdir(), 'ycs-runs'), 'children');
  await endLeftTrees(trees, log);
  const codeOk = !!(await o.executor.locksCode?.());
  if (o.executor.locksCode && !codeOk) log(howToLock());
  const closes = (await o.executor.closes?.()) ?? false;
  // The models of this person's plan, so that they can choose. Nothing waits for the answer.
  const over = new AbortController();
  const listModels = async () => {
    const models = await o.executor.models?.(over.signal);
    if (models && !over.signal.aborted) await o.client.reportModels(o.agentId, { models });
  };
  let draws: boolean | null = false;
  let sawDraws = 0;
  const seeDraws = async () => {
    sawDraws = Date.now();
    draws = (await o.executor.draws?.(over.signal)) ?? null;
  };
  const refreshModels = () =>
    listModels().catch((e: unknown) => log(`models not listed (${(e as Error).message})`));
  void refreshModels();
  await seeDraws();
  const relist = setInterval(() => {
    signedOut = false;
    void refreshModels();
    void seeDraws();
  }, MODELS_EVERY_MS);
  relist.unref?.();
  /** One reading at a time, and when the last one began. */
  let readingUsage = false;
  let usageReadAt = 0;
  const usageIn = (ms: number) => {
    clearTimeout(usageTimer);
    usageTimer = setTimeout(() => void readUsage(), ms);
    usageTimer.unref?.();
  };
  const readUsage = async () => {
    let soon = true;
    readingUsage = true;
    usageReadAt = Date.now();
    try {
      const usage = await o.executor.usage?.(over.signal);
      if (usage && !over.signal.aborted) {
        const r = await o.client.reportUsage(o.agentId, { ...usage, source: 'observed' });
        soon = r.usage.state !== 'ok';
      }
    } catch (e) {
      log(`usage not read (${(e as Error).message})`);
    }
    readingUsage = false;
    if (over.signal.aborted) return;
    usageIn(soon ? USAGE_SOON_MS : USAGE_LATER_MS);
  };
  let usageTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Most programs say how much is used only when they are asked, so the five hours would be as they
   * were before the answer for up to half an hour. The reading asks no model and uses nothing.
   */
  const usageAfterAnswer = () => {
    if (!o.executor.usage || readingUsage || over.signal.aborted) return;
    const every = o.usageAfterAnswerMs ?? USAGE_AFTER_ANSWER_MS;
    usageIn(Math.max(0, usageReadAt + every - Date.now()));
  };
  /**
   * It is signed out or not installed. The server gives its chats to others until something shows that
   * it works: how much of the plan is used is known only to one that is signed in.
   */
  let againTimer: ReturnType<typeof setTimeout> | undefined;
  const lookAgain = (ms = o.againMs ?? AGAIN_MS) => {
    clearTimeout(againTimer);
    againTimer = setTimeout(() => {
      void (async () => {
        const usage = await o.executor.usage?.(over.signal);
        if (usage) return o.client.reportUsage(o.agentId, { ...usage, source: 'observed' });
        // Not every plan has numbers.
        if (!o.executor.usage || o.executor.modelsSignedIn) {
          const models = await o.executor.models?.(over.signal);
          if (models) return o.client.reportModels(o.agentId, { models });
        }
        return null;
      })()
        .catch(() => null)
        .then((works) => {
          if (!works && !over.signal.aborted) lookAgain(Math.min(ms * 1.5, AGAIN_MAX_MS));
        });
    }, ms);
    againTimer.unref?.();
  };
  if (o.executor.usage) void readUsage();
  const { own } = o.executor;
  const places = placesOf(o);
  places.tidy();
  const spentHere = new SpentHere(
    join(o.workRoot ?? join(tmpdir(), 'ycs-runs'), 'spent'),
    o.agentId,
  );
  spentHere.tidy();
  const tools = new OwnTools();
  /** The modes that ask nothing any more, as the program last named them. */
  let unasked = new Set<string>();
  /** The mode that it begins with when its person chose none here. */
  let begins: string | undefined;
  let askedOnce = false;
  const tellSetup = (setup: AgentSetup) => {
    unasked = new Set(setup.modes.flatMap((m) => (m.unasked ? [m.id] : [])));
    begins = setup.mode;
    // Refused on this computer, or nobody answered: then it asks, and the menu says what holds.
    const yes = o.own?.agreed('unasked') ?? (askedOnce ? false : undefined);
    const asks =
      begins && unasked.has(begins) && yes === false
        ? setup.modes.find((m) => !m.unasked)?.id
        : undefined;
    o.client
      .reportSetup(o.agentId, asks ? { ...setup, mode: asks } : setup)
      .catch((e: unknown) => log(`setup not reported (${(e as Error).message})`));
  };
  const beginsUnasked = () => {
    if (askedOnce || !begins || !unasked.has(begins) || o.own?.agreed('unasked') !== undefined)
      return false;
    return (askedOnce = true);
  };
  let ownNow: boolean | undefined;
  /** They are signed in only for the answers that are locked in. Then it stays with those. */
  let signedOut = false;
  /** They can agree, or change their mind, at any time. */
  const mayOwn = () => {
    const may = !!own && o.own?.agreed('setup') === true && !signedOut;
    if (may !== ownNow) {
      ownNow = may;
      if (!may) tellSetup({ own: false, modes: [], commands: [] });
      else {
        tellSetup({ own: true, modes: [], commands: [] });
        void own
          .setup(over.signal)
          .then((s) => {
            if (!s || over.signal.aborted) return;
            signedOut = !s.own;
            if (s.own) tellSetup(s);
            else log('not signed in with their own setup; its answers are locked in');
          })
          .catch((e: unknown) => log(`setup not read (${(e as Error).message})`));
      }
    }
    return may;
  };
  /** A request for work that is held would bring it as it was agreed before. */
  let asking = new AbortController();
  const watching =
    own && o.own
      ? setInterval(() => {
          const before = ownNow;
          if (mayOwn() !== before && before !== undefined) asking.abort();
        }, 500)
      : undefined;
  watching?.unref();
  const going = new Set<Promise<void>>();
  /** For each run that is held here: a sign of life now, if the last one is not recent. */
  const holding = new Set<() => Promise<void>>();
  /** A file that an answer only named, and that its person wants to see. */
  const show = async ({ runId, partId, refId }: ShowJob) => {
    const key = refKey(partId, refId);
    const say = (state: 'ask' | 'gone' | 'refused', why?: string) =>
      o.client.reportRefs(runId, { as, refs: [{ partId, refId, state, ...(why ? { why } : {}) }] });
    const path = places.read(runId)[key];
    const v = path ? judge(path, { workdir: dirname(path), since: Infinity }) : undefined;
    if (!v || v.state === 'gone' || v.state === 'none') return say('gone');
    if (v.state === 'refused') return say('refused', v.why);
    if (v.state === 'changed') return say('gone'); // never: it is no repository here
    const bytes = readFileOf(v.path);
    if (!bytes) return say('refused', 'This computer does not let Agentycs read it.');
    if (hasSecret(bytes)) return say('refused', 'It has a password or key in it.');
    try {
      const run = { id: runId, agent: as };
      return await o.client.keepMadeFile(run, basename(v.path), bytes, '', [key]);
    } catch (e) {
      if (isTransient(e)) throw e; // it is given out again
      return say('refused', (e as Error).message.slice(0, 300));
    }
  };
  const clones = o.cloneRoot
    ? new Clones({
        ...{ client: o.client, agentId: o.agentId, root: o.cloneRoot, log },
        trees: o.worktreeRoot ?? defaultWorktreeRoot(),
      })
    : undefined;
  if (!o.exitWhenIdle) clones?.keep(over.signal, o.freshMs);
  const chats = o.own && !o.exitWhenIdle ? o.executor.chats?.() : undefined;
  const follower =
    chats &&
    followerOf(o, chats, AbortSignal.any([over.signal, ...(o.signal ? [o.signal] : [])]), log);
  const following = follower
    ?.run()
    .catch((e: unknown) => log(`its own chats are not shown (${(e as Error).message})`));
  /** The push under way. Answers do not wait for it, except the next one of the same chat. */
  let pushing: { chatId: string; done: Promise<void> } | undefined;
  try {
    return await work();
  } finally {
    await clones?.close();
    clearInterval(relist);
    clearTimeout(usageTimer);
    clearTimeout(againTimer);
    if (follower) {
      let limit: NodeJS.Timeout | undefined;
      const long = new Promise<void>((r) => (limit = setTimeout(r, 4_000)));
      await Promise.race([follower.marked(), long]).finally(() => clearTimeout(limit));
    }
    over.abort();
    clearInterval(watching);
    await following;
    await o.executor.close?.();
    tools.close();
    forgetTrees(trees);
  }

  function push(job: PushJob) {
    const before = pushing?.done;
    pushing = {
      chatId: job.chatId,
      done: (async () => {
        await before;
        const entry = allowedRepository(nameHere(o, job.projectId, job.repository));
        // Another computer of the same AI has it.
        if (!(await hasCommit(entry, job.commit))) return;
        const t = await o.client.pushToken(job.runId, { as, purpose: 'push' });
        const r = await pushChat(entry, job, t);
        await retrying(() => o.client.reportPush(job.runId, { as, ...r }), o.signal);
        log(
          `${job.runId}: ${'pushed' in r ? `pushed to ${t.branch}` : `not pushed (${r.problem})`}`,
        );
      })().catch((e: unknown) => log(`${job.runId}: not pushed (${redact((e as Error).message)})`)),
    };
  }

  async function work() {
    try {
      return await loop();
    } finally {
      await Promise.all(going);
      await pushing?.done;
    }
  }
  async function loop() {
    let revoked = false;
    let failure: { e: unknown } | undefined;
    while (!o.signal?.aborted && !failure && !revoked) {
      if (o.maxRuns !== undefined && stats.claimed >= o.maxRuns) break;
      let run: Run | null;
      let job: PushJob | undefined;
      let brief: RunBrief | undefined;
      let wanted: ShowJob | undefined;
      const asked = Date.now();
      if (going.size >= OWN_AT_ONCE) await Promise.race(going);
      if (over.signal.aborted) break;
      if (draws === null && Date.now() - sawDraws > DRAWS_AGAIN_MS) void seeDraws();
      asking = new AbortController();
      try {
        // After sleep, or without the server for longer than a lease lasts, it would give out the
        // answers that wait here again, also to this worker: they say first that they are held.
        await Promise.all([...holding].map((fresh) => fresh()));
        // Before it gives out more: a run that is past its budget by this need not be given out.
        await spentHere.tell((id, it) => o.client.reportSpent(id, { as, ...it }), isTransient);
        ({
          run,
          push: job,
          brief,
          show: wanted,
        } = await o.client.claimRun(
          {
            as,
            workerId: o.workerId,
            leaseSeconds,
            can: [
              'files',
              'push',
              'brief',
              ...(closes ? ['questions'] : []),
              ...(draws ? ['pictures'] : []),
              ...(mayOwn() ? ['own'] : []),
              ...(own ? ['show'] : []),
            ],
            ...(waitSeconds ? { waitSeconds } : {}),
          },
          AbortSignal.any([asking.signal, ...(o.signal ? [o.signal] : [])]),
        ));
        idle = idleMin;
      } catch (e) {
        if (asking.signal.aborted && !o.signal?.aborted) continue;
        if (revoked) break;
        if (!isTransient(e)) throw e;
        // Something on the way ends requests that take long: that is no trouble with the server.
        if (waitSeconds && Date.now() - asked > HELD_MS) continue;
        // A lost claim response is harmless: that lease expires and the run is reclaimed.
        log(`backend unavailable (${(e as Error).message}); waiting`);
        if (o.exitWhenIdle && o.maxRuns === undefined) break;
        await sleep(idle, o.signal);
        idle = Math.min(idle * 2, idleMax);
        continue;
      }
      if (job) push(job);
      if (wanted)
        void show(wanted).catch((e: unknown) =>
          log(`a file was not shown (${(e as Error).message})`),
        );
      if (!run) {
        if (o.exitWhenIdle) {
          if (!going.size) break;
          await Promise.race(going);
          continue;
        }
        if (job || wanted) continue;
        // A server from before 1.16.0 answers at once.
        await sleep(idleMin - (Date.now() - asked), o.signal);
        continue;
      }
      stats.claimed++;
      // Not for longer than its lease lasts, when GitHub hangs.
      if (run.chatId && run.chatId === pushing?.chatId)
        await Promise.race([pushing.done, sleep((leaseSeconds * 1000) / 2, o.signal)]);
      log(`claimed ${run.id} (attempt ${run.attempts}/${run.maxAttempts})`);
      // They have changed their mind since it was asked for.
      if (run.own && !mayOwn()) delete run.own;
      const one = run;
      const told = brief;
      const answered = async () => {
        const outcome = await processRun(
          o,
          one,
          told,
          leaseSeconds,
          log,
          { refreshModels, couldNotStart: () => lookAgain() },
          codeOk,
          !!draws,
          {
            tools,
            tellSetup,
            isUnasked: (m) => unasked.has(m),
            beginsUnasked,
            follower,
            clones,
            places,
            holding,
            spentHere,
          },
        );
        stats[outcome]++;
        usageAfterAnswer();
        return outcome;
      };
      if (run.own && own) {
        // It may wait for its person for hours. Other chats do not.
        const p: Promise<void> = answered()
          .then((outcome) => {
            if (outcome === 'revoked') revoked = true;
          })
          .catch((e: unknown) => {
            failure ??= { e };
          })
          .finally(() => going.delete(p));
        going.add(p);
      } else if ((await answered()) === 'revoked') revoked = true;
      if (revoked) {
        log('authorization revoked by the server; worker stopping');
        break;
      }
    }
    if (failure) throw failure.e;
    return stats;
  }
}

const nameHere = (o: WorkerOptions, projectId: string, repository: string) =>
  o.cloneRoot ? cloneName(projectId, repository) : repository;

/**
 * The checkout that a run works from: one its person allowed, or on a cloud computer a clone of ours.
 * That one is brought up to date for the first answer of a chat, and goes on without GitHub.
 */
async function repositoryOf(
  o: WorkerOptions,
  run: Run,
  leaseToken: string,
  clones: Clones | undefined,
): Promise<AllowedRepository> {
  const { repository, baseRef } = run.workspace!;
  if (!clones) return allowedRepository(repository);
  let have: AllowedRepository | undefined;
  try {
    have = allowedRepository(nameHere(o, run.projectId, repository));
    clones.used(run.projectId, repository);
    if (baseRef || clones.isNew(have)) return have;
  } catch {
    // Its first use here.
  }
  try {
    const as = { kind: 'agent' as const, id: o.agentId };
    return await clones.bring(run.projectId, repository, () =>
      o.client.pushToken(run.id, { as, purpose: 'clone', leaseToken }),
    );
  } catch (e) {
    // Only when nobody answered. A refusal is one.
    if (have && !(e instanceof YcsApiError && !isTransient(e))) return have;
    throw e instanceof YcsApiError && !isTransient(e)
      ? new ExecutorError('forbidden', e.message)
      : e;
  }
}

/** The branch a run starts from, when another computer made it. */
async function baseFromGithub(
  o: WorkerOptions,
  entry: AllowedRepository,
  run: Run,
  leaseToken: string,
  signal: AbortSignal,
): Promise<'here' | 'gone' | 'elsewhere'> {
  const as = { kind: 'agent' as const, id: o.agentId };
  for (const until = Date.now() + 60_000; ; await sleep(500, signal))
    try {
      const t = await o.client.pushToken(run.id, { as, purpose: 'fetch', leaseToken });
      return (await fetchBase(entry, run.workspace!.baseRef!, t)) ? 'here' : 'gone';
    } catch (e) {
      if (!(e instanceof YcsApiError) || isTransient(e)) throw e;
      // The other computer is still pushing it.
      if (/push_waiting/.test(e.message) && Date.now() < until && !signal.aborted) continue;
      return 'elsewhere';
    }
}

async function processRun(
  o: WorkerOptions,
  run: Run,
  /** With it, the server also does what follows from the answer. An older one sends none. */
  brief: RunBrief | undefined,
  leaseSeconds: number,
  log: (l: string) => void,
  {
    refreshModels,
    couldNotStart,
  }: { refreshModels: () => Promise<void>; couldNotStart: () => void },
  codeOk: boolean,
  draws: boolean,
  setup: {
    tools: OwnTools;
    tellSetup: (s: AgentSetup) => void;
    isUnasked: (mode: string) => boolean;
    /** Once: it begins with such a mode by its person's own settings, and they were not asked yet. */
    beginsUnasked: () => boolean;
    follower: Follower | undefined;
    clones: Clones | undefined;
    places: NamedPlaces;
    holding: Set<() => Promise<void>>;
    spentHere: SpentHere;
  },
): Promise<'succeeded' | 'failed' | 'cancelled' | 'leaseLost' | 'revoked' | 'abandoned'> {
  const as = { kind: 'agent' as const, id: o.agentId };
  const token = run.lease!.token!;
  const ac = new AbortController();
  /** The agent reached its limit: only the provider is stopped, and what it changed is saved. */
  const limit = new AbortController();
  /** (1.20.0) The same, because its person is asked first. */
  const pause = new AbortController();
  let lost = false;
  let revoked = false;
  let cancelRequested = !!run.cancelRequested;
  let timeoutExceeded = false;
  let budgetExceeded = false;
  let checkpoint: Omit<RunCheckpoint, 'at'> = { ...run.checkpoint };
  delete (checkpoint as { at?: string }).at;

  /** How long each step took that a person waits for, in the log. */
  let since = performance.now();
  let took: string[] = [];
  const step = (name: string) => {
    const now = performance.now();
    took.push(`${name} ${Math.round(now - since)}`);
    since = now;
  };
  const tookAll = (what: string) => {
    log(`${run.id}: ${what} (ms: ${took.join(', ')})`);
    took = [];
  };
  /** Until then nobody else can have the run, so there is no need to ask. */
  const leaseMs = leaseSeconds * 750;
  let heldUntil = Date.now() + leaseMs;
  /**
   * (1.26.0) What the provider said the run's answers used, those of earlier attempts too. It goes with
   * every sign of life, not only with the end: a run over its budget is stopped before others see that
   * it is done. And it is kept on this computer until the server has it (`SpentHere`).
   */
  const spentNow = setup.spentHere.attempt(run.id, token);
  /** The server may not know yet what attempts before this one used. */
  const untold = spentNow.before();
  let spent = spentAtLeast(run.usage, untold);
  /** What went with the end of the run. */
  let reported = spent;
  const used = () => {
    reported = spent;
    return spent ? { usage: spent } : {};
  };
  const beat = async (extra?: Omit<RunCheckpoint, 'at'>, required = !!extra) => {
    if (extra) checkpoint = { ...checkpoint, ...extra };
    const asked = Date.now();
    try {
      const r = await o.client.runHeartbeat(run.id, {
        as,
        leaseToken: token,
        leaseSeconds,
        // Redacted before it leaves this machine; the backend redacts again on storage (1.7.0).
        ...(extra ? { checkpoint: redactDeep(checkpoint) } : {}),
        ...(spent ? { usage: spent } : {}),
      });
      heldUntil = asked + leaseMs;
      if (r.timeoutExceeded) {
        timeoutExceeded = true;
        ac.abort();
      }
      if (r.budgetExceeded) {
        budgetExceeded = true;
        ac.abort();
      }
      if (r.cancelRequested && !cancelRequested) {
        cancelRequested = true;
        ac.abort();
      }
      if (r.limitReached) limit.abort();
      if (r.pause) pause.abort();
    } catch (e) {
      if (isLeaseLost(e) || isAuthorityRevoked(e)) {
        lost = true;
        revoked ||= isAuthorityRevoked(e);
        ac.abort();
      } else if (required) throw e; // a checkpoint, or an answer needed before a side effect
      // A missed plain heartbeat is retried at the next interval; the lease has slack for it.
    }
  };
  // Throws when the server did not answer: then no work is asked for either.
  const fresh = async () => {
    if (!lost && Date.now() - (heldUntil - leaseMs) > (leaseSeconds * 1000) / 3)
      await beat(undefined, true).catch((e: unknown) => {
        if (isTransient(e)) throw e;
      });
  };
  setup.holding.add(fresh);
  // Stopping the worker (Ctrl-C, SIGTERM) stops the provider too. The run is left to lease expiry,
  // like a crash, and the next worker resumes the checkpointed provider session.
  let stopping = false;
  const onStop = () => {
    stopping = true;
    ac.abort();
  };
  o.signal?.addEventListener('abort', onStop, { once: true });
  if (o.signal?.aborted) onStop(); // it arrived while the claim was in flight
  const timer = setInterval(() => void beat(), Math.min((leaseSeconds * 1000) / 3, BEAT_MAX_MS));
  timer.unref?.();
  const phase = async (p: WorkerPhase) => {
    await o.onPhase?.(p, run);
    if (lost) throw new ExecutorError('worker_lost', 'lease lost');
  };
  // Asked of the server, not assumed from the last heartbeat: before anything is committed or
  // agent-written tests are started, the lease must still be held (1.7.2) and not cancelled. No
  // answer is not a yes: after a few tries the attempt is left to lease expiry and replay.
  const stillHeld = async (ask = !brief) => {
    // The end of an answer in a chat is one request, which is refused without the lease.
    if (!lost && (ask || Date.now() >= heldUntil))
      await retrying(() => beat(undefined, true), ac.signal);
    if (lost)
      throw new ExecutorError('worker_lost', revoked ? 'authorization revoked' : 'lease lost');
  };
  const authorized = async (ask?: boolean) => {
    await stillHeld(ask);
    // A cancellation acknowledged by now must not end in a commit or a completed task.
    if (cancelRequested) throw new ExecutorError('cancelled', 'cancel requested');
  };

  const onSession = (sid: string) => {
    // Best effort: if this early checkpoint is lost, the session id is saved again with the
    // output. Never let it become an unhandled rejection (that would kill the worker).
    if (sid !== checkpoint.providerSessionId)
      beat({ providerSessionId: sid, step: 0, ...isolation }).catch(() => {});
  };
  // Durable before any side effect: a crash from here on replays, never re-executes.
  const saveOutput = async (
    sessionId: string | undefined,
    provider: string,
    output: RunOutput,
    workspace?: RunWorkspaceResult,
  ) => {
    const saved = beat({
      ...(sessionId ? { providerSessionId: sessionId, ...isolation } : {}),
      step: 1,
      note: `executed by ${provider}`,
      provider,
      output,
      ...(workspace ? { workspace } : {}),
    });
    // A chat's answer is kept here too until it is reported: the server may be away just now, and
    // the model is not asked twice for what it has said. Redacted like the copy the server keeps.
    // Any other run waits below until the server has it, which also fences a worker that is late.
    if (brief)
      try {
        mkdirSync(workRoot, { recursive: true });
        writeFileSync(
          resultFile,
          JSON.stringify({ runId: run.id, checkpoint: redactDeep(checkpoint) }),
          { mode: 0o600 },
        );
      } catch (e) {
        log(`${run.id}: the answer was not kept on this computer (${(e as Error).message})`);
      }
    // The answer itself follows at once and says the same. It may even be there first.
    if (brief) return void saved.catch(() => {});
    await saved;
    if (lost) throw new ExecutorError('worker_lost', 'lease lost');
  };

  const onUsage = (usage: UsageReading) => {
    o.client
      .reportUsage(o.agentId, { ...usage, source: 'observed' })
      // At the limit, the answer to the next sign of life is to save and stop: ask at once.
      .then(() => (usageStateOf(usage).state === 'limited' ? beat() : undefined))
      .catch(() => {}); // the provider's own refusal still ends the run
  };
  let model: string | undefined;
  const live = liveReporter(async (a, seq) => {
    try {
      const r = await o.client.reportLive(run.id, { ...a, as, leaseToken: token, seq });
      if (r.cancelRequested && !cancelRequested) await beat();
      return true;
    } catch (e) {
      // A server from before 1.14.0 has no such address. Anything else may pass.
      return !(e instanceof YcsApiError && e.status === 404);
    }
  });
  /** How the answer was made, for the end of a chat's run. */
  const trace = (finished: boolean) => {
    if (!run.chatId) return {};
    const { text, ...rest } = ownText ? { text: ownText() } : (live.last() ?? {});
    const t = {
      ...rest,
      ...(finished || !text ? {} : { text }),
      ...(model ? { model } : {}),
      ...(notKept.length ? { notKept } : {}),
    };
    return Object.keys(t).length ? { trace: t } : {};
  };
  /** The files that it names. */
  let named: Named | undefined;
  /** What there is of an answer of its own program. */
  let ownText: (() => string) | undefined;
  const workRoot = o.workRoot ?? join(tmpdir(), 'ycs-runs');
  // A chat keeps its folders, because its program may stay for the next message.
  const place = run.chatId ? `${run.chatId}-${o.agentId}` : run.id;
  const filesDir = join(workRoot, `${place}-files`);
  const outDir = join(workRoot, `${place}-out`);
  /** An answer that the server does not have yet. */
  const resultFile = join(workRoot, `${place}-result.json`);
  try {
    const kept = JSON.parse(readFileSync(resultFile, 'utf8')) as {
      runId: string;
      checkpoint: Omit<RunCheckpoint, 'at'>;
    };
    // The server was away when it was done, and this worker stopped or died before it was back.
    if (kept.runId === run.id && kept.checkpoint.output && !checkpoint.output) {
      checkpoint = { ...checkpoint, ...kept.checkpoint };
      log(`${run.id}: its answer was kept on this computer`);
    } else if (kept.runId !== run.id) rmSync(resultFile, { force: true });
  } catch {
    // None, or one that was cut off as it was written: the model is asked.
    rmSync(resultFile, { force: true });
  }
  let notKept: string[] = [];
  let over = false;
  /** For what ends an answer: tried until the server is back, at most this far apart. */
  const patient = [Infinity, o.idleMaxMs ?? 30_000] as const;
  /** A chat without a repository: the files that it works with. */
  const workdir = join(workRoot, place);
  let folder: ChatFolder | undefined;
  /** Puts a checkout there for the next new chat, once nobody waits for this answer. */
  let taken: (() => unknown) | undefined;
  /** What it made for the person, and what the next answer goes on with, also when it was cut off. */
  const keepMade = async () => {
    if (!run.chatId) return;
    const kept = run.workspace
      ? undefined
      : retrying(
          () => keepFolder(o.client, run, workdir, token, folder?.known),
          // Asked to stop is no reason to lose them.
          o.signal,
          ...patient,
        ).catch((e: unknown) => {
          if (isTransient(e) || isLeaseLost(e) || isAuthorityRevoked(e)) throw e;
          // Trying again would end the same way, and the answer matters more.
          notKept = [...new Set([...notKept, 'The files it worked with.'])];
          log(`${run.id}: its folder was not kept (${(e as Error).message})`);
        });
    kept?.catch(() => {}); // awaited below
    const left = await sendMadeFiles(o.client, run, outDir, token, (p) => !!named?.has(p));
    notKept = [...new Set([...notKept, ...left])];
    await kept;
  };
  type Asked = Omit<
    ExecuteInput,
    'run' | 'signal' | 'onSession' | 'onUsage' | 'onSpent' | 'onLive' | 'onModel'
  >;
  const execute = (input: Asked): Promise<ExecuteResult> =>
    guarded((signal) => {
      const before = spent;
      return o.executor.execute({
        ...(run.model ? { model: run.model } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        ...input,
        run,
        signal,
        onSession,
        onSpent: (so) => {
          spent = spentAtLeast(spent, spentTogether(before, so))!;
          try {
            spentNow.keep(spent);
          } catch (e) {
            log(`${run.id}: what it used was not kept here (${(e as Error).message})`);
          }
        },
        // These can be stopped without losing work: a chat saves its changes, a run in a repository
        // and a plan go on in their session, among their files. The server says which are stopped.
        // Any other task may move to another agent at the limit, from under its run.
        ...(run.chatId || (!run.question && (run.workspace || run.mode === 'plan'))
          ? { onUsage }
          : {}),
        ...(run.chatId ? { onLive: live.update, onModel: (m: string) => void (model = m) } : {}),
      });
    });
  const guarded = async <T>(answer: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const remainingMs = run.deadlineAt
      ? Math.max(1, Date.parse(run.deadlineAt) - Date.now())
      : null;
    const deadlineSignal = remainingMs !== null ? AbortSignal.timeout(remainingMs) : undefined;
    const signal = AbortSignal.any([
      ac.signal,
      limit.signal,
      pause.signal,
      ...(deadlineSignal ? [deadlineSignal] : []),
    ]);
    step('rest');
    tookAll('its AI begins');
    try {
      return await answer(signal).finally(() => (since = performance.now()));
    } catch (e) {
      // The model is gone: the app's own answers instead, and the list is read again.
      if (e instanceof ExecutorError && e.model === 'unknown' && run.model && !signal.aborted) {
        log(`${run.id}: model ${run.model} is not available; using the default`);
        void refreshModels();
        delete run.model;
        delete run.effort;
        return guarded(answer);
      }
      // Work nobody waits for is not begun again after it hung once: that is the same wait again.
      if (
        e instanceof ExecutorError &&
        e.kind === 'error' &&
        !run.chatId &&
        /^timed out after /.test(e.message) &&
        !signal.aborted
      )
        throw new ExecutorError('timeout', e.message);
      if (timeoutExceeded || (deadlineSignal?.aborted && !ac.signal.aborted))
        throw new ExecutorError(
          'timeout',
          `execution timeout exceeded (deadline ${run.deadlineAt})`,
        );
      if (budgetExceeded)
        throw new ExecutorError('budget_exceeded', 'resource or spending budget exceeded');
      if (limit.signal.aborted && !ac.signal.aborted)
        throw new ExecutorError('usage_limit', 'stopped at its limit');
      if (pause.signal.aborted && !ac.signal.aborted)
        throw new ExecutorError('overlap', 'a teammate’s AI changed the same lines');
      throw e;
    }
  };
  /** (1.19.0) By the AI's own program, with its person's setup. */
  const answerOwn = async (
    dir: string,
    files: ChatFiles | null,
    {
      stays,
      trusted,
      ...theirs
    }: {
      stays: boolean;
      trusted: boolean;
      rules?: ProjectRules;
      startsAsking?: boolean;
      beside?: boolean;
      theirs?: boolean;
    },
  ): Promise<ExecuteResult> => {
    const { mode: wanted, others } = run.own!;
    const allowed = async () =>
      o.own!.agreed('unasked') === true ||
      (await o.own!.ask({ right: 'unasked' }, AbortSignal.any([ac.signal, limit.signal])));
    const unasked =
      !others && (wanted ? setup.isUnasked(wanted) : setup.beginsUnasked())
        ? await allowed()
        : o.own!.agreed('unasked') === true;
    // Its own app keeps this answer with its chats: it is not one of those to show.
    const apart = <T>(answer: (session: (id: string) => void) => Promise<T>) =>
      setup.follower
        ? setup.follower.during(
            dir,
            { project: run.projectId, repository: run.workspace?.repository ?? null },
            answer,
          )
        : answer(() => {});
    const res = await apart((known) =>
      guarded((signal) => {
        if (checkpoint.own && checkpoint.providerSessionId) known(checkpoint.providerSessionId);
        // The program tells only of another one. In a copy, that one is still its person's.
        else if (run.own!.session && !theirs.beside) known(run.own!.session);
        const a = ownAnswer({
          client: o.client,
          program: o.executor.own!,
          tools: setup.tools,
          run,
          token,
          files,
          workdir: dir,
          out: outDir,
          scratch: join(workRoot, `${place}-own`),
          places: setup.places,
          // What its folder has by now is not of its making, unless it was begun before.
          since: run.attempts > 1 ? Date.parse(run.createdAt) : Date.now(),
          stays,
          trusted,
          ...theirs,
          unasked,
          draws,
          session: checkpoint.own ? checkpoint.providerSessionId : undefined,
          signal,
          ...(o.own?.online ? { online: o.own.online } : {}),
          onCancel: () => void (cancelRequested || beat()),
          onSession: (sid) => {
            known(sid);
            if (sid !== checkpoint.providerSessionId || !checkpoint.own)
              beat({ providerSessionId: sid, step: 0, own: true }).catch(() => {});
          },
          onUsage,
          onModel: (m) => void (model = m),
          onSetup: setup.tellSetup,
          log,
        });
        ownText = a.text;
        named = a.named;
        return a.go();
      }),
    );
    checkpoint.own = true;
    said = res.said;
    return {
      provider: res.provider,
      output: res.output,
      ...(res.session ? { sessionId: res.session } : {}),
    };
  };
  /** A chat that began in the AI's own app goes on in its folder, if its person wants that. */
  const goesOnThere = async () => {
    const session = run.own?.session;
    const at = session && (await setup.follower?.theirs(session));
    if (!at) return undefined;
    const may =
      existsSync(at.folder) &&
      (o.own!.agreed('folder') ??
        (await o.own!.ask({ right: 'folder', folder: at.folder }, ac.signal)));
    if (may) return at;
    // In a copy of the repository there is no such session: it is told what was written.
    delete run.own!.session;
    return undefined;
  };
  /** Whether what this repository brings may run here. Its person is asked once for each state of it. */
  const trusts = async (
    entry: AllowedRepository,
  ): Promise<{ trusted: boolean; rules?: ProjectRules; startsAsking?: boolean }> => {
    const { repository, baseRef } = run.workspace!;
    const at = await git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], entry.path, {
      allowExit: [1, 128],
    });
    const ref = at.trim() || entry.baseBranch;
    const brings = await whatItBrings(entry, ref);
    if (!brings) return { trusted: true };
    const right: OwnRight = `trust:${run.projectId}/${repository}:${brings.hash}`;
    const trusted =
      o.own!.agreed(right) ??
      (await o.own!.ask({ right, repository, files: brings.files.slice(0, 20) }, ac.signal));
    const { rules, startsAsking } = await claudeSettingsOf(entry, ref);
    // Trusted, its program reads for itself where to start. Hidden, it could not know.
    if (!trusted) return { trusted, ...(startsAsking ? { startsAsking } : {}) };
    return { trusted, ...(rules ? { rules } : {}) };
  };
  let starting: Promise<void> | undefined;
  /** Its last words are on their way to the server. */
  let said: Promise<void> | undefined;
  let watched: Promise<void> | undefined;
  /** Set while a chat's answer may leave unfinished changes in a worktree. */
  let saveDraft: (() => Promise<void>) | undefined;
  /** Looks which lines it changes, while it changes them. */
  let watch: ReturnType<typeof watchWork> | undefined;

  // Repository runs record the instruction isolation their provider session started under, and
  // resume a session only when it matches: a session that may have seen repository instructions
  // is never continued (1.7.0).
  const isolation: Pick<RunCheckpoint, 'isolation'> = ['task', 'plan'].includes(run.mode ?? 'task')
    ? {}
    : { isolation: INSTRUCTION_ISOLATION };
  try {
    await phase('claimed');
    // The provider is never started for a worker already told to stop.
    if (stopping) throw new ExecutorError('worker_lost', 'worker stopping');
    if (cancelRequested) throw new ExecutorError('cancelled', 'cancel requested');
    // That may be all the run has: the server hears of it first, and says whether the AI is asked again.
    if (untold && !checkpoint.output) await authorized(true);
    const detail = brief ? undefined : await o.client.getTask(run.taskId);
    const task = brief?.task ?? detail!.task;
    const started = async () => {
      starting = startTask(o, run, token, task);
      // The answer does not wait for it, but its end comes after it.
      if (brief) starting = starting.catch(() => {});
      else await starting;
    };
    let output: RunOutput | undefined = checkpoint.output;
    let workspace: RunWorkspaceResult | undefined = checkpoint.workspace;
    // A replay reports the provider that produced the output, not this worker's executor.
    let provider = checkpoint.provider ?? o.executor.name;
    const mode = run.mode ?? 'task';
    let files: ChatFiles | null = null;
    let there: Awaited<ReturnType<typeof goesOnThere>>;
    if ((run.chatId || run.question) && !output)
      files = await fetchChatFiles(o.client, run, filesDir, brief?.files);
    step('files');
    const pages = files?.addresses;
    if (pages) {
      rmSync(outDir, { recursive: true, force: true });
      mkdirSync(outDir, { recursive: true, mode: 0o700 });
    }
    /** What the answer may use, when its files are in `dir`. */
    const beside = (
      dir: string,
      keep: string[] = [],
    ): Pick<ExecuteInput, 'readDirs' | 'images' | 'chat'> => {
      if (!files) return {};
      const chat: ChatRights | undefined = pages && {
        // The code of a repository must not leave in a web address.
        pages: keep.length ? pages : 'all',
        out: outDir,
        root: workRoot,
        draws,
        ...(o.executor.plainReply ? { plain: true } : {}),
        code: codeOk ? { read: [files.dir], write: [dir, outDir], keep } : null,
      };
      const images = files.images;
      return {
        readDirs: [files.dir, ...(chat ? [outDir] : [])],
        images,
        ...(chat ? { chat } : {}),
      };
    };
    if (output) {
      log(`${run.id}: provider output already checkpointed; replaying side effects only`);
    } else if (run.question) {
      await started();
      const at = {
        workRoot,
        worktreeRoot: o.worktreeRoot ?? defaultWorktreeRoot(),
        getRepository: () => repositoryOf(o, run, token, setup.clones),
        getBase: (entry: AllowedRepository) => baseFromGithub(o, entry, run, token, ac.signal),
        // Thousands of files, and somebody waits for the answer.
        later:
          setup.clones &&
          ((entry: AllowedRepository, drop: () => Promise<void>) => {
            taken = () => setup.clones!.instead(run.workspace!.repository, entry, drop);
          }),
        step,
      };
      const res = await answerQuestion(run, files, at, execute);
      ({ output, provider } = res);
      await saveOutput(res.sessionId, provider, output);
    } else if (mode === 'task' || mode === 'plan') {
      if (run.chatId) folder = await bringFolder(o.client, run, workdir, brief?.folder);
      else mkdirSync(workdir, { recursive: true });
      step('folder');
      await started();
      if (run.own) {
        const res = await answerOwn(workdir, files, { stays: !!folder?.stays, trusted: false });
        ({ output, provider } = res);
        await saveOutput(res.sessionId, provider, output);
      } else {
        const rights = beside(workdir);
        const prompt = (r: Run) => buildPrompt(r, task, files, rights.chat);
        const warm = run.chatId &&
          rights.chat && {
            chatId: run.chatId,
            ...(run.followUp && folder?.stays ? { after: run.followUp.after } : {}),
            prompt: buildNextPrompt(run, run.followUp?.text ?? '', o.executor.plainReply),
            context: prompt({ ...run, id: 'run_', instructions: '' }),
          };
        const res = await execute({
          ...rights,
          ...(warm ? { warm } : {}),
          prompt: prompt(run),
          ...(checkpoint.providerSessionId ? { sessionId: checkpoint.providerSessionId } : {}),
          workdir,
          ...(mode === 'plan' ? { plan: true } : {}),
        });
        output = withFileIds(res.output, files);
        provider = res.provider;
        await saveOutput(res.sessionId, res.provider, output);
      }
    } else if ((there = await goesOnThere())) {
      await started();
      const res = await answerOwn(there.folder, files, {
        ...{ stays: true, trusted: false, theirs: true, beside: there.beside },
      });
      ({ output, provider } = res);
      const head = (await git(['rev-parse', 'HEAD'], there.folder)).trim();
      // What changed there is theirs: nothing is committed, and nothing leaves this computer.
      workspace = { baseCommit: head, changedFiles: [], diffStat: '', scopeViolations: [] };
      await saveOutput(res.sessionId, provider, output, workspace);
    } else {
      // Repository access is checked here, on the owner's machine, before the provider starts.
      const ws = run.workspace;
      if (!ws) throw new ExecutorError('forbidden', `${mode} run without a workspace`);
      const entry = await repositoryOf(o, run, token, setup.clones);
      step('repository');
      const testArgv = ws.test ? entry.tests[ws.test] : undefined;
      if (ws.test && !testArgv)
        throw new ExecutorError(
          'forbidden',
          `test "${ws.test}" is not allowlisted for ${ws.repository} on this machine`,
        );
      // First: git may run programs as it writes files, or looks at them.
      const trust = run.own ? await trusts(entry) : { trusted: false };
      const { trusted } = trust;
      step('trust');
      // Nobody works in a clone of ours.
      const looked =
        mode === 'implement' && !o.cloneRoot ? checkoutStatus(entry.path) : Promise.resolve('');
      looked.catch(() => {});
      // Changes of a chat that another computer of the same person made: from GitHub, once pushed.
      if (mode === 'review' && ws.commit && !(await hasCommit(entry, ws.commit))) {
        const here = await o.client
          .pushToken(run.id, {
            as: { kind: 'agent', id: o.agentId },
            purpose: 'fetch',
            leaseToken: token,
          })
          .then((t) => fetchCommit(entry, t))
          .catch((e: unknown) => {
            if (!(e instanceof YcsApiError) || isTransient(e)) throw e;
            return false;
          });
        if (!here)
          throw new ExecutorError(
            'forbidden',
            'These changes are not on this computer, and not on GitHub either.',
          );
      }
      const wt = await provisionWorktree(
        entry,
        run,
        o.worktreeRoot ?? defaultWorktreeRoot(),
        () => baseFromGithub(o, entry, run, token, ac.signal),
        trusted,
      );
      log(
        `${run.id}: worktree ${wt.reused ? 'reused' : wt.ready ? 'lay ready' : 'created'}${wt.branch ? ` on ${wt.branch}` : ''}`,
      );
      if (!wt.reused) taken = () => setup.clones?.ready(ws.repository, entry);
      const before = await looked;
      if (mode === 'implement') await started();
      step('checkout');
      const link = join(wt.dir, '.git');
      const rights = beside(wt.dir, [link]);
      // A program with its person's own setup is not told of our board.
      const context = mode === 'implement' && !run.own ? await projectContextText(o, run) : '';
      const diff = mode === 'review' ? await reviewDiff(entry, wt) : '';
      const prior =
        mode !== 'implement'
          ? ''
          : wt.startedOver
            ? 'The earlier changes of this chat are gone: you start from the base without them.'
            : // A chat goes on from what was done; its earlier answers were not rejected.
              run.chatId
              ? ''
              : await priorAttemptsText(o, run, detail!);
      const promptOf = (r: Run) =>
        buildWorkspacePrompt(r, task, {
          files,
          chat: rights.chat,
          ...(wt.branch && !run.chatId ? { branch: wt.branch } : {}),
          ...(ws.test ? { test: ws.test } : {}),
          ...(mode === 'implement' ? { context, prior } : { diff, description: task.description }),
        });
      const warm = run.chatId &&
        rights.chat && {
          chatId: run.chatId,
          ...(run.followUp && wt.stays ? { after: run.followUp.after } : {}),
          prompt: buildNextPrompt(run, run.followUp?.text ?? '', o.executor.plainReply),
          context: promptOf({ ...run, id: 'run_', instructions: '' }),
        };
      const resumable =
        checkpoint.providerSessionId && checkpoint.isolation === INSTRUCTION_ISOLATION;
      if (checkpoint.providerSessionId && !resumable)
        log(`${run.id}: not resuming a provider session started without instruction isolation`);
      const capture = async (message: string) => {
        // Code that moved the link to its repository is refused there, for every run (`assertLinked`).
        return captureAndCommit(
          wt,
          ws.scope ?? [],
          `${message}\n\nYCS task ${run.taskId}, run ${run.id}.`.slice(0, 2000),
          {
            ...(ws.protectedPaths ? { protectedPaths: ws.protectedPaths } : {}),
            ...(trusted ? { own: true } : {}),
          },
        );
      };
      if (run.chatId && mode === 'implement')
        saveDraft = async () => {
          await stillHeld();
          const draft = await capture(`Unfinished: ${task.title}`);
          if (draft.commit && draft.commit !== draft.baseCommit) checkpoint.workspace = draft;
          else if (draft.changedFiles.length) notKept.push('The unfinished changes.');
        };
      if (run.chatId && mode === 'implement')
        watch = watchWork({
          look: () => workOf(wt.dir, entry.baseBranch),
          say: async (changed) => {
            try {
              const said = await o.client.reportWork(run.id, {
                ...{ as, leaseToken: token },
                files: changed,
              });
              if (said.pause) pause.abort();
              return true;
            } catch (e) {
              // A server from before 1.20.0 has no such address. Anything else may pass.
              if (e instanceof YcsApiError && e.status === 404) return false;
              throw e;
            }
          },
          everyMs: o.lookMs ?? 5_000,
        });
      const res = await (
        run.own
          ? answerOwn(wt.dir, files, { stays: !!wt.stays, ...trust })
          : execute({
              ...rights,
              ...(warm ? { warm } : {}),
              prompt: promptOf(run),
              ...(resumable ? { sessionId: checkpoint.providerSessionId } : {}),
              workdir: wt.dir,
              readOnly: mode === 'review',
              review: mode === 'review',
            })
      ).finally(async () => {
        watched = (await watch?.end())?.told;
      });
      step('looked');
      output = withFileIds(res.output, files);
      provider = res.provider;
      if (mode === 'review' && !output.review)
        throw new ExecutorError('bad_output', 'review run returned no verdict');
      // The verdict is about exactly the commit: recheck the checkout before it is submitted.
      if (mode === 'review') await assertPristine(wt, wt.baseCommit);
      if (mode === 'implement') {
        // Observed by the worker, not reported by the agent.
        await authorized();
        let captured = await capture(task.title);
        step('captured');
        const tested = async (c: typeof captured) => {
          const testable = testArgv && c.commit && !c.scopeViolations.length;
          if (!testable) return undefined;
          await authorized();
          return runTestsOnCommit(entry, wt, c.commit!, ws.test!, testArgv, {
            signal: ac.signal,
            ...(o.testTimeoutMs ? { timeoutMs: o.testTimeoutMs } : {}),
            ...(o.sandboxTests === false ? { sandbox: false } : {}),
            ...(entry.sandboxReadPaths ? { readPaths: entry.sandboxReadPaths } : {}),
          });
        };
        let test = await tested(captured);
        // A failing test goes back to the AI that made the change, in the session it made it in,
        // with what the test said: it is not left for a whole new run to find out.
        let repairs = 0;
        let repairStalled = false;
        const session = res.sessionId;
        while (
          test &&
          !testPassed(test) &&
          !test.modifiedFiles?.length &&
          output.outcome === 'completed' &&
          session &&
          !run.chatId &&
          !run.own &&
          repairs < (o.maxRepairs ?? MAX_REPAIRS)
        ) {
          repairs++;
          log(`${run.id}: the "${test.name}" test failed; repair ${repairs}`);
          // The test may have taken minutes: nobody is asked for more once the run was stopped.
          await authorized();
          let again: ExecuteResult;
          try {
            again = await execute({
              ...rights,
              prompt: buildRepairPrompt(run, test, ws.scope ?? []),
              sessionId: session,
              workdir: wt.dir,
            });
          } catch (e) {
            // What stops the run stops it here too. Anything else: the first change stands.
            if (
              ac.signal.aborted ||
              !(e instanceof ExecutorError) ||
              !['error', 'bad_output'].includes(e.kind)
            )
              throw e;
            log(`${run.id}: repair ${repairs} gave nothing: ${e.message}`);
            break;
          }
          await authorized();
          const next = await capture(`${task.title} (repair ${repairs})`);
          if (next.scopeViolations.length || next.commit === captured.commit) {
            // Nothing new that can be kept: the commit that was tested stays the result.
            if (next.scopeViolations.length) captured = next;
            repairStalled = true;
            output = withFileIds(again.output, files);
            break;
          }
          const before = test;
          captured = next;
          output = withFileIds(again.output, files);
          test = await tested(captured);
          repairStalled = !!test && !testPassed(test) && sameTestFailure(before, test);
          if (repairStalled) break;
        }
        const [conflicts, after] = await Promise.all([
          captured.commit ? detectConflicts(entry, wt, captured.commit) : undefined,
          o.cloneRoot ? '' : checkoutStatus(entry.path),
        ]);
        workspace = {
          ...captured,
          ...(wt.startedOver ? { startedOver: true } : {}),
          ...(test ? { test } : {}),
          ...(repairs ? { repairs } : {}),
          ...(repairStalled ? { repairStalled: true } : {}),
          ...(conflicts ? { conflicts } : {}),
          ...(before !== after ? { mainCheckoutChanged: true } : {}),
        };
      }
      await saveOutput(res.sessionId, res.provider, output, workspace);
      saveDraft = undefined;
    }
    step('changes');
    await keepMade();
    step('kept');
    await phase('executed');
    // Messages, reviews and evidence are posted with the agent's own credential, which the
    // server may still accept after runs were switched off: the lease decides, not the credential.
    await authorized();
    await Promise.all([starting, said, watched]);
    step('said');
    const fx: Awaited<ReturnType<typeof applySideEffects>> = brief
      ? workspace
        ? { workspace }
        : {}
      : await applySideEffects(o, run, token, output, provider, phase, authorized, workspace);
    // An answer that is there is not given up: the lease holds until somebody else takes the run,
    // so this goes on until the server says that, or the worker is stopped.
    await retrying(
      () =>
        o.client.completeRun(run.id, {
          as,
          leaseToken: token,
          outcome: 'succeeded',
          result: redactDeep({
            output,
            provider,
            ...(fx.replyId ? { replyMessageId: fx.replyId } : {}),
            ...(fx.workspace ? { workspace: fx.workspace } : {}),
          }),
          ...trace(true),
          ...used(),
          // Without its session the next message would begin a new one, or tell it things twice.
          ...(brief
            ? { settle: true, checkpoint: redactDeep({ ...checkpoint, output: undefined }) }
            : {}),
        }),
      o.signal,
      ...patient,
    );
    // A review worktree is a read-only checkout of a commit: nothing to keep.
    if (run.mode === 'review') await cleanupReviewTree(o, run);
    over = true;
    step('ended');
    tookAll('its AI was done');
    log(`${run.id}: succeeded (${output.outcome})`);
    return 'succeeded';
  } catch (e) {
    if (e instanceof SimulatedCrash) throw e;
    if (stopping) {
      log(`${run.id}: worker stopping; the run resumes elsewhere after its lease expires`);
      return 'abandoned';
    }
    if (revoked || isAuthorityRevoked(e)) {
      log(`${run.id}: authorization revoked; stopped without submitting`);
      return 'revoked';
    }
    if (lost || isLeaseLost(e)) {
      log(`${run.id}: lease lost; another worker owns it now`);
      return 'leaseLost';
    }
    if (isTransient(e)) {
      log(`${run.id}: backend unavailable; leaving the run to lease expiry and replay`);
      return 'abandoned';
    }
    const err =
      e instanceof ExecutorError
        ? e
        : new ExecutorError('error', e instanceof Error ? e.message : String(e));
    try {
      await keepMade();
      // An answer that was cut off keeps what it changed: whoever goes on starts from there.
      await saveDraft?.().catch((e2: unknown) => {
        notKept.push('The unfinished changes.');
        log(`${run.id}: the unfinished changes were not saved (${(e2 as Error).message})`);
      });
      if (err.kind === 'cancelled' || cancelRequested) {
        await o.client.completeRun(run.id, {
          as,
          leaseToken: token,
          outcome: 'cancelled',
          message: 'cancelled on request',
          ...trace(false),
          ...used(),
          ...(run.chatId && checkpoint.workspace ? { checkpoint: redactDeep(checkpoint) } : {}),
        });
        over = true;
        log(`${run.id}: cancelled`);
        return 'cancelled';
      }
      const failure = {
        as,
        leaseToken: token,
        outcome: 'failed' as const,
        errorKind: err.kind,
        message: redact(err.message).slice(0, 200),
        ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
        ...((run.chatId || run.question) && err.model === 'limit' ? { modelLimit: true } : {}),
        ...trace(false),
        ...used(),
        ...(checkpoint.providerSessionId || checkpoint.workspace
          ? { checkpoint: redactDeep(checkpoint) }
          : {}),
      };
      await retrying(() => o.client.completeRun(run.id, failure), o.signal);
      over = true;
      if (err.kind === 'auth' || err.kind === 'unavailable') couldNotStart();
      log(`${run.id}: ${err.kind}: ${redact(err.message).slice(0, 160)}`);
      return 'failed';
    } catch (e2) {
      if (isAuthorityRevoked(e2)) return 'revoked';
      if (isLeaseLost(e2)) return 'leaseLost';
      // The backend does not take the report. Ending the worker would strand every other run too:
      // this one is left to lease expiry, and its attempts are limited.
      log(`${run.id}: the result could not be reported (${(e2 as Error).message}); left to replay`);
      return 'abandoned';
    }
  } finally {
    // They were read when the answer ended, and may come a moment later.
    if (named && !lost && !stopping) {
      let limit: NodeJS.Timeout | undefined;
      const long = new Promise<void>((r) => (limit = setTimeout(r, LATE_FILES_MS / 2)));
      await Promise.race([named.end(), long]).finally(() => clearTimeout(limit));
    }
    // Reported, so nobody needs these copies any more; they can be large.
    if (over) {
      for (const d of [filesDir, outDir, resultFile]) rmSync(d, { recursive: true, force: true });
      spentNow.told(reported);
    }
    spentNow.over();
    void taken?.();
    setup.holding.delete(fresh);
    clearInterval(timer);
    live.stop();
    o.signal?.removeEventListener('abort', onStop);
  }
}

async function startTask(o: WorkerOptions, run: Run, leaseToken: string, task: Task) {
  if (task.state !== 'assigned' && task.state !== 'blocked') return;
  try {
    await o.client.updateTask(run.taskId, {
      as: { kind: 'agent', id: o.agentId },
      state: 'in_progress',
      note: `managed run ${run.id} started`,
      via: 'worker',
      leaseToken,
    });
  } catch (e) {
    if (!(e instanceof YcsApiError && e.code === 'invalid_transition')) throw e;
  }
}

async function cleanupReviewTree(o: WorkerOptions, run: Run) {
  try {
    const entry = allowedRepository(nameHere(o, run.projectId, run.workspace!.repository));
    const dir = join(
      o.worktreeRoot ?? defaultWorktreeRoot(),
      run.workspace!.repository.replace(/[^a-zA-Z0-9._-]/g, '_'),
      run.id,
    );
    await removeWorktree(entry, dir);
  } catch {
    // Left in place; `ycs repo worktrees` lists it.
  }
}

/** Decisions, known issues and rejected approaches: what an implementer should know first. */
async function projectContextText(o: WorkerOptions, run: Run): Promise<string> {
  try {
    const c = await o.client.projectContext(run.projectId);
    const line = (d: { title: string; body: string }) =>
      `- ${d.title}: ${d.body.replace(/\s+/g, ' ').slice(0, 300)}`;
    const parts = [
      c.decisions.length ? ['Decisions:', ...c.decisions.slice(0, 10).map(line)] : [],
      c.knownIssues.length ? ['Known issues:', ...c.knownIssues.slice(0, 10).map(line)] : [],
      c.rejectedApproaches.length
        ? ['Rejected approaches (do not repeat):', ...c.rejectedApproaches.slice(0, 10).map(line)]
        : [],
      // A chat is told by the server who else is at work on its files, as information. What a chat
      // changed stays its claim long after its answer, and forbids nothing.
      !run.chatId && (c.claims ?? []).filter((x) => x.taskId !== run.taskId).length
        ? [
            "Other participants' declared scopes (do not change these paths):",
            ...(c.claims ?? [])
              .filter((x) => x.taskId !== run.taskId)
              .slice(0, 10)
              .map((x) => `- ${x.paths.join(', ')} (${x.intent})`),
          ]
        : [],
    ].flat();
    return parts.join('\n').slice(0, 8000);
  } catch {
    return '';
  }
}

/**
 * A corrective run sees why earlier attempts were not accepted: earlier implement runs on the task
 * (their commits stay on their own branches), people's rejection notes, and requested fixes from
 * reviews. All of it was written by other participants; it is passed as data.
 */
export function priorAttemptsSummary(
  run: Pick<Run, 'id' | 'taskId'>,
  detail: Pick<TaskDetail, 'history' | 'reviews'>,
  runs: readonly Run[],
): string {
  const earlier = runs
    .filter((r) => r.taskId === run.taskId && r.id !== run.id && r.mode === 'implement')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const rejections = detail.history.filter(
    (h) => h.by.kind === 'human' && h.from && ['completed', 'verified'].includes(h.from) && h.note,
  );
  // Newest review first: when not everything fits, the oldest findings are the ones left out.
  const findings = [...detail.reviews]
    .reverse()
    .flatMap((rv) =>
      [...rv.results]
        .reverse()
        .flatMap((res) =>
          res.findings
            .filter(requiresFix)
            .map(
              (f) =>
                `- [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''}: ` : ''}${f.summary.replace(/\s+/g, ' ').slice(0, 600)} (review ${rv.id}${rv.commit ? ` of ${rv.commit.slice(0, 10)}` : ''}, verdict ${res.verdict})`,
            ),
        ),
    );
  if (!earlier.length && !rejections.length && !findings.length) return '';
  const text = [
    'This is a corrective attempt. Earlier work on this task was not accepted.',
    ...(earlier.length
      ? [
          'Earlier implement runs (their commits stay on their own branches; you start from the base your instructions name):',
          ...earlier
            .slice(-5)
            .map(
              (r) =>
                `- ${r.id}: ${r.status}${r.result?.workspace?.commit ? `, commit ${r.result.workspace.commit.slice(0, 10)}` : ''}${r.result?.workspace?.test ? `, tests exit ${r.result.workspace.test.exitCode}` : ''}${r.status === 'failed' && r.lastError ? `, ended with ${r.lastError.kind}: ${r.lastError.message.replace(/\\s+/g, ' ').slice(0, 200)}` : ''}`,
            ),
        ]
      : []),
    ...(rejections.length
      ? [
          'Rejected by a person:',
          ...rejections.slice(-3).map((h) => `- ${h.note!.replace(/\s+/g, ' ')}`),
        ]
      : []),
    ...(findings.length
      ? ['Requested fixes from independent reviews (address each; newest review first):']
      : []),
  ]
    .join('\n')
    .slice(0, 6000);
  const shown: string[] = [];
  let room = 7900 - text.length; // the rest is for the line about what was left out
  for (const f of findings.slice(0, 20)) {
    if (f.length + 1 > room) break;
    room -= f.length + 1;
    shown.push(f);
  }
  const left = findings.length - shown.length;
  return [
    text,
    ...shown,
    ...(left ? [`(${left} older requested fix${left > 1 ? 'es' : ''} not shown)`] : []),
  ].join('\n');
}

async function priorAttemptsText(o: WorkerOptions, run: Run, detail: TaskDetail): Promise<string> {
  try {
    const runs = await o.client.listRuns({ project: run.projectId });
    return priorAttemptsSummary(run, detail, runs);
  } catch {
    return '';
  }
}

/** The change under review: the commit against where it branched from the base. */
async function reviewDiff(entry: AllowedRepository, wt: Worktree): Promise<string> {
  const commit = wt.baseCommit;
  const base = await git(['merge-base', commit, wt.baseRef], entry.path, { allowExit: [1] }).catch(
    () => '',
  );
  const from = base.trim() && base.trim() !== commit ? base.trim() : `${commit}~1`;
  const d = await git(['diff', '--no-ext-diff', '--no-textconv', from, commit], entry.path).catch(
    () => '',
  );
  return d.length > 60_000 ? `${d.slice(0, 60_000)}\n[diff truncated]` : d;
}

/** Every write is keyed by the run, so replaying after a crash changes nothing twice. */
async function applySideEffects(
  o: WorkerOptions,
  run: Run,
  /** Goes along with what changes the task: the server refuses it once the run is over. */
  leaseToken: string,
  output: RunOutput,
  provider: string,
  phase: (p: WorkerPhase) => Promise<void>,
  authorized: () => Promise<void>,
  workspace?: RunWorkspaceResult,
): Promise<{ replyId?: string; workspace?: RunWorkspaceResult }> {
  const as = { kind: 'agent' as const, id: o.agentId };
  if (run.mode === 'review') return reviewSideEffects(o, run, leaseToken, output, provider, phase);
  if (output.acknowledged) {
    // The run's own delegation, plus any other delegation about this task addressed to this agent
    // (e.g. the automatic "Task assigned" notice): the run is the agent's answer to all of them.
    const pending = (await o.client.listMessages({ taskId: run.taskId, limit: 200 }))
      .filter(
        (m) =>
          m.to?.kind === 'agent' &&
          m.to.id === o.agentId &&
          (m.kind === 'delegation' ||
            (m.kind === 'review_request' &&
              m.reviewRequestId === run.workspace?.reviewRequestId)) &&
          m.delivery.state !== 'acknowledged' &&
          m.delivery.state !== 'failed',
      )
      .map((m) => m.id);
    const ids = [...new Set([...(run.messageId ? [run.messageId] : []), ...pending])];
    for (const id of ids) {
      try {
        await o.client.ack(id, { as, note: `accepted by managed run ${run.id}`, via: 'worker' });
      } catch (e) {
        // Already acknowledged (an earlier attempt, or the agent by hand) is fine.
        if (!(e instanceof YcsApiError && ['invalid_transition', 'conflict'].includes(e.code)))
          throw e;
      }
    }
  }
  await phase('acknowledged');

  const { task } = await o.client.getTask(run.taskId);
  const { target, reason, problem } = taskAfter(output, workspace, !!run.chatId);
  if (target && task.state !== target && !(target === 'completed' && task.state === 'verified')) {
    if (task.state === 'assigned' || (task.state === 'blocked' && target === 'completed'))
      await o.client.updateTask(run.taskId, {
        ...{ as, state: 'in_progress', via: 'worker', leaseToken },
      });
    await o.client.updateTask(run.taskId, {
      as,
      state: target,
      note: `managed run ${run.id}: ${reason.slice(0, 180)}`,
      ...(target === 'blocked' ? { blockedReason: reason.slice(0, 200) } : {}),
      via: 'worker',
      leaseToken,
    });
  }
  await phase('task_updated');

  const existing = await o.client.listEvidence({ taskId: run.taskId });
  const evidenceIds: string[] = [];
  for (const e of evidenceAfter(run.id, output, provider, workspace))
    evidenceIds.push(
      existing.find((x) => x.ref === e.ref)?.id ??
        (
          await o.client.recordEvidence({
            ...{ project: run.projectId, as, taskId: run.taskId },
            ...{ source: 'observed', via: 'worker', leaseToken },
            ...e,
          })
        ).id,
    );
  const ws = workspace ? { ...workspace, evidenceIds } : undefined;
  await phase('evidence');

  // The chat shows the answer itself; a message about it would only be a second copy.
  if (run.chatId || run.question) return ws ? { workspace: ws } : {};

  // The rest is taken back when the run was stopped meanwhile, and a message is not.
  await authorized();
  const reply = await o.client.sendMessage({
    project: run.projectId,
    as,
    // A run the agent requested itself is reported to its owner: nobody messages themselves.
    to:
      run.requestedBy.kind === 'system' ||
      (run.requestedBy.kind === 'agent' && run.requestedBy.id === o.agentId)
        ? { kind: 'human', id: run.ownerId }
        : run.requestedBy,
    kind: 'status_update',
    subject: `Run ${problem ? 'blocked' : output.outcome}: ${task.title}`.slice(0, 200),
    body: [
      `Managed run ${run.id} (${provider}${provider === 'simulated' ? ', simulated' : ''}) finished: ${problem ? `blocked by the worker: ${problem}` : output.outcome}.`,
      '',
      `Agent-reported summary: ${output.summary}`,
      output.reply ? `\nReply: ${output.reply}` : '',
      ws ? `\n${workspaceReport(ws)}` : '',
      !ws && output.filesChanged?.length
        ? `\nFiles (in the run's scratch directory): ${output.filesChanged.join(', ')}`
        : '',
    ]
      .join('\n')
      .slice(0, 20_000),
    taskId: run.taskId,
    ...(run.messageId ? { inReplyTo: run.messageId } : {}),
    clientMessageId: `run-${run.id}-reply`,
    via: 'worker',
    leaseToken,
  });
  await phase('replied');
  return { replyId: reply.id, ...(ws ? { workspace: ws } : {}) };
}

/** Why the worker will not let an implement run count as completed. */
/** `mayBeEmpty`: a question in a chat is answered without changing anything. */
/** Observed facts, labelled as such (the agent's own account is reported separately). */
function workspaceReport(w: RunWorkspaceResult): string {
  return [
    'Observed by the worker:',
    `- branch ${w.branch ?? '(none)'}; base ${w.baseCommit.slice(0, 10)}; commit ${w.commit ? w.commit.slice(0, 10) : 'none'} (local, not pushed)`,
    `- changed files: ${w.changedFiles.join(', ') || 'none'}${w.changedFilesTotal ? ` (first ${w.changedFiles.length} of ${w.changedFilesTotal})` : ''}`,
    w.changeLimitExceeded ? '- REFUSED: too many changed files; nothing committed' : '',
    w.scopeViolations.length
      ? `- OUT OF SCOPE: ${w.scopeViolations.join(', ')}`
      : '- all changes within the declared scope',
    w.test
      ? `- tests "${w.test.name}": exit ${w.test.exitCode}${w.test.passed !== undefined ? `, ${w.test.passed} passed, ${w.test.failed ?? 0} failed` : ''}${w.test.sandboxed ? ' (sandboxed)' : ' (not sandboxed)'}`
      : '- no tests configured',
    w.conflicts
      ? `- would conflict with ${w.conflicts.tip.slice(0, 10)} in: ${w.conflicts.files.join(', ')}`
      : '',
    w.mainCheckoutChanged
      ? "- note: the owner's own checkout changed during the run (not by the worker)"
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function reviewSideEffects(
  o: WorkerOptions,
  run: Run,
  leaseToken: string,
  output: RunOutput,
  provider: string,
  phase: (p: WorkerPhase) => Promise<void>,
): Promise<{ replyId?: string }> {
  const as = { kind: 'agent' as const, id: o.agentId };
  const reviewId = run.workspace!.reviewRequestId!;
  // A review its reviewer did not complete approves nothing; as a comment it reaches the owner.
  const unfinished = output.outcome !== 'completed';
  // Held to what it says itself: an approval that names a criterion as not met asks for changes.
  const settled = settledReview(output.review!);
  const verdict = unfinished && settled.verdict === 'approve' ? 'comment' : settled.verdict;
  const pending = (await o.client.listMessages({ taskId: run.taskId, limit: 200 })).filter(
    (m) =>
      m.to?.kind === 'agent' &&
      m.to.id === o.agentId &&
      m.kind === 'review_request' &&
      m.reviewRequestId === reviewId &&
      m.delivery.state !== 'acknowledged' &&
      m.delivery.state !== 'failed',
  );
  for (const m of pending) {
    try {
      await o.client.ack(m.id, { as, note: `taken by review run ${run.id}`, via: 'worker' });
    } catch (e) {
      if (!(e instanceof YcsApiError && ['invalid_transition', 'conflict'].includes(e.code)))
        throw e;
    }
  }
  await phase('acknowledged');
  const ref = `run:${run.id}`;
  const existing = await o.client.listEvidence({ taskId: run.taskId });
  const sim = provider === 'simulated' ? ' (SIMULATED, no model called)' : '';
  const evidenceId =
    existing.find((e) => e.ref === ref)?.id ??
    (
      await o.client.recordEvidence({
        project: run.projectId,
        as,
        taskId: run.taskId,
        kind: 'note',
        ref,
        summary:
          `Review run by ${provider}${sim} read commit ${run.workspace!.commit?.slice(0, 10)} (read-only checkout): ${verdict}, ${settled.findings.length} finding(s)`.slice(
            0,
            200,
          ),
        source: 'observed',
        via: 'worker',
        leaseToken,
      })
    ).id;
  await phase('evidence');
  const review = await o.client.getReview(reviewId);
  const marker = `review run ${run.id}`;
  if (!review.results.some((r) => r.summary.includes(marker)))
    await o.client.submitReviewResult(reviewId, {
      as,
      verdict,
      summary:
        `${unfinished ? `The reviewer reported this review as ${output.outcome}, not completed. ` : ''}${output.summary}\n\n(Submitted by ${marker} at commit ${run.workspace!.commit}; verdict and findings are the reviewer's assertions.)`.slice(
          0,
          20_000,
        ),
      findings: settled.findings,
      evidenceIds: [evidenceId],
      via: 'worker',
      leaseToken,
    });
  await phase('reviewed');
  return {};
}
