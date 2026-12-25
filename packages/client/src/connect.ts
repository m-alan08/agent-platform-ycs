/**
 * (1.18.0) Lets an AI answer from this computer: installs its maker's own program, asks the person,
 * and leads them through the maker's own sign-in in their browser. No terminal is needed, so the
 * Agentycs app and `ycs add` both use it. A code that the person pastes goes to that program and
 * nowhere else; what the program says is neither logged nor passed on.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignInCodeRequest } from '@ycs/protocol';
import {
  ACP_KINDS,
  LineProgram,
  acpHome,
  codexBin,
  findAcp,
  findProgram,
  hasConsent,
  prepareHome,
  providerEnv,
  revokeConsent,
  runProcess,
} from './runtime';
import { superviseTree } from './runtime/process-tree';
import type { StartExecutor } from './start';

export type ConnectProblem =
  /** The provider did not take the code. */
  | 'code'
  /** Nobody finished it in time. */
  | 'expired'
  /** The account has no plan that includes the program. */
  | 'plan'
  | 'install'
  | 'network'
  | 'failed';

export type ConnectState =
  | {
      state: 'off' | 'installing' | 'agreeing' | 'opening' | 'checking' | 'connected';
      problem?: ConnectProblem;
    }
  | {
      state: 'waiting';
      /** The provider's own page. */
      url: string;
      /** What it shows is wanted here. `perhaps`: only when the page does not come back by itself. */
      wantsCode: 'yes' | 'perhaps' | 'no';
      /** What the person compares with, or enters, on that page. */
      showsCode?: string;
    };

interface Way {
  name: string;
  /** The maker's own installer. */
  installer: string;
  /** The makers' own pages: a person is sent there to type their password. */
  pages: string[];
  find: () => string | null;
  signedIn: (bin: string) => Promise<'yes' | 'no' | 'plan'>;
  login:
    | { by: 'app-server' }
    | {
        by: 'program';
        args: string[];
        env: Record<string, string>;
        /** It opens the browser by itself. */
        opens: boolean;
        wantsCode: 'yes' | 'perhaps' | 'no';
      };
}

const run = (bin: string, args: string[], env: Record<string, string> = {}) =>
  runProcess(bin, args, {
    cwd: homedir(),
    signal: new AbortController().signal,
    timeoutMs: 30_000,
    env,
  });

const PAGES: Record<StartExecutor, string[]> = {
  claude: ['claude.ai', 'claude.com'],
  codex: ['auth.openai.com', 'chatgpt.com'],
  gemini: ['accounts.google.com'],
  grok: ['accounts.x.ai', 'auth.x.ai'],
  cursor: ['cursor.com'],
};

export function wayOf(ai: StartExecutor): Way {
  const pages = PAGES[ai];
  if (ai === 'claude')
    return {
      name: 'Claude',
      installer: 'https://claude.ai/install.sh',
      pages,
      find: () => findProgram('claude'),
      signedIn: async (bin) => {
        const r = await run(bin, ['auth', 'status', '--json']).catch(() => null);
        try {
          const s = JSON.parse(r!.stdout) as { loggedIn?: unknown; subscriptionType?: unknown };
          if (s.loggedIn !== true) return 'no';
          // Only a clear "none": a version that does not say is no reason to refuse somebody.
          return s.subscriptionType === null || s.subscriptionType === 'free' ? 'plan' : 'yes';
        } catch {
          // It says so in words when nobody is signed in. An older one says it by its exit alone.
          return r?.code === 0 ? 'yes' : 'no';
        }
      },
      login: {
        by: 'program',
        args: ['auth', 'login'],
        env: {},
        opens: true,
        wantsCode: 'perhaps',
      },
    };
  if (ai === 'codex')
    return {
      name: 'ChatGPT',
      installer: 'https://chatgpt.com/codex/install.sh',
      pages,
      find: () => findProgram(codexBin()),
      signedIn: async (bin) =>
        (await run(bin, ['login', 'status']).catch(() => null))?.code === 0 ? 'yes' : 'no',
      login: { by: 'app-server' },
    };
  const kind = ACP_KINDS[ai];
  const home = acpHome(ai);
  const login = kind.login(home);
  return {
    name: kind.name,
    installer: kind.install,
    pages,
    find: () => findAcp(kind),
    // Only whether it is there. Whether it is still good shows with the first answer.
    signedIn: () =>
      Promise.resolve(kind.signedIn.some((f) => existsSync(join(home, f))) ? 'yes' : 'no'),
    login: {
      by: 'program',
      args: ai === 'grok' ? [...login.args, '--device-auth'] : login.args,
      env: { ...login.env, NO_OPEN_BROWSER: '1' },
      opens: false,
      wantsCode: ai === 'gemini' ? 'yes' : 'no',
    },
  };
}

/** An address of the maker's in what the program says, once its end is there too. */
export function pageIn(text: string, pages: string[]): string | null {
  // A terminal's colours begin with an escape character.
  // eslint-disable-next-line no-control-regex
  for (const [, found] of text.matchAll(/(https:\/\/[^\s"'<>\u001b]+)(?=[\s"'<>\u001b])/g)) {
    const url = safePage(found!, pages);
    if (url) return url;
  }
  return null;
}
export function safePage(address: string, pages: string[]): string | null {
  const url = URL.parse(address);
  return url &&
    url.protocol === 'https:' &&
    pages.includes(url.hostname) &&
    !url.port &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

const MOST_INSTALLER = 2 * 1024 * 1024;

/** The whole installer first: half of a script that broke off is not run. */
export async function installProgram(
  address: string,
  signal: AbortSignal,
  get: typeof fetch = fetch,
): Promise<ConnectProblem | null> {
  let script: string;
  try {
    const r = await get(address, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
    if (!r.ok || !(r.url || address).startsWith('https:')) return 'network';
    script = await r.text();
  } catch {
    return 'network';
  }
  // A page that says "not here" is not a script.
  if (!script.startsWith('#!') || script.length > MOST_INSTALLER) return 'install';
  const dir = mkdtempSync(join(tmpdir(), 'agentycs-install-'));
  try {
    const file = join(dir, 'install.sh');
    writeFileSync(file, script, { mode: 0o600 });
    const shell = /^#!.*\bbash\b/.test(script) ? '/bin/bash' : '/bin/sh';
    const { code } = await runProcess(shell, [file], {
      cwd: homedir(),
      signal,
      timeoutMs: 15 * 60_000,
      env: { NONINTERACTIVE: '1', CODEX_NON_INTERACTIVE: '1' },
    });
    return code === 0 ? null : 'install';
  } catch {
    return 'install';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * What a new terminal of this person has as PATH. A program that starts with the Mac or from the Dock
 * gets almost none.
 */
export async function shellPath(shell = process.env.SHELL ?? '/bin/zsh'): Promise<string | null> {
  const r = await runProcess(shell, ['-lic', 'printf "\\n<agentycs>%s</agentycs>\\n" "$PATH"'], {
    cwd: homedir(),
    signal: new AbortController().signal,
    timeoutMs: 3_000,
  }).catch(() => null);
  return /<agentycs>([^<\n]+)<\/agentycs>/.exec(r?.stdout ?? '')?.[1] ?? null;
}

export interface ConnectHost {
  /** Opens the provider's page in the person's own browser. */
  open: (url: string) => void;
  /** Asks the person, not a page or an AI, and records the answer (`recordConsent`). */
  agree: (ai: StartExecutor) => Promise<boolean>;
  /** Whether the maker's installer may run. */
  mayInstall: (ai: StartExecutor, installer: string) => Promise<boolean>;
  /** Whether this computer is known to the server as one that answers with it. */
  registered: (ai: StartExecutor) => boolean;
  register: (ai: StartExecutor) => Promise<void>;
  unregister: (ai: StartExecutor) => Promise<void>;
  changed?: (ai: StartExecutor, state: ConnectState) => void;
}

interface Going {
  stop: AbortController;
  state: ConnectState;
  /** Gives the code to the program that waits for it. */
  answer?: (code: string) => void;
  over: Promise<ConnectState>;
}

const SIGN_IN_MS = 10 * 60_000;

export class Connector {
  private going = new Map<StartExecutor, Going>();
  private last = new Map<StartExecutor, ConnectProblem>();

  constructor(
    private host: ConnectHost,
    private o: {
      /** Tests: stand-ins. */
      way?: typeof wayOf;
      install?: typeof installProgram;
      signInMs?: number;
    } = {},
  ) {}

  private way = (ai: StartExecutor) => (this.o.way ?? wayOf)(ai);

  async look(ai: StartExecutor): Promise<ConnectState> {
    const now = this.going.get(ai);
    if (now) return now.state;
    if (hasConsent(ai) && this.host.registered(ai)) {
      const way = this.way(ai);
      const bin = way.find();
      if (bin && (await way.signedIn(bin)) !== 'no') return { state: 'connected' };
    }
    return this.off(ai);
  }

  /** `again`: sign in even if it says that somebody is. A second call joins the first. */
  connect(ai: StartExecutor, o: { again?: boolean } = {}): Promise<ConnectState> {
    const now = this.going.get(ai);
    if (now) {
      // The browser window may be gone.
      if (now.state.state === 'waiting') this.host.open(now.state.url);
      return now.over;
    }
    this.last.delete(ai);
    const g: Going = { stop: new AbortController(), state: { state: 'opening' }, over: null! };
    this.going.set(ai, g);
    g.over = this.steps(ai, g, !!o.again)
      .catch((): ConnectProblem => 'failed')
      .then((r) => {
        this.going.delete(ai);
        if (r !== 'connected' && r !== 'stopped') this.last.set(ai, r);
        const state: ConnectState = r === 'connected' ? { state: 'connected' } : this.off(ai);
        this.host.changed?.(ai, state);
        return state;
      });
    return g.over;
  }

  /** False: nothing waits for a code, or that cannot be one. */
  code(ai: StartExecutor, text: string): boolean {
    const g = this.going.get(ai);
    const code = SignInCodeRequest.safeParse({ code: text });
    if (!g?.answer || g.state.state !== 'waiting' || !code.success) return false;
    const { answer } = g;
    delete g.answer;
    this.say(ai, g, { state: 'checking' });
    answer(code.data.code);
    return true;
  }

  async cancel(ai: StartExecutor): Promise<void> {
    const g = this.going.get(ai);
    g?.stop.abort();
    await g?.over;
  }
  close = () => Promise.all([...this.going.keys()].map((ai) => this.cancel(ai)));

  /** The maker's sign-in stays: with Claude Code and Codex it is the person's own. */
  async disconnect(ai: StartExecutor): Promise<ConnectState> {
    await this.cancel(ai);
    // First, so that nothing answers any more even if the server cannot be reached.
    revokeConsent(ai);
    await this.host.unregister(ai);
    this.last.delete(ai);
    const state = this.off(ai);
    this.host.changed?.(ai, state);
    return state;
  }

  private off(ai: StartExecutor): ConnectState {
    const problem = this.last.get(ai);
    return { state: 'off', ...(problem ? { problem } : {}) };
  }

  private say(ai: StartExecutor, g: Going, state: ConnectState) {
    g.state = state;
    this.host.changed?.(ai, state);
  }

  private async steps(
    ai: StartExecutor,
    g: Going,
    again: boolean,
  ): Promise<ConnectProblem | 'connected' | 'stopped'> {
    const way = this.way(ai);
    const { signal } = g.stop;
    this.say(ai, g, { state: 'opening' });
    let bin = way.find();
    if (!bin) {
      if (!(await this.host.mayInstall(ai, way.installer)) || signal.aborted) return 'stopped';
      this.say(ai, g, { state: 'installing' });
      const problem = await (this.o.install ?? installProgram)(way.installer, signal);
      if (signal.aborted) return 'stopped';
      if (problem) return problem;
      bin = way.find();
      if (!bin) return 'install';
    }
    if (!hasConsent(ai)) {
      this.say(ai, g, { state: 'agreeing' });
      if (!(await this.host.agree(ai)) || signal.aborted) return 'stopped';
    }
    if (ai !== 'claude' && ai !== 'codex') prepareHome(ACP_KINDS[ai], acpHome(ai));
    if (again || (await way.signedIn(bin)) === 'no') {
      this.say(ai, g, { state: 'opening' });
      const problem =
        way.login.by === 'app-server'
          ? await this.byAppServer(ai, g, way, bin)
          : await this.byProgram(ai, g, way, way.login, bin);
      if (signal.aborted) return 'stopped';
      if (problem) return problem;
    }
    // Whatever it said: signed in is who the program itself calls signed in.
    this.say(ai, g, { state: 'checking' });
    const signedIn = await way.signedIn(bin);
    if (signal.aborted) return 'stopped';
    if (signedIn !== 'yes') return signedIn === 'plan' ? 'plan' : 'failed';
    if (!this.host.registered(ai)) await this.host.register(ai);
    return signal.aborted ? 'stopped' : 'connected';
  }

  private byProgram(
    ai: StartExecutor,
    g: Going,
    way: Way,
    login: Extract<Way['login'], { by: 'program' }>,
    bin: string,
  ): Promise<ConnectProblem | null> {
    return new Promise((resolve) => {
      const child: ChildProcess = spawn(bin, login.args, {
        cwd: homedir(),
        env: { ...providerEnv(), ...login.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      });
      const tree = superviseTree(child, 1_000);
      let text = '';
      let problem: ConnectProblem | undefined;
      let gaveCode = false;
      const stop = () => tree.stop();
      const timer = setTimeout(() => {
        problem = 'expired';
        stop();
      }, this.o.signInMs ?? SIGN_IN_MS);
      const done = (r: ConnectProblem | null) => {
        clearTimeout(timer);
        g.stop.signal.removeEventListener('abort', stop);
        delete g.answer;
        resolve(r);
      };
      g.stop.signal.addEventListener('abort', stop, { once: true });
      if (g.stop.signal.aborted) stop();
      const read = (s: string) => {
        // Enough for an address, wherever it is cut.
        text = (text + s).slice(-20_000);
        if (g.state.state !== 'opening') return;
        const url = pageIn(text, way.pages);
        // Grok names the code beside the address, and once more on its page.
        const showsCode = url && new URL(url).searchParams.get('user_code');
        if (!url) return;
        g.answer = (code) => {
          gaveCode = true;
          child.stdin!.write(`${code}\n`);
        };
        if (login.wantsCode === 'no') delete g.answer;
        this.say(ai, g, {
          state: 'waiting',
          url,
          wantsCode: login.wantsCode,
          ...(showsCode ? { showsCode } : {}),
        });
        if (!login.opens) this.host.open(url);
      };
      child.stdin!.on('error', () => {}); // it is gone, which is noticed anyway
      for (const out of [child.stdout!, child.stderr!]) out.setEncoding('utf8').on('data', read);
      child.once('error', () => done('failed'));
      child.once('close', (code) =>
        done(
          code === 0
            ? null
            : (problem ??
                (gaveCode
                  ? 'code'
                  : /ENOTFOUND|ECONN|ETIMEDOUT|network|dial tcp|error sending request/i.test(text)
                    ? 'network'
                    : 'failed')),
        ),
      );
    });
  }

  /** Codex's own app server says where to sign in, and when that is done. */
  private async byAppServer(
    ai: StartExecutor,
    g: Going,
    way: Way,
    bin: string,
  ): Promise<ConnectProblem | null> {
    const program = new LineProgram(
      bin,
      ['app-server', ...['hooks', 'plugins', 'apps'].flatMap((f) => ['-c', `features.${f}=false`])],
      { cwd: homedir() },
    );
    const start = (send: (m: object) => void, id: number, type: string) =>
      send({ id, method: 'account/login/start', params: { type } });
    try {
      const r = await program.talk<ConnectProblem | null>(
        { signal: g.stop.signal, timeoutMs: this.o.signInMs ?? SIGN_IN_MS },
        (send) =>
          send({
            id: 1,
            method: 'initialize',
            params: {
              clientInfo: { name: 'agentycs', title: null, version: '1' },
              capabilities: null,
            },
          }),
        (m, send) => {
          if (typeof m.method === 'string') {
            if (m.id !== undefined)
              send({ id: m.id, error: { code: -32601, message: 'Nobody can answer this here.' } });
            if (m.method !== 'account/login/completed') return undefined;
            return (m.params as { success?: unknown } | undefined)?.success === true
              ? null
              : 'failed';
          }
          const result = m.result as Record<string, unknown> | undefined;
          if (m.id === 1) {
            if (!result) return 'failed';
            send({ method: 'initialized' });
            start(send, 2, 'chatgpt');
          } else if (m.id === 2 || m.id === 3) {
            const url = safePage(String(result?.authUrl ?? result?.verificationUrl), way.pages);
            if (!url) {
              // The browser cannot come back here, such as when the port is taken.
              if (m.id === 3) return 'failed';
              start(send, 3, 'chatgptDeviceCode');
              return undefined;
            }
            const showsCode = typeof result?.userCode === 'string' ? result.userCode : undefined;
            this.say(ai, g, {
              state: 'waiting',
              url,
              wantsCode: 'no',
              ...(showsCode ? { showsCode } : {}),
            });
            this.host.open(url);
          }
          return undefined;
        },
      );
      return 'value' in r ? r.value : r.why === 'timeout' ? 'expired' : 'failed';
    } finally {
      await program.stop();
    }
  }
}
