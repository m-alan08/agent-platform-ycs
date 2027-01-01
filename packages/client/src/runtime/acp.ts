/**
 * (1.17.0) An answer in a chat from a program that speaks the Agent Client Protocol: JSON-RPC over
 * its own lines, https://agentclientprotocol.com. The program runs inside a lock of the operating
 * system (locked-program.ts), runs no commands, and asks here before it changes a file or opens a
 * page. Without the lock it is not started.
 */
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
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
import { CODE_SERVER, CODE_TOOL, CodeTool } from './code-tool';
import { type Allow, OnlyHosts, isOutside } from './only-hosts';
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  ExecutorError,
  classifyProviderError,
  isUnknownModel,
  outputSchema,
  parseOutput,
  shortPath,
} from './executor';
import { AnswerSoFar, plainSoFar } from './live';
import { type ProgramLock, lockedIn, realPath, within } from './locked-program';
import { GeminiChats } from './follow/gemini';
import { GrokChats } from './follow/grok';
import { OwnAcp } from './own/acp';
import { isAgentConfigPath } from './repo';
import { findOnPath } from './platform';
import { canLockIn, privatePlaces } from './sandbox';
import type { UsageReading } from './usage';
import { LineProgram, type Send, WarmPrograms } from './warm';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const addressOf = (raw: Json) => str(raw.url) || str(raw.Url) || str(raw.URL);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The place a look goes to, as each of the programs says it. Null: it is no look. */
const lookAt = (call: Json, raw: Json, workdir: string): string | null =>
  raw.variant === 'ReadFile'
    ? str(raw.target_file)
    : raw.variant === 'ListDir'
      ? str(raw.target_directory)
      : raw.variant === 'Grep'
        ? str(raw.path ?? workdir)
        : call.kind === 'read' && !raw.variant && raw.Path !== undefined
          ? str(raw.Path)
          : null;

/**
 * Only something inside. A file that is not there may be looked for by a plain name; anything else
 * the program may read in a way of its own, as "~" or a variable.
 */
function mayLook(place: string, workdir: string, dirs: string[]): boolean {
  if (!place || place.startsWith('~')) return false;
  const full = realPath(resolve(workdir, place));
  return (
    (existsSync(full) || /^[\w./ -]+$/.test(place)) && dirs.some((d) => within(realPath(d), full))
  );
}

type Pages = NonNullable<ExecuteInput['chat']>['pages'];
function mayOpen(address: string, pages: Pages): boolean {
  try {
    const { protocol, hostname: host } = new URL(address);
    if (!/^https?:$/.test(protocol) || /^(localhost|127\.|\[|0\.)|\.local(host)?$/.test(host))
      return false;
    return (
      pages === 'all' || pages.some((h) => host === h || host === `www.${h}` || `www.${host}` === h)
    );
  } catch {
    return false;
  }
}

/** What a chat's answer may do. Everything that is not clearly allowed is not. */
export function mayDo(
  toolCall: unknown,
  o: Pick<ExecuteInput, 'workdir' | 'readDirs' | 'readOnly' | 'chat' | 'closed'>,
): boolean {
  const call = obj(toolCall);
  const raw = obj(call.rawInput);
  const place = lookAt(call, raw, o.workdir);
  if (place !== null)
    return mayLook(place, o.workdir, [
      ...[o.workdir, ...(o.readDirs ?? [])],
      ...(o.chat ? [o.chat.out] : []),
    ]);
  if (o.closed) return false;
  if (isOurs(raw)) return !!o.chat?.code;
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
      return mayOpen(addressOf(raw), o.chat.pages);
    }
    // The web. Looking for files names a place, and is not asked about here.
    case 'search':
      return !!o.chat && !!str(raw.query) && !paths.length;
    default:
      return false;
  }
}

/** Our own tool, as each of the programs names it. What it runs is locked in by us. */
const isOurs = (raw: Json) =>
  (raw.ServerName === CODE_SERVER && raw.ToolName === CODE_TOOL) ||
  raw.tool_name === `${CODE_SERVER}__${CODE_TOOL}` ||
  (raw.providerIdentifier === CODE_SERVER && raw.toolName === CODE_TOOL);

/** An answer that is to be JSON, from a program that takes no schema and may write around it. */
export function parseSaid(text: string): RunOutput {
  const at = text.indexOf('{');
  if (at < 0) throw new ExecutorError('bad_output', 'the answer has no JSON');
  try {
    return parseOutput(JSON.parse(text.slice(at, text.lastIndexOf('}') + 1)));
  } catch (e) {
    if (e instanceof ExecutorError) throw e;
    throw new ExecutorError('bad_output', 'the answer is not JSON');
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
  const fit = (key: string, value: unknown) => {
    try {
      parseOutput({ ...base, [key]: structuredClone(value) });
      return true;
    } catch {
      return false;
    }
  };
  const fits = Object.entries(more).flatMap(([key, value]): Array<[string, unknown]> => {
    if (
      ![
        'teamMessages',
        'questions',
        'remember',
        'proposal',
        'needsPicture',
        'filesChanged',
      ].includes(key)
    )
      return [];
    if (fit(key, value)) return [[key, value]];
    const some = Array.isArray(value) ? value.filter((v) => fit(key, [v])) : [];
    return some.length && fit(key, some) ? [[key, some]] : [];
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
/** Cursor also calls a switch for thinking by that name, which is on or off and no effort. */
export const findEffort = (options: Json[]) =>
  options.find((c) => c.category === EFFORT && !list(c.options).some((x) => x.value === 'true'));

/** What a new session says about its models. */
export function modelsFromAcp(session: unknown): AiModel[] {
  const options = list(obj(session).configOptions);
  const model = options.find((c) => c.category === 'model');
  const effortsOf = (from: Json[]) => {
    const effort = findEffort(from);
    const now = EffortLevel.safeParse(effort?.currentValue).data;
    return {
      efforts: list(effort?.options)
        .flatMap((e) => EffortLevel.safeParse(e.value).data ?? [])
        .slice(0, 10),
      ...(now ? { defaultEffort: now } : {}),
    };
  };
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
      // Some say it for each model, others once for all.
      ...effortsOf(m.configOptions ? list(m.configOptions) : options),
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
    text: [str(e.message), str(data.message) || str(data.details) || str(e.data)]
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

/** A "no" ends the whole turn in these programs. It is asked to go on without what it wanted. */
const GO_ON =
  'That was refused by the rules and stays refused. Go on without it, and give your answer now.';
const GO_ON_AT_MOST = 3;
/** Its own word for "something went wrong here". */
const INTERNAL = -32603;
const again = (why: string) =>
  `That could not be used: ${why}. Reply again, only with the JSON that was asked for.`;
const AGAIN_AT_MOST = 2;

export interface AcpExecutorOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
  /** Its settings and sign-in. */
  home?: string;
  /** Tests: added to its environment, and the sign-in that goes with it. */
  env?: Record<string, string>;
  auth?: string;
  /** Tests: a script that `bin` runs. */
  script?: string;
  /** Tests: whether a page is out in the internet. */
  outside?: typeof isOutside;
  /** Tests: a stand-in that needs no lock. */
  unlocked?: boolean;
}

/** Where the makers' installers put it: a program that starts with the Mac has a short PATH. */
const USUAL = [join('.local', 'bin'), join('.grok', 'bin')].map((d) => join(homedir(), d));

export function findProgram(
  bin: string,
  path = [process.env.PATH ?? '', ...USUAL].join(delimiter),
  is: (path: string) => boolean = () => true,
): string | null {
  // There a program has an ending to its name, and npm's is a small file that leads to it.
  if (process.platform === 'win32') {
    const file = findOnPath(bin, path);
    return file && is(file) ? file : null;
  }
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
        return is(p);
      } catch {
        return false;
      }
    }) ?? null
  );
}

/** The program of one of these AIs on this computer. */
export const findAcp = (kind: AcpKind, bin = kind.bin): string | null =>
  findProgram(
    bin,
    [process.env.PATH ?? '', ...USUAL, ...(kind.places?.() ?? [])].join(delimiter),
    bin === kind.bin ? kind.is : undefined,
  );

export type Reply = { result: Json } | { error: unknown };

/** One conversation with the program: calls by number, and what it says by itself. */
export class Calls {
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

/** A new folder in there. What programs left in theirs more than a day ago goes. */
function temporary(all: string): string {
  mkdirSync(all, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(all)) {
    const old = join(all, name);
    if (Date.now() - (statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 86_400_000)
      rmSync(old, { recursive: true, force: true });
  }
  return mkdtempSync(join(all, 't'));
}

export class AcpExecutor implements Executor {
  readonly name: string;
  readonly plainReply = true;
  readonly modelsSignedIn = true;
  /** (1.19.0) With its person's own setup. */
  readonly own?: OwnAcp;
  readonly chats?: Executor['chats'];
  private kind: AcpKind;
  private waiting = new WarmPrograms();
  private sessions = new WeakMap<LineProgram, Open>();
  private codeTool = new CodeTool();
  private upstream = process.env.HTTPS_PROXY || process.env.https_proxy;
  private net = new OnlyHosts({ upstream: this.upstream });
  private restarted = new WeakSet<ExecuteInput>();
  private code = new WeakMap<LineProgram, Awaited<ReturnType<CodeTool['for']>>>();
  constructor(
    app: AcpApp,
    private opts: AcpExecutorOptions = {},
  ) {
    this.kind = ACP_KINDS[app];
    this.name = `${app}-acp`;
    const how = this.kind.usage;
    if (how) this.usage = (signal) => this.readUsage(how, signal);
    if (app !== 'cursor') this.own = new OwnAcp(app, opts);
    if (app === 'grok') this.chats = () => new GrokChats();
    if (app === 'gemini')
      this.chats = () =>
        new GeminiChats(() => findAcp(this.kind, opts.bin), undefined, { ours: this.home });
  }

  private get home() {
    return this.opts.home ?? acpHome(this.kind.app);
  }

  closes = async () =>
    !!this.kind.closed &&
    !!findAcp(this.kind, this.opts.bin) &&
    (!!this.opts.unlocked || (await canLockIn()));
  close = async () => {
    await this.own?.close();
    await this.waiting.close();
    await this.codeTool.close();
    await this.net.close();
  };
  /** Not by the program: it asks us, see code-tool.ts. */
  locksCode = () => canLockIn();

  models = async (signal: AbortSignal): Promise<AiModel[] | null> => {
    const program = await this.start({ workdir: this.home }).catch(() => null);
    if (!program) return null;
    const r = await program.talk<Open | Failed>(
      { signal, timeoutMs: 30_000 },
      ...this.opening({ workdir: this.home }, undefined, (open, calls, done) => {
        if (!this.kind.models) return done(open);
        calls.call(this.kind.models, {}, (r) => {
          const each = 'result' in r ? list(r.result.models) : [];
          if (!each.length) return done(open);
          const configOptions = list(open.session.configOptions).map((c) =>
            c.category === 'model' ? { ...c, options: each } : c,
          );
          done({ ...open, session: { ...open.session, configOptions } });
        });
      }),
    );
    void program.stop();
    const models = 'value' in r && 'session' in r.value ? modelsFromAcp(r.value.session) : [];
    if (!models.length) return null;
    const own = this.opts.model;
    return own && models.some((m) => m.id === own)
      ? models.map((m) => ({ ...m, isDefault: m.id === own }))
      : models;
  };

  private usageSession: string | undefined;
  usage?: (signal: AbortSignal) => Promise<UsageReading | null>;
  private readUsage = async (how: NonNullable<AcpKind['usage']>, signal: AbortSignal) => {
    const program = await this.start({ workdir: this.home }).catch(() => null);
    if (!program) return null;
    let said = '';
    let answer: unknown;
    // The same session each time: they keep every one of them on the disk.
    const old = this.usageSession;
    const r = await program.talk<Open | Failed>(
      { signal, timeoutMs: 30_000 },
      ...this.opening(
        { workdir: this.home, ...(old ? { sessionId: old } : {}) },
        (m) => {
          const u = obj(obj(m.params).update);
          if (answer === '' && u.sessionUpdate === 'agent_message_chunk')
            said += str(obj(u.content).text);
        },
        (open, calls, done) => {
          answer = '';
          const then = (a: Reply) => {
            if ('error' in a) return done({ failed: acpError(a.error) });
            answer = 'say' in how ? said : a.result;
            done(open);
          };
          if ('call' in how) return calls.call(how.call, {}, then);
          const prompt = [{ type: 'text', text: how.say }];
          calls.call('session/prompt', { sessionId: open.sessionId, prompt }, then);
        },
      ),
    );
    void program.stop();
    const ok = 'value' in r && 'session' in r.value;
    this.usageSession = ok ? (r.value as Open).sessionId : undefined;
    return (ok && this.kind.readUsage?.(answer)) || null;
  };

  private async start(
    input: Pick<ExecuteInput, 'workdir' | 'readDirs' | 'readOnly' | 'chat' | 'closed'>,
    /** Its home for this one question. */
    away?: string,
  ): Promise<LineProgram> {
    const found = findAcp(this.kind, this.opts.bin);
    if (!found) throw new ExecutorError('unavailable', `${this.kind.name} is not installed here`);
    const home = this.home;
    const kept = prepareHome(this.kind, home);
    const closed = away ? this.kind.closed?.(away, home) : undefined;
    if (closed) prepareHome(closed, away!);
    for (const f of closed?.copies ?? [])
      // At a second start it may have renewed its copy already.
      if (existsSync(join(home, f)) && !existsSync(join(away!, f))) {
        mkdirSync(dirname(join(away!, f)), { recursive: true, mode: 0o700 });
        copyFileSync(join(home, f), join(away!, f));
      }
    const web = !!input.chat;
    const args = closed?.args ?? this.kind.args(home, web);
    // On a Mac the one that everybody shares is closed, and without any Grok can use no tool.
    const TMPDIR = temporary(join(away ?? home, 'tmp'));
    const env: Record<string, string> = {
      ...(closed?.env ?? this.kind.env(home, web)),
      TMPDIR,
      ...this.opts.env,
    };
    const { script } = this.opts;
    const runs = script
      ? { program: found, args: [script], parts: [script] }
      : this.kind.is?.(found)
        ? this.kind.runs?.(found)
        : undefined;
    const bin = runs?.program ?? found;
    args.unshift(...(runs?.args ?? []));
    const at = { cwd: input.workdir, env, noCommands: true };
    if (this.opts.unlocked)
      return this.withCode(new LineProgram(bin, args, at, 5000), await this.codeFor(input));
    const code = await this.codeFor(input);
    const git = join(input.workdir, '.git');
    const { chat } = input;
    const needs = this.kind.needs?.(process.platform) ?? [];
    for (const d of needs) mkdirSync(d, { recursive: true, mode: 0o700 });
    const lock: ProgramLock = {
      program: bin,
      ...(runs ? { parts: runs.parts } : {}),
      read: [
        ...(input.readDirs ?? []),
        ...(input.readOnly ? [input.workdir] : []),
        // Of a company network, without which it reaches nobody.
        ...['SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'].flatMap((k) => env[k] ?? process.env[k] ?? []),
      ],
      // The sign-in is renewed where it lies. The chats beside it are not there for a question.
      write: [
        ...needs,
        ...(closed ? [away!, ...(closed.shares ?? [])] : [home]),
        ...(input.readOnly ? [] : [input.workdir]),
        ...(chat ? [chat.out] : []),
      ],
      keep: [...(closed ? [] : kept), ...(existsSync(git) ? [git] : [])],
      hide: privatePlaces(input.closed?.root ?? chat?.root ?? home),
      alone: true,
      // Without its own connection rules, it still has no business with what listens here.
      ...(this.kind.hosts || this.upstream ? {} : { here: code ? [code.port] : [] }),
    };
    if (!(await canLockIn()) || !lockedIn(args, lock, input.workdir))
      throw new ExecutorError(
        'unavailable',
        `${this.kind.name} needs this computer to lock it in, and it cannot`,
      );
    const net = this.kind.hosts && (await this.net.for(this.reaches(chat?.pages ?? [])));
    if (net) {
      const ports = [net.port, ...(code ? [code.port] : [])];
      lock.only = { ports, doors: await this.net.doorsTo(ports) };
      Object.assign(env, net.env);
    }
    const locked = lockedIn(args, lock, input.workdir)!;
    const program = new LineProgram(locked.bin, locked.args, at, 5000);
    if (net) void program.closed.then(net.end);
    return this.withCode(program, code);
  }

  /** Where it may connect to: its maker, and in a chat the pages it may open there. */
  private reaches =
    (pages: Pages): Allow =>
    (host, port) =>
      (port === 443 && this.kind.hosts!.some((h) => host === h || host.endsWith(`.${h}`))) ||
      ((port === 443 || port === 80) && mayOpen(`https://${host}`, pages));

  private async codeFor({ chat, workdir: cwd }: Pick<ExecuteInput, 'workdir' | 'chat'>) {
    return chat?.code ? this.codeTool.for({ lock: chat.code, cwd, root: chat.root }) : undefined;
  }

  private withCode(program: LineProgram, code: Awaited<ReturnType<CodeTool['for']>> | undefined) {
    if (!code) return program;
    this.code.set(program, code);
    void program.closed.then(code.end);
    return program;
  }

  /** Introduces us and opens the session, or finds out why not. */
  private opening(
    o: { workdir: string; sessionId?: string; mcp?: object[] },
    onUpdate?: (m: Json, send: Send) => void,
    then?: (open: Open, calls: Calls, done: (v: Open | Failed) => void) => void,
  ): [(send: Send) => void, (m: Json, send: Send) => Open | Failed | undefined] {
    let calls: Calls;
    let value: Open | Failed | undefined;
    const fail = (error: unknown, lost = false) =>
      void (value = { failed: acpError(error), ...(lost ? { lost } : {}) });
    const place = { cwd: o.workdir, mcpServers: o.mcp ?? [] };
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
        ? calls.call(
            this.kind.resume ?? 'session/resume',
            { sessionId: o.sessionId, ...place },
            opened,
          )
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
              ...this.kind.capabilities,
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
      throw new ExecutorError('unavailable', `${this.kind.name} cannot be closed in for this`);
    // Not to be guessed: its sign-in lies there, and what it reads may ask for it.
    const away = join(input.closed.root, `${input.run.id}-home-${randomBytes(16).toString('hex')}`);
    const gone = () => rmSync(away, { recursive: true, force: true });
    // Of a worker that ended in the middle of it.
    for (const d of existsSync(input.closed.root) ? readdirSync(input.closed.root) : [])
      if (d.startsWith(`${input.run.id}-home`))
        rmSync(join(input.closed.root, d), { recursive: true, force: true });
    mkdirSync(away, { recursive: true, mode: 0o700 });
    const { sessionId: _, warm: __, chat: ___, ...only } = input;
    try {
      const r = await this.answer(
        { ...only, readOnly: true, prompt: input.prompt + PLAIN_ANSWER },
        away,
      );
      return { ...r, output: onlyAnswer(r.output) };
    } finally {
      const { renews, copies } = this.kind.closed(away, this.home);
      for (const f of (renews && copies) || []) this.renewed(join(away, f), join(this.home, f));
      gone();
    }
  }

  /** Only what is newer than its own: another chat may have renewed it in the meantime. */
  private renewed(copy: string, own: string) {
    if (!existsSync(copy) || !existsSync(own)) return;
    if (readFileSync(copy).equals(readFileSync(own))) return;
    if (statSync(copy).mtimeMs <= statSync(own).mtimeMs) return;
    copyFileSync(copy, `${own}.new`);
    renameSync(`${own}.new`, own);
  }

  private async answer(input: ExecuteInput, away?: string): Promise<ExecuteResult> {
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
    const plain = !!input.chat || !!input.closed;
    const soFar = new AnswerSoFar(Date.now(), plain);
    // Only a chat's answer is text. The rest is read by programs.
    const question = plain
      ? input.prompt
      : `${input.prompt}\n\nThe schema:\n${JSON.stringify(outputSchema(input.review, false, input.plan))}`;
    let output: RunOutput | undefined;
    let wrong: unknown;
    let badly = 0;
    const timeoutMs = this.opts.timeoutMs ?? 15 * 60_000;
    const chosen = input.model ?? this.opts.model;
    let text = '';
    /** Before it did something. It is the answer after all if nothing comes behind it. */
    let earlier = '';
    let ownError: ReturnType<typeof acpError> | null = null;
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
    const code = this.code.get(program);
    code?.during({
      signal: input.signal,
      onRun: (command) => {
        soFar.step('code', command);
        live();
      },
    });

    const onSays = (m: Json, send: Send) => {
      const params = obj(m.params);
      if (m.id !== undefined) {
        if (m.method !== 'session/request_permission')
          return send({
            ...{ jsonrpc: '2.0', id: m.id },
            error: { code: -32601, message: 'Nobody can answer this here.' },
          });
        const call = obj(
          this.kind.asks?.(params.toolCall, tools.get(obj(params.toolCall).toolCallId)) ??
            params.toolCall,
        );
        const decide = (yes: boolean) => {
          if (yes) allowed.add(obj(params.toolCall).toolCallId);
          else refused++;
          const option = list(params.options).find(
            (x) => x.kind === (yes ? 'allow_once' : 'reject_once'),
          );
          send({
            ...{ jsonrpc: '2.0', id: m.id },
            result: {
              outcome: option
                ? { outcome: 'selected', optionId: option.optionId }
                : { outcome: 'cancelled' },
            },
          });
        };
        const yes = mayDo(call, input);
        // A name can lead to this computer or its network.
        if (yes && call.kind === 'fetch')
          return void (this.opts.outside ?? isOutside)(
            addressOf(obj(call.rawInput)),
            this.upstream,
          ).then(decide);
        return decide(yes);
      }
      // What it repeats of an earlier conversation is not this answer.
      if (!asked || m.method !== 'session/update' || params.sessionId !== sessionId) return;
      if (obj(params._meta).isReplay || obj(obj(params.update)._meta).isReplay) return;
      const u = obj(params.update);
      const more = str(obj(u.content).text);
      // What a program's own switches are for, looked at once more: they may change with its version.
      if (
        input.closed &&
        u.status === 'completed' &&
        !allowed.has(u.toolCallId) &&
        !this.kind.unasked?.includes(str(tools.get(u.toolCallId)?.name)) &&
        !this.kind.looks?.(tools.get(u.toolCallId))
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
          if (ownError) return void (ownError.text += more);
          ownError = this.kind.saidError?.(more, !text.trim()) ?? null;
          if (ownError) return;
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
            earlier = text;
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
          else if (str(raw.query) || str(raw.searchTerm))
            soFar.step('search', str(raw.query) || str(raw.searchTerm));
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
          if (ownError) return done({ failed: ownError });
          if (!text.trim() && refused > before && goneOn++ < GO_ON_AT_MOST)
            return ask(GO_ON, false, calls, done, open);
          if (!text.trim()) text = earlier;
          earlier = '';
          try {
            output = plain ? parsePlain(text) : parseSaid(text);
          } catch (e) {
            const why = (e as Error).message;
            wrong = e;
            if (plain || badly++ >= AGAIN_AT_MOST) return done(open);
            text = '';
            soFar.startAnswer();
            return ask(again(why), false, calls, done, open);
          }
          done(open);
        },
      );
    };
    const settle = (open: Open, calls: Calls, done: (v: Open | Failed) => void) => {
      sessionId = open.sessionId;
      end = done;
      input.onSession?.(sessionId);
      let options = list(open.session.configOptions);
      const wanted: Array<[string, string | undefined]> = [
        ['model', chosen],
        [EFFORT, input.effort],
      ];
      const model = ModelId.safeParse(
        chosen ?? options.find((c) => c.category === 'model')?.currentValue,
      ).data;
      const next = (): void => {
        const w = wanted.shift();
        if (!w) {
          if (model) input.onModel?.(model);
          return ask(question, true, calls, done, open);
        }
        const [category, value] = w;
        const option =
          category === EFFORT ? findEffort(options) : options.find((c) => c.category === category);
        if (!value || !option || option.currentValue === value) return next();
        if (!list(option.options).some((x) => x.value === value))
          return category === 'model' && input.model
            ? done({ failed: { text: `model "${value}" not found` } })
            : next();
        calls.call(
          'session/set_config_option',
          { sessionId, configId: str(option.id), value },
          (r) => {
            if ('error' in r) return done({ failed: acpError(r.error) });
            // Another model may have other efforts.
            if (Array.isArray(r.result.configOptions)) options = list(r.result.configOptions);
            next();
          },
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
        : this.opening({ ...input, ...(code ? { mcp: [code.mcp] } : {}) }, onSays, settle)),
    );
    await code?.after();
    if ('value' in r && 'session' in r.value) {
      if (!output) {
        await program.stop();
        throw wrong;
      }
      this.sessions.set(program, r.value);
      if (input.warm) void this.waiting.keep(input.warm.chatId, key, input.run.id, program);
      else if (away) await program.stop();
      else void program.stop();
      return { provider: this.name, sessionId: r.value.sessionId, output };
    }
    await program.stop();
    if (broke) throw new ExecutorError('forbidden', broke);
    if ('value' in r) {
      const { failed, lost } = r.value as Failed;
      const again = { ...input };
      delete again.sessionId;
      // It does not know the earlier conversation (any more). The prompt has the whole chat.
      if (lost && failed.code !== -32000) return this.execute(again);
      // It fell over at its start, before it was asked anything, as Cursor does now and then.
      if (!asked && failed.code === INTERNAL && !this.restarted.has(input)) {
        const once = { ...input };
        this.restarted.add(once);
        return this.answer(once, away);
      }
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
