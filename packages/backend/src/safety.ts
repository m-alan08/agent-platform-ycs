/**
 * Guards that keep test and scratch processes away from real databases.
 *
 * Incident (2026-12-13): a scratch server was started with a misspelled variable (YCS_DB_PATH),
 * which was silently ignored, so it fell back to the live data/ycs.sqlite while the live backend
 * was running. Nothing was written, but nothing prevented it. These checks make each step of that
 * failure loud: unknown variables, a default path in an isolated process, and a second process
 * on the same file.
 */
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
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
  'YCS_CREDENTIALS_FILE',
  'YCS_DASHBOARD_PORT',
  'YCS_DASHBOARD_URL',
  'YCS_DATA_MODE',
  'YCS_DB',
  'YCS_DEVELOPER_HANDLE',
  'YCS_E2E_API',
  'YCS_E2E_TOKEN',
  'YCS_HOST',
  'YCS_ISOLATED',
  'YCS_MANAGED_RUNS',
  'YCS_ORIGIN',
  'YCS_PORT',
  'YCS_PROJECT',
  'YCS_PROVIDER',
  'YCS_PUBLIC_HOSTS',
  'YCS_REPOSITORY',
  'YCS_SESSION_FILE',
  'YCS_TOKEN',
  'YCS_TRUST_PROXY',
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

/**
 * Exclusive per-database lock for the backend process. A second backend on the same file refuses
 * to start. A lock left by a dead process is replaced. Returns a release function.
 */
export function lockDatabase(dbPath: string): () => void {
  if (dbPath === ':memory:') return () => {};
  const lock = `${dbPath}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx', 0o600);
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          const held = JSON.parse(readFileSync(lock, 'utf8')) as { pid: number };
          if (held.pid === process.pid) unlinkSync(lock);
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      try {
        pid = (JSON.parse(readFileSync(lock, 'utf8')) as { pid: number }).pid;
      } catch {
        /* unreadable lock: treat as stale */
      }
      if (pid && pid !== process.pid && alive(pid))
        throw new Error(
          `database ${dbPath} is already in use by backend PID ${pid}. Refusing to open it twice.`,
        );
      if (existsSync(lock)) unlinkSync(lock);
    }
  }
  throw new Error(`could not lock database ${dbPath}`);
}
