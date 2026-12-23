/**
 * Kills (SIGKILL) a real `restoreBackup` process at random moments and checks that the database is
 * then entirely the previous one or entirely the backup, intact, and that an interrupted restore
 * blocks opening it until recovery. Works only on throwaway databases in the system temp folder.
 *
 *   pnpm exec tsx scripts/restore-kill-rehearsal.mts [iterations=150] [maxDelayMs=60]
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoverInterruptedRestore, restoreBackup } from '../packages/backend/src/backup.ts';
import { Db, restoreIntentPath } from '../packages/storage/src/index.ts';

const OLD = 300;
const NEW = 500;

if (process.argv[2] === '--child') {
  process.stdout.write('start\n');
  restoreBackup(process.argv[3]!, process.argv[4]!);
  process.stdout.write('done\n');
} else {
  const iterations = Number(process.argv[2] ?? 150);
  const maxDelay = Number(process.argv[3] ?? 60);
  const self = fileURLToPath(import.meta.url);
  const tsx = resolve(self, '../../node_modules/tsx/dist/cli.mjs');
  const base = mkdtempSync(join(tmpdir(), 'ycs-restore-kill-'));
  const fill = (file: string, tag: string, n: number) => {
    const d = new Db(file);
    d.raw.exec('PRAGMA wal_autocheckpoint = 0');
    for (let i = 0; i < n; i++)
      d.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        `${tag}${i}`,
        `${tag}${i}`,
        'x'.repeat(2000),
      );
    return d;
  };
  const source = join(base, 'old.sqlite');
  const live = fill(source, 'old', OLD); // kept open: its rows are only in the -wal
  const backup = join(base, 'new.sqlite');
  fill(backup, 'new', NEW).close();

  const tally: Record<string, number> = {};
  let bad = 0;
  for (let i = 0; i < iterations; i++) {
    const dir = mkdtempSync(join(base, 'run-'));
    const db = join(dir, 'ycs.sqlite');
    for (const ext of ['', '-wal', '-shm']) copyFileSync(source + ext, db + ext);
    const finished = await new Promise<boolean>((done) => {
      let ok = false;
      // `--import` keeps the restore in the spawned process itself, so SIGKILL reaches it.
      const child = spawn(
        process.execPath,
        ['--import', resolve(tsx, '../loader.mjs'), self, '--child', db, backup],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      child.stdout.on('data', (b) => {
        if (String(b).includes('start'))
          setTimeout(() => child.kill('SIGKILL'), Math.random() * maxDelay);
        if (String(b).includes('done')) ok = true;
      });
      child.on('exit', () => done(ok));
    });
    const interrupted = existsSync(restoreIntentPath(db));
    if (interrupted) {
      let opened = true;
      try {
        new Db(db).close();
      } catch {
        opened = false;
      }
      if (opened) bad++;
      recoverInterruptedRestore(db);
    }
    const d = new Db(db);
    const ids = d.all<{ id: string }>('SELECT id FROM developers').map((r) => r.id);
    const integrity = d.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check;
    d.close();
    const all = (tag: string, n: number) =>
      ids.length === n && ids.every((id) => id.startsWith(tag));
    const state = all('old', OLD) ? 'previous' : all('new', NEW) ? 'backup' : 'MIXED';
    if (state === 'MIXED' || integrity !== 'ok' || (finished && state !== 'backup')) bad++;
    const key = `${finished ? 'finished' : interrupted ? 'killed mid-swap, recovered' : 'killed'}: ${state}`;
    tally[key] = (tally[key] ?? 0) + 1;
    rmSync(dir, { recursive: true, force: true });
  }
  live.close();
  rmSync(base, { recursive: true, force: true });
  console.log(tally);
  console.log(bad ? `FAILED: ${bad} bad outcomes` : 'PASS: no mixed, lost or corrupt database');
  process.exit(bad ? 1 : 0);
}
