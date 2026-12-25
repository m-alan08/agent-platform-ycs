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
import { basename, delimiter, dirname, join } from 'node:path';
import { AGENT_CONFIG } from './agent-config';

export type AcpApp = 'gemini' | 'grok' | 'cursor';

export interface AcpKind {
  app: AcpApp;
  /** As people know it. */
  name: string;
  bin: string;
  /** Its program, for a person who does not have it. */
  install: string;
  args: (home: string) => string[];
  env: (home: string) => Record<string, string>;
  /** Signing in, in a browser or with a code. Never started by itself. */
  login: (home: string) => { args: string[]; env: Record<string, string> };
  /** Files that it cannot change while it runs. */
  settings: (home: string) => Record<string, string>;
  /** A file that it must be able to change, or it does not work. It starts with ours each time. */
  changing?: (home: string) => Record<string, string>;
  /** How to say that a saved sign-in is to be used. Null: there is none. Undefined: not needed. */
  auth: (initialized: Record<string, unknown>) => string | null | undefined;
  /** Where else its program may be. */
  places?: () => string[];
  /** Whether a file of that name is really its program. */
  is?: (path: string) => boolean;
  /** What the program needs beside its own file. */
  parts?: (path: string) => string[];
  /** What we tell it that we can do, beyond the protocol. */
  capabilities?: Record<string, unknown>;
  /** How it goes on with an earlier session. */
  resume?: 'session/load';
  /** Its own call for the models with the options of each. */
  models?: string;
  /** What it asks leave for, with the address or the words searched for where they belong. */
  asks?: (toolCall: unknown) => unknown;
  /** An error that it says as if it were the answer. Null: it is not one. */
  saidError?: (piece: string) => { text: string; code?: number; status?: number } | null;
}

const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * Cursor looks for settings, rules, hooks and servers in the home folder, so it gets one of ours. The
 * sign-in goes into a file there: the keychain would be the person's own Cursor's.
 */
const cursorEnv = (home: string) => ({
  HOME: home,
  PATH: [join(home, 'bin'), process.env.PATH].filter(Boolean).join(delimiter),
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_CACHE_HOME: join(home, '.cache'),
  CURSOR_CONFIG_DIR: join(home, '.cursor'),
  CURSOR_DATA_DIR: join(home, '.cursor'),
  AGENT_CLI_CREDENTIAL_STORE: 'file',
});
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
    env: () => ({ AGY_CLI_DISABLE_AUTO_UPDATE: '1' }),
    login: (home) => ({ args: ['acp', '--login', '--gemini-dir', home], env: {} }),
    // A tool that a rule denies fails and the answer goes on. A "no" to its question ends the answer.
    settings: (home) => ({
      [join(home, 'antigravity-cli', 'settings.json')]: JSON.stringify({
        permissions: { deny: ['command(*)', 'mcp(*)'] },
      }),
    }),
    auth: () => undefined,
  },
  grok: {
    app: 'grok',
    name: 'Grok',
    bin: 'grok',
    install: 'https://x.ai/cli/install.sh',
    args: (home) => [
      '--no-auto-update',
      ...['--deny', 'Bash', '--deny', `Read(${home}/**)`, '--deny', `Edit(${home}/**)`],
      ...['--no-subagents', 'agent', '--no-leader', 'stdio'],
    ],
    env: (home) => ({
      GROK_HOME: home,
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
    login: (home) => ({ args: ['--no-auto-update', 'login'], env: { GROK_HOME: home } }),
    settings: (home) => ({
      [join(home, 'requirements.toml')]: 'allow_managed_hooks_only = true\n',
    }),
    auth: (initialized) =>
      obj(initialized._meta).defaultAuthMethodId === 'cached_token' ? 'cached_token' : null,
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
    changing: (home) => ({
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
            ...['Read', 'Write'].map((what) => `${what}(${home}/**)`),
            ...['.git', ...AGENT_CONFIG.dirs].map((d) => `Write(**/${d}/**)`),
            // Its rules tell large from small letters, a Mac's disk does not.
            ...AGENT_CONFIG.files.flatMap((f) =>
              [...new Set([f, f.toLowerCase()])].map((name) => `Write(**/${name})`),
            ),
          ],
        },
      }),
    }),
    settings: (home) => ({
      // For checking TypeScript it starts `npx typescript-language-server`, which is code of others or
      // of the repository, beside the sign-in and with the internet. This empty file is found first.
      [join(home, 'bin', 'npx')]: '',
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
    parts: (path) => [dirname(realpathSync(path))],
    // Without it a model and its effort are one long name.
    capabilities: { _meta: { parameterizedModelPicker: true } },
    resume: 'session/load',
    models: 'cursor/list_available_models',
    asks: (toolCall) => {
      const call = obj(toolCall);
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
export function prepareHome(kind: AcpKind, home: string): string[] {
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
