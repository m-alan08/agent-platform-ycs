/**
 * (1.15.0) Code that an AI runs for a chat is locked in by the operating system: no internet, no
 * reading of the home folder, writing only in the chat's own folders. The provider's app sets the
 * lock; this says what it is, and finds out whether this computer has one. Without it there is no
 * code tool at all, because the app would still run simple commands unlocked.
 */
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { providerEnv } from './executor';

/** Folders that locked-in code may use. */
export interface CodeLock {
  read: string[];
  write: string[];
  /** Never written, also inside a folder that may be. */
  keep: string[];
  /** Nothing else is written either, not even in the folder it works in. */
  reading?: boolean;
}

const works = (cmd: string, args: string[]) =>
  new Promise<boolean>((done) => {
    execFile(cmd, args, { timeout: 10_000 }, (e) => done(!e));
  });

/** Tried, not looked up: `bwrap` can be there and be forbidden by the system. */
export async function canLockIn(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform === 'darwin')
    return works('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']);
  if (platform !== 'linux') return false;
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--unshare-pid'];
  const both = await Promise.all([
    // The apps build a second lock inside this one, which some systems refuse by itself.
    works('bwrap', [...args, '--proc', '/proc', '--', 'unshare', '-Ur', 'true']),
    works('socat', ['-V']),
  ]);
  return both.every(Boolean);
}

/** What makes it possible, for the person who starts the worker. */
export const howToLock = (
  platform: NodeJS.Platform = process.platform,
  bwrap = (process.env.PATH ?? '').split(delimiter).some((d) => existsSync(join(d, 'bwrap'))),
): string =>
  platform === 'linux' && bwrap
    ? 'Your AIs cannot run code here yet: this system does not let bubblewrap lock it in. On Ubuntu: sudo sh scripts/allow-bwrap.sh'
    : platform === 'linux'
      ? 'Your AIs cannot run code here yet. To allow it, locked in: sudo apt-get install bubblewrap socat'
      : 'Your AIs cannot run code on this computer: it has no way to lock it in. On Windows, use WSL2.';

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const within = (dir: string, p: string) => p === dir || p.startsWith(dir + sep);

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
/** Where code finds the libraries for office files. Empty when they are not installed. */
export const TOOLKIT = join(ROOT, 'packages', 'toolkit', 'node_modules');

/** Places where people and apps keep what is private, besides the home folder. */
export function privatePlaces(workRoot: string, env = process.env): string[] {
  return [
    ...['/mnt', '/media', '/Volumes', '/root', workRoot],
    ...[
      env.CLAUDE_CONFIG_DIR,
      env.CODEX_HOME,
      env.YCS_HOME,
      env.YCS_CREDENTIALS_FILE,
      env.YCS_SESSION_FILE,
      env.YCS_DB,
    ].filter((p) => p !== undefined),
  ]
    .map(real)
    .filter((p) => existsSync(p) && !within(real(homedir()), p) && !within(p, real(homedir())));
}

/** Node and the libraries often lie in the home folder, which is closed otherwise. */
export const codeNeeds = (): string[] =>
  [
    dirname(dirname(real(process.execPath))),
    ...(existsSync(TOOLKIT) ? [TOOLKIT, join(ROOT, 'node_modules')] : []),
  ]
    .map(real)
    // A program right in the home folder must not open all of it.
    .filter((p) => !within(p, real(homedir())));

/** What the code sees of the environment, besides what it has already. */
export const codeEnv = (): Record<string, string> => ({
  ...(existsSync(TOOLKIT) ? { NODE_PATH: TOOLKIT } : {}),
  PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
});

/** Claude Code's own settings for one run. */
export const claudeLock = (lock: CodeLock, workRoot: string) => ({
  sandbox: {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: [], allowLocalBinding: false, allowAllUnixSockets: false },
    filesystem: {
      denyRead: ['~/', ...privatePlaces(workRoot)],
      allowRead: [...lock.read, ...lock.write, ...codeNeeds()].map(real),
      allowWrite: lock.write.map(real),
      denyWrite: lock.keep.map(real),
    },
  },
});

/**
 * Closes a folder but for some places in it, entry by entry: Codex cannot open again what lies in a
 * closed folder. Returns what is to be closed.
 */
export function closeAround(base: string, open: string[]): string[] {
  if (open.includes(base) || !existsSync(base)) return [];
  if (!open.some((p) => within(base, p))) return [base];
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const p = join(base, n);
    // What a link leads to is closed where it lies, unless it is open or outside anyway.
    if (lstatSync(p).isSymbolicLink()) return [];
    return closeAround(p, open);
  });
}

/** Where Codex itself lies. Its npm package has the program in a second package beside it. */
export function codexPlaces(bin: string): string[] {
  const file = real(bin);
  const scope = /^.*\/node_modules\/@openai(?=\/)/.exec(file)?.[0];
  const beside = scope && existsSync(scope) ? readdirSync(scope).map((n) => join(scope, n)) : [];
  return [dirname(file), ...beside].map(real).filter((p) => !within(p, real(homedir())));
}

/** Codex's own settings for one run, in the form its command line takes. */
export function codexLock(lock: CodeLock, root: string, bin: string): string[] {
  const write = lock.write.map(real);
  const open = [...write, ...[...lock.read, ...codeNeeds()].map(real), ...codexPlaces(bin)];
  // Each once: Codex refuses a setting that names one twice, and then there is no lock.
  const closed = [
    ...new Set([real(homedir()), ...privatePlaces(root)].flatMap((p) => closeAround(p, open))),
  ];
  const rights = [
    ...closed.map((p) => [p, 'deny']),
    ...write.map((p) => [p, 'write']),
    ...lock.keep.map((p) => [real(p), 'read']),
  ];
  return [
    'default_permissions="ycs"',
    `permissions.ycs.extends="${lock.reading ? ':read-only' : ':workspace'}"`,
    `permissions.ycs.filesystem={${rights.map(([p, r]) => `${JSON.stringify(p)}="${r}"`).join(',')}}`,
  ].flatMap((v) => ['-c', v]);
}

/** Tries the lock with Codex's own command for it: closed folders stay closed, the open one works. */
export function codexLockHolds(bin: string, flags: string[], lock: CodeLock): Promise<boolean> {
  const closed = [...flags.at(-1)!.matchAll(/("(?:[^"\\]|\\.)*")="deny"/g)].map(
    (m) => JSON.parse(m[1]!) as string,
  );
  const test =
    'o="$1"; shift; for p; do if [ -d "$p" ]; then ls "$p" >/dev/null 2>&1 && [ -n "$(ls -A "$p")" ] && exit 3; else head -c1 "$p" >/dev/null 2>&1 && exit 3; fi; done; : > "$o" && rm "$o"';
  const probe = join(real(lock.write[0]!), '.ycs-probe');
  return new Promise((done) => {
    execFile(
      bin,
      ['sandbox', ...flags, '--', 'sh', '-c', test, 'sh', probe, ...closed.slice(0, 200)],
      { timeout: 15_000, cwd: lock.write[0]!, env: providerEnv() },
      (e) => done(!e && closed.length > 0),
    );
  });
}

/**
 * The lock for one run, tried. Null: there is none here. Files come and go all the time in what it
 * closes, and on Linux one that is gone by then breaks it: so it is made anew before that is believed.
 */
export async function heldCodexLock(
  bin: string,
  lock: CodeLock,
  root: string,
  first = codexLock(lock, root, bin),
): Promise<string[] | null> {
  let flags = first;
  for (let more = 2; !(await codexLockHolds(bin, flags, lock)); more--) {
    if (!more) return null;
    flags = codexLock(lock, root, bin);
  }
  return flags;
}
