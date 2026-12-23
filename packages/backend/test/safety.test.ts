/** Safeguards against test/scratch processes touching real databases. Never opens a live file. */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, repoRoot } from '../src/config';
import { assertKnownEnv, lockDatabase } from '../src/safety';

const LIVE = join(repoRoot(), 'data', 'ycs.sqlite');
const MAIN = join(__dirname, '..', 'src', 'main.ts');
let dir = '';
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

/** Run the real backend entry point; resolve with exit code and output (or kill after `ms`). */
function runMain(env: Record<string, string>, ms = 15000) {
  return new Promise<{ code: number | null; out: string; kill: () => void }>((resolveRun) => {
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('YCS_') && k !== 'VITEST'),
    );
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN], { env: { ...base, ...env } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => resolveRun({ code: null, out, kill: () => child.kill() }), ms);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolveRun({ code, out, kill: () => {} });
    });
    child.stdout.on('data', () => {
      if (out.includes('[ycs] auth')) {
        clearTimeout(timer);
        resolveRun({ code: null, out, kill: () => child.kill() });
      }
    });
  });
}

describe('database safeguards', () => {
  it('rejects unknown YCS variables with a suggestion (the original typo)', () => {
    expect(() => assertKnownEnv({ YCS_DB_PATH: '/tmp/x' })).toThrow(
      /YCS_DB_PATH \(did you mean YCS_DB\?\)/,
    );
    expect(() => assertKnownEnv({ YCS_DB: '/tmp/x', YCS_PORT: '1' })).not.toThrow();
  });

  it('refuses the default or a data/ database in isolated processes', () => {
    expect(() => loadConfig({ VITEST: 'true' })).toThrow(/set YCS_DB to a scratch path/);
    expect(() => loadConfig({ YCS_ISOLATED: '1', YCS_DB: LIVE })).toThrow(
      /refused database inside/,
    );
    expect(() =>
      loadConfig({ YCS_ISOLATED: '1', YCS_DB: join(repoRoot(), 'data', 'other.sqlite') }),
    ).toThrow(/refused/);
    expect(loadConfig({ YCS_ISOLATED: '1', YCS_DB: join(tmpdir(), 'x.sqlite') }).isolated).toBe(
      true,
    );
    // A normal (non-isolated) process keeps the documented default.
    expect(loadConfig({}).dbPath).toBe(LIVE);
  });

  it('locks a database to one backend process and replaces stale locks', () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-lock-'));
    const db = join(dir, 'a.sqlite');
    const release = lockDatabase(db);
    expect(statSync(`${db}.lock`).mode & 0o777).toBe(0o600);
    // Simulate another live process holding it (our parent is alive and is not us).
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: process.ppid }));
    expect(() => lockDatabase(db)).toThrow(new RegExp(`in use by backend PID ${process.ppid}`));
    // A lock from a dead process is stale and replaced.
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const release2 = lockDatabase(db);
    expect(JSON.parse(readFileSync(`${db}.lock`, 'utf8')).pid).toBe(process.pid);
    release2();
    expect(existsSync(`${db}.lock`)).toBe(false);
    release();
  });

  it('the real entry point refuses typos, missing scratch paths and a second process', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-main-'));
    const liveBefore = existsSync(LIVE) ? statSync(LIVE).mtimeMs : null;

    const typo = await runMain({
      YCS_ISOLATED: '1',
      YCS_DB_PATH: join(dir, 'x.sqlite'),
      YCS_PORT: '0',
    });
    expect(typo.code).toBe(1);
    expect(typo.out).toMatch(/did you mean YCS_DB/);

    const noDb = await runMain({ YCS_ISOLATED: '1', YCS_PORT: '0' });
    expect(noDb.code).toBe(1);
    expect(noDb.out).toMatch(/set YCS_DB to a scratch path/);

    const db = join(dir, 'shared.sqlite');
    const first = await runMain({ YCS_ISOLATED: '1', YCS_DB: db, YCS_PORT: '0' });
    expect(first.out).toMatch(/listening/);
    expect(first.out).toMatch(/\(isolated\)/);
    const second = await runMain({ YCS_ISOLATED: '1', YCS_DB: db, YCS_PORT: '0' });
    expect(second.code).toBe(1);
    expect(second.out).toMatch(/already in use by backend PID/);
    // The same port with another database: a reason, not a stack trace.
    const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(first.out)![1]!;
    expect(port).not.toBe('0');
    const taken = await runMain({
      YCS_ISOLATED: '1',
      YCS_DB: join(dir, 'other.sqlite'),
      YCS_PORT: port,
    });
    expect(taken.code).toBe(1);
    expect(taken.out).toMatch(/already in use: is another backend running/);
    expect(taken.out).not.toMatch(/node:net/);
    first.kill();
    second.kill();

    // The live database file was never touched by any of this.
    expect(existsSync(LIVE) ? statSync(LIVE).mtimeMs : null).toBe(liveBefore);
  }, 60000);
});

describe('YCS_MANAGED_RUNS through the real loader (1.7.1, Codex finding 3)', () => {
  const base = { YCS_ISOLATED: '1', YCS_DB: ':memory:' };
  it('accepts explicit on and off, rejects anything else, and defaults securely', () => {
    expect(loadConfig({ ...base, YCS_AUTH: 'required' }).managedRuns).toBe('off');
    expect(loadConfig({ ...base }).managedRuns).toBe('on');
    expect(loadConfig({ ...base, YCS_AUTH: 'required', YCS_MANAGED_RUNS: 'off' }).managedRuns).toBe(
      'off',
    );
    expect(loadConfig({ ...base, YCS_AUTH: 'required', YCS_MANAGED_RUNS: 'on' }).managedRuns).toBe(
      'on',
    );
    expect(loadConfig({ ...base, YCS_MANAGED_RUNS: 'off' }).managedRuns).toBe('off');
    expect(() => loadConfig({ ...base, YCS_MANAGED_RUNS: 'yes' })).toThrow(/must be "on" or "off"/);
    expect(() => loadConfig({ ...base, YCS_MANAGED_RUN: 'off' })).toThrow();
  });
});

describe('database lock under contention (staged interleavings, one process)', () => {
  const DEAD = 2 ** 22 + 12345;
  const setupLock = () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-lockrace-'));
    return join(dir, 'a.sqlite');
  };
  const holder = (db: string) =>
    (JSON.parse(readFileSync(`${db}.lock`, 'utf8')) as { pid: number }).pid;
  /** Another process's fresh lock: a new file (new inode) at the lock path. */
  const replaceWithFresh = (db: string, pid: number) => {
    unlinkSync(`${db}.lock`);
    writeFileSync(`${db}.lock`, JSON.stringify({ pid }));
  };

  it('the lock file is never empty and leaves no temporary files behind', () => {
    const db = setupLock();
    const release = lockDatabase(db);
    expect(holder(db)).toBe(process.pid);
    expect(readdirSync(dir)).toEqual(['a.sqlite.lock']);
    release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('an empty lock being written right now is contended, not stale; an old one is stale', () => {
    const db = setupLock();
    writeFileSync(`${db}.lock`, ''); // an older build between creating and writing its lock
    expect(() => lockDatabase(db)).toThrow(/being locked by another process/);
    expect(readFileSync(`${db}.lock`, 'utf8')).toBe(''); // untouched
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${db}.lock`, old, old);
    const release = lockDatabase(db);
    expect(holder(db)).toBe(process.pid);
    release();
  });

  it('a stale lock replaced by another process just before it is broken: that lock is kept', () => {
    const db = setupLock();
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: DEAD }));
    expect(() =>
      lockDatabase(db, { beforeBreak: () => replaceWithFresh(db, process.ppid) }),
    ).toThrow(/being locked by another process/);
    expect(holder(db)).toBe(process.ppid); // the other process still holds it, alone
    expect(readdirSync(dir)).toEqual(['a.sqlite.lock']);
    // And it is honoured afterwards.
    expect(() => lockDatabase(db)).toThrow(new RegExp(`in use by backend PID ${process.ppid}`));
  });

  /** As Linux often does it: the new file gets the inode number of the deleted one. */
  const replaceWithReusedInode = (db: string, pid: number) => {
    const { ino } = statSync(`${db}.lock`);
    writeFileSync(`${db}.lock`, JSON.stringify({ pid }));
    expect(statSync(`${db}.lock`).ino).toBe(ino);
  };

  it("a replacement lock that reuses the old one's inode number is not the old one", () => {
    const db = setupLock();
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: DEAD }));
    expect(() =>
      lockDatabase(db, { beforeBreak: () => replaceWithReusedInode(db, process.ppid) }),
    ).toThrow(/being locked by another process/);
    expect(holder(db)).toBe(process.ppid);
    rmSync(`${db}.lock`);

    const release = lockDatabase(db);
    replaceWithReusedInode(db, process.ppid);
    release();
    expect(holder(db)).toBe(process.ppid);
  });

  it('a stale lock released by its breaker just before we break it: we take it cleanly', () => {
    const db = setupLock();
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: DEAD }));
    const release = lockDatabase(db, { beforeBreak: () => unlinkSync(`${db}.lock`) });
    expect(holder(db)).toBe(process.pid);
    expect(readdirSync(dir)).toEqual(['a.sqlite.lock']);
    release();
  });

  it('release never removes a lock another process now holds', () => {
    const db = setupLock();
    const release = lockDatabase(db);
    replaceWithFresh(db, process.ppid);
    release();
    expect(holder(db)).toBe(process.ppid);
  });
});
