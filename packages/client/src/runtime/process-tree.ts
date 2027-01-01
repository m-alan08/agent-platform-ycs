import { type ChildProcess, execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { treeKill } from './platform';

/**
 * Where the groups that run now are written down, one file each: a worker that is killed outright
 * cannot end them, and they go on working in its folders and using its person's plan.
 */
let written: string | undefined;

interface Left {
  /** The worker that started it. */
  worker: number;
  /** The process group, which has the number of its first process. */
  group: number;
  /** When it was started, by this computer's clock. */
  at: number;
  /**
   * When both began, as the list of processes tells it. That list has a clock of its own, which
   * can be seconds apart from this computer's, so a process is known again by this and not by `at`.
   * Absent for the moment between the start and the first look at the list.
   */
  began?: { worker: number; group: number };
}

/** Every process here: its group and when it began. The same on macOS and Linux. */
export const processes = () =>
  new Promise<Map<number, { group: number; began: number }>>((resolve, reject) => {
    // Without a language of its own, the date is one that can be read.
    const env = { ...process.env, LC_ALL: 'C' };
    execFile('ps', ['-A', '-o', 'pid=,pgid=,lstart='], { env }, (e, out) => {
      if (e) return reject(e);
      const all = new Map<number, { group: number; began: number }>();
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
        if (m) all.set(Number(m[1]), { group: Number(m[2]), began: Date.parse(m[3]!) });
      }
      // Better nothing ended than the wrong one.
      if ([...all.values()].some((p) => Number.isNaN(p.began)))
        return reject(new Error('the list of processes was not understood'));
      resolve(all);
    });
  });

const groupThere = (group: number) => {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * At the start of a worker: from now on its groups are written down in `dir`, and those that a
 * worker left there which is gone are ended, before a second program starts in the same folder.
 *
 * A number may belong to another process by now. One that began after the file was written is not
 * the one the file means: such a worker counts as gone, and such a group is left alone. A group
 * whose first process has ended is left alone too, because nothing shows whose it is.
 */
export async function endLeftTrees(
  dir: string,
  log: (line: string) => void = () => {},
  platform: NodeJS.Platform = process.platform,
) {
  mkdirSync(dir, { recursive: true });
  written = dir;
  const files = readdirSync(dir).filter((n) => n.endsWith('.json'));
  if (!files.length) return;
  // Windows has neither that list nor groups: whose a number is cannot be told there.
  if (platform === 'win32')
    return log('programs of an earlier worker are not looked for on Windows');
  let now: Awaited<ReturnType<typeof processes>>;
  try {
    now = await processes();
  } catch (e) {
    return log(`programs of an earlier worker were not looked for (${(e as Error).message})`);
  }
  // By when it began, as the same list told it then. Without that: `ps` tells whole seconds.
  const itself = (pid: number, at: number, began?: number) => {
    const p = now.get(pid);
    if (!p) return false;
    return began === undefined ? p.began <= at + 2_000 : p.began === began;
  };
  await Promise.all(
    files.map(async (name) => {
      let left: Left;
      try {
        left = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Left;
      } catch {
        return rmSync(join(dir, name), { force: true });
      }
      // Its worker is there, and looks after it.
      if (itself(left.worker, left.at, left.began?.worker)) return;
      if (
        itself(left.group, left.at, left.began?.group) &&
        now.get(left.group)!.group === left.group
      ) {
        log(`ending a program that a worker left behind (process group ${left.group})`);
        for (const [signal, ms] of [
          ['SIGTERM', 3_000],
          ['SIGKILL', 1_000],
        ] as const) {
          try {
            process.kill(-left.group, signal);
          } catch {
            break;
          }
          for (const until = Date.now() + ms; groupThere(left.group) && Date.now() < until;)
            await new Promise((r) => setTimeout(r, 50));
        }
      }
      rmSync(join(dir, name), { force: true });
    }),
  );
}

/** A worker that ends: nothing more is written down there. */
export function forgetTrees(dir: string) {
  if (written === dir) written = undefined;
}

/**
 * Stops a child together with everything it started. The child must be spawned `detached`, so
 * that it leads its own process group. Signalling only the child leaves its descendants running,
 * and one that inherited stdout or stderr keeps the pipes open: `close` never fires, and neither
 * a timeout nor a cancellation would ever release the worker.
 *
 * Whatever is left of the group when the child exits is killed too. A descendant that moved to
 * another group can escape that, so the pipes are dropped shortly afterwards in any case.
 */
export function superviseTree(
  child: ChildProcess,
  graceMs: number,
  platform: NodeJS.Platform = process.platform,
): { stop: () => void } {
  const signal = (s: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    if (platform === 'win32') {
      // No groups there, and no signal that a program could answer: the whole tree, at once.
      const { bin, args } = treeKill(child.pid);
      return void execFile(bin, args, { windowsHide: true }, () => {}).once('error', () => {
        child.kill();
      });
    }
    try {
      process.kill(-child.pid, s);
    } catch {
      /* the whole group is gone */
    }
  };
  // Written down until it has ended. Not if that folder is gone: then there is no such worker.
  let file: string | undefined;
  if (written && child.pid !== undefined && platform !== 'win32') {
    file = join(written, `${process.pid}-${child.pid}.json`);
    const left: Left = { worker: process.pid, group: child.pid, at: Date.now() };
    try {
      writeFileSync(file, JSON.stringify(left), { mode: 0o600 });
    } catch {
      file = undefined;
    }
    // Then by what the list of processes says of both, which is what a later worker compares with.
    const path = file;
    if (path)
      void processes().then(
        (now) => {
          const [worker, group] = [now.get(left.worker)?.began, now.get(left.group)?.began];
          if (exited || worker === undefined || group === undefined) return;
          try {
            writeFileSync(path, JSON.stringify({ ...left, began: { worker, group } }), {
              mode: 0o600,
            });
          } catch {
            /* the first one stays */
          }
        },
        () => {},
      );
  }
  let exited = false;
  child.once('exit', () => {
    exited = true;
    // Not on Windows: its number may be another program's by now, and that one's tree would go.
    if (platform !== 'win32') signal('SIGKILL');
    if (file) rmSync(file, { force: true });
    setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, 1000).unref();
  });
  return {
    stop: () => {
      if (exited) return;
      signal('SIGTERM');
      setTimeout(() => {
        if (!exited) signal('SIGKILL');
      }, graceMs).unref();
    },
  };
}
