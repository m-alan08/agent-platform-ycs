/**
 * Evidence and control of managed runs (Codex's PR review findings): test evidence speaks only
 * for the commit it tested, a timeout or cancellation always takes effect, and a replay names the
 * provider that really ran.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsApiError, YcsClient } from '../packages/client/src';
import {
  SimulatedCrash,
  SimulatedExecutor,
  allowRepository,
  runWorker,
} from '../packages/client/src/runtime';
import {
  detectConflicts,
  git,
  loadAllowlist,
  repoAllowlistFile,
  runTests,
} from '../packages/client/src/runtime/repo';
import type { WorkerOptions } from '../packages/client/src/runtime/worker';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const P = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>> | undefined;
let dir = '';
afterEach(async () => {
  await s?.close();
  s?.cleanup();
  s = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const sandbox = process.platform === 'darwin' ? {} : { sandbox: false };

/** A repository whose allowlisted test is `script` (its own file, outside a run's scope). */
function makeRepo(script: string) {
  dir = mkdtempSync(join(tmpdir(), 'ycs-integrity-'));
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'T');
  g(repo, 'config', 'user.email', 't@example.test');
  writeFileSync(join(repo, 'src', 'a.js'), 'module.exports = 1;\n');
  writeFileSync(join(repo, 'check.cjs'), script);
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  return repo;
}
const worktree = (repo: string) => ({
  dir: repo,
  baseRef: 'main',
  baseCommit: g(repo, 'rev-parse', 'HEAD'),
  reused: false,
});
const status = (pid: number) => readFileSync(`/proc/${pid}/status`, 'utf8');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    // One that is dead stays in the list until its parent takes note, in some containers for a while.
    return process.platform !== 'linux' || !/^State:\s+Z/m.test(status(pid));
  } catch {
    return false;
  }
};

describe('the allowlisted test command', () => {
  // A grandchild that ignores SIGTERM, inherits stdout and would run for a minute.
  const HANGING = `
    const { spawn } = require('node:child_process');
    const c = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000)'], { stdio: 'inherit' });
    require('node:fs').writeFileSync('grandchild.pid', String(c.pid));
  `;
  it('times out with everything it started, and is a failure', async () => {
    const repo = makeRepo(`${HANGING} setTimeout(() => {}, 60000);`);
    const started = Date.now();
    const r = await runTests('unit', [process.execPath, 'check.cjs'], worktree(repo), {
      timeoutMs: 5000,
      ...sandbox,
    });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(r).toMatchObject({ timedOut: true });
    expect(r.exitCode).not.toBe(0);
    expect(alive(Number(readFileSync(join(repo, 'grandchild.pid'), 'utf8')))).toBe(false);
  });

  it('does not wait for a process it leaves behind', async () => {
    const repo = makeRepo(`${HANGING} setTimeout(() => process.exit(0), 200);`);
    const started = Date.now();
    const r = await runTests('unit', [process.execPath, 'check.cjs'], worktree(repo), sandbox);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(r).toMatchObject({ exitCode: 0 });
    expect(alive(Number(readFileSync(join(repo, 'grandchild.pid'), 'utf8')))).toBe(false);
  });

  it('is a failure on timeout even when it exits 0 on SIGTERM', async () => {
    const repo = makeRepo(
      `process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 60000);`,
    );
    const r = await runTests('unit', [process.execPath, 'check.cjs'], worktree(repo), {
      timeoutMs: 1000,
      ...sandbox,
    });
    expect(r).toMatchObject({ timedOut: true, exitCode: 124 });
  });

  it('reports the tracked files it changed; new files are not tracked changes', async () => {
    const repo = makeRepo(
      `const fs = require('node:fs'); fs.writeFileSync('src/a.js', 'module.exports = 2;\\n'); fs.writeFileSync('coverage.txt', 'x');`,
    );
    const r = await runTests('unit', [process.execPath, 'check.cjs'], worktree(repo), sandbox);
    expect(r).toMatchObject({ exitCode: 0, modifiedFiles: ['src/a.js'] });
  });

  it('reports them even when the command commits its own change', async () => {
    const repo = makeRepo(
      `require('node:fs').writeFileSync('src/a.js', 'module.exports = 2;\\n'); require('node:child_process').execFileSync('git', ['commit', '-qam', 'x']);`,
    );
    const r = await runTests('unit', [process.execPath, 'check.cjs'], worktree(repo), {
      sandbox: false,
    });
    expect(r).toMatchObject({ exitCode: 0, modifiedFiles: ['src/a.js'] });
  });
});

async function world(script: string) {
  s = await startServer();
  const repo = makeRepo(script);
  await allowRepository(P, repo, {
    baseBranch: 'main',
    tests: { unit: [process.execPath, 'check.cjs'] },
  });
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const human = ref(ids.human);
  const claude = ref(ids.claude);
  const task = await client.createTask({ project: P, as: human, title: 'T', assignee: claude });
  const implement = () =>
    client.createRun({
      as: human,
      taskId: task.id,
      agent: claude,
      mode: 'implement',
      workspace: { repository: P, scope: ['src/'], test: 'unit' },
    });
  const work = (extra: Partial<WorkerOptions> = {}) =>
    runWorker({
      client,
      agentId: claude.id,
      workerId: 'w1',
      executor: new SimulatedExecutor([
        { ok: { writeFile: { path: 'src/a.js', content: 'throw new Error(1);\n' } } },
      ]),
      worktreeRoot: join(dir, 'worktrees'),
      workRoot: join(dir, 'work'),
      leaseSeconds: 30,
      exitWhenIdle: true,
      maxRuns: 1,
      ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
      ...extra,
    });
  return { client, human, claude, task, implement, work, repo };
}

describe('managed runs', () => {
  it('a test that repairs the code it tests is no evidence for the commit', async () => {
    const w = await world(
      `require('node:fs').writeFileSync('src/a.js', 'module.exports = 1;\\n'); require('./src/a.js');`,
    );
    const run = await w.implement();
    await w.work();
    const done = await w.client.getRun(run.id);
    expect(done.result?.workspace?.test).toMatchObject({
      exitCode: 0,
      modifiedFiles: ['src/a.js'],
    });
    const { task, evidence } = await w.client.getTask(w.task.id);
    expect(task.state).toBe('blocked');
    expect(task.blockedReason).toMatch(/changed tracked files/);
    expect(evidence.find((e) => e.kind === 'test_run')?.test?.dirty).toBe(true);
    expect(task.verification.testUnpinned).toBe(true);
  });

  it('a cancellation that arrives after the provider finished is honoured', async () => {
    const w = await world('');
    const run = await w.implement();
    const stats = await w.work({
      onPhase: async (p) => {
        if (p === 'executed') await w.client.cancelRun(run.id, { as: w.human });
      },
    });
    expect(stats).toMatchObject({ cancelled: 1, succeeded: 0 });
    expect((await w.client.getRun(run.id)).status).toBe('cancelled');
    expect((await w.client.getTask(w.task.id)).task.state).toBe('in_progress');
  });

  it.each(['commit', 'tests'])(
    'no heartbeat answer before the %s: the attempt is left to replay, not continued',
    async (before) => {
      const out = mkdtempSync(join(tmpdir(), 'ycs-marker-'));
      const marker = join(out, 'tests-ran.txt');
      const w = await world(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x');`);
      const run = await w.implement();
      const branches = () => g(w.repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads/ycs/');
      const base = g(w.repo, 'rev-parse', 'main');
      // The backend is unreachable for plain heartbeats from the chosen check on.
      let down = false;
      const client = new Proxy(w.client, {
        get(t, k) {
          if (k !== 'runHeartbeat') {
            const v = Reflect.get(t, k) as unknown;
            return typeof v === 'function' ? v.bind(t) : v;
          }
          return async (...a: Parameters<typeof t.runHeartbeat>) => {
            if (!a[1].checkpoint && before === 'tests') down ||= branches() !== base;
            if (down) throw new YcsApiError(0, 'network_error', 'fetch failed');
            return t.runHeartbeat(...a);
          };
        },
      });
      const executor = new SimulatedExecutor([
        { ok: { writeFile: { path: 'src/a.js', content: 'module.exports = 2;\n' } } },
      ]);
      const execute = executor.execute.bind(executor);
      executor.execute = async (i) => {
        const r = await execute(i);
        if (before === 'commit') down = true;
        return r;
      };
      expect(await w.work({ client, executor, sandboxTests: false })).toMatchObject({
        abandoned: 1,
        succeeded: 0,
      });
      expect(down).toBe(true);
      if (before === 'commit') expect(branches()).toBe(base);
      else expect(branches()).not.toBe(base);
      expect(existsSync(marker)).toBe(false);
      // The marker does work: the same tests leave it once the backend answers.
      if (before === 'tests') {
        execFileSync(process.execPath, ['check.cjs'], { cwd: w.repo });
        expect(existsSync(marker)).toBe(true);
      }
      rmSync(out, { recursive: true, force: true });
      const r = await w.client.getRun(run.id);
      expect(r.status).toBe('running'); // reclaimed when its lease expires
      expect(r.checkpoint?.output).toBeUndefined();
      expect((await w.client.getTask(w.task.id)).evidence).toEqual([]);
    },
    60_000,
  );

  it.each(['the claim is in flight', 'the run was just claimed'])(
    'a stop that arrives while %s never starts the provider',
    async (when) => {
      const w = await world('');
      const run = await w.implement();
      const stop = new AbortController();
      const executor = new SimulatedExecutor([{ ok: {} }]);
      const client = new Proxy(w.client, {
        get(t, k) {
          const v = Reflect.get(t, k) as unknown;
          if (k === 'claimRun' && when === 'the claim is in flight')
            return async (...a: Parameters<typeof t.claimRun>) => {
              const r = await t.claimRun(...a);
              stop.abort();
              return r;
            };
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
      const stats = await w.work({
        client,
        executor,
        signal: stop.signal,
        onPhase: (p) => {
          if (p === 'claimed') stop.abort();
        },
      });
      expect(stats).toMatchObject({ abandoned: 1, succeeded: 0 });
      expect(executor.calls).toHaveLength(0);
      expect((await w.client.getRun(run.id)).status).toBe('running');
      expect((await w.client.getTask(w.task.id)).task.state).toBe('assigned');
    },
  );

  it('cancelling a task ends its waiting run and stops the one in progress before it commits', async () => {
    const w = await world('');
    const cancelTask = () =>
      w.client.updateTask(w.task.id, { as: w.human, state: 'cancelled', via: 'cli' });
    const queued = await w.implement();
    await cancelTask();
    expect((await w.client.getRun(queued.id)).status).toBe('cancelled');
    expect(await w.work()).toMatchObject({ claimed: 0 });

    await w.client.assignTask(w.task.id, { as: w.human, assignee: null });
    await w.client.assignTask(w.task.id, { as: w.human, assignee: w.claude });
    const running = await w.implement();
    const executor = new SimulatedExecutor([
      { ok: { writeFile: { path: 'src/a.js', content: 'module.exports = 2;\n' } } },
    ]);
    const execute = executor.execute.bind(executor);
    executor.execute = async (i) => {
      const r = await execute(i);
      await cancelTask();
      return r;
    };
    expect(await w.work({ executor })).toMatchObject({ cancelled: 1, succeeded: 0 });
    expect((await w.client.getRun(running.id)).status).toBe('cancelled');
    expect(g(w.repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads/ycs/')).toBe(
      g(w.repo, 'rev-parse', 'main'),
    );
    expect((await w.client.getTask(w.task.id)).task.state).toBe('cancelled');
  });

  it('a replay names the provider that produced the output', async () => {
    let t = Date.now();
    s = await startServer(undefined, () => new Date(t));
    dir = mkdtempSync(join(tmpdir(), 'ycs-integrity-'));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });
    const claude = ref(ids.claude);
    const human = ref(ids.human);
    const task = await client.createTask({ project: P, as: human, title: 'T', assignee: claude });
    const run = await client.createRun({ as: human, taskId: task.id, agent: claude });
    // A crash here leaves the process alive: what it had sent must arrive before the clock moves on.
    const sent: Promise<unknown>[] = [];
    const beat = client.runHeartbeat.bind(client);
    client.runHeartbeat = (...a) => {
      const p = beat(...a);
      sent.push(p);
      return p;
    };
    const base = {
      client,
      agentId: claude.id,
      workerId: 'w1',
      workRoot: join(dir, 'work'),
      leaseSeconds: 10,
      exitWhenIdle: true,
    };
    await expect(
      runWorker({
        ...base,
        executor: new SimulatedExecutor([{ ok: {} }]),
        onPhase: (p) => {
          if (p === 'executed') throw new SimulatedCrash('crash');
        },
      }),
    ).rejects.toThrow(SimulatedCrash);
    await Promise.allSettled(sent);
    t += 11_000;
    let called = false;
    await runWorker({
      ...base,
      executor: {
        name: 'claude-headless',
        execute: () => {
          called = true;
          throw new Error('must not run');
        },
      },
    });
    expect(called).toBe(false);
    const done = await client.getRun(run.id);
    expect(done).toMatchObject({ status: 'succeeded', result: { provider: 'simulated' } });
    const { evidence } = await client.getTask(task.id);
    expect(evidence.map((e) => e.summary).join()).toMatch(/SIMULATED/);
  });
});

it('the backend starts in a checkout that has no data directory yet', async () => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-integrity-'));
  const { lockDatabase } = await import('../packages/backend/src/safety');
  const release = lockDatabase(join(dir, 'new', 'data', 'ycs.sqlite'));
  expect(existsSync(join(dir, 'new', 'data', 'ycs.sqlite.lock'))).toBe(true);
  release();
});

it('a long review history does not prevent the next review request', async () => {
  s = await startServer();
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const [human, claude, codex] = [ref(ids.human), ref(ids.claude), ref(ids.codex)];
  const task = await client.createTask({ project: P, as: human, title: 'T', assignee: claude });
  const request = () =>
    client.createReview({
      project: P,
      as: claude,
      taskId: task.id,
      reviewer: codex,
      requirements: 'r'.repeat(5000),
    });
  for (let round = 0; round < 3; round++) {
    const review = await request();
    await client.submitReviewResult(review.id, {
      as: codex,
      verdict: 'request_changes',
      summary: 's',
      findings: Array.from({ length: 60 }, (_, i) => ({
        severity: 'major' as const,
        summary: `round ${round} finding ${i} ${'x'.repeat(130)}`,
      })),
    });
  }
  const last = await request();
  const message = (await client.listMessages({ taskId: task.id, limit: 200 })).find(
    (m) => m.reviewRequestId === last.id && m.kind === 'review_request',
  )!;
  expect(message.body.length).toBeLessThanOrEqual(20_000);
  expect(message.body).toContain('round 2 finding 59');
  expect(message.body).toMatch(/earlier one\(s\) omitted/);
  expect(message.body).toContain(`/v1/reviews/${last.id}/results`);
});

describe('git output', () => {
  it('names conflicting files whose names are not ASCII', async () => {
    const repo = makeRepo('');
    const name = 'src/été ✓.js';
    writeFileSync(join(repo, name), 'base\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'base');
    const wt = worktree(repo);
    g(repo, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(repo, name), 'work\n');
    g(repo, 'commit', '-qam', 'work');
    const commit = g(repo, 'rev-parse', 'HEAD');
    g(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, name), 'main\n');
    g(repo, 'commit', '-qam', 'main');
    const entry = { path: repo, baseBranch: 'main', tests: {}, addedAt: '', addedBy: '' };
    expect((await detectConflicts(entry, wt, commit))?.files).toEqual([name]);
  });

  it('keeps every character of a large output', async () => {
    const repo = makeRepo('');
    // An odd first byte shifts the three-byte characters across every chunk boundary.
    const text = `x${'✓'.repeat(200_000)}`;
    writeFileSync(join(repo, 'src', 'big.txt'), text);
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'big');
    expect((await git(['show', 'HEAD:src/big.txt'], repo)) === text).toBe(true);
  });
});

describe('the repository allowlist', () => {
  it('is not replaced when it cannot be read', async () => {
    const repo = makeRepo('');
    const broken = '{"version":1,"repositories":{"other":';
    writeFileSync(repoAllowlistFile(), broken);
    // A worker finds nothing it may use; a person who edits the list is told.
    expect(loadAllowlist().repositories).toEqual({});
    await expect(allowRepository('app', repo)).rejects.toThrow(/cannot be read/);
    expect(readFileSync(repoAllowlistFile(), 'utf8')).toBe(broken);
    rmSync(repoAllowlistFile());
  });
});
