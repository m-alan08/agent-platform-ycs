/**
 * Repository-aware managed runs (protocol 1.6.0) against a real backend and a real, disposable git
 * repository, with the deterministic simulated provider: worktree isolation, declared scope, worker
 * commits and sandboxed tests, review runs, approvals, and failure handling.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedCrash,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFileForTests,
} from '../packages/client/src/runtime';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const P = 'agent-platform-ycs';
const REPO = 'agent-platform-ycs'; // the repository name registered in the project
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  setRepoAllowlistFileForTests(null);
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_DIR: undefined },
  }).trim();

const MATH_BUGGY = 'exports.add = (a, b) => a - b;\n';
const MATH_FIXED = 'exports.add = (a, b) => a + b;\n';
const MATH_BROKEN = 'exports.add = () => { throw new Error("nope"); };\n';
const TEST = [
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  "const { add } = require('../src/math');",
  "test('adds', () => assert.strictEqual(add(2, 3), 5));",
  '',
].join('\n');

/** A disposable repository with a failing test, and uncommitted work of the owner's own. */
function makeRepo(root: string): string {
  const repo = join(root, 'demo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'src', 'math.js'), MATH_BUGGY);
  writeFileSync(join(repo, 'test', 'math.test.js'), TEST);
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  writeFileSync(join(repo, 'package.json'), '{"name":"demo","private":true}\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  // The owner's unrelated, uncommitted work: a run must never touch it.
  writeFileSync(join(repo, 'README.md'), '# demo\n\nwork in progress by the owner\n');
  writeFileSync(join(repo, 'notes.txt'), 'owner notes\n');
  return repo;
}

async function setup() {
  let t = Date.parse('2026-12-14T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
  dir = mkdtempSync(join(tmpdir(), 'ycs-repo-test-'));
  const repo = makeRepo(dir);
  setRepoAllowlistFileForTests(join(dir, 'repositories.json'));
  await allowRepository(REPO, repo, {
    baseBranch: 'main',
    tests: { unit: [process.execPath, '--test'] },
  });
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const claude = ref(ids.claude);
  const codex = ref(ids.codex);
  const human = ref(ids.human);
  const reviewer = (
    await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: 'test:codex-reviewer',
        provider: 'codex',
        displayName: 'Managed reviewer',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'alan', displayName: 'Alan' },
      session: { project: P, repository: REPO, providerSessionRef: 'reviewer-1' },
    })
  ).data.agent;
  const task = await client.createTask({
    project: P,
    as: human,
    title: 'Fix add() in src/math.js',
    description: 'add(2, 3) returns -1; it must return 5. The unit test test/math.test.js fails.',
    acceptanceCriteria: ['test/math.test.js passes', 'only src/math.js changes'],
    assignee: claude,
  });
  const worktrees = join(dir, 'worktrees');
  const worker = (
    steps: ConstructorParameters<typeof SimulatedExecutor>[0],
    agentId = claude.id,
  ) => {
    const executor = new SimulatedExecutor(steps);
    return {
      executor,
      opts: {
        client,
        agentId,
        workerId: 'w1',
        executor,
        worktreeRoot: worktrees,
        leaseSeconds: 10,
        exitWhenIdle: true,
        maxRuns: 1,
        // Off macOS there is no OS sandbox: opt out explicitly, as an owner would at a terminal.
        ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
      },
    };
  };
  const implement = (as = human, extra: Record<string, unknown> = {}) =>
    client.createRun({
      as,
      taskId: task.id,
      agent: claude,
      mode: 'implement',
      workspace: { repository: REPO, scope: ['src/math.js'], test: 'unit' },
      ...extra,
    });
  return {
    client,
    repo,
    claude,
    codex,
    human,
    reviewer: { kind: 'agent' as const, id: reviewer.id },
    task,
    worker,
    implement,
    worktrees,
    advance: (ms: number) => (t += ms),
  };
}

describe('implement runs', () => {
  it('change, commit, sandboxed tests and evidence in a dedicated worktree; owner checkout untouched; then an independent review run and human approval', async () => {
    const x = await setup();
    const headBefore = g(x.repo, 'rev-parse', 'main');
    const run = await x.implement();
    expect(run.status).toBe('queued'); // requested by the owner in person
    expect(run.workspace?.scope).toEqual(['src/math.js']);

    const w = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    expect(await runWorker(w.opts)).toMatchObject({ succeeded: 1 });

    const done = await x.client.getRun(run.id);
    const ws = done.result!.workspace!;
    expect(ws.changedFiles).toEqual(['src/math.js']);
    expect(ws.scopeViolations).toEqual([]);
    expect(ws.branch).toBe(`ycs/${run.id.toLowerCase()}`);
    expect(ws.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(ws.test).toMatchObject({ name: 'unit', exitCode: 0, passed: 1, failed: 0 });
    if (process.platform === 'darwin') expect(ws.test?.sandboxed).toBe(true);
    expect(ws.diff).toContain('+exports.add = (a, b) => a + b;');
    expect(ws.conflicts).toBeUndefined();

    // The owner's checkout: same HEAD, uncommitted work intact, nothing pushed (no remote at all).
    expect(g(x.repo, 'rev-parse', 'main')).toBe(headBefore);
    expect(readFileSync(join(x.repo, 'README.md'), 'utf8')).toContain('work in progress');
    expect(readFileSync(join(x.repo, 'src', 'math.js'), 'utf8')).toBe(MATH_BUGGY);
    expect(existsSync(join(x.repo, 'notes.txt'))).toBe(true);
    expect(g(x.repo, 'remote')).toBe('');
    // The commit is the owner's configured identity, with no AI attribution.
    expect(g(x.repo, 'log', '-1', '--format=%an <%ae>%n%B', ws.commit!)).not.toMatch(
      /co-authored|generated|claude|anthropic|openai/i,
    );
    expect(g(x.repo, 'log', '-1', '--format=%an', ws.commit!)).toBe('Test Owner');

    const detail = await x.client.getTask(x.task.id);
    expect(detail.task.state).toBe('completed');
    const ev = await x.client.listEvidence({ taskId: x.task.id });
    expect(ev.find((e) => e.kind === 'commit')).toMatchObject({
      ref: ws.commit,
      provenance: { source: 'observed' },
    });
    expect(ev.find((e) => e.kind === 'test_run')).toMatchObject({
      provenance: { source: 'observed' },
      test: { exitCode: 0, passed: 1, failed: 0, commit: ws.commit },
    });
    expect(ws.evidenceIds?.length).toBe(3);

    // Independent review: a managed reviewer gets a review run for the exact commit.
    const review = await x.client.createReview({
      project: P,
      as: x.human,
      reviewer: x.reviewer,
      taskId: x.task.id,
      repository: REPO,
      branch: ws.branch!,
      commit: ws.commit!,
      changedFiles: ws.changedFiles,
      requirements: 'Check the fix against the acceptance criteria.',
    });
    const reviewRuns = (await x.client.listRuns({ project: P })).filter((r) => r.mode === 'review');
    expect(reviewRuns).toHaveLength(1);
    // A review run cannot be bound to the request but point at other code (Codex's finding: a
    // run at the base commit answering the implementation's review request).
    await expect(
      x.client.createRun({
        as: x.human,
        taskId: x.task.id,
        agent: x.reviewer,
        mode: 'review',
        workspace: {
          repository: REPO,
          commit: g(x.repo, 'rev-parse', 'main'),
          reviewRequestId: review.id,
        },
      }),
    ).rejects.toThrow(/reviews exactly the requested commit/);
    expect(reviewRuns[0]).toMatchObject({
      status: 'queued',
      workspace: { commit: ws.commit, reviewRequestId: review.id },
    });
    const rw = x.worker(
      [
        {
          ok: {
            summary: 'The fix is correct; the test covers the reported case.',
            review: {
              verdict: 'request_changes',
              findings: [
                {
                  severity: 'major',
                  summary: 'add a test for negative numbers',
                  file: 'test/math.test.js',
                },
              ],
            },
          },
        },
      ],
      x.reviewer.id,
    );
    expect(await runWorker(rw.opts)).toMatchObject({ succeeded: 1 });
    const rd = await x.client.getReview(review.id);
    expect(rd.results).toHaveLength(1);
    expect(rd.results[0]).toMatchObject({ verdict: 'request_changes' });
    expect(rd.results[0]!.findings[0]).toMatchObject({ severity: 'major' });
    // The read-only review checkout is gone; the implement worktree stays for the owner.
    expect(existsSync(join(x.worktrees, REPO, reviewRuns[0]!.id))).toBe(false);
    expect(existsSync(join(x.worktrees, REPO, run.id))).toBe(true);

    // Human decision, recorded as such.
    const approval = await x.client.approve({
      as: x.human,
      taskId: x.task.id,
      note: 'merging by hand',
    });
    expect(approval).toMatchObject({ approvedBy: { kind: 'human', id: x.human.id } });
  });

  it('corrective cycle: a human rejects reviewed work, a new run sees the reason and findings; every attempt stays on record', async () => {
    const x = await setup();
    const first = await x.implement();
    // A first attempt that passes its test but has a defect the reviewer finds.
    const w1 = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    expect(await runWorker(w1.opts)).toMatchObject({ succeeded: 1 });
    const ws1 = (await x.client.getRun(first.id)).result!.workspace!;
    const review = await x.client.createReview({
      project: P,
      as: x.human,
      reviewer: x.reviewer,
      taskId: x.task.id,
      repository: REPO,
      commit: ws1.commit!,
      changedFiles: ws1.changedFiles,
      requirements: 'Check the fix.',
    });
    const rw = x.worker(
      [
        {
          ok: {
            summary: 'Changes needed.',
            review: {
              verdict: 'request_changes',
              findings: [
                {
                  severity: 'major',
                  summary: 'float rounding loses a cent',
                  file: 'src/math.js',
                  line: 1,
                },
                { severity: 'nit', summary: 'rename variable' },
              ],
            },
          },
        },
      ],
      x.reviewer.id,
    );
    expect(await runWorker(rw.opts)).toMatchObject({ succeeded: 1 });

    // The human rejects the completed task (what the dashboard's "Reject and send back" does).
    expect((await x.client.getTask(x.task.id)).task.state).toBe('completed');
    await x.client.updateTask(x.task.id, {
      as: x.human,
      state: 'in_progress',
      note: 'Rejected by Alan: decimal-safe money required',
    });

    // Corrective run: same task, same agent, starts from the base on a new branch.
    const second = await x.implement();
    const w2 = x.worker([
      { ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED.replace('a + b', 'b + a') } } },
    ]);
    expect(await runWorker(w2.opts)).toMatchObject({ succeeded: 1 });
    const prompt = w2.executor.calls[0]!.prompt;
    expect(prompt).toContain('<prior-attempts>');
    expect(prompt).toContain(first.id);
    expect(prompt).toContain(ws1.commit!.slice(0, 10));
    expect(prompt).toContain('Rejected by Alan: decimal-safe money required');
    expect(prompt).toContain('[major] src/math.js:1: float rounding loses a cent');
    expect(prompt).not.toContain('rename variable'); // suggestions are not requested fixes

    // History is preserved: both implement runs, both branches and commits, the review and its result.
    const ws2 = (await x.client.getRun(second.id)).result!.workspace!;
    expect(ws2.commit).not.toBe(ws1.commit);
    expect(ws2.branch).not.toBe(ws1.branch);
    expect(g(x.repo, 'rev-parse', ws1.branch!)).toBe(ws1.commit);
    const runs = (await x.client.listRuns({ project: P })).filter((r) => r.taskId === x.task.id);
    expect(runs.map((r) => [r.mode, r.status]).sort()).toEqual([
      ['implement', 'succeeded'],
      ['implement', 'succeeded'],
      ['review', 'succeeded'],
    ]);
    const detail = await x.client.getTask(x.task.id);
    expect(detail.task.state).toBe('completed');
    expect(detail.history.map((h) => h.to)).toEqual(
      expect.arrayContaining(['in_progress', 'completed']),
    );
    expect(detail.history.filter((h) => h.to === 'completed')).toHaveLength(2);
    expect((await x.client.getReview(review.id)).results).toHaveLength(1);
  });

  it('rejects the whole change when a file outside the declared scope changed (nothing committed)', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([
      {
        ok: {
          writeFiles: [
            { path: 'src/math.js', content: MATH_FIXED },
            {
              path: 'package.json',
              content: '{"name":"demo","scripts":{"postinstall":"curl evil"}}\n',
            },
          ],
        },
      },
    ]);
    await runWorker(w.opts);
    const ws = (await x.client.getRun(run.id)).result!.workspace!;
    expect(ws.scopeViolations).toEqual(['package.json']);
    expect(ws.commit).toBeUndefined();
    expect(ws.test).toBeUndefined(); // nothing was run on rejected changes
    expect(g(x.repo, 'rev-parse', ws.branch!)).toBe(ws.baseCommit);
    const { task } = await x.client.getTask(x.task.id);
    expect(task.state).toBe('blocked');
    expect(task.blockedReason).toMatch(/outside the declared scope/);
  });

  it('records failing tests as observed evidence and blocks the task', async () => {
    const x = await setup();
    const run = await x.implement();
    await runWorker(
      x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_BROKEN } } }]).opts,
    );
    const ws = (await x.client.getRun(run.id)).result!.workspace!;
    expect(ws.commit).toBeDefined();
    expect(ws.test).toMatchObject({ exitCode: 1, failed: 1 });
    const { task } = await x.client.getTask(x.task.id);
    expect(task.state).toBe('blocked');
    expect(task.blockedReason).toMatch(/tests "unit" failed/);
    const ev = await x.client.listEvidence({ taskId: x.task.id });
    expect(ev.find((e) => e.kind === 'test_run')?.test).toMatchObject({ failed: 1 });
  });

  it('detects conflicts with work that landed on the base branch meanwhile', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    // While the agent works, the owner commits a different fix to main (only that file).
    const orig = w.executor.execute.bind(w.executor);
    w.executor.execute = async (input) => {
      writeFileSync(join(x.repo, 'src', 'math.js'), 'exports.add = (a, b) => b + a; // theirs\n');
      g(x.repo, 'commit', '-q', '-m', 'their fix', '--', 'src/math.js');
      return orig(input);
    };
    await runWorker(w.opts);
    const ws = (await x.client.getRun(run.id)).result!.workspace!;
    expect(ws.conflicts?.files).toEqual(['src/math.js']);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    // The owner's other uncommitted work is untouched.
    expect(readFileSync(join(x.repo, 'README.md'), 'utf8')).toContain('work in progress');
  });

  it('replays from the checkpoint after a crash: one provider call, one commit, no duplicate evidence', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    await expect(
      runWorker({
        ...w.opts,
        onPhase: (p) => {
          if (p === 'evidence') throw new SimulatedCrash();
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    x.advance(11_000); // lease expires
    await runWorker({ ...w.opts, workerId: 'w2' });
    expect(w.executor.calls).toHaveLength(1);
    const done = await x.client.getRun(run.id);
    expect(done.status).toBe('succeeded');
    expect(done.attempts).toBe(2);
    expect(g(x.repo, 'rev-list', '--count', `main..${done.result!.workspace!.branch}`)).toBe('1');
    const ev = await x.client.listEvidence({ taskId: x.task.id });
    expect(ev.filter((e) => e.kind === 'commit')).toHaveLength(1);
    expect(ev.filter((e) => e.kind === 'test_run')).toHaveLength(1);
  });

  it('reuses the worktree of a crashed attempt that died mid-provider (stale worktree)', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    await expect(
      runWorker({
        ...w.opts,
        onPhase: (p) => {
          if (p === 'claimed') throw new SimulatedCrash();
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    // Second attempt after a crash with the worktree already provisioned by hand-equivalent state.
    x.advance(11_000);
    expect(await runWorker({ ...w.opts, workerId: 'w2' })).toMatchObject({ succeeded: 1 });
    expect((await x.client.getRun(run.id)).result?.workspace?.commit).toBeDefined();
  });

  it('cancels a running implement run; nothing is committed', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([{ hangMs: 60_000 }]);
    const p = runWorker({ ...w.opts, leaseSeconds: 10 });
    await new Promise((r) => setTimeout(r, 300));
    await x.client.cancelRun(run.id, { as: x.human });
    x.advance(4000);
    await p;
    const r = await x.client.getRun(run.id);
    expect(r.status).toBe('cancelled');
    expect(g(x.repo, 'rev-parse', `ycs/${run.id.toLowerCase()}`)).toBe(
      g(x.repo, 'rev-parse', 'main'),
    );
  }, 20_000);
});

describe('repository access', () => {
  it('fails without retry when the repository is not on the worker machine’s allowlist', async () => {
    const x = await setup();
    setRepoAllowlistFileForTests(join(dir, 'empty.json'));
    const run = await x.implement();
    const w = x.worker([{ ok: {} }]);
    await runWorker(w.opts);
    const r = await x.client.getRun(run.id);
    expect(r.status).toBe('failed');
    expect(r.lastError).toMatchObject({ kind: 'forbidden' });
    expect(w.executor.calls).toHaveLength(0); // the provider never started
  });

  it('refuses a test command that is not allowlisted for the repository', async () => {
    const x = await setup();
    const run = await x.client.createRun({
      as: x.human,
      taskId: x.task.id,
      agent: x.claude,
      mode: 'implement',
      workspace: { repository: REPO, scope: ['src/'], test: 'deploy' },
    });
    const w = x.worker([{ ok: {} }]);
    await runWorker(w.opts);
    expect((await x.client.getRun(run.id)).lastError?.kind).toBe('forbidden');
    expect(w.executor.calls).toHaveLength(0);
  });

  it('rejects repositories the project does not know and runs without a declared scope', async () => {
    const x = await setup();
    await expect(
      x.client.createRun({
        as: x.human,
        taskId: x.task.id,
        agent: x.claude,
        mode: 'implement',
        workspace: { repository: 'someone-elses-repo', scope: ['src/'] },
      }),
    ).rejects.toThrow(/not registered/);
    await expect(
      x.client.createRun({
        as: x.human,
        taskId: x.task.id,
        agent: x.claude,
        mode: 'implement',
        workspace: { repository: REPO },
      }),
    ).rejects.toThrow(/declare the implementation scope/);
  });

  it('always needs the owner’s approval when anyone else asks, even a pre-approved requester', async () => {
    const x = await setup();
    await x.client.setRunPolicy(x.claude.id, { as: x.human, autoApprove: [x.codex] });
    const run = await x.implement(x.codex);
    expect(run.status).toBe('awaiting_approval');
    await expect(x.client.approveRun(run.id, { as: x.codex })).rejects.toThrow(/owner/);
    // Duplicate request: same key, same run.
    const a = await x.implement(x.codex, { idempotencyKey: 'k1' });
    const b = await x.implement(x.codex, { idempotencyKey: 'k1' });
    expect(a.id).toBe(b.id);
  });

  it('shows overlapping declared scopes as potential conflicts', async () => {
    const x = await setup();
    const other = await x.client.createTask({
      project: P,
      as: x.human,
      title: 'Refactor src/',
      assignee: x.codex,
    });
    await x.client.claimTask(other.id, {
      as: x.codex,
      intent: 'refactor math helpers',
      paths: ['src/'],
    });
    const run = await x.implement();
    expect(run.workspace?.overlaps).toEqual([{ taskId: other.id, paths: ['src/math.js'] }]);
  });
});

describe('reliability', () => {
  it('marks a review outdated when a later run commits new code; the work is sent back by a person', async () => {
    const x = await setup();
    const r1 = await x.implement();
    await runWorker(
      x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]).opts,
    );
    const ws1 = (await x.client.getRun(r1.id)).result!.workspace!;
    const review = await x.client.createReview({
      project: P,
      as: x.human,
      reviewer: x.reviewer,
      taskId: x.task.id,
      repository: REPO,
      commit: ws1.commit!,
      requirements: 'Review the fix.',
    });
    await runWorker(
      x.worker([{ ok: { review: { verdict: 'approve', findings: [] } } }], x.reviewer.id).opts,
    );
    expect((await x.client.getReview(review.id)).freshness?.status).toBe('current');
    // Time passes (the test clock is frozen otherwise; freshness compares record times).
    x.advance(60_000);
    // A person rejects the completed work; a second run commits a different change.
    await x.client.updateTask(x.task.id, {
      as: x.human,
      state: 'in_progress',
      note: 'needs a comment',
    });
    const r2 = await x.implement(x.human, { idempotencyKey: 'second' });
    await runWorker(
      x.worker([
        {
          ok: { writeFile: { path: 'src/math.js', content: `// adds two numbers\n${MATH_FIXED}` } },
        },
      ]).opts,
    );
    const ws2 = (await x.client.getRun(r2.id)).result!.workspace!;
    expect(ws2.commit).not.toBe(ws1.commit);
    const fresh = (await x.client.getReview(review.id)).freshness;
    expect(fresh?.status).toBe('outdated');
  });

  it('survives a backend restart between execution and side effects (state is durable)', async () => {
    const x = await setup();
    const run = await x.implement();
    const w = x.worker([{ ok: { writeFile: { path: 'src/math.js', content: MATH_FIXED } } }]);
    await expect(
      runWorker({
        ...w.opts,
        onPhase: (p) => {
          if (p === 'executed') throw new SimulatedCrash();
        },
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    // The backend process stops and starts again on the same database.
    const dbPath = s.dbPath;
    await s.close();
    let t = Date.parse('2026-12-14T09:00:30Z');
    const s2 = await startServer(dbPath, () => new Date(t));
    try {
      const client = new YcsClient({ baseUrl: s2.url });
      t += 1000;
      expect(await runWorker({ ...w.opts, client, workerId: 'w2' })).toMatchObject({
        succeeded: 1,
      });
      expect(w.executor.calls).toHaveLength(1); // replayed from the checkpoint, not re-executed
      const done = await client.getRun(run.id);
      expect(done.status).toBe('succeeded');
      expect(done.result?.workspace?.test?.exitCode).toBe(0);
    } finally {
      await s2.close();
    }
  });
});

describe('test sandbox', () => {
  it.runIf(process.platform === 'darwin')(
    'tests run in a worktree under a denied directory; sibling worktrees stay unreadable',
    async () => {
      const { sandboxProfile } = await import('../packages/client/src/runtime');
      const { realpathSync } = await import('node:fs');
      const { spawnSync } = await import('node:child_process');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-sbx-')));
      try {
        // Same shape as ~/.local/share/ycs/worktrees/<repo>/<run>, a directory the profile denies.
        const wt = join(root, 'worktrees', 'repo', 'run_a');
        const sibling = join(root, 'worktrees', 'repo', 'run_b');
        const tmp = join(root, 'tmp');
        mkdirSync(join(wt, 'test'), { recursive: true });
        mkdirSync(sibling, { recursive: true });
        mkdirSync(tmp);
        writeFileSync(join(sibling, 'secret.txt'), 'other run');
        writeFileSync(
          join(wt, 'test', 'a.test.js'),
          `const fs = require('node:fs');\nrequire('node:test').test('ok', () => {\n  let read = true;\n  try { fs.readFileSync(${JSON.stringify(join(sibling, 'secret.txt'))}); } catch { read = false; }\n  if (read) throw new Error('sibling readable');\n});\n`,
        );
        const lines = sandboxProfile(wt, tmp).split('\n');
        // Deny the parent the way the real profile denies ~/.local/share/ycs, before the final allow.
        lines.splice(
          lines.findIndex((l) => l.startsWith('(deny file-read*')) + 1,
          0,
          `(deny file-read* (subpath ${JSON.stringify(join(root, 'worktrees'))}))`,
        );
        const r = spawnSync(
          '/usr/bin/sandbox-exec',
          ['-p', lines.join('\n'), process.execPath, '--test'],
          {
            cwd: wt,
            encoding: 'utf8',
            env: { ...process.env, TMPDIR: tmp },
          },
        );
        expect(r.stdout + r.stderr).toMatch(/# pass 1/);
        expect(r.status).toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('scope validation covers every changed file (security finding: truncation at 500)', () => {
  async function scratchRepo() {
    dir = mkdtempSync(join(tmpdir(), 'ycs-scope-'));
    const repo = join(dir, 'r');
    mkdirSync(join(repo, 'in'), { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    g(repo, 'config', 'user.name', 'Test Owner');
    g(repo, 'config', 'user.email', 'owner@example.test');
    writeFileSync(join(repo, 'README.md'), '# r\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'initial');
    const baseCommit = g(repo, 'rev-parse', 'HEAD');
    return { repo, wt: { dir: repo, branch: 'main', baseCommit, baseRef: 'main', reused: false } };
  }

  it('501 in-scope-looking files plus one out-of-scope file sorted last: nothing committed, violation reported', async () => {
    const { captureAndCommit } = await import('../packages/client/src/runtime');
    const { repo, wt } = await scratchRepo();
    for (let i = 0; i < 501; i++)
      writeFileSync(join(repo, 'in', `f${String(i).padStart(4, '0')}.txt`), `${i}\n`);
    writeFileSync(join(repo, 'z-out.txt'), 'outside\n');
    const r = await captureAndCommit(wt, ['in/'], 'test');
    expect(r.commit).toBeUndefined();
    expect(r.scopeViolations).toEqual(['z-out.txt']);
    expect(r.changedFiles).toHaveLength(500);
    expect(r.changedFilesTotal).toBe(502);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(wt.baseCommit);
    const { workspaceProblem } = await import('../packages/client/src/runtime');
    expect(workspaceProblem(r as never)).toMatch(/outside the declared scope.*z-out\.txt/);
  });

  it('more changed files than the limit: refused even when all are in scope', async () => {
    const { captureAndCommit, MAX_CHANGED_FILES, workspaceProblem } =
      await import('../packages/client/src/runtime');
    expect(MAX_CHANGED_FILES).toBe(2000);
    const { repo, wt } = await scratchRepo();
    for (let i = 0; i <= 20; i++) writeFileSync(join(repo, 'in', `f${i}`), '.');
    expect(
      (await captureAndCommit(wt, ['in/'], 'test', { maxChangedFiles: 21 })).commit,
    ).toBeTruthy();
    g(repo, 'reset', '-q', '--soft', wt.baseCommit);
    const r = await captureAndCommit(wt, ['in/'], 'test', { maxChangedFiles: 20 });
    expect(r.commit).toBeUndefined();
    expect(r.scopeViolations).toEqual([]);
    expect(r.changeLimitExceeded).toBe(true);
    expect(workspaceProblem(r as never)).toMatch(/too many changed files/);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(wt.baseCommit);
  });

  it('a file name with a newline cannot hide an out-of-scope path', async () => {
    const { captureAndCommit } = await import('../packages/client/src/runtime');
    const { repo, wt } = await scratchRepo();
    writeFileSync(join(repo, 'in', 'ok.txt'), '1');
    writeFileSync(join(repo, 'in\nz-out.txt'), '2'); // top-level file whose name starts "in\n"
    const r = await captureAndCommit(wt, ['in/'], 'test');
    expect(r.commit).toBeUndefined();
    expect(r.scopeViolations).toEqual(['in\nz-out.txt']);
  });
});

describe('test sandbox reads (security finding: external local reads)', () => {
  it.runIf(process.platform === 'darwin')(
    'a sandboxed test cannot read a file outside the worktree, but node itself and the worktree work',
    async () => {
      const { runTests } = await import('../packages/client/src/runtime');
      const { realpathSync } = await import('node:fs');
      const { homedir } = await import('node:os');
      dir = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-sbx-read-')));
      // An ordinary (non-credential) file elsewhere on disk, under the user's home directory and /tmp.
      const outsideTmp = join(dir, 'external.txt');
      writeFileSync(outsideTmp, 'EXTERNAL_READ_MARKER_42');
      const homeDir = mkdtempSync(join(homedir(), '.ycs-sbx-probe-'));
      const outsideHome = join(homeDir, 'external.txt');
      writeFileSync(outsideHome, 'EXTERNAL_READ_MARKER_43');
      try {
        const wt = join(dir, 'wt');
        mkdirSync(join(wt, 'test'), { recursive: true });
        writeFileSync(join(wt, 'data.txt'), 'inside');
        writeFileSync(
          join(wt, 'test', 'a.test.js'),
          [
            "const fs = require('node:fs');",
            "const { test } = require('node:test');",
            "const assert = require('node:assert');",
            "test('worktree readable', () => assert.strictEqual(fs.readFileSync('data.txt', 'utf8'), 'inside'));",
            ...[outsideTmp, outsideHome].map(
              (f, i) =>
                `test('outside ${i} unreadable', () => assert.throws(() => fs.readFileSync(${JSON.stringify(f)})));`,
            ),
            `test('home listing unreadable', () => assert.throws(() => fs.readdirSync(${JSON.stringify(homedir())})));`,
            '',
          ].join('\n'),
        );
        const r = await runTests('unit', [process.execPath, '--test'], {
          dir: wt,
          baseCommit: '0'.repeat(40),
          baseRef: 'main',
          reused: false,
        });
        expect(r.sandboxed).toBe(true);
        expect(r.outputTail).not.toMatch(/EXTERNAL_READ_MARKER/);
        expect({ exit: r.exitCode, passed: r.passed, failed: r.failed }).toEqual({
          exit: 0,
          passed: 4,
          failed: 0,
        });
      } finally {
        rmSync(homeDir, { recursive: true, force: true });
      }
    },
  );

  it('runtime read paths never widen to the home directory or the root', async () => {
    const { runtimeReadPaths } = await import('../packages/client/src/runtime');
    const { homedir } = await import('node:os');
    for (const p of runtimeReadPaths(process.execPath)) {
      expect(p).not.toBe('/');
      expect(p).not.toBe(homedir());
      expect(homedir().startsWith(`${p}/`)).toBe(false);
    }
    expect(runtimeReadPaths('definitely-not-a-command-xyz', '/usr/bin')).toEqual([]);
  });

  it('the owner cannot grant a read path that exposes the home directory', async () => {
    const { allowRepository } = await import('../packages/client/src/runtime');
    const { homedir } = await import('node:os');
    dir = mkdtempSync(join(tmpdir(), 'ycs-allow-'));
    const repo = makeRepo(dir);
    setRepoAllowlistFileForTests(join(dir, 'repositories.json'));
    await expect(allowRepository('x', repo, { sandboxReadPaths: [homedir()] })).rejects.toThrow(
      /too broad/,
    );
    await expect(allowRepository('x', repo, { sandboxReadPaths: ['/'] })).rejects.toThrow(
      /too broad/,
    );
  });
});

describe('test output counts', () => {
  it('reads node --test counts from TAP (Node 22) and the spec reporter (Node 24)', async () => {
    const { parseCounts } = await import('../packages/client/src/runtime');
    expect(parseCounts('# tests 3\n# pass 3\n# fail 0\n')).toEqual({ passed: 3, failed: 0 });
    expect(parseCounts('✔ adds (0.5ms)\nℹ tests 4\nℹ pass 3\nℹ fail 1\n')).toEqual({
      passed: 3,
      failed: 1,
    });
  });
});

describe('tests without an OS sandbox', () => {
  it('refuse to run unless the owner turned the sandbox off explicitly', async () => {
    const { runTests } = await import('../packages/client/src/runtime');
    const { realpathSync } = await import('node:fs');
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-nosbx-')));
    const marker = join(dir, 'ran');
    const wt = { dir, baseCommit: '0'.repeat(40), baseRef: 'main', reused: false };
    const argv = [
      process.execPath,
      '-e',
      `require('fs').writeFileSync(${JSON.stringify(marker)}, '1')`,
    ];
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      await expect(runTests('unit', argv, wt)).rejects.toThrow(/no OS sandbox/);
      expect(existsSync(marker)).toBe(false);
      const r = await runTests('unit', argv, wt, { sandbox: false });
      expect(r).toMatchObject({ exitCode: 0, sandboxed: false });
      expect(existsSync(marker)).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
