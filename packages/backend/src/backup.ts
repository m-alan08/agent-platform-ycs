/**
 * Online backup, verification and restore for a YCS database. Never migrates or writes the
 * source: backups use a read-only connection and SQLite's VACUUM INTO (a consistent snapshot
 * while the server keeps running).
 *
 *   pnpm --filter @ycs/backend backup create [--out <file>]    snapshot (default: <db dir>/backups/)
 *   pnpm --filter @ycs/backend backup verify <file>            integrity + schema + tables; exit 1 if unusable
 *   pnpm --filter @ycs/backend backup restore <file>           server must be stopped
 */
process.removeAllListeners('warning');
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MIGRATIONS } from '@ycs/storage';
import { loadConfig } from './config';

const COUNTED = [
  'projects',
  'agents',
  'messages',
  'tasks',
  'reviews',
  'decisions',
  'events',
  'workspace_members',
  'credentials',
  'runs',
  'objectives',
];

const expectedTables = new Map<number, string[]>();
/** The tables a YCS database at schema version `n` has, from this build's own migrations. */
function tablesAt(n: number): string[] {
  let t = expectedTables.get(n);
  if (!t) {
    const mem = new DatabaseSync(':memory:');
    try {
      for (const m of MIGRATIONS.slice(0, n)) mem.exec(m);
      t = tableNames(mem);
    } finally {
      mem.close();
    }
    expectedTables.set(n, t);
  }
  return t;
}

function tableNames(db: DatabaseSync): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .sort();
}

/**
 * Checks a database file without changing it. `problems` is empty only when the file is an
 * intact YCS database that this build can open: an older schema is fine (the server migrates it
 * on start), a newer one is not (this build would run against tables it does not know).
 */
export function inspect(file: string) {
  if (!existsSync(file)) throw new Error(`${file} does not exist`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
      .integrity_check;
    const schema = (db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    const latestSchema = MIGRATIONS.length;
    const problems: string[] = [];
    if (integrity !== 'ok') problems.push(`integrity check failed: ${integrity}`);
    const present = new Set(integrity === 'ok' ? tableNames(db) : []);
    if (schema === 0) problems.push('not a YCS database (schema version 0)');
    else if (schema > latestSchema)
      problems.push(
        `schema ${schema} is newer than this build (${latestSchema}); use a build at least as new`,
      );
    else if (integrity === 'ok') {
      const missing = tablesAt(schema).filter((t) => !present.has(t));
      if (missing.length)
        problems.push(`missing tables for schema ${schema}: ${missing.join(', ')}`);
    }
    const counts: Record<string, number> = {};
    for (const t of COUNTED) {
      counts[t] = present.has(t)
        ? (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n
        : -1;
    }
    return { ok: problems.length === 0, problems, integrity, schema, latestSchema, counts };
  } finally {
    db.close();
  }
}

export function createBackup(source: string, out: string) {
  if (existsSync(out)) throw new Error(`refusing to overwrite ${out}`);
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(source, { readOnly: true });
  let created = false;
  try {
    // Created private before any data is written (VACUUM INTO accepts an empty file).
    closeSync(openSync(out, 'wx', 0o600));
    created = true;
    db.prepare('VACUUM INTO ?').run(out);
  } catch (e) {
    // Only a file this call created is removed, never one that appeared meanwhile.
    if (created) rmSync(out, { force: true });
    throw e;
  } finally {
    db.close();
  }
  return inspect(out);
}

function lockHolder(dbPath: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(`${dbPath}.lock`, 'utf8')) as { pid: number }).pid;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

/**
 * Replace the database with a verified backup. The previous file is kept, never deleted. The
 * backup is copied next to the database first, so a copy that fails (a full disk, a bad path)
 * leaves the current database where it was rather than no database at all.
 */
export function restoreBackup(dbPath: string, backup: string) {
  const pid = lockHolder(dbPath);
  if (pid) throw new Error(`backend PID ${pid} is using ${dbPath}; stop it before restoring`);
  if (resolve(backup) === resolve(dbPath))
    throw new Error('the backup is the database itself; nothing to restore');
  const info = inspect(backup);
  if (!info.ok) throw new Error(`refusing to restore ${backup}: ${info.problems.join('; ')}`);
  // Through a private temporary file and an atomic rename: the database never appears readable
  // by others, even when restored from an older backup made with a looser mode.
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const tmp = `${dbPath}.restoring`;
  rmSync(tmp, { force: true });
  try {
    copyFileSync(backup, tmp, constants.COPYFILE_EXCL);
    chmodSync(tmp, 0o600);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const kept = `${dbPath}.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (existsSync(dbPath)) {
    renameSync(dbPath, kept);
    for (const ext of ['-wal', '-shm'])
      if (existsSync(dbPath + ext)) renameSync(dbPath + ext, kept + ext);
  }
  renameSync(tmp, dbPath);
  return { kept: existsSync(kept) ? kept : null, ...info };
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('backup.ts')) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' } },
  });
  const cfg = loadConfig();
  const [cmd, file] = positionals;
  try {
    if (cmd === 'create') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const out = values.out ?? join(dirname(cfg.dbPath), 'backups', `ycs-${stamp}.sqlite`);
      const info = createBackup(cfg.dbPath, out);
      console.log(JSON.stringify({ backup: out, ...info }, null, 2));
      if (!info.ok) process.exit(1);
    } else if (cmd === 'verify' && file) {
      const info = inspect(file);
      console.log(JSON.stringify(info, null, 2));
      if (!info.ok) process.exit(1);
    } else if (cmd === 'restore' && file) {
      console.log(
        JSON.stringify({ restored: cfg.dbPath, ...restoreBackup(cfg.dbPath, file) }, null, 2),
      );
    } else {
      console.error('usage: backup create [--out file] | verify <file> | restore <file>');
      process.exit(2);
    }
  } catch (e) {
    console.error(`ycs backup: ${(e as Error).message}`);
    process.exit(1);
  }
}
