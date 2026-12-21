import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Db, MIGRATIONS } from '@ycs/storage';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBackup, inspect, restoreBackup } from '../src/backup';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
let dir = '';
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('snapshots a running database, verifies it, and restores only when the server is stopped', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-backup-'));
    const db = join(dir, 'ycs.sqlite');
    s = await startServer(db);
    const ids = await bootstrap(s);
    await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      body: 'before backup',
    });

    // Online snapshot while the server is running.
    const snap = join(dir, 'backups', 'snap.sqlite');
    const info = createBackup(db, snap);
    expect(info.integrity).toBe('ok');
    expect(info.schema).toBe(info.latestSchema);
    expect(info.counts.messages).toBe(1);
    expect(info.counts.agents).toBe(2);
    expect(() => createBackup(db, snap)).toThrow(/refusing to overwrite/);

    // Writes after the snapshot are not in it.
    await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      body: 'after backup',
    });
    expect(inspect(snap).counts.messages).toBe(1);

    // Restore refuses while a live process holds the database lock.
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: process.pid }));
    expect(() => restoreBackup(db, snap)).toThrow(/stop it before restoring/);
    await s.close();
    rmSync(`${db}.lock`);

    const restored = restoreBackup(db, snap);
    expect(restored.kept).toMatch(/\.pre-restore-/);
    expect(existsSync(restored.kept!)).toBe(true); // the previous database is kept, not deleted
    expect(inspect(db).counts.messages).toBe(1);
    expect(inspect(restored.kept!).counts.messages).toBe(2);
  });
});

describe('database files are private (0600) whatever the umask', () => {
  const mode = (f: string) => statSync(f).mode & 0o777;
  it('a new database, its WAL and SHM files, backups and restored copies', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-modes-'));
    const db = join(dir, 'pilot.sqlite');
    const old = process.umask(0o022);
    try {
      s = await startServer(db);
      const ids = await bootstrap(s);
      await s.call('POST', '/messages', {
        project: 'agent-platform-ycs',
        as: ref(ids.claude),
        to: ref(ids.codex),
        body: 'x',
      });
      for (const f of [db, `${db}-wal`, `${db}-shm`]) expect([f, mode(f)]).toEqual([f, 0o600]);
      const snap = join(dir, 'backups', 'snap.sqlite');
      createBackup(db, snap);
      expect(mode(snap)).toBe(0o600);
      await s.close();
      // An older backup made with a looser mode still restores private.
      chmodSync(snap, 0o644);
      const target = join(dir, 'restored', 'pilot.sqlite');
      restoreBackup(target, snap);
      expect(mode(target)).toBe(0o600);
      expect(existsSync(`${target}.restoring`)).toBe(false);
    } finally {
      process.umask(old);
    }
  });

  it('an existing world-readable database is tightened when opened', () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-modes-'));
    const db = join(dir, 'old.sqlite');
    new Db(db).close();
    chmodSync(db, 0o644);
    new Db(db).close();
    expect(mode(db)).toBe(0o600);
  });

  it('a failed backup leaves no empty file behind', () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-modes-'));
    const out = join(dir, 'b.sqlite');
    expect(() => createBackup(join(dir, 'missing.sqlite'), out)).toThrow();
    expect(existsSync(out)).toBe(false);
  });
});

describe('verification and restore refuse what this build cannot use', () => {
  const made = () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-verify-'));
    const db = join(dir, 'ycs.sqlite');
    const d = new Db(db);
    d.run("INSERT INTO developers (id, handle, doc) VALUES ('dev_1', 'alan', '{}')");
    d.close();
    return db;
  };
  const raw = (file: string, sql: string) => {
    const d = new DatabaseSync(file);
    d.exec(sql);
    d.close();
  };

  it('a healthy database is ok, with counts for the tables a pilot depends on', () => {
    const info = inspect(made());
    expect(info).toMatchObject({ ok: true, problems: [], integrity: 'ok' });
    expect(info.counts.credentials).toBe(0);
    expect(info.counts.workspace_members).toBe(0);
  });

  it('a file that is not a YCS database is refused, and the database is left in place', () => {
    const db = made();
    const other = join(dir, 'other.sqlite');
    raw(other, 'CREATE TABLE notes (x TEXT)');
    expect(inspect(other)).toMatchObject({ ok: false });
    expect(inspect(other).problems.join()).toMatch(/not a YCS database/);
    expect(() => restoreBackup(db, other)).toThrow(/refusing to restore/);
    expect(inspect(db).ok).toBe(true);
    expect(readdirSync(dir).filter((f) => /pre-restore|restoring/.test(f))).toEqual([]);
  });

  it('a backup from a newer build is refused, and so is opening it', () => {
    const db = made();
    const newer = join(dir, 'newer.sqlite');
    createBackup(db, newer);
    raw(newer, `PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    expect(inspect(newer).problems.join()).toMatch(/newer than this build/);
    expect(() => restoreBackup(db, newer)).toThrow(/refusing to restore/);
    expect(() => new Db(newer)).toThrow(/newer than this build/);
  });

  it('a backup missing tables its schema should have is refused', () => {
    const db = made();
    const cut = join(dir, 'cut.sqlite');
    createBackup(db, cut);
    raw(cut, 'DROP TABLE credentials');
    expect(inspect(cut).problems.join()).toMatch(/missing tables .*credentials/);
    expect(() => restoreBackup(db, cut)).toThrow(/refusing to restore/);
  });

  it('an older schema is fine: the server migrates it on start', () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-verify-'));
    const old = join(dir, 'old.sqlite');
    const d = new DatabaseSync(old);
    d.exec(MIGRATIONS[0]!);
    d.exec('PRAGMA user_version = 1');
    d.close();
    expect(inspect(old)).toMatchObject({ ok: true, schema: 1 });
    expect(inspect(old).counts.credentials).toBe(-1);
  });

  it('restoring the database onto itself is refused instead of losing it', () => {
    const db = made();
    expect(() => restoreBackup(db, db)).toThrow(/database itself/);
    expect(inspect(db).ok).toBe(true);
  });

  it('a copy that fails leaves the current database where it was', () => {
    const db = made();
    const snap = join(dir, 'snap.sqlite');
    createBackup(db, snap);
    // A leftover directory where the temporary copy goes makes the copy fail.
    mkdirSync(`${db}.restoring`);
    writeFileSync(join(`${db}.restoring`, 'x'), '');
    expect(() => restoreBackup(db, snap)).toThrow();
    expect(inspect(db).ok).toBe(true);
    expect(readdirSync(dir).filter((f) => f.includes('pre-restore'))).toEqual([]);
  });
});
