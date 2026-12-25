/**
 * (1.17.0) An answer in a chat from a program that speaks the Agent Client Protocol: JSON-RPC over
 * its own lines, https://agentclientprotocol.com. The program runs inside a lock of the operating
 * system (locked-program.ts), runs no commands, and asks here before it changes a file or opens a
 * page. Without the lock it is not started.
 */
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  type AiModel,
  EffortLevel,
  MAX_ANSWER,
  ModelId,
  type RunOutput,
  detectFile,
} from '@ycs/protocol';
import { ACP_KINDS, type AcpApp, type AcpKind, acpHome, prepareHome } from './acp-kinds';
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
  classifyProviderError,
  isUnknownModel,
  parseOutput,
  shortPath,
} from './executor';
import { AnswerSoFar, plainSoFar } from './live';
import { type ProgramLock, lockedIn, realPath, within } from './locked-program';
import { isAgentConfigPath } from './repo';
import { canLockIn, privatePlaces } from './sandbox';
import { LineProgram, type Send, WarmPrograms } from './warm';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * A teammate's question: only a look at something inside. Any other form is a no, and so is a place
 * that is not there: the program may read "~" or the like in a way of its own.
 */
function mayLook(raw: Json, o: Pick<ExecuteInput, 'workdir' | 'readDirs'>): boolean {
  const place =
    raw.variant === 'ReadFile'
      ? str(raw.target_file)
      : raw.variant === 'ListDir'
        ? str(raw.target_directory)
        : raw.variant === 'Grep'
          ? str(raw.path ?? o.workdir)
          : '';
  if (!place || place.startsWith('~')) return false;
  const full = realPath(resolve(o.workdir, place));
  return (
    existsSync(full) && [o.workdir, ...(o.readDirs ?? [])].some((d) => within(realPath(d), full))
  );
}

/** What a chat's answer may do. Everything that is not clearly allowed is not. */
export function mayDo(
  toolCall: unknown,
  o: Pick<ExecuteInput, 'workdir' | 'readDirs' | 'readOnly' | 'chat' | 'closed'>,
): boolean {
  const call = obj(toolCall);
  const raw = obj(call.rawInput);
  if (o.closed) return mayLook(raw, o);
  const paths = [
    ...list(call.locations).map((l) => str(l.path)),
    ...list(call.content).flatMap((c) => (c.type === 'diff' ? [str(c.path)] : [])),
    ...['Path', 'path', 'file_path'].map((k) => str(raw[k])),
  ].filter(Boolean);
  const inside = (dirs: string[]) =>
    paths.length > 0 &&
    paths.every((p) => {
      const full = realPath(isAbsolute(p) ? p : resolve(o.workdir, p));
      return dirs.some((d) => within(realPath(d), full));
    });
  switch (call.kind) {
    case 'read':
      return inside([o.workdir, ...(o.readDirs ?? []), ...(o.chat ? [o.chat.out] : [])]);
    case 'edit': {
      if (o.readOnly || !inside([o.workdir, ...(o.chat ? [o.chat.out] : [])])) return false;
      // Settings of an AI's app, which the next one to work here would follow; and git's own.
      return paths.every((p) => {
        const full = realPath(resolve(o.workdir, p));
        const rel = shortPath(full, realPath(o.workdir));
        return !isAgentConfigPath(rel) && !/(^|\/)\.git(\/|$)/.test(rel);
      });
    }
    case 'fetch': {
      if (!o.chat) return false;
      const address = str(raw.url) || str(raw.Url) || str(raw.URL);
      try {
        const { protocol, hostname: host } = new URL(address);
        if (!/^https?:$/.test(protocol) || /^(localhost|127\.|\[|0\.)|\.local(host)?$/.test(host))
          return false;
        return (
          o.chat.pages === 'all' ||
          o.chat.pages.some((h) => host === h || host === `www.${h}` || `www.${host}` === h)
        );
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

const FENCE = '```agentycs';
const OUTCOMES = ['completed', 'blocked', 'declined'];

/**
 * The answer as text, with what else there is to say in a block at its end. A block that is missing
 * or damaged costs nobody the answer.
 */
export function parsePlain(text: string): RunOutput {
  const at = text.lastIndexOf(FENCE);
  const reply = plainSoFar(text).trim().slice(0, MAX_ANSWER);
  let more: Json = {};
  if (at >= 0) {
    try {
      more = obj(JSON.parse(text.slice(at + FENCE.length).replace(/```[\s\S]*$/, '')));
    } catch {
      // Then the text is the answer.
    }
  }
  if (!reply && !Object.keys(more).length)
    throw new ExecutorError('bad_output', 'the AI answered nothing');
  const outcome = OUTCOMES.includes(str(more.outcome)) ? more.outcome : 'completed';
  const base = {
    acknowledged: true,
    outcome,
    summary: (str(more.summary) || reply || 'Done.').slice(0, 500),
    ...(reply ? { reply } : {}),
  };
  // Each by itself: one that does not fit is left out, not all of them.
  const fits = Object.entries(more).filter(([key, value]) => {
    if (!['teamMessages', 'questions', 'remember', 'needsPicture', 'filesChanged'].includes(key))
      return false;
    try {
      parseOutput({ ...base, [key]: structuredClone(value) });
      return true;
    } catch {
      return false;
    }
  });
  return parseOutput({ ...base, ...Object.fromEntries(fits) });
}

/** A question's answer is its text alone: nothing for other chats, and nothing to remember. */
function onlyAnswer({ acknowledged, outcome, summary, reply }: RunOutput): RunOutput {
  return parseOutput({ acknowledged, outcome, summary, ...(reply ? { reply } : {}) });
}
const PLAIN_ANSWER =
  '\n\nThere is no schema here. Answer with the text of "reply" alone, in Markdown and without JSON.';

const EFFORT = 'thought_level';

/** What a new session says about its models. */
export function modelsFromAcp(session: unknown): AiModel[] {
  const options = list(obj(session).configOptions);
  const model = options.find((c) => c.category === 'model');
  const effort = options.find((c) => c.category === EFFORT);
  const efforts = list(effort?.options).flatMap((e) => EffortLevel.safeParse(e.value).data ?? []);
  const now = EffortLevel.safeParse(effort?.currentValue).data;
  const seen = new Set<string>();
  return list(model?.options)
    .filter(
      (m) =>
        ModelId.safeParse(m.value).success && !seen.has(str(m.value)) && seen.add(str(m.value)),
    )
    .slice(0, 50)
    .map((m) => ({
      id: str(m.value),
      name: (str(m.name) || str(m.value)).slice(0, 80),
      description: str(m.description).slice(0, 280),
      efforts: efforts.slice(0, 10),
      ...(now ? { defaultEffort: now } : {}),
      isDefault: m.value === model?.currentValue,
      extraCost: false,
    }));
}

/** An error in the protocol's own words, or in the provider's. */
export function acpError(error: unknown): { text: string; status?: number; code?: number } {
  const e = obj(error);
  const data = obj(e.data);
  const status = typeof data.http_status === 'number' ? data.http_status : undefined;
  return {
    text: [str(e.message), str(data.message) || str(e.data)]
      .filter(Boolean)
      .join(' ')
      .slice(0, 2000),
    ...(status ? { status } : {}),
    ...(typeof e.code === 'number' ? { code: e.code } : {}),
  };
}

export function toExecutorError(e: ReturnType<typeof acpError>, chosen: boolean): ExecutorError {
  const c = classifyProviderError(e.text);
  const kind =
    e.code === -32000 || e.status === 401
      ? 'auth'
      : e.status === 402
        ? 'usage_limit'
        : c.kind === 'error' && (e.code === -32003 || e.status === 429)
          ? 'rate_limit'
          : c.kind;
  return new ExecutorError(
    kind,
    e.text.slice(0, 300) || 'the AI could not answer',
    c.retryAfterSeconds,
    chosen && kind === 'error' && isUnknownModel(e.text) ? 'unknown' : undefined,
  );
}

/** agy says its errors as if they were the answer, behind this sign. */
const SAID_ERROR = /^\s*⚠\s*/;
/** A "no" ends the whole turn in these programs. It is asked to go on without what it wanted. */
const GO_ON =
  'That was refused by the rules and stays refused. Go on without it, and give your answer now.';
const GO_ON_AT_MOST = 3;

export interface AcpExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
  /** Its settings and sign-in. */
  home?: string;
  /** Tests: added to its environment, and the sign-in that goes with it. */
  env?: Record<string, string>;
  auth?: string;
  /** Tests: a stand-in that needs no lock. */
  unlocked?: boolean;
}

/** Where the makers' installers put it: a program that starts with the Mac has a short PATH. */
const USUAL = [join('.local', 'bin'), join('.grok', 'bin')].map((d) => join(homedir(), d));

export function findProgram(
  bin: string,
  path = [process.env.PATH ?? '', ...USUAL].join(delimiter),
): string | null {
  const places = isAbsolute(bin)
    ? [bin]
    : path
        .split(delimiter)
        .filter(Boolean)
        .map((d) => join(d, bin));
  return (
    places.find((p) => {
      try {
        accessSync(p, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) ?? null
  );
}

type Reply = { result: Json } | { error: unknown };

/** One conversation with the program: calls by number, and what it says by itself. */
class Calls {
  private waiting = new Map<number, (r: Reply) => void>();
  private static last = 0;
  constructor(private send: Send) {}
  call(method: string, params: object, then: (r: Reply) => void) {
    const id = ++Calls.last;
    this.waiting.set(id, then);
    this.send({ jsonrpc: '2.0', id, method, params });
  }
  answer(m: Json): boolean {
    if ('method' in m) return false;
    const then = this.waiting.get(m.id as number);
    this.waiting.delete(m.id as number);
    then?.('error' in m ? { error: m.error } : { result: obj(m.result) });
    return true;
  }
}

interface Open {
  sessionId: string;
  session: Json;
}
type Failed = { failed: ReturnType<typeof acpError>; lost?: boolean };

export class AcpExecutor implements Executor {
  readonly name: string;
  readonly plainReply = true;
  readonly chatsOnly = true;
  private kind: AcpKind;
  private waiting = new WarmPrograms();
  private sessions = new WeakMap<LineProgram, Open>();
  constructor(
    app: AcpApp,
    private opts: AcpExecutorOptions = {},
  ) {
    this.kind = ACP_KINDS[app];
    this.name = `${app}-acp`;
  }

  private get home() {
    return this.opts.home ?? acpHome(this.kind.app);
  }

  closes = async () =>
    !!this.kind.closed &&
    !!findProgram(this.opts.bin ?? this.kind.bin) &&
    (!!this.opts.unlocked || (await canLockIn()));
  close = () => this.waiting.close();

  models = async (signal: AbortSignal): Promise<AiModel[] | null> => {
    const program = await this.start({ workdir: this.home }).catch(() => null);
    if (!program) return null;
    const r = await program.talk<Open | Failed>(
      { signal, timeoutMs: 30_000 },
      ...this.opening({ workdir: this.home }),
    );
    void program.stop();
    const models = 'value' in r && 'session' in r.value ? modelsFromAcp(r.value.session) : [];
    if (!models.length) return null;
    const own = this.opts.model;
    return own && models.some((m) => m.id === own)
      ? models.map((m) => ({ ...m, isDefault: m.id === own }))
      : models;
  };

  private async start(
    input: Pick<ExecuteInput, 'workdir' | 'readDirs' | 'readOnly' | 'chat' | 'closed'>,
    /** Its home for this one question. */
    away?: string,
  ): Promise<LineProgram> {
    const bin = findProgram(this.opts.bin ?? this.kind.bin);
    if (!bin) throw new ExecutorError('unavailable', `${this.kind.name} is not installed here`);
    const home = this.home;
    const kept = prepareHome(this.kind, home);
    const signIn = this.kind.signIn?.(home);
    const closed = away && signIn ? this.kind.closed?.(away, signIn) : undefined;
    if (closed) prepareHome(closed, away!);
    const web = !!input.chat;
    const args = closed?.args ?? this.kind.args(home, web);
    const env = { ...(closed?.env ?? this.kind.env(home, web)), ...this.opts.env };
    const at = { cwd: input.workdir, env };
    if (this.opts.unlocked) return new LineProgram(bin, args, at, 5000);
    const git = join(input.workdir, '.git');
    const { chat } = input;
    const lock: ProgramLock = {
      program: bin,
      read: [...(input.readDirs ?? []), ...(input.readOnly ? [input.workdir] : [])],
      // The sign-in is renewed where it lies. The chats beside it are not there for a question.
      write: [
        ...(closed ? [away!, dirname(signIn!)] : [home]),
        ...(input.readOnly ? [] : [input.workdir]),
        ...(chat ? [chat.out] : []),
      ],
      keep: [...(closed ? [] : kept), ...(existsSync(git) ? [git] : [])],
      hide: privatePlaces(input.closed?.root ?? chat?.root ?? home),
    };
    const locked = (await canLockIn()) ? lockedIn(args, lock, input.workdir) : null;
    if (!locked)
      throw new ExecutorError(
        'unavailable',
        `${this.kind.name} needs this computer to lock it in, and it cannot`,
      );
    return new LineProgram(locked.bin, locked.args, at, 5000);
  }

  /** Introduces us and opens the session, or finds out why not. */
  private opening(
    o: { workdir: string; sessionId?: string },
    onUpdate?: (m: Json, send: Send) => void,
    then?: (open: Open, calls: Calls, done: (v: Open | Failed) => void) => void,
  ): [(send: Send) => void, (m: Json, send: Send) => Open | Failed | undefined] {
    let calls: Calls;
    let value: Open | Failed | undefined;
    const fail = (error: unknown, lost = false) =>
      void (value = { failed: acpError(error), ...(lost ? { lost } : {}) });
    const place = { cwd: o.workdir, mcpServers: [] };
    const opened = (r: Reply) => {
      if ('error' in r) return fail(r.error, !!o.sessionId);
      const sessionId = str(r.result.sessionId) || o.sessionId;
      if (!sessionId) return fail({ message: 'it opened no session' });
      const open = { sessionId, session: r.result };
      if (then) then(open, calls, (v) => (value = v));
      else value = open;
    };
    const openSession = () =>
      o.sessionId
        ? calls.call('session/resume', { sessionId: o.sessionId, ...place }, opened)
        : calls.call('session/new', place, opened);
    return [
      (send) => {
        calls = new Calls(send);
        calls.call(
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: { name: 'agentycs', version: '1' },
          },
          (r) => {
            if ('error' in r) return fail(r.error);
            const auth = this.opts.auth ?? this.kind.auth(r.result);
            // Anything else would open a browser, and nobody asked for that.
            if (auth === null) return fail({ code: -32000, message: 'Not signed in' });
            if (auth === undefined) return openSession();
            calls.call('authenticate', { methodId: auth }, (a) =>
              'error' in a
                ? fail({ code: -32000, message: acpError(a.error).text })
                : openSession(),
            );
          },
        );
      },
      (m, send) => {
        if (!calls.answer(m)) {
          if (onUpdate) onUpdate(m, send);
          else if (m.id !== undefined)
            send({
              jsonrpc: '2.0',
              id: m.id,
              error: { code: -32601, message: 'Not possible here' },
            });
        }
        return value;
      },
    ];
  }

  async execute(input: ExecuteInput): Promise<ExecuteResult> {
    if (!input.closed) return this.answer(input);
    if (!this.kind.closed)
      throw new ExecutorError('forbidden', `${this.kind.name} cannot be closed enough for this`);
    const away = join(input.closed.root, `${input.run.id}-home`);
    const gone = () => rmSync(away, { recursive: true, force: true });
    gone();
    mkdirSync(away, { recursive: true, mode: 0o700 });
    const { sessionId: _, warm: __, chat: ___, ...only } = input;
    try {
      const r = await this.answer(
        { ...only, readOnly: true, prompt: input.prompt + PLAIN_ANSWER },
        away,
      );
      return { ...r, output: onlyAnswer(r.output) };
    } finally {
      gone();
    }
  }

  private async answer(input: ExecuteInput, away?: string): Promise<ExecuteResult> {
    if (input.review || input.plan)
      throw new ExecutorError('forbidden', `${this.kind.name} answers only in its person's chats`);
    const rest = {
      ...{ workdir: input.workdir, readDirs: input.readDirs, chat: input.chat },
      ...{ readOnly: input.readOnly, model: input.model, effort: input.effort },
    };
    const key = JSON.stringify([rest, input.warm?.context]);
    const known = input.warm ? await this.waiting.take(input.warm, key) : null;
    if (input.signal.aborted) {
      await known?.stop();
      throw new ExecutorError('cancelled', 'cancelled before start');
    }
    const program = known ?? (await this.start(input, away));
    const soFar = new AnswerSoFar(Date.now(), true);
    const timeoutMs = this.opts.timeoutMs ?? 15 * 60_000;
    const chosen = input.model ?? this.opts.model;
    let text = '';
    let said = '';
    let heard = false;
    let refused = 0;
    let goneOn = 0;
    let sessionId = '';
    let asked = false;
    let thinking = false;
    const tools = new Map<unknown, Json>();
    /** Ends it when it did what it may not. */
    let end: ((v: Failed) => void) | undefined;
    let broke = '';
    const allowed = new Set<unknown>();
    const live = () => input.onLive?.(soFar.now);

    const onSays = (m: Json, send: Send) => {
      const params = obj(m.params);
      if (m.id !== undefined) {
        if (m.method !== 'session/request_permission')
          return send({
            ...{ jsonrpc: '2.0', id: m.id },
            error: { code: -32601, message: 'Nobody can answer this here.' },
          });
        const yes = mayDo(params.toolCall, input);
        if (yes) allowed.add(obj(params.toolCall).toolCallId);
        else refused++;
        const option = list(params.options).find(
          (x) => x.kind === (yes ? 'allow_once' : 'reject_once'),
        );
        return send({
          ...{ jsonrpc: '2.0', id: m.id },
          result: {
            outcome: option
              ? { outcome: 'selected', optionId: option.optionId }
              : { outcome: 'cancelled' },
          },
        });
      }
      // What it repeats of an earlier conversation is not this answer.
      if (!asked || m.method !== 'session/update' || params.sessionId !== sessionId) return;
      if (obj(params._meta).isReplay || obj(obj(params.update)._meta).isReplay) return;
      const u = obj(params.update);
      const more = str(obj(u.content).text);
      // What a program's own switches are for, looked at once more: they may change with its version.
      if (
        (!input.chat && !!u.name && u.name === this.kind.searches) ||
        (input.closed && u.status === 'completed' && !allowed.has(u.toolCallId))
      ) {
        broke = `${this.kind.name} did something it may not do here`;
        return end?.({ failed: { text: broke } });
      }
      if (u.sessionUpdate !== 'agent_thought_chunk') thinking = false;
      switch (u.sessionUpdate) {
        case 'agent_thought_chunk':
          heard = true;
          soFar.think(more, thinking);
          thinking = true;
          return live();
        case 'agent_message_chunk':
          heard = true;
          if ((!text || said) && (said || SAID_ERROR.test(more))) {
            said += more;
            return;
          }
          text += more;
          soFar.answer(more);
          return live();
        case 'tool_call':
          heard = true;
          tools.set(u.toolCallId, u);
          // What it wrote before it did something was not yet its answer.
          if (text.trim()) {
            soFar.think(text.trim());
            soFar.startAnswer();
            text = '';
          }
          return;
        case 'tool_call_update': {
          // Only what changed comes again.
          const t: Json = { ...tools.get(u.toolCallId), ...u };
          tools.set(u.toolCallId, t);
          if (u.status !== 'completed') return;
          const raw = obj(t.rawInput);
          const place = str(list(t.locations)[0]?.path) || str(raw.file_path) || str(raw.Path);
          if (t.kind === 'edit' && place)
            soFar.step(
              'file',
              shortPath(
                realPath(resolve(input.workdir, place)),
                realPath(input.workdir),
                input.chat && { ...input.chat, out: realPath(input.chat.out) },
              ),
            );
          else if (t.kind === 'fetch') soFar.step('page', str(raw.url) || str(t.title));
          else if (str(raw.query)) soFar.step('search', str(raw.query));
          else return;
          return live();
        }
      }
    };

    const ask = (
      prompt: string,
      first: boolean,
      calls: Calls,
      done: (v: Open | Failed) => void,
      open: Open,
    ) => {
      asked = true;
      const before = refused;
      const pictures = first ? (input.images ?? []) : [];
      calls.call(
        'session/prompt',
        {
          sessionId: open.sessionId,
          prompt: [
            { type: 'text', text: prompt },
            ...pictures.flatMap((path) => {
              const data = readFileSync(path);
              const type = detectFile(data)?.type;
              return type ? [{ type: 'image', mimeType: type, data: data.toString('base64') }] : [];
            }),
          ],
        },
        (r) => {
          if ('error' in r) return done({ failed: acpError(r.error) });
          if (said) return done({ failed: { text: said.replace(SAID_ERROR, '').trim() } });
          if (!text.trim() && refused > before && goneOn++ < GO_ON_AT_MOST)
            return ask(GO_ON, false, calls, done, open);
          done(open);
        },
      );
    };
    const settle = (open: Open, calls: Calls, done: (v: Open | Failed) => void) => {
      sessionId = open.sessionId;
      end = done;
      input.onSession?.(sessionId);
      const options = list(open.session.configOptions);
      const wanted: Array<[string, string]> = [];
      for (const [category, value] of [
        ['model', chosen],
        [EFFORT, input.effort],
      ] as const) {
        const option = options.find((c) => c.category === category);
        if (!value || !option || option.currentValue === value) continue;
        if (list(option.options).some((x) => x.value === value))
          wanted.push([str(option.id), value]);
        else if (category === 'model' && input.model)
          return done({ failed: { text: `model "${value}" not found` } });
      }
      const model = ModelId.safeParse(
        chosen ?? options.find((c) => c.category === 'model')?.currentValue,
      ).data;
      if (model) input.onModel?.(model);
      const next = () => {
        const w = wanted.shift();
        if (!w) return ask(input.prompt, true, calls, done, open);
        calls.call('session/set_config_option', { sessionId, configId: w[0], value: w[1] }, (r) =>
          'error' in r ? done({ failed: acpError(r.error) }) : next(),
        );
      };
      next();
    };

    let calls: Calls;
    let value: Open | Failed | undefined;
    const before = known && this.sessions.get(known);
    const r = await program.talk<Open | Failed>(
      { signal: input.signal, timeoutMs },
      ...(before
        ? ([
            (send: Send) => {
              calls = new Calls(send);
              sessionId = before.sessionId;
              input.onSession?.(sessionId);
              const model = ModelId.safeParse(
                chosen ??
                  list(before.session.configOptions).find((c) => c.category === 'model')
                    ?.currentValue,
              ).data;
              if (model) input.onModel?.(model);
              ask(input.warm!.prompt, true, calls, (v) => (value = v), before);
            },
            (m: Json, send: Send) => {
              if (!calls.answer(m)) onSays(m, send);
              return value;
            },
          ] as const)
        : this.opening(input, onSays, settle)),
    );
    if ('value' in r && 'session' in r.value) {
      this.sessions.set(program, r.value);
      if (input.warm) void this.waiting.keep(input.warm.chatId, key, input.run.id, program);
      else if (away) await program.stop();
      else void program.stop();
      return { provider: this.name, sessionId: r.value.sessionId, output: parsePlain(text) };
    }
    await program.stop();
    if (broke) throw new ExecutorError('forbidden', broke);
    if ('value' in r) {
      const { failed, lost } = r.value as Failed;
      const again = { ...input };
      delete again.sessionId;
      // It does not know the earlier conversation (any more). The prompt has the whole chat.
      if (lost && failed.code !== -32000) return this.execute(again);
      throw toExecutorError(failed, !!input.model);
    }
    if (r.why === 'cancelled') throw new ExecutorError('cancelled', 'cancelled');
    if (r.why === 'timeout')
      throw new ExecutorError('error', `timed out after ${Math.round(timeoutMs / 1000)}s`);
    // It ended while it waited: nobody needs to notice.
    if (known && !heard) return this.execute(input);
    if (program.error?.code === 'ENOENT')
      throw new ExecutorError('unavailable', `${this.kind.name}: ${program.error.message}`);
    throw toExecutorError(
      { text: program.stderr.trim().slice(-600) || `it ended with code ${program.code}` },
      false,
    );
  }
}
