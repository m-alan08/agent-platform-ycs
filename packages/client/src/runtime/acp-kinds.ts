/**
 * (1.17.0) The AIs whose own programs speak the Agent Client Protocol, and what differs between
 * them. The program is the maker's own, unchanged, with the person's own sign-in. Its settings and
 * sign-in stand in a folder of ours: what the person set up for themselves (hooks, MCP servers,
 * rules) does not start in a chat, and nothing of theirs is changed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type UsageReading, usageFromGemini, usageFromGrok } from './usage';

export type AcpApp = 'gemini' | 'grok';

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
  settings: (home: string) => Record<string, string>;
  /** How to say that a saved sign-in is to be used. Null: there is none. Undefined: not needed. */
  auth: (initialized: Record<string, unknown>) => string | null | undefined;
  /** How it says what is used of the plan, without asking a model: a message, or a call of its own. */
  usage: { say: string } | { call: string };
  readUsage: (answer: unknown) => UsageReading | null;
}

const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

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
    usage: { call: '_x.ai/billing' },
    readUsage: usageFromGrok,
  },
};

export const acpHome = (app: AcpApp) => join(homedir(), '.local', 'share', 'ycs', app);

/** Our own settings, written each time so that nothing else in them lasts. */
export function prepareHome(kind: AcpKind, home: string): string[] {
  const files = kind.settings(home);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600 });
  }
  return Object.keys(files);
}
