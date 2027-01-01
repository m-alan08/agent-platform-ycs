/**
 * (1.19.0) Gemini's and Grok's own programs as their person has them: with their settings, skills,
 * connectors and sign-in, over the Agent Client Protocol. acp.ts has the same programs locked in.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AgentCommand, type AgentMode, type AgentSetup, ModeId, ModelId } from '@ycs/protocol';
import { Calls, type Reply, acpError, findAcp, findEffort, toExecutorError } from '../acp';
import { ACP_KINDS, type AcpKind, acpHome } from '../acp-kinds';
import { ExecutorError } from '../executor';
import { LineProgram, type Send, type Told, WarmPrograms } from '../warm';
import { AcpReader, type Json, askOfAcp, isOurs, list, obj, str } from './acp-parts';
import { OWN_TIMEOUT_MS, type OwnInput, type OwnProgram, STOP_MS } from './program';

export type OwnAcpApp = 'gemini' | 'grok';

export interface OwnAcpOptions {
  bin?: string;
  /** Tests: added to its environment, and the sign-in that goes with it. */
  env?: Record<string, string>;
  auth?: string;
  /** Tests: a script that `bin` runs. */
  script?: string;
}

/** The ones that ask before they change something. Any other asks nothing, or nobody knows. */
const ASKING = new Set(['default', 'plan', 'accept-edits']);
/** Grok names none over this protocol, but it has these. */
const GROK_MODES: AgentMode[] = [
  { id: 'default', name: 'Ask', hint: 'Asks before changes and commands' },
  { id: 'plan', name: 'Plan', hint: 'Makes a plan first' },
  { id: 'auto', name: 'Auto-review', hint: 'Checks by itself what is safe', unasked: true },
  { id: 'always-approve', name: 'Always approve', hint: 'Asks nothing', unasked: true },
];
/** Commands that are a mode of ours, or that trust a repository for good. */
const SWITCHES = /^\s*\/(always-approve|yolo|auto|auto-review)\b/i;
const TRUSTS = /^\s*\/hooks-(trust|add)\b/i;

const NOT_ALLOWED = 'That mode is not allowed on this computer yet.';
const HELD = 'This answer asks first: the chosen mode is not allowed for it.';
/** Grok's permission mode is apart from its plan mode, and only its client can change it. */
const GROK_CHANGED = '_x.ai/yolo_mode_changed';
const isLooseGrok = (mode?: string) => !!GROK_MODES.find((m) => m.id === mode)?.unasked;

/** The mode that the `[ui]` of Grok's settings begins with, by its own rules. Of TOML only what that needs. */
export function grokBegins(toml: string): string {
  const ui: Record<string, string> = {};
  let table = '';
  for (const line of toml.split(/\r?\n/)) {
    const head = /^\s*\[\s*([^[\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
    if (head || /^\s*\[\[/.test(line)) table = head?.[1] ?? '[]';
    const m = /^\s*(ui\.)?(permission_mode|approval_mode|yolo)\s*=\s*["']?([\w-]*)/.exec(line);
    if (m && (m[1] ? !table : table === 'ui')) ui[m[2]!] = m[3]!;
  }
  const mode = ui.permission_mode ?? ui.approval_mode;
  if (mode === undefined) return ui.yolo === 'true' ? 'always-approve' : 'default';
  return mode === 'always-approve' || (mode === 'auto' && ui.permission_mode) ? mode : 'default';
}
/** Until Grok says something about a helper that is done. */
const WAKE_MS = 15_000;
const COMMANDS_MS = 3_000;

/** What a repository can bring that agy starts by itself, whoever wrote it. */
const AGY_FOLDERS = ['.agents', '.agent', '_agents', '_agent'];
const AGY_STARTS = ['hooks.json', 'plugins', 'plugins.json', 'sidecars', 'mcp_config.json'];

interface Open {
  sessionId: string;
  options: Json[];
  setup: AgentSetup;
  /** The mode it is in, when that is known. */
  mode?: string;
}

/** The program said no. */
class Refused extends Error {
  constructor(
    readonly failed: ReturnType<typeof acpError>,
    /** It does not know the session (any more). */
    readonly lost = false,
  ) {
    super(failed.text);
  }
}
type Call = (method: string, params: object) => Promise<Json>;

const commandsOf = (from: unknown): AgentCommand[] =>
  list(from)
    .filter((c) => str(c.name) && !SWITCHES.test(`/${str(c.name)}`))
    .slice(0, 2000)
    .map((c) => ({
      name: str(c.name).slice(0, 200),
      ...(str(c.description) ? { hint: str(c.description).slice(0, 1000) } : {}),
      ...(str(obj(c.input).hint) ? { input: str(obj(c.input).hint).slice(0, 300) } : {}),
    }));

export class OwnAcp implements OwnProgram {
  private kind: AcpKind;
  private waiting = new WarmPrograms();
  private opened = new WeakMap<LineProgram, Open>();
  /** What a session of Grok was told about its person: it takes that only when it begins. */
  private told = new Map<string, string>();
  constructor(
    private app: OwnAcpApp,
    private opts: OwnAcpOptions = {},
  ) {
    this.kind = ACP_KINDS[app];
  }

  close = () => this.waiting.close();

  /** Its settings say that it asks nothing, in any mode, and nothing said over the protocol helps. */
  private neverAsks(): boolean {
    if (this.app !== 'gemini') return false;
    const said = str(this.agySettings().toolPermission);
    return !!said && !['request-review', 'strict'].includes(said);
  }

  private home = () => this.opts.env?.HOME ?? homedir();
  private agySettings(): Json {
    const file = join(this.home(), '.gemini', 'antigravity-cli', 'settings.json');
    try {
      return obj(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return {}; // none, or it cannot read them either
    }
  }

  /**
   * The mode in which its person's own program begins. Over the protocol neither says it: agy always
   * says "default", whatever its settings say, and Grok says nothing.
   */
  private begins(offered: AgentMode[], now?: string): string | undefined {
    if (this.app === 'grok') {
      const at = this.opts.env?.GROK_HOME ?? process.env.GROK_HOME ?? join(this.home(), '.grok');
      try {
        return grokBegins(readFileSync(join(at, 'config.toml'), 'utf8'));
      } catch {
        return 'default';
      }
    }
    // Since agy 1.5.7: "auto" where nothing is set and it is offered. An empty one is "default".
    const { agentMode } = this.agySettings();
    const id = agentMode === undefined ? 'auto' : str(agentMode) || 'default';
    return offered.some((m) => m.id === id) ? id : now;
  }

  private start(cwd: string, trusted: boolean): LineProgram {
    const bin = findAcp(this.kind, this.opts.bin);
    if (!bin) throw new ExecutorError('unavailable', `${this.kind.name} is not installed here`);
    const { script, env } = this.opts;
    const at = (() => {
      if (this.app === 'gemini')
        return {
          args: ['acp'],
          env: { AGY_CLI_DISABLE_AUTO_UPDATE: '1', GEMINI_API_KEY: undefined },
        };
      const home = join(env?.HOME ?? homedir(), '.grok');
      const ours = this.kind.signIn!(acpHome('grok'));
      return {
        args: ['--no-auto-update', 'agent', '--no-leader', 'stdio'],
        env: {
          GROK_DISABLE_AUTOUPDATER: '1',
          // Only for this program. Its own list of folders stays as it is.
          GROK_FOLDER_TRUST: trusted ? '0' : '1',
          XAI_API_KEY: undefined,
          // They signed in here, and never in their terminal.
          ...(!process.env.GROK_HOME && !existsSync(join(home, 'auth.json')) && existsSync(ours)
            ? { GROK_AUTH_PATH: ours }
            : {}),
        },
      };
    })();
    return new LineProgram(
      bin,
      [...(script ? [script] : []), ...at.args],
      { cwd, own: true, env: { ...at.env, ...env } },
      5000,
    );
  }

  /** One conversation, step by step. Resolves with what `steps` does, or with why it did not end. */
  private async talk<T>(
    program: LineProgram,
    o: { signal: AbortSignal; timeoutMs: number },
    steps: (call: Call, send: Send) => Promise<T>,
    says: (m: Json, send: Send) => void,
  ): Promise<Told<T>> {
    const over = new AbortController();
    let calls: Calls;
    let out: { value: T } | { error: unknown } | undefined;
    const r = await program.talk<never>(
      { signal: AbortSignal.any([o.signal, over.signal]), timeoutMs: o.timeoutMs },
      (send) => {
        calls = new Calls(send);
        const call: Call = (method, params) =>
          new Promise((resolve, reject) =>
            calls.call(method, params, (a: Reply) =>
              'error' in a ? reject(new Refused(acpError(a.error))) : resolve(a.result),
            ),
          );
        void steps(call, send)
          .then(
            (value) => (out = { value }),
            (error: unknown) => (out = { error }),
          )
          .then(() => over.abort());
      },
      (m, send) => {
        if (!calls.answer(m)) says(m, send);
        return undefined;
      },
    );
    if (!out) return r;
    if ('error' in out) throw out.error;
    return out;
  }

  /** Introduces us and opens the session. */
  private async open(
    call: Call,
    o: {
      cwd: string;
      session?: string;
      fork?: boolean;
      mcp: object[];
      dirs: string[];
      meta: object;
    },
  ): Promise<Open> {
    const began = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {}, url: {} },
        plan: {},
      },
      clientInfo: { name: 'agentycs', version: '1' },
    });
    const signedOut = (message: string) => new Refused({ code: -32000, text: message });
    const auth = this.opts.auth ?? this.kind.auth(began);
    // Anything else would open a browser, and nobody asked for that.
    if (auth === null) throw signedOut('Not signed in');
    if (auth !== undefined)
      await call('authenticate', { methodId: auth }).catch((e: Error) => {
        throw signedOut(e.message);
      });
    const can = obj(obj(began.agentCapabilities).sessionCapabilities);
    const place = {
      cwd: o.cwd,
      mcpServers: o.mcp,
      ...(o.dirs.length && can.additionalDirectories ? { additionalDirectories: o.dirs } : {}),
      ...(Object.keys(o.meta).length ? { _meta: o.meta } : {}),
    };
    const r = o.session
      ? await call(o.fork ? 'session/fork' : can.resume ? 'session/resume' : 'session/load', {
          sessionId: o.session,
          ...place,
        }).catch((e: unknown) => {
          throw e instanceof Refused && e.failed.code !== -32000 ? new Refused(e.failed, true) : e;
        })
      : await call('session/new', place);
    const sessionId = str(r.sessionId) || o.session;
    if (!sessionId) throw new Refused({ text: 'it opened no session' });
    const never = this.neverAsks();
    const said = list(obj(r.modes).availableModes).flatMap((m): AgentMode[] =>
      ModeId.safeParse(m.id).success
        ? [
            {
              id: str(m.id),
              name: (str(m.name) || str(m.id)).slice(0, 300),
              ...(str(m.description) ? { hint: str(m.description).slice(0, 1000) } : {}),
              ...(never || !ASKING.has(str(m.id)) ? { unasked: true } : {}),
            },
          ]
        : [],
    );
    const now = ModeId.safeParse(obj(r.modes).currentModeId).data;
    // Grok does not say in which mode an earlier session is.
    const mode = now ?? (this.app === 'grok' && !o.session ? 'default' : undefined);
    const modes = (said.length || this.app === 'gemini' ? said : GROK_MODES).slice(0, 30);
    // Not the one of this session: all chats without a chosen mode begin with it.
    const begins = this.begins(modes, now);
    return {
      sessionId,
      options: list(r.configOptions),
      setup: {
        own: true,
        modes,
        ...(begins ? { mode: begins } : {}),
        commands: [],
      },
      ...(mode ? { mode } : {}),
    };
  }

  async setup(signal: AbortSignal): Promise<AgentSetup | null> {
    const program = this.start(tmpdir(), false);
    let commands: AgentCommand[] | undefined;
    let named = () => {};
    try {
      const r = await this.talk(
        program,
        { signal, timeoutMs: 30_000 },
        async (call) => {
          const { setup } = await this.open(call, { cwd: tmpdir(), mcp: [], dirs: [], meta: {} });
          // They come by themselves, a little later.
          if (!commands)
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, COMMANDS_MS);
              named = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          return { ...setup, commands: commands ?? [] };
        },
        (m, send) => {
          const u = obj(obj(m.params).update);
          if (u.sessionUpdate === 'available_commands_update') {
            commands = commandsOf(u.availableCommands);
            named();
          } else if (m.id !== undefined) this.cannot(m, send);
        },
      );
      return 'value' in r ? r.value : null;
    } catch (e) {
      if (e instanceof Refused)
        return e.failed.code === -32000 ? { own: false, modes: [], commands: [] } : null;
      throw e;
    } finally {
      await program.stop();
    }
  }

  private cannot = (m: Json, send: Send) =>
    send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Not possible here' } });

  /** What must hold before it is started at all. */
  private check(i: OwnInput, text: string) {
    if (this.neverAsks() && !i.unasked)
      throw new ExecutorError(
        'forbidden',
        `${this.kind.name} is set to run everything without asking (toolPermission in its settings). ` +
          'Choose a mode here to allow that on this computer, or change that setting.',
      );
    if (this.app === 'gemini' && !i.trusted && !i.theirs)
      for (const d of AGY_FOLDERS)
        for (const f of AGY_STARTS)
          if (existsSync(join(i.workdir, d, f)))
            throw new ExecutorError(
              'forbidden',
              `This repository brings ${d}/${f}, which ${this.kind.name} would start at once. ` +
                'That has to be allowed on this computer first.',
            );
    if (TRUSTS.test(text) && !i.trusted)
      throw new ExecutorError('forbidden', 'That has to be allowed on this computer first.');
    if (SWITCHES.test(text) && !i.unasked) throw new ExecutorError('forbidden', NOT_ALLOWED);
  }

  /** The session of this chat that began by itself in a mode that asks nothing, and that mode. */
  private startFile = (i: OwnInput) => join(i.scratch, 'started-unasked.json');
  private keepStart(i: OwnInput, session: string, mode: string) {
    mkdirSync(i.scratch, { recursive: true, mode: 0o700 });
    writeFileSync(this.startFile(i), JSON.stringify([session, mode]), { mode: 0o600 });
  }
  /** Whether it goes on in `mode`, which asks nothing, without anybody choosing that: only if it began so. */
  private beganIn(i: OwnInput, mode: string): boolean {
    if (!i.session) return true;
    try {
      const [session, began] = JSON.parse(readFileSync(this.startFile(i), 'utf8')) as unknown[];
      return session === i.session && began === mode;
    } catch {
      return false;
    }
  }

  /** What Grok is told when a session opens. Later only `GROK_CHANGED` changes it. */
  private grokAsks(i: OwnInput): object {
    if (i.unasked && i.mode === 'always-approve') return { yoloMode: true };
    if (i.unasked && i.mode === 'auto') return { autoMode: true };
    // What its settings say, if the person allowed that here and an earlier session began so.
    const begins = i.mode ? undefined : this.begins([]);
    return i.unasked && begins && (!isLooseGrok(begins) || this.beganIn(i, begins))
      ? {}
      : { yoloMode: false, autoMode: false };
  }

  async answer(input: OwnInput): Promise<{ provider: string; session?: string }> {
    // Grok makes no copies.
    if (input.beside && this.app === 'grok') {
      const { session: _open, beside: _beside, ...anew } = input;
      return this.answer(anew);
    }
    let text = input.session ? input.prompt : input.whole;
    this.check(input, text);
    const meta =
      this.app === 'grok'
        ? { ...this.grokAsks(input), ...(input.about ? { rules: input.about } : {}) }
        : input.about
          ? { antigravity: { systemPrompt: { append: input.about } } }
          : {};
    const key = JSON.stringify([
      [input.workdir, input.readDirs, input.tools, input.trusted, input.unasked],
      // What its person allowed for a session does not hold for somebody else's words.
      [input.model, input.effort, meta, !!input.others],
    ]);
    const known = await this.waiting.take(
      {
        chatId: input.chatId,
        ...(input.session && input.stays && !input.beside ? { after: input.session } : {}),
        prompt: '',
        context: '',
      },
      key,
    );
    if (input.signal.aborted) {
      await known?.stop();
      throw new ExecutorError('cancelled', 'cancelled before start');
    }
    const program = known ?? this.start(input.workdir, input.trusted);
    let open = known ? this.opened.get(known) : undefined;
    let reader: AcpReader | undefined;
    let call: Call;
    let send: Send = () => {};
    let commands: AgentCommand[] | undefined;
    let asked = false;
    let heard = false;
    let said = '';
    let ownError: ReturnType<typeof acpError> | null = null;
    /** What the person wants instead of what they refused. */
    const notes: string[] = [];
    /** Questions that are open, the tool that each is about, and how to say yes to it once. */
    const asks = new Map<string, { tool: string; once?: string }>();
    /** Grok's permission mode, and whether it was changed since its session opened. */
    let grants = 'default';
    let regranted = false;
    const calls = new Map<string, Json>();
    let stopping = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = () => {};
    const ended = new AbortController();

    const stop = () => {
      stopping = true;
      // It ends its turn itself, so that its session stays whole.
      if (asked && open)
        send({
          jsonrpc: '2.0',
          method: 'session/cancel',
          params: { sessionId: open.sessionId },
        });
      for (const id of [...asks.keys()]) input.book.withdraw(id);
      settled();
      stopTimer = setTimeout(() => ended.abort(), asked ? STOP_MS : 0);
    };
    input.signal.addEventListener('abort', stop, { once: true });

    const tell = (o: Open) => o.setup.commands.length && input.onSetup(o.setup);

    /** Only what the person allowed on this computer, whoever asks for it. */
    const toMode = async (o: Open, id: string): Promise<void> => {
      const mode = o.setup.modes.find((m) => m.id === id);
      if (mode?.unasked && !input.unasked) return reader?.notice(NOT_ALLOWED, 'info');
      if (!mode) return reader?.notice(`${this.kind.name} has no mode "${id}" here.`, 'info');
      const loose = this.app === 'grok' && isLooseGrok(id);
      if (this.app === 'grok') toGrants(loose ? id : 'default');
      const next = loose ? 'default' : id;
      if (o.mode === next) return;
      await call('session/set_mode', { sessionId: o.sessionId, modeId: next });
      o.mode = next;
    };
    /** As Grok's own app does it: it asks no more from now on, also not what it asks already. */
    const toGrants = (mode: string) => {
      if (mode === grants) return;
      grants = mode;
      regranted = true;
      const params = {
        ...{ yolo_mode: mode === 'always-approve', auto_mode: mode === 'auto' },
        permission_mode: mode === 'default' ? 'ask' : mode,
      };
      send({ jsonrpc: '2.0', method: GROK_CHANGED, params });
      if (mode === 'always-approve')
        for (const [askId, { once }] of [...asks])
          if (once) input.book.answer({ n: 0, kind: 'answer', askId, answer: { option: once } });
    };
    /** One after the other, so that the last one holds. Before the message `steps` does it. */
    const wants: string[] = [];
    let changing = false;
    const change = async (o: Open) => {
      if (changing) return;
      changing = true;
      for (let id = wants.shift(); id !== undefined; id = wants.shift())
        try {
          await toMode(o, id);
        } catch (e) {
          // Nothing is begun in a mode that asks less than the one that was chosen.
          if (!asked && !o.setup.modes.find((m) => m.id === id)?.unasked) throw e;
          reader?.notice(`It stays in its mode: ${(e as Error).message}`, 'info');
        }
      changing = false;
    };
    /** All that was chosen, for the case that it has to begin anew. */
    const chosen: string[] = [];
    input.onMode((id) => {
      chosen.push(id);
      wants.push(id);
      if (open && asked) void change(open);
    });
    const again = (i: OwnInput) =>
      this.answer({
        ...i,
        onMode: (f) => {
          input.onMode(f);
          for (const id of chosen) f(id);
        },
      });

    const question = (m: Json) => {
      const params = obj(m.params);
      const reply = (result: Json) => send({ jsonrpc: '2.0', id: m.id, result });
      const tool = obj(params.toolCall);
      const id = str(tool.toolCallId) || str(params.toolCallId);
      const before = calls.get(id);
      const a = askOfAcp(m, before);
      if (!a || !reader) {
        reader?.notice(str(m.method), 'detail', undefined, params);
        return this.cannot(m, send);
      }
      if (stopping) return reply(a.reply(null));
      const once =
        str(m.method) === 'session/request_permission'
          ? str(list(params.options).find((o) => o.kind === 'allow_once')?.optionId)
          : '';
      // In a mode that asks nothing it still asks what a rule or its company wants asked: passed on.
      if (once && isOurs({ ...before, ...tool }))
        return reply({ outcome: { outcome: 'selected', optionId: once } });
      asks.set(a.part.id, { tool: id, ...(once ? { once } : {}) });
      void input.book.ask(a.part).then((answer) => {
        asks.delete(a.part.id);
        const denied = answer && a.denies(answer);
        if (denied) reader?.deny(denied);
        if (answer?.note) notes.push(answer.note);
        reply(a.reply(answer));
      });
    };

    const says = (m: Json) => {
      const params = obj(m.params);
      const u = obj(params.update);
      if (m.id !== undefined) return question(m);
      if (m.method === '$/cancel_request')
        return input.book.withdraw(`ask:${String(params.requestId ?? params.id)}`);
      if (u.sessionUpdate === 'interaction_resolved')
        for (const [ask, { tool }] of asks)
          if (tool === str(u.tool_call_id)) input.book.withdraw(ask);
      // It can come right behind the session, before that is known here.
      if (!open && u.sessionUpdate === 'available_commands_update')
        commands = commandsOf(u.availableCommands);
      if (open && params.sessionId === open.sessionId) {
        if (u.sessionUpdate === 'available_commands_update') {
          commands = commandsOf(u.availableCommands);
          if (JSON.stringify(commands) !== JSON.stringify(open.setup.commands)) {
            open.setup = { ...open.setup, commands };
            tell(open);
          }
        } else if (u.sessionUpdate === 'current_mode_update') open.mode = str(u.currentModeId);
        else if (u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions))
          open.options = list(u.configOptions);
      }
      // What it repeats of an earlier conversation is not this answer.
      if (!asked || !reader) return;
      if (m.method === 'session/update') {
        heard = true;
        if (u.toolCallId) calls.set(str(u.toolCallId), { ...calls.get(str(u.toolCallId)), ...u });
        if (u.sessionUpdate === 'agent_message_chunk') {
          const more = str(obj(u.content).text);
          if (ownError) return void (ownError.text += more);
          ownError = this.kind.saidError?.(more, !said.trim()) ?? null;
          if (ownError) return;
          said += more;
        }
      }
      reader.read(m);
      clearTimeout(wakeTimer);
      if (!reader.busy) settled();
      // Not every helper that is done makes it say something.
      else if (reader.wakes) wakeTimer = setTimeout(settled, WAKE_MS);
    };

    /** The model and the effort, before the first message. */
    const choose = async (o: Open) => {
      for (const [what, value] of [
        ['model', input.model],
        ['effort', input.effort],
      ] as const) {
        const option =
          what === 'model' ? o.options.find((c) => c.category === 'model') : findEffort(o.options);
        if (!value || !option || option.currentValue === value) continue;
        if (!list(option.options).some((x) => x.value === value)) {
          if (what === 'model') throw new Refused({ text: `model "${value}" not found` });
          continue;
        }
        const r = await call('session/set_config_option', {
          sessionId: o.sessionId,
          configId: str(option.id),
          value,
        });
        // Another model may have other efforts.
        if (Array.isArray(r.configOptions)) o.options = list(r.configOptions);
      }
    };

    const say = async (o: Open, words: string) =>
      str(
        (
          await call('session/prompt', {
            sessionId: o.sessionId,
            prompt: [{ type: 'text', text: words }],
          })
        ).stopReason,
      );

    const steps = async (c: Call, s: Send): Promise<string> => {
      [call, send] = [c, s];
      const { url, key: secret } = input.tools;
      const mcp = {
        ...{ type: 'http', name: 'agentycs', url },
        headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
      };
      if (!open) {
        open = await this.open(call, {
          cwd: input.workdir,
          ...(input.session ? { session: input.session } : {}),
          ...(input.session && input.beside ? { fork: true } : {}),
          ...{ mcp: [mcp], dirs: input.readDirs, meta },
        });
        if (commands) open.setup = { ...open.setup, commands };
        await choose(open);
      }
      const o = open;
      reader = new AcpReader(input.book, o.sessionId);
      if (o.sessionId !== input.session) input.onSession(o.sessionId);
      const model = ModelId.safeParse(
        o.options.find((x) => x.category === 'model')?.currentValue,
      ).data;
      if (model) input.onModel(model);
      // One that asks nothing is held back, also when its settings begin with it.
      const isLoose = (id?: string) => !!o.setup.modes.find((x) => x.id === id)?.unasked;
      const has = o.setup.modes.some((x) => x.id === input.mode);
      if (input.mode && !has)
        reader.notice(`${this.kind.name} has no mode "${input.mode}" here.`, 'info');
      // agy says "default" of every session that it was not told another mode of.
      const now = o.mode === 'default' ? undefined : o.mode;
      const begins =
        isLoose(o.setup.mode) && !this.beganIn(input, o.setup.mode!) ? undefined : o.setup.mode;
      const wanted = has ? input.mode : (now ?? begins ?? o.mode);
      // Not known is not good enough either.
      const held = !input.unasked && (isLoose(wanted) || (!wanted && this.app === 'gemini'));
      const next =
        this.app === 'grok' && !has
          ? o.mode // nobody chose: it may plan, or not
          : held || (this.app === 'grok' && isLoose(wanted))
            ? 'default'
            : wanted;
      if (held && has) reader.notice(HELD, 'info');
      if (this.app === 'grok') {
        const by = has ? input.mode : begins;
        grants = input.unasked && by && isLoose(by) ? by : 'default';
      }
      if (next && next !== o.mode)
        try {
          await call('session/set_mode', { sessionId: o.sessionId, modeId: next });
          o.mode = next;
        } catch (e) {
          // It can do without one that asks less. Any other mode has to hold.
          if (!isLoose(next) || !o.mode || isLoose(o.mode)) throw e;
          if (has) reader.notice(`It stays in its mode: ${(e as Error).message}`, 'info');
        }
      const startsIn = this.app === 'grok' ? grants : o.mode;
      if (!has && input.unasked && startsIn && startsIn === begins && isLoose(startsIn))
        this.keepStart(input, o.sessionId, startsIn);
      tell(o);

      if (this.app === 'grok') {
        const before = this.told.get(o.sessionId) ?? input.about;
        if (before === input.about) this.told.set(o.sessionId, before);
        else if (!text.startsWith('/')) {
          const now = input.about || 'Nothing special any more.';
          text = `<about>\nWhat you were told about the person and the team is now this:\n\n${now}\n</about>\n\n${text}`;
          this.told.set(o.sessionId, input.about);
        }
      }
      // Chosen while it started. Nothing may come between the last of it and the message.
      await change(o);
      if (stopping) return 'cancelled';
      asked = true;
      let why = await say(o, text);
      // A "no" ends its turn. What the person wants instead is their next message.
      while (!stopping && notes.length) why = await say(o, notes.splice(0).join('\n\n'));
      if (!stopping && reader.busy)
        await new Promise<void>((resolve) => {
          settled = resolve;
          if (reader!.wakes) wakeTimer = setTimeout(resolve, WAKE_MS);
        });
      return why;
    };

    const tidy = () => {
      input.signal.removeEventListener('abort', stop);
      clearTimeout(stopTimer);
      clearTimeout(wakeTimer);
    };
    let r: Told<string>;
    try {
      r = await this.talk(
        program,
        { signal: ended.signal, timeoutMs: OWN_TIMEOUT_MS },
        steps,
        says,
      );
    } catch (e) {
      tidy();
      await program.stop();
      if (stopping) throw new ExecutorError('cancelled', 'cancelled');
      if (!(e instanceof Refused)) throw e;
      if (e.lost) {
        const { session: _gone, ...anew } = input;
        return again(anew);
      }
      throw toExecutorError(e.failed, !!input.model);
    }
    tidy();
    if (stopping) {
      await program.stop();
      throw new ExecutorError('cancelled', 'cancelled');
    }
    if ('value' in r && open) {
      if (ownError) {
        await program.stop();
        throw toExecutorError(ownError, !!input.model);
      }
      const why = {
        max_tokens: 'It stopped at the longest answer that it can give.',
        max_turn_requests: 'It stopped after as many steps as it may take at once.',
        refusal: `${this.kind.name} does not answer this.`,
        cancelled: reader?.denials ? '' : 'It was stopped.',
      }[r.value];
      if (why) reader?.notice(why, 'info');
      // Its own app must find it free. And one whose permissions changed is not what its key says.
      if (input.theirs || regranted) await program.stop();
      else {
        this.opened.set(program, open);
        await this.waiting.keep(input.chatId, key, open.sessionId, program, true);
      }
      return { provider: `${this.app}-own`, session: open.sessionId };
    }
    await program.stop();
    if (!('value' in r) && r.why === 'timeout')
      throw new ExecutorError('error', 'nobody answered for a day');
    // It died while it waited: nobody needs to notice.
    if (known && !heard) return again(input);
    if (program.error)
      throw new ExecutorError(
        program.error.code === 'ENOENT' ? 'unavailable' : 'error',
        `${this.kind.name}: ${program.error.message}`,
      );
    throw toExecutorError(
      { text: program.stderr.trim().slice(-600) || `it ended with code ${program.code}` },
      false,
    );
  }
}
