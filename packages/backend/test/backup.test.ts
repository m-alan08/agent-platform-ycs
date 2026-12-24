import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  readFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Db, MIGRATIONS, restoreIntentPath } from '@ycs/storage';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SimulatedCrash,
  createBackup,
  inspect,
  recoverInterruptedRestore,
  restoreBackup,
  type RestoreStep,
} from '../src/backup';
import { YcsClient } from '../../client/src';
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

    const human = { kind: 'human' as const, id: ids.human.id };
    const client = new YcsClient({ baseUrl: s.url });
    const file = await client.uploadFile(human, 'a.txt', new TextEncoder().encode('kept'));

    // Online snapshot while the server is running.
    const snap = join(dir, 'backups', 'snap.sqlite');
    const info = createBackup(db, snap);
    expect(info.integrity).toBe('ok');
    expect(info.schema).toBe(info.latestSchema);
    expect(info.counts.messages).toBe(1);
    expect(info.counts.agents).toBe(2);
    expect(info.counts.files).toBe(1);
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
    // Another live process (restore takes the backend's own lock, which ignores its own PID).
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: process.ppid }));
    expect(() => restoreBackup(db, snap)).toThrow(/stop it before restoring/);
    await s.close();
    rmSync(`${db}.lock`);

    const restored = restoreBackup(db, snap);
    expect(restored.kept).toMatch(/\.pre-restore-/);
    expect(existsSync(restored.kept!)).toBe(true); // the previous database is kept, not deleted
    expect(inspect(db).counts.messages).toBe(1);
    expect(inspect(restored.kept!).counts.messages).toBe(2);
    s = await startServer(db);
    const again = new YcsClient({ baseUrl: s.url });
    expect(await (await again.download(file.id)).text()).toBe('kept');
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

describe('restore keeps every committed row and never pairs files of different databases', () => {
  /** A YCS database whose `n` developers are committed only in its -wal; returned still open. */
  const walDb = (file: string, n: number, prefix: string) => {
    const d = new DatabaseSync(file);
    d.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
    for (const m of MIGRATIONS) d.exec(m);
    d.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (let i = 0; i < n; i++)
      d.prepare("INSERT INTO developers (id, handle, doc) VALUES (?, ?, '{}')").run(
        `${prefix}${i}`,
        `${prefix}${i}`,
      );
    return d;
  };
  /** The files of `src` as a killed process leaves them: committed rows only in -wal. */
  const crashed = (dst: string, n: number, prefix: string) => {
    const src = `${dst}.live`;
    const d = walDb(src, n, prefix);
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(src + ext)) copyFileSync(src + ext, dst + ext);
    d.close();
    rmSync(src, { force: true });
    expect(statSync(`${dst}-wal`).size).toBeGreaterThan(0);
  };
  const ids = (file: string) => {
    const d = new DatabaseSync(file, { readOnly: true });
    try {
      return (d.prepare('SELECT id FROM developers ORDER BY id').all() as { id: string }[]).map(
        (r) => r.id,
      );
    } finally {
      d.close();
    }
  };
  const integrity = (file: string) => {
    const d = new DatabaseSync(file, { readOnly: true });
    try {
      return (d.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
        .integrity_check;
    } finally {
      d.close();
    }
  };
  const goodBackup = (file: string, n = 2, prefix = 'b') => {
    const live = `${file}.src`;
    walDb(live, n, prefix).close(); // closed cleanly: checkpointed
    createBackup(live, file);
    return file;
  };
  const leftovers = () =>
    readdirSync(dir).filter((f) => /restoring|restore-intent|interrupted/.test(f));
  const setup = () => (dir = mkdtempSync(join(tmpdir(), 'ycs-walrestore-')));

  it('includes rows that exist only in the backup’s -wal (crash-state copy)', () => {
    setup();
    const src = join(dir, 'crash.sqlite');
    crashed(src, 5, 'w');
    const db = join(dir, 'ycs.sqlite');
    const r = restoreBackup(db, src);
    expect(r.sourceHadWal).toBe(true);
    expect(ids(db)).toEqual(['w0', 'w1', 'w2', 'w3', 'w4']);
    expect(integrity(db)).toBe('ok');
    expect(leftovers()).toEqual([]);
  });

  it('undoing a restore by restoring its .pre-restore file brings back the -wal rows', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 4, 'live');
    const first = restoreBackup(db, goodBackup(join(dir, 'g.sqlite')));
    expect(first.keptMembers).toEqual(['', '-wal', '-shm']);
    expect(ids(db)).toEqual(['b0', 'b1']);
    restoreBackup(db, first.kept!);
    expect(ids(db)).toEqual(['live0', 'live1', 'live2', 'live3']);
  });

  it('stale side files beside a missing database are kept aside, not paired with the restore', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    const other = join(dir, 'other.sqlite');
    crashed(other, 6, 'x');
    renameSync(`${other}-wal`, `${db}-wal`);
    renameSync(`${other}-shm`, `${db}-shm`);
    const r = restoreBackup(db, goodBackup(join(dir, 'g.sqlite')));
    expect(r.keptMembers).toEqual(['-wal', '-shm']);
    expect(existsSync(`${r.kept}-wal`)).toBe(true);
    expect(ids(db)).toEqual(['b0', 'b1']);
    expect(integrity(db)).toBe('ok');
  });

  it('a failure at any step leaves the original database, with its -wal rows, in place', () => {
    for (const step of ['snapshot', 'intent', 'moved', 'swapped'] as RestoreStep[]) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 3, 'o');
      const g = goodBackup(join(dir, 'g.sqlite'));
      expect(() =>
        restoreBackup(db, g, {
          onStep: (s) => {
            if (s === step) throw new Error(`injected at ${s}`);
          },
        }),
      ).toThrow(`injected at ${step}`);
      expect([step, ids(db)]).toEqual([step, ['o0', 'o1', 'o2']]);
      // Past the swap the new copy is set aside, never deleted; nothing else is left over.
      const aside = leftovers().filter((f) => f.includes('interrupted'));
      expect([step, leftovers().filter((f) => !f.includes('interrupted'))]).toEqual([step, []]);
      expect([step, aside.length]).toEqual([step, step === 'swapped' ? 1 : 0]);
      if (aside.length) expect(ids(join(dir, aside[0]!))).toEqual(['b0', 'b1']);
      expect(readdirSync(dir).filter((f) => f.includes('pre-restore'))).toEqual([]);
      rmSync(dir, { recursive: true, force: true });
    }
    dir = '';
  });

  it('a crash mid-restore blocks opening the database until recover puts the original back', () => {
    for (const step of ['intent', 'moved', 'swapped'] as RestoreStep[]) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 3, 'o');
      const g = goodBackup(join(dir, 'g.sqlite'));
      expect(() =>
        restoreBackup(db, g, {
          onStep: (s) => {
            if (s === step) throw new SimulatedCrash(s);
          },
        }),
      ).toThrow(SimulatedCrash);
      expect(existsSync(restoreIntentPath(db))).toBe(true);
      // Neither the server (Db) nor another restore opens it meanwhile.
      expect(() => new Db(db)).toThrow(/interrupted restore/);
      expect(() => restoreBackup(db, g)).toThrow(/interrupted restore/);
      const rec = recoverInterruptedRestore(db);
      expect([step, ids(db)]).toEqual([step, ['o0', 'o1', 'o2']]);
      expect(rec.setAside === null).toBe(step !== 'swapped');
      expect(existsSync(restoreIntentPath(db))).toBe(false);
      expect(existsSync(`${db}.restoring`)).toBe(false);
      new Db(db).close();
      rmSync(dir, { recursive: true, force: true });
    }
    dir = '';
  });

  it('a crash while writing the intent file changes nothing; the next restore proceeds', () => {
    // Killed after creating the draft, in the middle of the write, and before the rename.
    for (const written of [0, 20, Infinity]) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 2, 'o');
      const g = goodBackup(join(dir, 'g.sqlite'));
      const draft = `${restoreIntentPath(db)}.draft`;
      expect(() =>
        restoreBackup(db, g, {
          onStep: (s) => {
            if (s === 'draft') throw new SimulatedCrash(s);
          },
        }),
      ).toThrow(SimulatedCrash);
      writeFileSync(draft, readFileSync(draft, 'utf8').slice(0, written));
      expect(existsSync(restoreIntentPath(db))).toBe(false);
      expect(() => recoverInterruptedRestore(db)).toThrow(/no interrupted restore/);
      new Db(db).close(); // the previous database still opens
      expect(ids(db)).toEqual(['o0', 'o1']);
      restoreBackup(db, g);
      expect(existsSync(draft)).toBe(false);
      expect(ids(db)).not.toContain('o0');
      rmSync(dir, { recursive: true, force: true });
    }
    dir = '';
  });

  it('an intent file is complete the moment it exists', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const seen: string[] = [];
    restoreBackup(db, goodBackup(join(dir, 'g.sqlite')), {
      onStep: (s) => {
        const at = restoreIntentPath(db);
        if (existsSync(at)) seen.push(`${s}:${JSON.parse(readFileSync(at, 'utf8')).version}`);
      },
    });
    expect(seen).toEqual(['intent:3', 'moved:3', 'swapped:3']);
  });

  it('a crash while rebuilding the copy changes nothing; the next restore proceeds', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const g = goodBackup(join(dir, 'g.sqlite'));
    expect(() =>
      restoreBackup(db, g, {
        onStep: (s) => {
          if (s === 'snapshot') throw new SimulatedCrash(s);
        },
      }),
    ).toThrow(SimulatedCrash);
    expect(existsSync(`${db}.restoring`)).toBe(true);
    expect(existsSync(restoreIntentPath(db))).toBe(false);
    expect(ids(db)).toEqual(['o0', 'o1']);
    restoreBackup(db, g);
    expect(ids(db)).toEqual(['b0', 'b1']);
  });

  it('a rebuilt copy that does not match the backup is refused before anything moves', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const g = goodBackup(join(dir, 'g.sqlite'));
    expect(() =>
      restoreBackup(db, g, {
        onStep: (s) => {
          if (s !== 'snapshot') return;
          const t = new DatabaseSync(`${db}.restoring`);
          t.exec("DELETE FROM developers WHERE id = 'b0'");
          t.close();
        },
      }),
    ).toThrow(/does not match/);
    expect(ids(db)).toEqual(['o0', 'o1']);
    expect(leftovers()).toEqual([]);
  });

  it('recover refuses, moving nothing, when the kept files are not where the intent says', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const g = goodBackup(join(dir, 'g.sqlite'));
    expect(() =>
      restoreBackup(db, g, {
        onStep: (s) => {
          if (s === 'moved') throw new SimulatedCrash(s);
        },
      }),
    ).toThrow(SimulatedCrash);
    const it = JSON.parse(readFileSync(restoreIntentPath(db), 'utf8')) as { kept: string };
    renameSync(it.kept, join(dir, 'elsewhere.sqlite'));
    const before = readdirSync(dir).sort();
    expect(() => recoverInterruptedRestore(db)).toThrow(/cannot recover safely/);
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it('refuses the database itself under another name, and a live database as the source', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    new Db(db).close();
    linkSync(db, join(dir, 'hard.sqlite'));
    symlinkSync(db, join(dir, 'soft.sqlite'));
    for (const f of ['hard.sqlite', 'soft.sqlite'])
      expect(() => restoreBackup(db, join(dir, f))).toThrow(/database itself/);
    const live = join(dir, 'live.sqlite');
    new Db(live).close();
    writeFileSync(`${live}.lock`, JSON.stringify({ pid: process.ppid }));
    expect(() => restoreBackup(db, live)).toThrow(/live database of backend PID/);
  });

  it('a lock held by a process of another user (EPERM) counts as running', () => {
    if (process.getuid?.() === 0) return; // root may signal any process
    setup();
    const db = join(dir, 'ycs.sqlite');
    new Db(db).close();
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: 1 }));
    expect(() => restoreBackup(db, goodBackup(join(dir, 'g.sqlite')))).toThrow(
      /stop it before restoring/i,
    );
  });

  it('holds the backend lock while restoring', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    new Db(db).close();
    let held: number | undefined;
    restoreBackup(db, goodBackup(join(dir, 'g.sqlite')), {
      onStep: (s) => {
        if (s === 'moved')
          held = (JSON.parse(readFileSync(`${db}.lock`, 'utf8')) as { pid: number }).pid;
      },
    });
    expect(held).toBe(process.pid);
    expect(existsSync(`${db}.lock`)).toBe(false);
  });

  it('a WAL source in a read-only directory: every row with its -shm, otherwise refused', () => {
    if (process.getuid?.() === 0) return; // root ignores directory permissions
    setup();
    const ro = join(dir, 'ro');
    mkdirSync(ro);
    const src = join(ro, 'crash.sqlite');
    crashed(src, 3, 'r');
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 1, 'o');
    try {
      chmodSync(ro, 0o500);
      restoreBackup(db, src);
      expect(ids(db)).toEqual(['r0', 'r1', 'r2']);
      // Without the -shm, SQLite cannot read the -wal there: refused, the target untouched.
      chmodSync(ro, 0o700);
      rmSync(`${src}-shm`);
      chmodSync(ro, 0o500);
      const before = ids(db);
      expect(() => restoreBackup(db, src)).toThrow(/cannot read .* safely/);
      expect(ids(db)).toEqual(before);
    } finally {
      chmodSync(ro, 0o700);
    }
  });

  // ---- Recovery identifies files by inode and refuses any set this restore cannot have left.
  const crashAt = (db: string, g: string, step: RestoreStep) => {
    expect(() =>
      restoreBackup(db, g, {
        onStep: (s) => {
          if (s === step) throw new SimulatedCrash(s);
        },
      }),
    ).toThrow(SimulatedCrash);
    return JSON.parse(readFileSync(restoreIntentPath(db), 'utf8')) as {
      kept: string;
      members: string[];
      version: number;
    };
  };
  const refusesUnchanged = (db: string) => {
    const before = readdirSync(dir).sort();
    expect(() => recoverInterruptedRestore(db)).toThrow(/cannot recover safely; nothing was moved/);
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(() => new Db(db)).toThrow(/interrupted restore/); // still blocked
  };

  it('refuses (moving nothing) when the kept main file is gone after the swap: with side files', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 3, 'o');
    const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'swapped');
    expect(it.members).toEqual(['', '-wal', '-shm']);
    renameSync(it.kept, join(dir, 'operator-copy.sqlite'));
    refusesUnchanged(db);
    expect(ids(join(dir, 'operator-copy.sqlite')).length).toBe(0); // its rows are in its kept -wal
  });

  it('refuses (moving nothing) when the kept main file is gone after the swap: main file only', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    walDb(db, 3, 'o').close(); // closed cleanly: no side files
    const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'swapped');
    expect(it.members).toEqual(['']);
    renameSync(it.kept, join(dir, 'operator-copy.sqlite'));
    refusesUnchanged(db);
    expect(ids(join(dir, 'operator-copy.sqlite'))).toEqual(['o0', 'o1', 'o2']);
  });

  it('refuses when a kept file or the rebuilt copy was replaced by another file', () => {
    for (const what of ['kept-main', 'kept-wal', 'tmp', 'db-wal-after-swap']) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 2, 'o');
      const g = goodBackup(join(dir, 'g.sqlite'));
      const it = crashAt(db, g, what === 'db-wal-after-swap' ? 'swapped' : 'moved');
      const other = join(dir, 'other.sqlite');
      crashed(other, 1, 'x');
      if (what === 'kept-main') {
        rmSync(it.kept);
        copyFileSync(other, it.kept);
      } else if (what === 'kept-wal') {
        rmSync(`${it.kept}-wal`);
        copyFileSync(`${other}-wal`, `${it.kept}-wal`);
      } else if (what === 'tmp') {
        rmSync(`${db}.restoring`);
        copyFileSync(other, `${db}.restoring`);
      } else copyFileSync(`${other}-wal`, `${db}-wal`);
      refusesUnchanged(db);
      rmSync(dir, { recursive: true, force: true });
    }
    dir = '';
  });

  it("refuses a replacement that got the original's inode number, as Linux often gives it", () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'moved');
    const other = join(dir, 'other.sqlite');
    crashed(other, 1, 'x');
    rmSync(it.kept);
    copyFileSync(other, it.kept);
    // Whatever number this system gave the new file, make it the one the intent recorded.
    const at = restoreIntentPath(db);
    const intent = JSON.parse(readFileSync(at, 'utf8'));
    intent.originals[''].ino = statSync(it.kept).ino;
    writeFileSync(at, JSON.stringify(intent));
    refusesUnchanged(db);
  });

  it('refuses when an original side file was put back next to the rebuilt copy', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'swapped');
    renameSync(`${it.kept}-wal`, `${db}-wal`); // the old -wal now beside the new main file
    refusesUnchanged(db);
  });

  it('recovers from a crash inside the rename loop and from crashes inside recovery itself', () => {
    const cases: Array<[string, (db: string, kept: string) => void]> = [
      ['only the main file moved', (db, kept) => renameSync(db, kept)],
      [
        'main and -wal moved',
        (db, kept) => {
          renameSync(db, kept);
          renameSync(`${db}-wal`, `${kept}-wal`);
        },
      ],
    ];
    for (const [name, partial] of cases) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 3, 'o');
      const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'intent');
      partial(db, it.kept);
      recoverInterruptedRestore(db);
      expect([name, ids(db)]).toEqual([name, ['o0', 'o1', 'o2']]);
      rmSync(dir, { recursive: true, force: true });
    }
    // Recovery interrupted after setting the copy aside, then after the main file went back.
    for (const stage of ['copy set aside', 'main file back']) {
      setup();
      const db = join(dir, 'ycs.sqlite');
      crashed(db, 3, 'o');
      const it = crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'swapped');
      renameSync(db, `${db}.interrupted-manual`);
      if (stage === 'main file back') renameSync(it.kept, db);
      const r = recoverInterruptedRestore(db);
      expect([stage, ids(db)]).toEqual([stage, ['o0', 'o1', 'o2']]);
      expect(r.setAside).toBeNull();
      rmSync(dir, { recursive: true, force: true });
    }
    dir = '';
  });

  it('an intent without file identities (older format) is refused for manual recovery', () => {
    setup();
    const db = join(dir, 'ycs.sqlite');
    crashed(db, 2, 'o');
    crashAt(db, goodBackup(join(dir, 'g.sqlite')), 'moved');
    const it = JSON.parse(readFileSync(restoreIntentPath(db), 'utf8')) as Record<string, unknown>;
    delete it.originals;
    delete it.snapshot;
    writeFileSync(restoreIntentPath(db), JSON.stringify({ ...it, version: 1 }));
    expect(() => recoverInterruptedRestore(db)).toThrow(/not a restore intent/);
  });

  it('a negative schema version is refused by verify, restore and the server', () => {
    setup();
    const neg = join(dir, 'neg.sqlite');
    const d = new DatabaseSync(neg);
    for (const m of MIGRATIONS.slice(0, -1)) d.exec(m);
    d.exec('PRAGMA user_version = -1');
    d.close();
    expect(inspect(neg)).toMatchObject({ ok: false, schema: -1 });
    expect(inspect(neg).problems.join()).toMatch(/invalid schema version -1/);
    const db = join(dir, 'ycs.sqlite');
    expect(() => restoreBackup(db, neg)).toThrow(/refusing to restore/);
    expect(() => new Db(neg)).toThrow(/invalid schema version/);
  });
});
