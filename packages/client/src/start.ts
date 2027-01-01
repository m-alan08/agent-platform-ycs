/**
 * `ycs start`: everything this computer needs so that chats are answered. The server and the dashboard
 * when they belong here, and a worker for each AI its person agreed to. What stops is started again.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { ACP_KINDS, type AcpApp } from './runtime/acp-kinds';
import type { LocalSession } from './session';

export type StartExecutor = 'claude' | 'codex' | AcpApp;

/** What answers for an AI, if anything here does. */
export const executorOf = (s: Pick<LocalSession, 'provider' | 'app'>): StartExecutor | null =>
  s.provider === 'claude-code'
    ? 'claude'
    : s.provider === 'codex'
      ? 'codex'
      : s.app && Object.hasOwn(ACP_KINDS, s.app)
        ? (s.app as AcpApp)
        : null;

export interface LocalAi {
  file: string;
  executor: StartExecutor;
  session: LocalSession;
}

export const aisFolder = () => join(homedir(), '.local', 'state', 'ycs');

/** The AIs registered on this computer for that server. A damaged file is skipped, not fatal. */
export function localAis(apiUrl: string, folder = aisFolder()): LocalAi[] {
  const seen = new Set<string>();
  const files = existsSync(folder) ? readdirSync(folder).sort() : [];
  return files.flatMap((name) => {
    if (!name.endsWith('.json')) return [];
    const file = join(folder, name);
    try {
      const session = JSON.parse(readFileSync(file, 'utf8')) as LocalSession;
      const executor = executorOf(session);
      if (!executor || session.apiUrl !== apiUrl || !session.agentId || seen.has(session.agentId))
        return [];
      seen.add(session.agentId);
      return [{ file, executor, session }];
    } catch {
      return [];
    }
  });
}

export interface Part {
  name: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Another Node than the one that runs this. */
  node?: string;
  /** Gets what it prints. Without it that goes where ours goes. */
  onLine?: (line: string) => void;
  /** After it stopped: false, and it is not started again. `quick`: how often in a row it failed at once. */
  again?: (code: number | null, quick: number) => boolean;
  /** Not started while this is false, such as a server that somebody else already runs. */
  when?: () => Promise<boolean>;
}

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

/** Runs every part with this Node until told to stop. One that keeps failing is tried less often. */
export async function keepRunning(
  parts: Part[],
  o: { signal: AbortSignal; log: (line: string) => void; firstWaitMs?: number; lookMs?: number },
): Promise<void> {
  const first = o.firstWaitMs ?? 1_000;
  const one = async (part: Part) => {
    let wait = first;
    let quick = 0;
    while (!o.signal.aborted) {
      if (part.when && !(await part.when())) {
        await pause(o.lookMs ?? 5_000, o.signal);
        continue;
      }
      const began = Date.now();
      const code = await new Promise<number | null>((resolve) => {
        const child: ChildProcess = spawn(part.node ?? process.execPath, part.args, {
          cwd: part.cwd,
          env: { ...process.env, ...part.env },
          // Its input stays open as long as this program is there.
          stdio: part.onLine ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
        });
        if (part.onLine)
          for (const out of [child.stdout!, child.stderr!])
            createInterface({ input: out }).on('line', part.onLine);
        const stop = () => {
          // Windows has no such signal: the program would be gone at once, and what it started
          // would stay. With its input closed it ends them itself, as it does when we are gone.
          if (process.platform === 'win32' && child.stdin) {
            child.stdin.end();
            setTimeout(() => child.exitCode === null && child.kill(), 8_000).unref();
          } else child.kill('SIGTERM');
        };
        const over = (why: string, code: number | null) => {
          o.signal.removeEventListener('abort', stop);
          if (!o.signal.aborted) o.log(`${part.name} stopped (${why}); starting it again`);
          resolve(code);
        };
        o.signal.addEventListener('abort', stop);
        child.once('error', (e) => over(e.message, null));
        child.once('exit', (code, signal) => over(String(signal ?? code), code));
        if (o.signal.aborted) stop();
      });
      quick = Date.now() - began > 60_000 ? 0 : quick + 1;
      if (!quick) wait = first;
      if (part.again && !o.signal.aborted && !part.again(code, quick)) return;
      await pause(wait, o.signal);
      wait = Math.min(wait * 2, 60_000);
    }
  };
  await Promise.all(parts.map(one));
}

const answers = async (url: string) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).status < 500;
  } catch {
    return false;
  }
};
export const serverAnswers = (apiUrl: string) => answers(`${apiUrl}/health`);

export const DASHBOARD_URL = 'http://127.0.0.1:3317';

/** The server and the dashboard of this checkout. */
export function serverParts(root: string, apiUrl: string): Part[] {
  const tsx = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const dashboard = join(root, 'apps', 'dashboard');
  const next = join(dashboard, 'node_modules', 'next', 'dist', 'bin', 'next');
  return [
    {
      name: 'server',
      args: [tsx, 'src/main.ts'],
      cwd: join(root, 'packages', 'backend'),
      when: async () => !(await serverAnswers(apiUrl)),
    },
    {
      name: 'dashboard',
      args: [next, 'start', '-p', '3317', '-H', '127.0.0.1'],
      cwd: dashboard,
      env: { NEXT_TELEMETRY_DISABLED: '1' },
      when: async () => !(await answers(DASHBOARD_URL)),
    },
  ];
}

/** Builds the dashboard when its code is not the code it was last built from. */
export function buildDashboard(root: string, log: (line: string) => void): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const code = ['apps/dashboard', 'packages/client', 'packages/protocol', 'pnpm-lock.yaml'];
  const now = createHash('sha256')
    .update(git('rev-parse', 'HEAD') + git('diff', 'HEAD', '--', ...code))
    .digest('hex');
  const dashboard = join(root, 'apps', 'dashboard');
  const stamp = join(dashboard, '.next', 'ycs-built-from');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === now) return;
  log('Preparing the dashboard. This takes a minute, once.');
  execFileSync(process.execPath, [join(dashboard, 'node_modules/next/dist/bin/next'), 'build'], {
    cwd: dashboard,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  writeFileSync(stamp, now);
}

// Starting with the computer (macOS)

export const LOGIN_LABEL = 'com.agentycs.start';
export const loginFile = () => join(homedir(), 'Library', 'LaunchAgents', `${LOGIN_LABEL}.plist`);
export const logFile = () => join(homedir(), 'Library', 'Logs', 'agentycs.log');

/** macOS does not let a program that starts by itself read these folders. */
export const closedAtLogin = (root: string, home = homedir()) =>
  ['Documents', 'Desktop', 'Downloads', join('Library', 'Mobile Documents')].some((d) =>
    (root + sep).startsWith(join(home, d) + sep),
  );

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** launchd's own format. PATH is written down because a login item gets almost none. */
export function loginItem(o: { node: string; root: string; path: string; log: string }): string {
  const text = (s: string) => `<string>${xml(s)}</string>`;
  const args = [o.node, join(o.root, 'packages', 'client', 'bin', 'ycs.mjs'), 'start'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${text(LOGIN_LABEL)}
  <key>ProgramArguments</key><array>${args.map(text).join('')}</array>
  <key>WorkingDirectory</key>${text(o.root)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${text(o.path)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key>${text(o.log)}
  <key>StandardErrorPath</key>${text(o.log)}
</dict>
</plist>
`;
}

const launchctl = (...args: string[]) =>
  execFileSync('/bin/launchctl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
const domain = () => `gui/${process.getuid!()}`;

export function removeLoginItem(): boolean {
  const there = existsSync(loginFile());
  try {
    launchctl('bootout', `${domain()}/${LOGIN_LABEL}`);
  } catch {
    // Not running.
  }
  rmSync(loginFile(), { force: true });
  return there;
}

export function addLoginItem(root: string): void {
  removeLoginItem();
  mkdirSync(dirname(loginFile()), { recursive: true });
  mkdirSync(dirname(logFile()), { recursive: true });
  const path = process.env.PATH ?? '/usr/bin:/bin';
  writeFileSync(loginFile(), loginItem({ node: process.execPath, root, path, log: logFile() }), {
    mode: 0o600,
  });
  launchctl('bootstrap', domain(), loginFile());
}
