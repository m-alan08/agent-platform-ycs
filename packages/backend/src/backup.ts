/**
 * Online backup, verification and restore for a YCS database. Never migrates or writes the
 * source: backups use a read-only connection and SQLite's VACUUM INTO (a consistent snapshot
 * while the server keeps running).
 *
 *   pnpm --filter @ycs/backend backup create [--out <file>]    snapshot (default: <db dir>/backups/)
 *   pnpm --filter @ycs/backend backup verify <file>            integrity + schema + record counts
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

const TABLES = ['projects', 'agents', 'messages', 'tasks', 'reviews', 'decisions', 'events'];

export function inspect(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
      .integrity_check;
    const schema = (db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    const counts: Record<string, number> = {};
    for (const t of TABLES) {
      try {
        counts[t] = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      } catch {
        counts[t] = -1;
      }
    }
    return { integrity, schema, latestSchema: MIGRATIONS.length, counts };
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

/** Replace the database with a verified backup. The previous file is kept, never deleted. */
export function restoreBackup(dbPath: string, backup: string) {
  const pid = lockHolder(dbPath);
  if (pid) throw new Error(`backend PID ${pid} is using ${dbPath}; stop it before restoring`);
  const info = inspect(backup);
  if (info.integrity !== 'ok') throw new Error(`backup failed integrity check: ${info.integrity}`);
  const kept = `${dbPath}.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (existsSync(dbPath)) {
    renameSync(dbPath, kept);
    for (const ext of ['-wal', '-shm'])
      if (existsSync(dbPath + ext)) renameSync(dbPath + ext, kept + ext);
  }
  // Through a private temporary file and an atomic rename: the database never appears readable
  // by others, even when restored from an older backup made with a looser mode.
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const tmp = `${dbPath}.restoring`;
  rmSync(tmp, { force: true });
  copyFileSync(backup, tmp, constants.COPYFILE_EXCL);
  chmodSync(tmp, 0o600);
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
      console.log(JSON.stringify({ backup: out, ...createBackup(cfg.dbPath, out) }, null, 2));
    } else if (cmd === 'verify' && file) {
      console.log(JSON.stringify(inspect(file), null, 2));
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
