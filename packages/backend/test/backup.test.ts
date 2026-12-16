import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { Db } from '@ycs/storage';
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
