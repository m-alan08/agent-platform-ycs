/**
 * A worker process is killed outright (SIGKILL) while its provider's program runs. That program
 * is a real process in a group of its own, so nothing ends it: the next worker must, before it
 * starts a second one in the same folder. Real processes, a real backend, no model.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { endLeftTrees, forgetTrees, processes } from '../packages/client/src/runtime/process-tree';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const root = join(__dirname, '..');
const tsx = join(
  dirname(createRequire(join(root, 'packages/client/package.json')).resolve('tsx/package.json')),
  'dist',
  'cli.mjs',
);
const WORKER = [tsx, join(__dirname, 'setup', 'process-worker.ts')];
const run = promisify(execFile);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
let child: ChildProcess | undefined;
let provider = 0;
afterEach(async () => {
  child?.kill('SIGKILL');
  if (provider && alive(provider)) process.kill(provider, 'SIGKILL');
  provider = 0;
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('a worker that was killed outright', () => {
  it('leaves no provider program behind when the next worker starts one', async () => {
    let t = Date.parse('2026-12-30T10:00:00Z');
    s = await startServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });
    dir = mkdtempSync(join(tmpdir(), 'ycs-orphan-'));
    const task = await client.createTask({
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'Sandbox task',
      assignee: ref(ids.claude),
    });
    const r = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
    });
    const pidFile = join(dir, 'provider.pid');
    const sawFile = join(dir, 'saw');
    const env = (script: string) => ({
      ...process.env,
      YCS_API_URL: s.url,
      YCS_TEST_AGENT: ids.claude.id,
      YCS_TEST_WORK: join(dir, 'runs'),
      YCS_TEST_PROVIDER: script,
    });

    // Worker 1: its provider is in the middle of an answer that takes long.
    child = spawn(process.execPath, WORKER, {
      env: env(
        `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
         setTimeout(() => {}, 100000);`,
      ),
      stdio: 'ignore',
    });
    for (let i = 0; i < 1500 && !existsSync(pidFile); i++)
      await new Promise((res) => setTimeout(res, 20));
    provider = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(provider)).toBe(true);
    const workerPid = Number((await client.getRun(r.id)).lease!.workerId.split(':').pop());
    expect(workerPid).not.toBe(child.pid);
    process.kill(workerPid, 'SIGKILL');
    await new Promise((res) => child!.once('exit', res));
    expect(alive(workerPid)).toBe(false);

    // Worker 2 takes the run over after its lease. Its provider looks whether the first is there.
    t += 11_000;
    const { stdout } = await run(process.execPath, WORKER, {
      env: env(
        `let there = true;
         try { process.kill(${provider}, 0) } catch { there = false }
         require('fs').writeFileSync(${JSON.stringify(sawFile)}, there ? 'two at once' : 'alone');`,
      ),
    });
    expect(stdout).toMatch(/succeeded/);
    expect(readFileSync(sawFile, 'utf8')).toBe('alone');
    expect(alive(provider)).toBe(false);
    expect(await client.getRun(r.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
    // Nothing is written down of programs that have ended.
    expect(readdirSync(join(dir, 'runs', 'children'))).toEqual([]);
  }, 60_000);
});

describe('what an earlier worker wrote down', () => {
  /** A program in a group of its own, as a provider's is started. */
  const program = async () => {
    const p = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 100000)'], {
      detached: true,
      stdio: 'ignore',
    });
    p.unref();
    await new Promise((r) => p.once('spawn', r));
    return (provider = p.pid!);
  };
  /** The number of a process that has ended. */
  const gone = async () => {
    const p = spawn(process.execPath, ['-e', '']);
    await new Promise((r) => p.once('exit', r));
    return p.pid!;
  };
  const left = async (
    worker: number,
    group: number,
    at: number,
    began?: { worker: number; group: number },
  ) => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-left-'));
    const children = join(dir, 'children');
    mkdirSync(children);
    writeFileSync(
      join(children, `${worker}-${group}.json`),
      JSON.stringify({ worker, group, at, began }),
    );
    try {
      await endLeftTrees(children);
    } finally {
      forgetTrees(children);
    }
    return readdirSync(children);
  };

  it('ends the program of a worker that is gone', async () => {
    const pid = await program();
    expect(await left(await gone(), pid, Date.now())).toEqual([]);
    expect(alive(pid)).toBe(false);
  });

  it('leaves the program of a worker that is still there', async () => {
    const pid = await program();
    expect(await left(process.pid, pid, Date.now())).toHaveLength(1);
    expect(alive(pid)).toBe(true);
  });

  it('leaves a process that only has the number of a program from long ago', async () => {
    const pid = await program();
    expect(await left(await gone(), pid, Date.now() - 3_600_000)).toEqual([]);
    expect(alive(pid)).toBe(true);
  });

  it("knows a worker again by when it began, whatever this computer's clock says", async () => {
    const pid = await program();
    const now = await processes();
    const began = { worker: now.get(process.pid)!.began, group: now.get(pid)!.began };
    // By `at` alone this worker would be a later process with the same number.
    expect(await left(process.pid, pid, Date.now() - 3_600_000, began)).toHaveLength(1);
    expect(alive(pid)).toBe(true);
  });

  it('counts a worker as gone whose number another process has by now', async () => {
    const pid = await program();
    const other = await program();
    // Told by when each began in the list of processes, whose clock need not be this computer's:
    // the worker that wrote this down began at another time than the process with its number now.
    const now = await processes();
    const began = { worker: now.get(other)!.began - 60_000, group: now.get(pid)!.began };
    try {
      // `at` is of no use: it would say that both are who they were.
      expect(await left(other, pid, Date.now() + 60_000, began)).toEqual([]);
      expect(alive(pid)).toBe(false);
      expect(alive(other)).toBe(true);
    } finally {
      process.kill(other, 'SIGKILL');
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });
});
