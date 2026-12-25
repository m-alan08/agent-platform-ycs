/**
 * (1.17.0) The AIs whose own programs speak the Agent Client Protocol, and what differs between
 * them. The program is the maker's own, unchanged, with the person's own sign-in. Its settings and
 * sign-in stand in a folder of ours: what the person set up for themselves (hooks, MCP servers,
 * rules) does not start in a chat, and nothing of theirs is changed.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type UsageReading, usageFromGemini, usageFromGrok } from './usage';

export type AcpApp = 'gemini' | 'grok';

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
  /** Signing in, in a browser or with a code. Never started by itself. */
  login: (home: string) => { args: string[]; env: Record<string, string> };
  settings: (home: string) => Record<string, string>;
  /** The sign-in, in a folder of its own: beside the settings lie the person's other chats. */
  signIn?: (home: string) => string;
  /**
   * For a teammate's question (`ExecuteInput.closed`), with a home that is thrown away afterwards:
   * it only reads, and asks here before each look.
   */
  closed: (away: string, home: string) => Closed;
  /** How to say that a saved sign-in is to be used. Null: there is none. Undefined: not needed. */
  auth: (initialized: Record<string, unknown>) => string | null | undefined;
  /** How it says what is used of the plan, without asking a model: a message, or a call of its own. */
  usage: { say: string } | { call: string };
  readUsage: (answer: unknown) => UsageReading | null;
}

interface Closed {
  /** Of its real home: what it may renew there, and what it gets a copy of. */
  shares?: string[];
  copies?: string[];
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
    // A tool that a rule denies fails and the answer goes on. A "no" to its question ends the answer.
    settings: (home) => ({
      [join(home, 'antigravity-cli', 'settings.json')]: JSON.stringify({
        permissions: { deny: ['command(*)'] },
      }),
    }),
    auth: () => undefined,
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
};

export const acpHome = (app: AcpApp) => join(homedir(), '.local', 'share', 'ycs', app);

/** Our own settings, written each time so that nothing else in them lasts. */
export function prepareHome(kind: Pick<AcpKind, 'settings' | 'signIn'>, home: string): string[] {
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
  return Object.keys(files);
}
