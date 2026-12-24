/**
 * Online backup, verification and restore for a YCS database. Never migrates or writes the
 * source: backups use a read-only connection and SQLite's VACUUM INTO (a consistent snapshot
 * while the server keeps running).
 *
 *   pnpm --filter @ycs/backend backup create [--out <file>]    snapshot (default: <db dir>/backups/)
 *   pnpm --filter @ycs/backend backup verify <file>            integrity + schema + tables; exit 1 if unusable
 *   pnpm --filter @ycs/backend backup restore <file>           server must be stopped
 *   pnpm --filter @ycs/backend backup recover                  undo a restore that was interrupted
 */
process.removeAllListeners('warning');
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  fsyncSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MIGRATIONS, restoreIntentPath } from '@ycs/storage';
import { loadConfig } from './config';
import { alive, lockDatabase } from './safety';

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
  'files',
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
    else if (schema < 0) problems.push(`invalid schema version ${schema}`);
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

/** A database's files as SQLite sees them: they belong together and move together. */
const MEMBERS = ['', '-wal', '-shm', '-journal'] as const;
type Member = (typeof MEMBERS)[number];

/** Steps of a restore, for tests that inject failures and crashes. */
export type RestoreStep = 'snapshot' | 'draft' | 'intent' | 'moved' | 'swapped';
/** Thrown by a test hook to leave the files exactly as a crash at that step would. */
export class SimulatedCrash extends Error {}
export interface RestoreOptions {
  onStep?: (step: RestoreStep) => void;
}

/**
 * A file's identity on disk: renames keep it, so recovery can tell which file is which. The inode
 * number is not enough: Linux gives a deleted file's number to the next file created. `born` is the
 * creation time in nanoseconds, or on a file system that records none, the modification time (no
 * file of an interrupted restore is written to before recovery).
 */
interface FileId {
  dev: number;
  ino: number;
  born: string;
}

interface RestoreIntent {
  version: 3;
  dbPath: string;
  tmp: string;
  kept: string;
  members: Member[];
  /** Identity of each original file (by member), and of the rebuilt copy. */
  originals: Partial<Record<Member, FileId>>;
  snapshot: FileId;
  counts: Record<string, number>;
  startedAt: string;
  pid: number;
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-');

function fsyncPath(p: string) {
  const fd = openSync(p, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Row counts of every table, read through SQLite (so a -wal is included). */
function tableCounts(file: string): Record<string, number> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out: Record<string, number> = {};
    for (const t of tableNames(db))
      out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
    return out;
  } finally {
    db.close();
  }
}

const sameCounts = (a: Record<string, number>, b: Record<string, number>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function fileId(p: string): FileId | null {
  try {
    const st = lstatSync(p, { bigint: true });
    return {
      dev: Number(st.dev),
      ino: Number(st.ino),
      born: String(st.birthtimeNs || st.mtimeNs),
    };
  } catch {
    return null;
  }
}
const isFile = (p: string, id: FileId | undefined) => {
  const x = fileId(p);
  return !!x && !!id && x.dev === id.dev && x.ino === id.ino && x.born === id.born;
};

/** Same file on disk (symlinks, hard links and case-insensitive names included). */
function sameFile(a: string, b: string): boolean {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function lockPid(dbPath: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(`${dbPath}.lock`, 'utf8')) as { pid: number }).pid;
    return pid && pid !== process.pid && alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** Takes the backend's own lock, so no backend can open the database until it is released. */
function lockForRestore(dbPath: string): () => void {
  try {
    return lockDatabase(dbPath);
  } catch (e) {
    throw new Error(
      `cannot take the database lock (${(e as Error).message}); stop it before restoring`,
    );
  }
}

function assertNoInterruptedRestore(dbPath: string) {
  if (existsSync(restoreIntentPath(dbPath)))
    throw new Error(
      `an interrupted restore of ${dbPath} needs attention first: run \`backup recover\` to put the previous database back`,
    );
}

/**
 * Replace the database with a backup, without ever losing either.
 *
 * 1. Holds the backend's lock throughout (a backend cannot start meanwhile).
 * 2. Rebuilds the backup with VACUUM INTO next to the database, so rows that exist only in the
 *    backup's -wal are included, and checks it: intact, same row counts as the backup.
 * 3. Records an intent file, then moves the database and all its side files (-wal, -shm,
 *    -journal; also when the main file is missing) aside as `.pre-restore-<time>`.
 * 4. Moves the snapshot in and re-checks it. A failure rolls back; a crash leaves the intent
 *    file, and nothing opens the database until `recoverInterruptedRestore` puts the original back.
 *
 * The previous files are kept, never deleted.
 */
export function restoreBackup(dbPath: string, backup: string, opts: RestoreOptions = {}) {
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  assertNoInterruptedRestore(dbPath);
  const release = lockForRestore(dbPath);
  try {
    assertNoInterruptedRestore(dbPath);
    const tmp = `${dbPath}.restoring`;
    if ([...MEMBERS.map((m) => dbPath + m), tmp].some((f) => sameFile(backup, f)))
      throw new Error('the backup is the database itself; nothing to restore');
    if (!existsSync(backup)) throw new Error(`${backup} does not exist`);
    const livePid = lockPid(backup);
    if (livePid)
      throw new Error(
        `${backup} is the live database of backend PID ${livePid}; make a backup of it with \`backup create\` and restore that`,
      );
    const sourceHadWal = existsSync(`${backup}-wal`) && statSync(`${backup}-wal`).size > 0;
    let info: ReturnType<typeof inspect>;
    let sourceCounts: Record<string, number>;
    try {
      info = inspect(backup);
      sourceCounts = info.ok ? tableCounts(backup) : {};
    } catch (e) {
      throw new Error(
        `cannot read ${backup} safely (${(e as Error).message}). If it is in a read-only location, copy it together with its -wal and -shm files into a private writable directory and restore that copy.`,
      );
    }
    if (!info.ok) throw new Error(`refusing to restore ${backup}: ${info.problems.join('; ')}`);

    // No intent file, so a leftover snapshot is an abandoned copy of some backup: safe to replace.
    if (existsSync(tmp)) {
      if (!statSync(tmp).isFile())
        throw new Error(`${tmp} exists and is not a file; remove it before restoring`);
      rmSync(tmp);
    }
    let created = false;
    try {
      closeSync(openSync(tmp, 'wx', 0o600));
      created = true;
      const src = new DatabaseSync(backup, { readOnly: true });
      try {
        src.prepare('VACUUM INTO ?').run(tmp);
      } finally {
        src.close();
      }
      fsyncPath(tmp);
      opts.onStep?.('snapshot');
      const snap = inspect(tmp);
      const counts = tableCounts(tmp);
      if (!snap.ok || !sameCounts(counts, sourceCounts))
        throw new Error(
          `the rebuilt copy of ${backup} does not match it (${snap.problems.join('; ') || 'row counts differ'}); nothing was changed`,
        );
    } catch (e) {
      if (created && !(e instanceof SimulatedCrash)) rmSync(tmp, { force: true });
      throw e;
    }

    const stamp = stampNow();
    const kept = `${dbPath}.pre-restore-${stamp}`;
    const members = MEMBERS.filter((m) => existsSync(dbPath + m));
    for (const m of members)
      if (existsSync(kept + m)) throw new Error(`${kept + m} already exists; retry in a moment`);
    const originals: Partial<Record<Member, FileId>> = {};
    for (const m of members) originals[m] = fileId(dbPath + m)!;
    const intent: RestoreIntent = {
      version: 3,
      dbPath,
      tmp,
      kept,
      members,
      originals,
      snapshot: fileId(tmp)!,
      counts: sourceCounts,
      startedAt: new Date().toISOString(),
      pid: process.pid,
    };
    const intentPath = restoreIntentPath(dbPath);
    // Published whole, by rename: a crash while writing it leaves only the draft, which nothing
    // reads, and the database has not been touched yet.
    const draft = `${intentPath}.draft`;
    rmSync(draft, { force: true });
    const fd = openSync(draft, 'wx', 0o600);
    try {
      writeSync(fd, JSON.stringify(intent));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    opts.onStep?.('draft');
    renameSync(draft, intentPath);
    fsyncPath(dirname(dbPath));

    try {
      opts.onStep?.('intent');
      for (const m of members) renameSync(dbPath + m, kept + m);
      fsyncPath(dirname(dbPath));
      opts.onStep?.('moved');
      renameSync(tmp, dbPath);
      fsyncPath(dirname(dbPath));
      opts.onStep?.('swapped');
      const after = inspect(dbPath);
      if (!after.ok || !sameCounts(tableCounts(dbPath), sourceCounts))
        throw new Error(
          `the restored database does not match the backup (${after.problems.join('; ') || 'row counts differ'})`,
        );
      rmSync(intentPath);
      fsyncPath(dirname(dbPath));
    } catch (e) {
      if (e instanceof SimulatedCrash) throw e;
      try {
        rollBack(intent);
      } catch (r) {
        throw new Error(
          `${(e as Error).message}; rolling back also failed (${(r as Error).message}). The intent file ${intentPath} is kept: run \`backup recover\`.`,
        );
      }
      throw e;
    }
    return { kept: members.length ? kept : null, keptMembers: members, sourceHadWal, ...info };
  } finally {
    release();
  }
}

const validId = (x: unknown): x is FileId =>
  !!x &&
  Number.isSafeInteger((x as FileId).dev) &&
  Number.isSafeInteger((x as FileId).ino) &&
  (x as FileId).ino > 0 &&
  /^[1-9][0-9]*$/.test((x as FileId).born);

function readIntent(dbPath: string): RestoreIntent {
  const path = restoreIntentPath(dbPath);
  let it: RestoreIntent;
  try {
    it = JSON.parse(readFileSync(path, 'utf8')) as RestoreIntent;
  } catch (e) {
    throw new Error(`cannot read ${path} (${(e as Error).message}); recover by hand`);
  }
  const valid =
    it?.version === 3 &&
    it.dbPath === dbPath &&
    it.tmp === `${dbPath}.restoring` &&
    typeof it.kept === 'string' &&
    it.kept.startsWith(`${dbPath}.pre-restore-`) &&
    !it.kept.slice(dbPath.length).includes('/') &&
    Array.isArray(it.members) &&
    it.members.every((m) => (MEMBERS as readonly string[]).includes(m)) &&
    it.members.every((m) => validId(it.originals?.[m])) &&
    validId(it.snapshot);
  if (!valid) throw new Error(`${path} is not a restore intent for ${dbPath}; recover by hand`);
  return it;
}

/**
 * Put the previous database back after an interrupted restore. Every file is identified by its
 * inode and creation time, recorded before anything moved: each original must be found exactly
 * once, at the database path or at its kept path, and nothing else may sit at either. The database
 * path may otherwise hold only the rebuilt copy, and only once every original was moved. Any other
 * file set cannot come from this restore (someone moved, replaced or deleted a file): recovery
 * then refuses and moves nothing, so files of different databases are never paired. The rebuilt
 * copy is set aside as `.interrupted-<time>`, never deleted.
 */
function rollBack(it: RestoreIntent) {
  const { dbPath, kept, members, tmp, originals, snapshot } = it;
  const problems: string[] = [];
  const moved: Member[] = [];
  for (const m of members) {
    const atKept = isFile(kept + m, originals[m]);
    const atDb = isFile(dbPath + m, originals[m]);
    if (atKept) moved.push(m);
    else if (!atDb)
      problems.push(`the original ${dbPath}${m} is neither in place nor at ${kept}${m}`);
  }
  // Kept paths hold only originals; anything else there was not put there by this restore.
  for (const m of MEMBERS)
    if (fileId(kept + m) && !isFile(kept + m, originals[m]))
      problems.push(`${kept}${m} is not the file this restore moved there`);
  const allMoved = moved.length === members.length;
  const swapped = isFile(dbPath, snapshot);
  if (swapped && !allMoved)
    problems.push(`${dbPath} is the rebuilt copy, but not every original was moved aside`);
  for (const m of MEMBERS) {
    if (!fileId(dbPath + m)) continue;
    const original = members.includes(m) && !moved.includes(m) && isFile(dbPath + m, originals[m]);
    const copy = m === '' && swapped;
    if (!original && !copy)
      problems.push(
        `${dbPath}${m} is not a file this restore knows (an original or its rebuilt copy)`,
      );
  }
  if (fileId(tmp) && !isFile(tmp, snapshot))
    problems.push(`${tmp} is not this restore's rebuilt copy`);
  if (problems.length)
    throw new Error(
      `cannot recover safely; nothing was moved: ${problems.join('; ')}. Recover by hand`,
    );

  const aside = `${dbPath}.interrupted-${stampNow()}`;
  if (swapped) renameSync(dbPath, aside);
  for (const m of moved) renameSync(kept + m, dbPath + m);
  if (fileId(tmp)) rmSync(tmp); // this restore's copy of the backup, which still exists
  rmSync(restoreIntentPath(dbPath));
  fsyncPath(dirname(dbPath));
  return { restoredMembers: moved, setAside: swapped ? aside : null };
}

/** `backup recover`: roll back an interrupted restore, under the backend's lock. */
export function recoverInterruptedRestore(dbPath: string) {
  if (!existsSync(restoreIntentPath(dbPath)))
    throw new Error(`no interrupted restore of ${dbPath}`);
  const release = lockForRestore(dbPath);
  try {
    return rollBack(readIntent(dbPath));
  } finally {
    release();
  }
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
    } else if (cmd === 'recover') {
      console.log(
        JSON.stringify(
          { recovered: cfg.dbPath, ...recoverInterruptedRestore(cfg.dbPath) },
          null,
          2,
        ),
      );
    } else if (cmd === 'restore' && file) {
      console.log(
        JSON.stringify({ restored: cfg.dbPath, ...restoreBackup(cfg.dbPath, file) }, null, 2),
      );
    } else {
      console.error('usage: backup create [--out file] | verify <file> | restore <file> | recover');
      process.exit(2);
    }
  } catch (e) {
    console.error(`ycs backup: ${(e as Error).message}`);
    process.exit(1);
  }
}
