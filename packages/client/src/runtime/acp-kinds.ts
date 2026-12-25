/**
 * (1.17.0) The AIs whose own programs speak the Agent Client Protocol, and what differs between
 * them. The program is the maker's own, unchanged, with the person's own sign-in. Its settings and
 * sign-in stand in a folder of ours: what the person set up for themselves (hooks, MCP servers,
 * rules) does not start in a chat, and nothing of theirs is changed.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { AGENT_CONFIG } from './agent-config';
import { within } from './locked-program';
import { type UsageReading, usageFromGemini, usageFromGrok } from './usage';

export type AcpApp = 'gemini' | 'grok' | 'cursor';

export interface AcpKind {
  app: AcpApp;
  /** As people know it. */
  name: string;
  bin: string;
  /** Its program, for a person who does not have it. */
  install: string;
  /** `web`: false for every run outside a chat. No page and no search, the provider's neither. */
  args: (home: string, web?: boolean) => string[];
  env: (home: string, web?: boolean) => Record<string, string>;
  /**
   * Tools that it uses without asking, whatever its rules say, and that show nothing to anybody but
   * its maker, who has the whole question anyway: its search, its list of steps.
   */
  unasked?: string[];
  /** The same for one that never asks before it looks at files: whether that is all it did. */
  looks?: (began: unknown) => boolean;
  /**
   * Its maker's, with all below them: the only ones it reaches, but for the pages of a chat. For one
   * that can be made to load any address.
   */
  hosts?: string[];
  /** Signing in, in a browser or with a code. Never started by itself. */
  login: (home: string) => { args: string[]; env: Record<string, string> };
  /** Where that leaves the sign-in, in its home. One of them is enough. */
  signedIn: string[];
  /** Files that it cannot change while it runs. */
  settings: (home: string) => Record<string, string>;
  /** The sign-in, in a folder of its own: beside the settings lie the person's other chats. */
  signIn?: (home: string) => string;
  /**
   * For a teammate's question (`ExecuteInput.closed`), with a home that is thrown away afterwards:
   * it only reads, and asks here before each look. Without it, it answers none.
   */
  closed?: (away: string, home: string) => Closed;
  /** A file that it must be able to change, or it does not work. It starts with ours each time. */
  changing?: (home: string) => Record<string, string>;
  /** How to say that a saved sign-in is to be used. Null: there is none. Undefined: not needed. */
  auth: (initialized: Record<string, unknown>) => string | null | undefined;
  /** Where else its program may be. */
  places?: () => string[];
  /** Whether a file of that name is really its program. */
  is?: (path: string) => boolean;
  /** What the file starts, if it is a script: in the lock there is no shell. `parts`: its own folder. */
  runs?: (path: string) => { program: string; args: string[]; parts: string[] };
  /** Folders outside its home without which it does not start. */
  needs?: (platform: NodeJS.Platform) => string[];
  /** What we tell it that we can do, beyond the protocol. */
  capabilities?: Record<string, unknown>;
  /** How it goes on with an earlier session. */
  resume?: 'session/load';
  /** Its own call for the models with the options of each. */
  models?: string;
  /** What it asks leave for, with what it says elsewhere: in the title, or when it began. */
  asks?: (toolCall: unknown, began: unknown) => unknown;
  /** An error that it says as if it were the answer. Null: it is not one. */
  saidError?: (
    piece: string,
    first: boolean,
  ) => { text: string; code?: number; status?: number } | null;
  /** How it says what is used of the plan, without asking a model: a message, or a call of its own. */
  usage?: { say: string } | { call: string };
  readUsage?: (answer: unknown) => UsageReading | null;
}

interface Closed {
  /** Of its real home: what it may renew there, and what it gets a copy of. */
  shares?: string[];
  copies?: string[];
  /** A copy that it renewed goes back: the earlier one may be good for nothing then. */
  renews?: boolean;
  args: string[];
  env: Record<string, string>;
  settings: AcpKind['settings'];
}

const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

const off = (names: string[]) => Object.fromEntries(names.map((n) => [`GROK_${n}`, '0']));
const deny = (rules: string[]) => rules.flatMap((r) => ['--deny', r]);
const grokSignIn = (home: string) => join(home, 'sign-in', 'auth.json');
/** The flag alone leaves x_search, which runs at the provider. */
const GROK_NO_WEB = {
  args: ['--disable-web-search', ...deny(['WebSearch', 'WebFetch'])],
  env: off(['BACKEND_SEARCH', 'WEB_FETCH']),
};
/**
 * Cursor looks for settings, rules, hooks and servers in the home folder, so it gets one of ours. The
 * sign-in goes into a file there: the keychain would be the person's own Cursor's.
 */
const cursorEnv = (home: string) => ({
  HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_CACHE_HOME: join(home, '.cache'),
  CURSOR_CONFIG_DIR: join(home, '.cursor'),
  CURSOR_DATA_DIR: join(home, '.cursor'),
  AGENT_CLI_CREDENTIAL_STORE: 'file',
  // As its script does. It starts faster with it.
  NODE_COMPILE_CACHE: join(home, '.cache', 'cursor-compile-cache'),
});
/** Where it is on Linux, and on a Mac. */
const CURSOR_SIGN_IN = [join('.config', 'cursor', 'auth.json'), join('.cursor', 'auth.json')];
const SYSTEM = ['etc', 'proc', 'sys', 'usr', 'var', 'run', 'opt', 'private', 'Library']
  .concat('System', 'Applications')
  .map((d) => `/${d}`);
/** Where it makes a socket if the path in its home is too long for one, as it is on a Mac. */
const CURSOR_SOCKETS = '/tmp/.cursor';
const cursorConfig = (home: string, more: string[] = []) => ({
  // It writes files and reads any without asking, so what it may not is said here, and the rest
  // by the lock. "static" is its own word for no updates.
  [join(home, '.cursor', 'cli-config.json')]: JSON.stringify({
    version: 1,
    editor: { vimMode: false },
    channel: 'static',
    approvalMode: 'allowlist',
    permissions: {
      allow: [],
      deny: [
        'Shell(*)',
        ...['Read', 'Write'].flatMap((what) =>
          [home, CURSOR_SOCKETS, `/private${CURSOR_SOCKETS}`].map((d) => `${what}(${d}/**)`),
        ),
        ...['.git', ...AGENT_CONFIG.dirs].map((d) => `Write(**/${d}/**)`),
        // Its rules tell large from small letters, a Mac's disk does not.
        ...AGENT_CONFIG.files.flatMap((f) =>
          [...new Set([f, f.toLowerCase()])].map((name) => `Write(**/${name})`),
        ),
        ...more,
      ],
    },
  }),
});
/** agy says its errors as if they were the answer, behind this plain sign. An emoji is an answer. */
const AGY_ERROR = /^\s*⚠(?!\uFE0F)\s*/;
/** Always a piece of its own, also after half an answer. */
const CURSOR_ERROR =
  /^\n\n((?:Error: (?:\[\w+\]|\w*Error:) .*)|(?:Please sign in|Upgrade your plan|Add a payment method|Check your settings) to continue)$/s;

export const ACP_KINDS: Record<AcpApp, AcpKind> = {
  gemini: {
    app: 'gemini',
    name: 'Gemini',
    bin: 'agy',
    install: 'https://antigravity.google/cli/install.sh',
    args: (home) => ['acp', '--gemini-dir', home, '--disable-telemetry'],
    // Its sign-in in a file of that folder: a Mac's keychain is closed to it in the lock.
    env: () => ({ AGY_CLI_DISABLE_AUTO_UPDATE: '1', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }),
    login: (home) => ({
      args: ['acp', '--login', '--gemini-dir', home],
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
    }),
    signedIn: [join('antigravity-cli', 'antigravity-oauth-token')],
    // A tool that a rule denies fails and the answer goes on. A "no" to its question ends the answer.
    settings: (home) => ({
      [join(home, 'antigravity-cli', 'settings.json')]: JSON.stringify({
        permissions: { deny: ['command(*)'] },
      }),
    }),
    auth: () => undefined,
    saidError: (piece, first) =>
      first && AGY_ERROR.test(piece) ? { text: piece.replace(AGY_ERROR, '') } : null,
    usage: { say: '/usage' },
    readUsage: usageFromGemini,
    // Tried with 1.6.4: no rule, setting, flag or hook stops the search when somebody is signed in.
    unasked: ['search_web', 'update_steps', 'manage_task', 'schedule'],
    closed: (away) => ({
      args: ACP_KINDS.gemini.args(away),
      env: ACP_KINDS.gemini.env(away),
      // Google's sign-in stays good when a copy of it is renewed.
      copies: ['antigravity-oauth-token', join('cache', 'acp-auth-state.json')].map((f) =>
        join('antigravity-cli', f),
      ),
      settings: () => ({
        [join(away, 'antigravity-cli', 'settings.json')]: JSON.stringify({
          permissions: {
            ask: ['read_file(*)'],
            deny: ['command', 'mcp', 'write_file', 'read_url', 'execute_url'].map((t) => `${t}(*)`),
          },
        }),
      }),
    }),
  },
  grok: {
    app: 'grok',
    name: 'Grok',
    bin: 'grok',
    install: 'https://x.ai/cli/install.sh',
    args: (home, web = true) => [
      '--no-auto-update',
      ...(web ? [] : GROK_NO_WEB.args),
      ...['--deny', 'Bash', '--deny', `Read(${home}/**)`, '--deny', `Edit(${home}/**)`],
      ...['--no-subagents', 'agent', '--no-leader', 'stdio'],
    ],
    env: (home, web = true) => ({
      ...(web ? {} : GROK_NO_WEB.env),
      GROK_HOME: home,
      GROK_AUTH_PATH: grokSignIn(home),
      GROK_DISABLE_AUTOUPDATER: '1',
      GROK_TELEMETRY_ENABLED: '0',
      // "0" would open every folder.
      GROK_FOLDER_TRUST: '1',
      ...Object.fromEntries(
        ['CLAUDE', 'CURSOR'].flatMap((app) =>
          ['HOOKS', 'MCPS', 'SKILLS', 'RULES', 'AGENTS'].map((what) => [
            `GROK_${app}_${what}_ENABLED`,
            '0',
          ]),
        ),
      ),
    }),
    login: (home) => ({
      args: ['--no-auto-update', 'login'],
      env: { GROK_HOME: home, GROK_AUTH_PATH: grokSignIn(home) },
    }),
    signIn: grokSignIn,
    signedIn: [join('sign-in', 'auth.json')],
    closed: (home, real) => ({
      shares: [dirname(grokSignIn(real))],
      args: [
        ...['--no-auto-update', ...GROK_NO_WEB.args, '--no-memory', '--no-subagents'],
        ...deny([
          'Bash',
          'Edit',
          'MCPTool',
          `Read(${home}/**)`,
          `Read(${dirname(grokSignIn(real))}/**)`,
        ]),
        // `--tools` does nothing in this mode. Only a profile takes the other tools away.
        ...['agent', '--no-leader', '--agent-profile', join(home, 'answers.md'), 'stdio'],
      ],
      env: {
        ...ACP_KINDS.grok.env(home, false),
        GROK_AUTH_PATH: grokSignIn(real),
        // The last two are what the person connected to their account, such as their mail.
        ...off([
          'MEMORY',
          'WORKFLOWS',
          'MANAGED_MCPS_ENABLED',
          'MANAGED_MCP_GATEWAY_TOOLS_ENABLED',
        ]),
      },
      settings: () => ({
        ...ACP_KINDS.grok.settings(home),
        [join(home, 'answers.md')]:
          '---\nname: answers\ndescription: Answers one question by reading.\n' +
          'tools: [read_file, grep, list_dir]\n---\nYou answer one question. You can only read.\n',
      }),
    }),
    settings: (home) => ({
      [join(home, 'requirements.toml')]: 'allow_managed_hooks_only = true\n',
      // Else it reads any file it can, its sign-in and other chats too, and nobody is asked.
      [join(home, 'config.toml')]: '[permission]\nask = ["Read", "Grep"]\n',
    }),
    auth: (initialized) =>
      obj(initialized._meta).defaultAuthMethodId === 'cached_token' ? 'cached_token' : null,
    usage: { call: '_x.ai/billing' },
    readUsage: usageFromGrok,
  },
  cursor: {
    app: 'cursor',
    name: 'Cursor',
    // Also called `agent`, but so is Grok's.
    bin: 'cursor-agent',
    install: 'https://cursor.com/install',
    // It opens no session in a folder that nobody trusted.
    args: () => ['--trust', 'acp'],
    env: cursorEnv,
    login: (home) => ({ args: ['login'], env: cursorEnv(home) }),
    signedIn: CURSOR_SIGN_IN,
    changing: (home) => cursorConfig(home),
    settings: (home) => ({
      // Would be started from here.
      [join(home, '.cursor', 'hooks.json')]: JSON.stringify({ version: 1, hooks: {} }),
      [join(home, '.cursor', 'mcp.json')]: JSON.stringify({ mcpServers: {} }),
    }),
    // It uses a saved sign-in by itself. Asked to sign in without one, it opens a browser.
    auth: () => undefined,
    places: () => {
      const versions = join(homedir(), '.local', 'share', 'cursor-agent', 'versions');
      const names = existsSync(versions) ? readdirSync(versions).sort().reverse() : [];
      return names.map((v) => join(versions, v));
    },
    // Cursor can turn all its names into links to Grok's program, which takes other options.
    is: (path) => {
      const real = realpathSync(path);
      return basename(real) === 'cursor-agent' && existsSync(join(dirname(real), 'index.js'));
    },
    runs: (path) => {
      const folder = dirname(realpathSync(path));
      return { program: join(folder, 'node'), args: [join(folder, 'index.js')], parts: [folder] };
    },
    // In the lock on Linux it has a /tmp of its own.
    needs: (platform) => (platform === 'darwin' ? [CURSOR_SOCKETS] : []),
    // Its maker's server can make it load any address, and no rule stops that.
    hosts: ['cursor.sh'],
    looks: (began) => {
      const { kind, rawInput } = obj(began);
      return kind === 'read' || (kind === 'search' && typeof obj(rawInput).pattern === 'string');
    },
    closed: (away, home) => ({
      args: ACP_KINDS.cursor.args(away),
      env: cursorEnv(away),
      copies: CURSOR_SIGN_IN,
      renews: true,
      settings: () => ({
        ...ACP_KINDS.cursor.settings(away),
        ...cursorConfig(away, [
          ...['Write(**)', 'WebFetch(*)', 'Mcp(*:*)'],
          // What every program on this computer can read is of no use to a teammate.
          ...SYSTEM.filter((d) => ![away, home].some((p) => within(d, p))).map(
            (d) => `Read(${d}/**)`,
          ),
        ]),
      }),
    }),
    // Without it a model and its effort are one long name.
    capabilities: { _meta: { parameterizedModelPicker: true } },
    resume: 'session/load',
    models: 'cursor/list_available_models',
    asks: (toolCall, began) => {
      const call = obj(toolCall);
      // An MCP tool: what is asked names it only in words.
      if (call.kind === 'other') return { rawInput: obj(began).rawInput, ...call };
      const [, what, rest] = /^(Fetch|Web search:) (.*)$/s.exec(String(call.title)) ?? [];
      if (call.kind === 'fetch' && what === 'Fetch') return { ...call, rawInput: { url: rest } };
      if (call.kind === 'search' && what === 'Web search:')
        return { ...call, rawInput: { query: rest } };
      return call;
    },
    saidError: (piece) => {
      const text = CURSOR_ERROR.exec(piece)?.[1];
      if (!text) return null;
      if (/^Please sign in|\[unauthenticated\]/.test(text)) return { text, code: -32000 };
      if (/^(Upgrade|Add a payment)/.test(text)) return { text, status: 402 };
      return { text, ...(text.includes('[resource_exhausted]') ? { status: 429 } : {}) };
    },
  },
};

export const acpHome = (app: AcpApp) => join(homedir(), '.local', 'share', 'ycs', app);

/** Our own settings, written each time so that nothing else in them lasts. Returns those to protect. */
export function prepareHome(
  kind: Pick<AcpKind, 'settings' | 'signIn' | 'changing'>,
  home: string,
): string[] {
  const signIn = kind.signIn?.(home);
  if (signIn) {
    mkdirSync(dirname(signIn), { recursive: true, mode: 0o700 });
    // Where it lay before it had a folder of its own.
    const old = join(home, basename(signIn));
    if (existsSync(old) && !existsSync(signIn)) renameSync(old, signIn);
  }
  const files = kind.settings(home);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600 });
  }
  for (const [path, text] of Object.entries(kind.changing?.(home) ?? {})) {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    // At once: another chat's program may be reading it.
    writeFileSync(`${path}.${process.pid}`, text, { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  }
  return Object.keys(files);
}
