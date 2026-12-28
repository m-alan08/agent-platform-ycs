import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ExecutorError } from './executor';

const EVERY_MS = 50;

/**
 * One program of this computer at a time. The lock is SQLite's on an empty file: the system lets go of it
 * when its holder ends, however that happens, so none is ever left behind.
 */
export async function oneAtATime<T>(
  file: string,
  what: () => Promise<T>,
  waitMs: number,
): Promise<T> {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const until = Date.now() + waitMs;
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    for (;;) {
      try {
        db.exec('BEGIN EXCLUSIVE');
        break;
      } catch (e) {
        if ((e as { errcode?: number }).errcode !== 5) throw e; // SQLITE_BUSY
        if (Date.now() > until)
          throw new ExecutorError('unavailable', 'the repository is being brought up to date');
      }
      await new Promise((r) => setTimeout(r, EVERY_MS));
    }
    return await what();
  } finally {
    db.close();
  }
}
