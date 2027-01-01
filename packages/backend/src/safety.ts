/**
 * Guards that keep test and scratch processes away from real databases.
 *
 * Incident (2026-12-13): a scratch server was started with a misspelled variable (YCS_DB_PATH),
 * which was silently ignored, so it fell back to the live data/ycs.sqlite while the live backend
 * was running. Nothing was written, but nothing prevented it. These checks make each step of that
 * failure loud: unknown variables, a default path in an isolated process, and a second process
 * on the same file.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** Every YCS_* variable any YCS process reads. Anything else is almost certainly a typo. */
export const KNOWN_ENV = new Set([
  'YCS_ALLOWED_ORIGINS',
  'YCS_ALLOW_SEED_PATH',
  'YCS_AGENT_KEY',
  'YCS_AGENT_NAME',
  'YCS_API_URL',
  'YCS_AUTH',
  'YCS_CLOUD_SIGN_IN',
  'YCS_COMPUTER_IMAGE',
  'YCS_CREDENTIALS_FILE',
  'YCS_DASHBOARD_PORT',
  'YCS_DASHBOARD_URL',
  'YCS_DATA_MODE',
  'YCS_DB',
  'YCS_DEVELOPER_HANDLE',
  'YCS_E2E_API',
  'YCS_E2E_TOKEN',
  'YCS_GITHUB_APP_ID',
  'YCS_GITHUB_APP_SLUG',
  'YCS_GITHUB_CLIENT_ID',
  'YCS_GITHUB_CLIENT_SECRET',
  'YCS_GITHUB_PRIVATE_KEY_FILE',
  'YCS_HOST',
  'YCS_ISOLATED',
  'YCS_MANAGED_RUNS',
  'YCS_CHANNELS',
  'YCS_OAUTH_KEYS_FILE',
  'YCS_ORIGIN',
  'YCS_PORT',
  'YCS_PROJECT',
  'YCS_PROVIDER',
  'YCS_PUBLIC_HOSTS',
  'YCS_PUBLIC_URL',
  'YCS_PUSH_PRIVATE_KEY',
  'YCS_PUSH_PUBLIC_KEY',
  'YCS_PUSH_SUBJECT',
  'YCS_REPOSITORY',
  'YCS_SESSION_FILE',
  'YCS_SIMULATED_STEPS',
  'YCS_TOKEN',
  'YCS_TRUST_PROXY',
  'YCS_WORKER_EXIT_WHEN_IDLE',
  'YCS_WORKTREE',
]);

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return d[a.length]![b.length]!;
}

export function assertKnownEnv(env: NodeJS.ProcessEnv): void {
  const unknown = Object.keys(env).filter((k) => k.startsWith('YCS_') && !KNOWN_ENV.has(k));
  if (!unknown.length) return;
  const hints = unknown.map((k) => {
    const best = [...KNOWN_ENV].sort((x, y) => distance(k, x) - distance(k, y))[0]!;
    const prefix = [...KNOWN_ENV].find((x) => k.startsWith(x) || x.startsWith(k));
    return `${k} (did you mean ${prefix ?? best}?)`;
  });
  throw new Error(`unknown YCS environment variable(s): ${hints.join(', ')}. Refusing to start.`);
}

/** True for test runners and for processes explicitly marked as scratch/test. */
export function isIsolated(env: NodeJS.ProcessEnv): boolean {
  return env.YCS_ISOLATED === '1' || !!env.VITEST || env.NODE_ENV === 'test';
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    // The file may not exist yet: resolve its directory instead.
    try {
      return join(realpathSync(dirname(p)), basename(p));
    } catch {
      return resolve(p);
    }
  }
};

/** Isolated processes must name their database and keep it out of the repository's data/ folder. */
export function assertIsolatedDb(
  dbPath: string | undefined,
  dataDir: string,
  env: NodeJS.ProcessEnv,
): void {
  if (!isIsolated(env)) return;
  if (!dbPath)
    throw new Error('isolated process: set YCS_DB to a scratch path (no default database is used)');
  if (dbPath === ':memory:') return;
  const p = real(dbPath);
  const data = real(dataDir);
  if (p === data || p.startsWith(data + '/'))
    throw new Error(`isolated process refused database inside ${dataDir}: ${dbPath}`);
}

/** True when `pid` runs, including a process of another user (EPERM): unknown counts as alive. */
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** An unreadable lock younger than this may be one an older build is still writing. */
const UNREADABLE_LOCK_GRACE_MS = 10_000;

/** Test-only seams that stage interleavings of two processes deterministically. */
export interface LockHooks {
  /** Called after a lock was judged stale, just before it is broken. */
  beforeBreak?: () => void;
}

/**
 * Exclusive per-database lock for the backend process (and restore). A second holder refuses to
 * start. A lock left by a dead process is replaced. Returns a release function.
 *
 * The lock file appears atomically with its content (written to a private temporary file, then
 * hard-linked into place, which fails if a lock exists), so no reader ever sees it empty. A stale
 * lock is broken by renaming it away and checking that the renamed file is the very one judged
 * stale; if another process replaced it meanwhile, its lock is put back and this attempt fails as
 * contended instead of taking the lock too.
 *
 * "The very one" means the same content, which carries a random token, as well as the same inode
 * and modification time. The inode alone is not an identity: Linux gives a deleted file's number
 * to the next file created, so another process's new lock can have the old one's inode.
 */
export function lockDatabase(dbPath: string, hooks: LockHooks = {}): () => void {
  if (dbPath === ':memory:') return () => {};
  // The first start of a fresh checkout: the lock comes before the database that creates this.
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const lock = `${dbPath}.lock`;
  const unique = () => `${lock}.${process.pid}.${randomBytes(6).toString('hex')}`;
  const contended = () =>
    new Error(`database ${dbPath} is being locked by another process; try again`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const tmp = unique();
    const content = JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      token: randomBytes(16).toString('hex'),
    });
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(tmp, lock);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          if (readFileSync(lock, 'utf8') === content) unlinkSync(lock);
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
    // A lock exists: refuse if its holder runs, break it if it is stale.
    let ino: number;
    let text: string;
    let mtimeMs: number;
    try {
      const st = statSync(lock);
      ino = st.ino;
      mtimeMs = st.mtimeMs;
      text = readFileSync(lock, 'utf8');
    } catch {
      continue; // released meanwhile: try again
    }
    let pid = 0;
    try {
      pid = (JSON.parse(text) as { pid: number }).pid;
    } catch {
      if (Date.now() - mtimeMs < UNREADABLE_LOCK_GRACE_MS) throw contended();
    }
    if (pid && pid !== process.pid && alive(pid))
      throw new Error(
        `database ${dbPath} is already in use by backend PID ${pid}. Refusing to open it twice.`,
      );
    hooks.beforeBreak?.();
    const aside = `${unique()}.stale`;
    try {
      renameSync(lock, aside);
    } catch {
      continue; // gone meanwhile: try again
    }
    const taken = statSync(aside);
    if (taken.ino !== ino || taken.mtimeMs !== mtimeMs || readFileSync(aside, 'utf8') !== text) {
      // Another process took the lock after we judged it stale: give it back, do not take it.
      try {
        linkSync(aside, lock);
      } finally {
        rmSync(aside, { force: true });
      }
      throw contended();
    }
    rmSync(aside, { force: true });
  }
  throw contended();
}
