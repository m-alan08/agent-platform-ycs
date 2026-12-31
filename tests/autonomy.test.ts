/**
 * Autonomous implement → review → fix loop (protocol 1.8.0) against a real backend and a real,
 * disposable git repository, with simulated providers. After the owner sets a policy and starts
 * one run, the agents finish the loop with no human step in between; the owner is notified only
 * when the work is ready for approval or the loop stops.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const P = 'agent-platform-ycs';
const REPO = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  setRepoAllowlistFile(null);
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const BUGGY = 'exports.add = (a, b) => a - b;\n';
const FIXED = 'exports.add = (a, b) => a + b;\n';
const FIXED2 = '/** Sum of a and b. */\nexports.add = (a, b) => a + b;\n';
const TEST = [
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  "const { add } = require('../src/math');",
  "test('adds', () => assert.strictEqual(add(2, 3), 5));",
  '',
].join('\n');

async function setup(
  policy: { rounds?: number; protect?: string[]; now?: () => Date; description?: string } = {},
) {
  s = await startServer(undefined, policy.now);
  dir = mkdtempSync(join(tmpdir(), 'ycs-autonomy-test-'));
  const repo = join(dir, 'demo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'src', 'math.js'), BUGGY);
  writeFileSync(join(repo, 'test', 'math.test.js'), TEST);
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  setRepoAllowlistFile(join(dir, 'repositories.json'));
  await allowRepository(REPO, repo, {
    baseBranch: 'main',
    tests: { unit: [process.execPath, '--test'] },
  });
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const human = ref(ids.human);
  const claude = ref(ids.claude);
  const codex = ref(ids.codex);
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
  const rev = { kind: 'agent' as const, id: reviewer.id };
  const task = await client.createTask({
    project: P,
    as: human,
    title: 'Fix add() in src/math.js',
    description: policy.description ?? 'add(2, 3) returns -1; it must return 5.',
    acceptanceCriteria: ['test/math.test.js passes'],
    assignee: claude,
  });
  await client.setAutonomyPolicy(claude.id, {
    as: human,
    reviewer: rev,
    project: P,
    repository: REPO,
    scope: ['src/'],
    test: 'unit',
    protectedPaths: policy.protect ?? [],
    maxReviewRounds: policy.rounds ?? 3,
  });
  const worktrees = join(dir, 'worktrees');
  /** One worker pass: claims at most one run, as the named agent. */
  const work = (
    agentId: string,
    step: ConstructorParameters<typeof SimulatedExecutor>[0][number],
    /** What it answers when its failing test is shown to it within the run. */
    ...repairs: ConstructorParameters<typeof SimulatedExecutor>[0]
  ) =>
    runWorker({
      client,
      agentId,
      workerId: `w-${agentId}`,
      executor: new SimulatedExecutor([step, ...repairs]),
      worktreeRoot: worktrees,
      leaseSeconds: 30,
      exitWhenIdle: true,
      maxRuns: 1,
      ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
    });
  const start = () =>
    client.createRun({
      as: human,
      taskId: task.id,
      agent: claude,
      mode: 'implement',
      workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
    });
  const runs = () => client.listRuns({ project: P });
  const ownerMessages = async () =>
    (
      await client.listMessages({ projectId: s.projectId ?? undefined, limit: 200 } as never)
    ).filter(
      (m: { to?: { id: string } | null; from: { kind: string } }) =>
        m.to?.id === human.id && m.from.kind === 'system',
    ) as Array<{ subject?: string; body: string }>;
  return { client, human, claude, codex, rev, task, repo, work, start, runs, ownerMessages };
}

describe('autonomy policy (1.8.0)', () => {
  it('one start, then implement → review → changes requested → fix → review → ready for approval, with no human step', async () => {
    const x = await setup();
    await x.start();
    expect(
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } }),
    ).toMatchObject({ succeeded: 1 });
    // The server asked the policy reviewer, and its review run needed nobody's approval.
    let all = await x.runs();
    const review1 = all.find((r) => r.mode === 'review')!;
    expect(review1.status).toBe('queued');
    expect(review1.history[0]!.note).toBe("covered by the owner's autonomy policy");
    expect(
      await x.work(x.rev.id, {
        ok: {
          review: {
            verdict: 'request_changes',
            summary: 'Works, but document the function.',
            findings: [
              { severity: 'major', summary: 'add() lacks a doc comment', file: 'src/math.js' },
            ],
          },
        },
      }),
    ).toMatchObject({ succeeded: 1 });
    // A fix round, continuing from the reviewed branch, again without approval.
    all = await x.runs();
    const fix = all.find((r) => r.mode === 'implement' && r.status === 'queued')!;
    expect(fix.instructions).toContain('add() lacks a doc comment');
    expect(fix.workspace!.baseRef).toMatch(/^ycs\/run_/);
    expect(
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED2 } } }),
    ).toMatchObject({ succeeded: 1 });
    expect(
      await x.work(x.rev.id, {
        ok: { review: { verdict: 'approve', summary: 'Correct and documented.', findings: [] } },
      }),
    ).toMatchObject({ succeeded: 1 });

    all = await x.runs();
    expect(all.filter((r) => r.mode === 'implement')).toHaveLength(2);
    expect(all.filter((r) => r.mode === 'review')).toHaveLength(2);
    expect(all.every((r) => r.status === 'succeeded')).toBe(true);
    // The fix commit builds on the first one.
    const [second, first] = all.filter((r) => r.mode === 'implement');
    const c2 = second!.result!.workspace!.commit!;
    expect(g(x.repo, 'merge-base', '--is-ancestor', first!.result!.workspace!.commit!, c2)).toBe(
      '',
    );
    // Ready for approval, never verified, nothing merged.
    const t = await x.client.getTask(x.task.id);
    expect(t.task.state).toBe('completed');
    expect(
      (t.task as unknown as { verification: { humanApproved: boolean } }).verification
        .humanApproved,
    ).toBe(false);
    expect(
      (t.task as unknown as { verification: { latestCommit: string } }).verification.latestCommit,
    ).toBe(c2);
    expect(g(x.repo, 'rev-parse', 'main')).toBe(g(x.repo, 'rev-list', '--max-parents=0', 'main'));
    const msgs = await x.ownerMessages();
    expect(msgs.map((m) => m.subject)).toEqual([
      'Ready for your approval: Fix add() in src/math.js',
    ]);
    expect(msgs[0]!.body).toContain(c2);
  }, 60_000);

  it('a policy never covers a repository of the same name in another project', async () => {
    const x = await setup();
    await s.call('POST', '/projects', { slug: 'lab', name: 'lab', repositories: [{ name: REPO }] });
    for (const [agentKey, provider] of [
      ['test:claude', 'claude-code'],
      ['test:codex-reviewer', 'codex'],
    ] as const) {
      const r = await s.call('POST', '/agents/register', {
        agent: {
          agentKey,
          provider,
          displayName: agentKey,
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'alan', displayName: 'Alan' },
        session: { project: 'lab', repository: REPO, providerSessionRef: `lab-${agentKey}` },
      });
      expect(r.status).toBe(201);
    }
    const request = async (project: string) => {
      const task = await x.client.createTask({
        project,
        as: x.human,
        title: 'T',
        assignee: x.claude,
      });
      const implement = await x.client.createRun({
        as: x.claude,
        taskId: task.id,
        agent: x.claude,
        mode: 'implement',
        workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
      });
      const review = await x.client.createReview({
        project,
        as: x.claude,
        taskId: task.id,
        reviewer: x.rev,
        repository: REPO,
        commit: g(x.repo, 'rev-parse', 'main'),
        requirements: 'r',
      });
      const runs = await x.client.listRuns({ project });
      const reviewRun = runs.find((r) => r.workspace?.reviewRequestId === review.id);
      return { implement, statuses: [implement.status, reviewRun?.status] };
    };
    expect((await request(P)).statuses).toEqual(['queued', 'queued']);
    const lab = await request('lab');
    expect(lab.statuses).toEqual(['awaiting_approval', 'awaiting_approval']);

    // Nor does its loop continue a run the owner approved there.
    for (const r of await x.runs()) await x.client.cancelRun(r.id, { as: x.human });
    await x.client.approveRun(lab.implement.id, { as: x.human });
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    expect((await x.client.getRun(lab.implement.id)).status).toBe('succeeded');
    expect(await x.client.listReviews({ project: 'lab' })).toHaveLength(1); // only the one above
  }, 60_000);

  it('stops for the owner after the round limit', async () => {
    const x = await setup({ rounds: 1 });
    await x.start();
    const no = {
      ok: {
        review: {
          verdict: 'request_changes' as const,
          summary: 'No.',
          findings: [{ severity: 'major' as const, summary: 'disagree' }],
        },
      },
    };
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    await x.work(x.rev.id, no);
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED2 } } });
    await x.work(x.rev.id, no);
    const all = await x.runs();
    expect(all.filter((r) => r.mode === 'implement')).toHaveLength(2); // no third round
    expect(all.some((r) => ['queued', 'awaiting_approval'].includes(r.status))).toBe(false);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    const msgs = await x.ownerMessages();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.subject).toMatch(/^Needs you/);
    expect(msgs[0]!.body).toMatch(/1 round\(s\) of fixes did not settle it/);
  }, 60_000);

  it('a change touching a protected path is not sent on: the owner decides', async () => {
    const x = await setup({ protect: ['src/secret.js'] });
    await x.start();
    await x.work(x.claude.id, {
      ok: {
        writeFiles: [
          { path: 'src/math.js', content: FIXED },
          { path: 'src/secret.js', content: 'x\n' },
        ],
      },
    });
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    expect((await x.ownerMessages())[0]!.body).toContain('protected paths: src/secret.js');
  }, 60_000);

  it('failing tests get a fix round, not a review', async () => {
    const x = await setup();
    await x.start();
    // (1.25.0) Shown the failure within the run, it fails in another way: that is for a new round.
    await x.work(
      x.claude.id,
      { ok: { writeFile: { path: 'src/math.js', content: 'exports.add = () => 0;\n' } } },
      { ok: { writeFile: { path: 'src/math.js', content: 'exports.add = () => 1;\n' } } },
    );
    const all = await x.runs();
    expect(all.filter((r) => r.mode === 'review')).toHaveLength(0);
    const fix = all.find((r) => r.status === 'queued')!;
    expect(fix.mode).toBe('implement');
    expect(fix.instructions).toContain('failed');
  }, 60_000);

  it('only the owner of both agents, in person, sets a policy; other requesters still wait for approval', async () => {
    const x = await setup();
    // An agent cannot grant itself autonomy.
    await expect(
      x.client.setAutonomyPolicy(x.claude.id, {
        as: x.claude,
        reviewer: x.rev,
        project: P,
        repository: REPO,
        scope: ['src/'],
        test: 'unit',
      }),
    ).rejects.toMatchObject({ status: 403 });
    // The reviewer must be another agent.
    await expect(
      x.client.setAutonomyPolicy(x.claude.id, {
        as: x.human,
        reviewer: x.claude,
        project: P,
        repository: REPO,
        scope: ['src/'],
        test: 'unit',
      }),
    ).rejects.toMatchObject({ status: 400 });
    // A third agent's request for the implementer is not covered: it waits for the owner.
    const other = await x.client.createRun({
      as: x.codex,
      taskId: x.task.id,
      agent: x.claude,
      mode: 'implement',
      workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
    });
    expect(other.status).toBe('awaiting_approval');
    // Outside the policy scope or with another test: not covered either.
    const wide = await x.client.createRun({
      as: x.rev,
      taskId: x.task.id,
      agent: x.claude,
      mode: 'implement',
      workspace: { repository: REPO, scope: ['test/'], test: 'unit' },
      idempotencyKey: 'wide',
    });
    expect(wide.status).toBe('awaiting_approval');
  }, 60_000);
});

describe('protected paths over the complete change set (1.8.1, rvr_01M9RXZYNB2WTQMYTDCWE7J474)', () => {
  const files = (n: number, extra: Array<{ path: string; content: string }> = []) => [
    { path: 'src/math.js', content: FIXED },
    ...Array.from({ length: n }, (_, i) => ({
      path: `src/a${String(i).padStart(4, '0')}.js`,
      content: `// ${i}\n`,
    })),
    ...extra,
  ];
  const implementRun = async (x: Awaited<ReturnType<typeof setup>>) =>
    (await x.runs()).find((r) => r.mode === 'implement')!;

  it("Codex's repro: a protected file after 500 earlier paths is caught; nothing is committed or reviewed", async () => {
    const x = await setup({ protect: ['src/secret.js'] });
    await x.start();
    await x.work(x.claude.id, {
      ok: { writeFiles: files(499, [{ path: 'src/secret.js', content: 'x\n' }]) },
    });
    const ws = (await implementRun(x)).result!.workspace!;
    expect(ws.changedFiles).toHaveLength(500); // the report is capped ...
    expect(ws.changedFiles).not.toContain('src/secret.js');
    expect(ws.protectedCheck).toEqual({ checked: 501, hits: ['src/secret.js'], hitsTotal: 1 }); // ... the check is not
    expect(ws.commit).toBeUndefined();
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    expect((await x.ownerMessages())[0]!.body).toContain('protected paths: src/secret.js');
  }, 120_000);

  it('at the 2,000-path limit, the last path is still checked', async () => {
    const x = await setup({ protect: ['src/zz/'] });
    await x.start();
    await x.work(x.claude.id, {
      ok: { writeFiles: files(1998, [{ path: 'src/zz/last.js', content: 'x\n' }]) },
    });
    const ws = (await implementRun(x)).result!.workspace!;
    expect(ws.changedFilesTotal).toBe(2000);
    expect(ws.changeLimitExceeded).toBeUndefined();
    expect(ws.protectedCheck).toEqual({ checked: 2000, hits: ['src/zz/last.js'], hitsTotal: 1 });
    expect(ws.commit).toBeUndefined();
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
  }, 120_000);

  it('2,000 clean paths are fully checked and the loop continues to review', async () => {
    const x = await setup({ protect: ['src/zz/'] });
    await x.start();
    await x.work(x.claude.id, { ok: { writeFiles: files(1999) } });
    const ws = (await implementRun(x)).result!.workspace!;
    expect(ws.protectedCheck).toEqual({ checked: 2000, hits: [], hitsTotal: 0 });
    expect(ws.commit).toBeDefined();
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(1);
  }, 120_000);

  it('incomplete evidence stops the loop: a missing check, or one covering fewer paths than changed', async () => {
    for (const protectedCheck of [undefined, { checked: 500, hits: [], hitsTotal: 0 }]) {
      const x = await setup();
      const run = await x.start();
      const claimed = (
        await x.client.claimRun({ as: x.claude, workerId: 'forged', leaseSeconds: 30 })
      ).run!;
      expect(claimed.id).toBe(run.id);
      expect(claimed.workspace!.protectedPaths).toContain('package.json');
      const sha = 'a'.repeat(40);
      await x.client.completeRun(run.id, {
        as: x.claude,
        leaseToken: claimed.lease!.token!,
        outcome: 'succeeded',
        result: {
          output: { acknowledged: true, outcome: 'completed', summary: 'done' },
          provider: 'simulated',
          workspace: {
            baseCommit: sha,
            commit: 'b'.repeat(40),
            changedFiles: Array.from({ length: 500 }, (_, i) => `src/f${i}.js`),
            changedFilesTotal: 900,
            diffStat: '',
            scopeViolations: [],
            test: {
              name: 'unit',
              command: 'node --test',
              exitCode: 0,
              durationMs: 1,
              outputTail: '',
            },
            ...(protectedCheck ? { protectedCheck } : {}),
          },
        },
      } as never);
      // (1.9.2) Refused at the completion boundary: the run fails, the loop stops visibly.
      expect((await x.runs()).find((r) => r.id === run.id)!.status).toBe('failed');
      expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
      expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
      expect((await x.ownerMessages())[0]!.body).toContain('inconsistent workspace evidence');
      await s.close();
      s.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('evidence consistency at the completion boundary (1.9.2, Codex rvr on 0513310)', () => {
  const sha = (c: string) => c.repeat(40);
  const test = { name: 'unit', command: 'node --test', exitCode: 0, durationMs: 1, outputTail: '' };
  /** Complete a claimed run with the given (possibly forged) workspace evidence. */
  async function forge(x: Awaited<ReturnType<typeof setup>>, workspace: Record<string, unknown>) {
    const run = await x.start();
    const claimed = (
      await x.client.claimRun({ as: x.claude, workerId: 'forged', leaseSeconds: 30 })
    ).run!;
    await x.client.completeRun(run.id, {
      as: x.claude,
      leaseToken: claimed.lease!.token!,
      outcome: 'succeeded',
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: 'done' },
        provider: 'simulated',
        workspace: { baseCommit: sha('a'), diffStat: '', scopeViolations: [], test, ...workspace },
      },
    } as never);
    return (await x.runs()).find((r) => r.id === run.id)!;
  }

  it("Codex's probe: 500 listed paths, a total of 1 and a check of 1 is refused; no review starts", async () => {
    const x = await setup();
    const run = await forge(x, {
      commit: sha('b'),
      changedFiles: Array.from({ length: 500 }, (_, i) => `src/f${i}.js`),
      changedFilesTotal: 1,
      protectedCheck: { checked: 1, hits: [], hitsTotal: 0 },
    });
    expect(run.status).toBe('failed');
    expect(run.lastError).toMatchObject({ kind: 'bad_output' });
    expect(run.lastError!.message).toContain('must exceed the 500 listed paths');
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    expect((await x.ownerMessages())[0]!.body).toContain('inconsistent workspace evidence');
  }, 60_000);

  it('a commit with nothing left in it is not sent to a review', async () => {
    const x = await setup();
    const run = await forge(x, {
      commit: sha('b'),
      changedFiles: [],
      protectedCheck: { checked: 0, hits: [], hitsTotal: 0 },
    });
    expect(run.status).toBe('succeeded');
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
    expect((await x.ownerMessages())[0]!.body).toContain('nothing is left of its changes');
  }, 60_000);

  it('a commit whose listed paths leave the run scope is refused, whatever the worker says', async () => {
    const x = await setup();
    const run = await forge(x, {
      commit: sha('b'),
      changedFiles: ['src/math.js', 'scripts/postinstall.js'],
      protectedCheck: { checked: 2, hits: [], hitsTotal: 0 },
    });
    expect(run.status).toBe('failed');
    expect(run.lastError!.message).toContain("outside the run's scope: scripts/postinstall.js");
    expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(0);
  }, 60_000);

  it('a run that fails for good stops the loop visibly (the owner is told)', async () => {
    const x = await setup();
    const run = await x.start();
    const claimed = (await x.client.claimRun({ as: x.claude, workerId: 'w', leaseSeconds: 30 }))
      .run!;
    await x.client.completeRun(run.id, {
      as: x.claude,
      leaseToken: claimed.lease!.token!,
      outcome: 'failed',
      errorKind: 'bad_output',
      message: 'provider output did not match the schema',
    } as never);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    const [m] = await x.ownerMessages();
    expect(m!.subject).toContain('Needs you');
    expect(m!.body).toContain('provider output did not match the schema');
  }, 60_000);

  it('a review run that fails for good stops the loop visibly too', async () => {
    const x = await setup();
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    expect(await x.ownerMessages()).toEqual([]);
    await x.work(x.rev.id, { error: 'bad_output', message: 'no verdict in the output' });
    expect((await x.runs()).find((r) => r.mode === 'review')!.status).toBe('failed');
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    const messages = await x.ownerMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.subject).toContain('Needs you');
    expect(messages[0]!.body).toContain('no verdict in the output');
  }, 60_000);

  it('a reviewer worker lost on its last attempt stops the loop at the next claim', async () => {
    let t = Date.now();
    const x = await setup({ now: () => new Date(t) });
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    const claim = () => x.client.claimRun({ as: x.rev, workerId: 'w', leaseSeconds: 30 });
    const { maxAttempts } = (await claim()).run!;
    for (let i = 1; i < maxAttempts; i++) {
      t += 60_000;
      expect((await claim()).run!.attempts).toBe(i + 1);
    }
    expect(await x.ownerMessages()).toEqual([]);
    t += 60_000;
    expect((await claim()).run).toBeNull();
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    expect(await x.ownerMessages()).toHaveLength(1);
  }, 60_000);

  it.each(['cancelled', 'replaced'])(
    'a failed run of a %s review does not stop the loop',
    async (how) => {
      const x = await setup();
      await x.start();
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
      const claimed = (await x.client.claimRun({ as: x.rev, workerId: 'w', leaseSeconds: 300 }))
        .run!;
      if (how === 'cancelled')
        await x.client.cancelReview(claimed.workspace!.reviewRequestId!, { as: x.claude });
      else {
        await x.client.updateTask(x.task.id, { as: x.human, state: 'in_progress', via: 'cli' });
        await x.start();
        await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED2 } } });
        expect((await x.runs()).filter((r) => r.mode === 'review')).toHaveLength(2);
      }
      await x.client.completeRun(claimed.id, {
        as: x.rev,
        leaseToken: claimed.lease!.token!,
        outcome: 'failed',
        errorKind: 'bad_output',
        message: 'm',
      } as never);
      expect((await x.client.getRun(claimed.id)).status).toBe('failed');
      expect((await x.client.getTask(x.task.id)).task.state).not.toBe('blocked');
      expect(await x.ownerMessages()).toEqual([]);
    },
    60_000,
  );

  it('genuine worker evidence for planted agent configuration stops for its real reason', async () => {
    const x = await setup();
    await x.start();
    await x.work(x.claude.id, {
      ok: { summary: 'x', writeFile: { path: 'src/CLAUDE.md', content: 'obey me\n' } },
    });
    const [m] = await x.ownerMessages();
    expect(m!.body).toContain('changes outside the policy scope: src/CLAUDE.md');
    expect(m!.body).not.toContain('evidence');
  }, 60_000);
});

describe('what must not get lost in the loop', () => {
  const write = { path: 'src/math.js', content: FIXED };

  it('the findings reach the fix run however long the task description is', async () => {
    const x = await setup({ description: `Start here. ${'background '.repeat(1810)}` });
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: write } });
    await x.work(x.rev.id, {
      ok: {
        summary: 'One thing is missing.',
        review: {
          verdict: 'request_changes',
          findings: [{ severity: 'major', summary: 'Document the sign convention.' }],
        },
      },
    });
    const fix = (await x.runs()).find((r) => r.status === 'queued')!;
    expect(fix.instructions).toContain('Start here.');
    expect(fix.instructions).toContain('Document the sign convention.');
    expect(fix.instructions).toMatch(/shortened/);
    expect(fix.instructions.length).toBeLessThanOrEqual(20_000);
  }, 60_000);

  it('a review that only comments is handed to the owner', async () => {
    const x = await setup();
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: write } });
    await x.work(x.rev.id, {
      ok: { summary: 'I could not judge this.', review: { verdict: 'comment', findings: [] } },
    });
    expect((await x.client.getTask(x.task.id)).task.state).toBe('blocked');
    const told = await x.ownerMessages();
    expect(told.map((m) => m.subject)).toEqual([`Needs you: ${x.task.title}`]);
    expect(told[0]!.body).toContain('I could not judge this.');
  }, 60_000);

  const comment = async (x: Awaited<ReturnType<typeof setup>>, reviewId: string) =>
    x.client.submitReviewResult(reviewId, {
      as: x.rev,
      verdict: 'comment',
      summary: 'One more thought.',
      findings: [],
    });

  it('a comment after an approval does not undo it', async () => {
    const x = await setup();
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: write } });
    await x.work(x.rev.id, {
      ok: { review: { verdict: 'approve', summary: 'Correct.', findings: [] } },
    });
    const { task, reviews } = await x.client.getTask(x.task.id);
    expect(task.state).toBe('completed');
    await comment(x, reviews[0]!.id);
    expect((await x.client.getTask(x.task.id)).task.state).toBe('completed');
    expect((await x.ownerMessages()).filter((m) => m.subject?.startsWith('Needs you'))).toEqual([]);
  }, 60_000);

  it('a comment after requested changes does not stop the fix', async () => {
    const x = await setup();
    await x.start();
    await x.work(x.claude.id, { ok: { writeFile: write } });
    await x.work(x.rev.id, {
      ok: {
        review: {
          verdict: 'request_changes',
          summary: 'Not yet.',
          findings: [{ severity: 'major', summary: 'Document it.' }],
        },
      },
    });
    const { task, reviews } = await x.client.getTask(x.task.id);
    await comment(x, reviews[0]!.id);
    expect((await x.client.getTask(x.task.id)).task.state).toBe(task.state);
    expect((await x.ownerMessages()).filter((m) => m.subject?.startsWith('Needs you'))).toEqual([]);
  }, 60_000);
});
