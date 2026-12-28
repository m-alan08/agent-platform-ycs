import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './schema';

export type SqlValue = string | number | null | Uint8Array;
export type Row = Record<string, SqlValue>;

/** Written by `backup restore` before it touches the database; removed when it finishes. */
export const restoreIntentPath = (dbPath: string) => `${dbPath}.restore-intent`;

/** Where the database lies as it was before an update changed its tables. */
export const beforeUpdatePath = (dbPath: string, schema: number) => `${dbPath}.before-${schema}`;

/** Such copies hold what people have deleted since: they go after a week. */
export function forgetBeforeUpdate(dbPath: string, olderThan: number): void {
  if (dbPath === ':memory:' || !existsSync(dirname(dbPath))) return;
  for (const f of readdirSync(dirname(dbPath)))
    if (
      /^\.before-\d+(\.\d+\.part(-journal)?)?$/.test(f.slice(basename(dbPath).length)) &&
      f.startsWith(basename(dbPath))
    ) {
      const path = join(dirname(dbPath), f);
      if (statSync(path).mtimeMs < olderThan) rmSync(path);
    }
}

/**
 * The database holds credential hashes, messages and membership: only its owner may read it.
 * Creates the file 0600 when it does not exist and tightens an existing one (SQLite gives its
 * -wal and -shm files the database file's mode). Returns a warning when it cannot.
 */
export function makePrivateFile(path: string): string | null {
  try {
    if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
    for (const f of [path, `${path}-wal`, `${path}-shm`])
      if (existsSync(f) && (statSync(f).mode & 0o077) !== 0) chmodSync(f, 0o600);
    return null;
  } catch (e) {
    return `could not make ${path} private (0600): ${(e as Error).message}`;
  }
}

/** The database gave up all that was written since the transaction began, as on a full disk. */
export class TransactionLost extends Error {}

/** Thin synchronous wrapper over node:sqlite with migrations and transactions. */
export class Db {
  readonly raw: DatabaseSync;
  readonly path: string;
  private depth = 0;

  constructor(path: string) {
    this.path = path;
    // Fail closed: after an interrupted restore the file here may be incomplete or absent, and
    // opening it would create or migrate a database on top of the kept original.
    if (path !== ':memory:' && existsSync(restoreIntentPath(path)))
      throw new Error(
        `an interrupted restore left ${restoreIntentPath(path)}; ${path} may be incomplete. Run \`pnpm --filter @ycs/backend backup recover\` (puts the previous database back) before opening it.`,
      );
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const warning = makePrivateFile(path);
      if (warning) console.warn(`[ycs] ${warning}`);
    }
    this.raw = new DatabaseSync(path);
    this.raw.exec(
      'PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;',
    );
    this.migrate();
  }

  private migrate() {
    const current = (this.raw.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    if (current < 0) {
      this.raw.close();
      throw new Error(
        `${this.path} has an invalid schema version (${current}); it is not a YCS database`,
      );
    }
    if (current > MIGRATIONS.length) {
      this.raw.close();
      // Running against tables this build does not know would silently ignore, or corrupt, data.
      throw new Error(
        `${this.path} has schema ${current}, newer than this build (${MIGRATIONS.length}). Use a build at least as new, or restore a backup made by this build.`,
      );
    }
    if (current && current < MIGRATIONS.length) this.keepBefore(current);
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        // Another process that opened it at the same time was first.
        if (this.version() > v) return;
        this.raw.exec(MIGRATIONS[v]!);
        this.raw.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  private version(raw = this.raw): number {
    return (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  }

  /** The way back. Without room for it the update does not begin. */
  private keepBefore(schema: number) {
    if (this.path === ':memory:') return;
    const to = beforeUpdatePath(this.path, schema);
    const part = `${to}.${process.pid}.part`;
    const clear = () => {
      for (const f of [part, `${part}-journal`]) rmSync(f, { force: true });
    };
    clear();
    try {
      makePrivateFile(part);
      this.raw.prepare('VACUUM INTO ?').run(part);
      const copy = new DatabaseSync(part, { readOnly: true });
      const has = this.version(copy);
      copy.close();
      // Updated meanwhile by another process, which made the copy.
      if (has === schema) renameSync(part, to);
    } finally {
      clear();
    }
  }

  run(sql: string, ...params: SqlValue[]) {
    return this.raw.prepare(sql).run(...params);
  }

  get<T = Row>(sql: string, ...params: SqlValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: SqlValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  /** Re-entrant transaction: nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // SQLite already rolled back by itself (e.g. disk full): report that, not this.
      }
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  /** A follow-up inside a transaction: when it fails it leaves nothing behind, and the rest stands. */
  attempt<T>(fn: () => T): T {
    if (!this.depth) return fn();
    this.raw.exec('SAVEPOINT attempt');
    try {
      const out = fn();
      this.raw.exec('RELEASE attempt');
      return out;
    } catch (e) {
      try {
        this.raw.exec('ROLLBACK TO attempt; RELEASE attempt');
      } catch {
        // SQLite has ended the whole transaction by itself: nobody may go on as if it were there.
        throw new TransactionLost((e as Error).message);
      }
      throw e;
    }
  }

  close() {
    this.raw.close();
  }
}
