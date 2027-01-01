/**
 * Objectives (protocol 1.9.0) against a real backend and a real, disposable git repository, with
 * simulated providers: one objective from the owner is planned, implemented, tested, reviewed and
 * corrected by agents within the owner's limits, and the owner is told only about the plan,
 * progress, blockers and the result to approve.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedCrash,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';
import { addRepository } from '../packages/backend/src/services/workspace';
import {
  advanceObjective,
  expireOverdueObjectives,
  nextObjectiveDeadline,
} from '../packages/backend/src/services/objectives';
import { reapExpiredRuns } from '../packages/backend/src/services/runs';
import { reportUsage } from '../packages/backend/src/services/usage';
import { stalledRuns } from '../packages/client/src/stalls';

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
const FIXED = 'exports.add = (a, b) => a + b;\n';
const TEST = [
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  "const { add } = require('../src/math');",
  "test('adds', () => assert.strictEqual(add(2, 3), 5));",
  '',
].join('\n');

type Step = ConstructorParameters<typeof SimulatedExecutor>[0][number];
type OnPhase = NonNullable<Parameters<typeof runWorker>[0]['onPhase']>;
type Planned = {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  assignee: string;
  scope: string[];
};

async function setup() {
  let t = Date.parse('2026-12-14T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
  dir = mkdtempSync(join(tmpdir(), 'ycs-objective-test-'));
  const repo = join(dir, 'demo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'src', 'math.js'), 'exports.add = (a, b) => a - b;\n');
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
  const human = ref(ids.human) as { kind: 'human'; id: string };
  const claude = ref(ids.claude) as { kind: 'agent'; id: string };
  const codex = ref(ids.codex) as { kind: 'agent'; id: string };
  // The managed Codex agent plans and reviews; Claude implements.
  const managed = (
    await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: 'test:codex-managed',
        provider: 'codex',
        displayName: 'Managed Codex',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'alan', displayName: 'Alan' },
      session: { project: P, repository: REPO, providerSessionRef: 'managed-1' },
    })
  ).data.agent;
  const rev = { kind: 'agent' as const, id: managed.id };
  await client.setAutonomyPolicy(claude.id, {
    as: human,
    reviewer: rev,
    project: P,
    repository: REPO,
    scope: ['src/'],
    test: 'unit',
    protectedPaths: ['src/secret/'],
  });
  const work = (
    agentId: string,
    step: Step | SimulatedExecutor,
    onPhase?: OnPhase,
    log?: (m: string) => void,
  ) =>
    runWorker({
      client,
      agentId,
      workerId: `w-${agentId}`,
      executor: step instanceof SimulatedExecutor ? step : new SimulatedExecutor([step]),
      ...(onPhase ? { onPhase } : {}),
      ...(log ? { log } : {}),
      worktreeRoot: join(dir, 'worktrees'),
      leaseSeconds: 30,
      exitWhenIdle: true,
      maxRuns: 1,
      ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
    });
  const create = (limits: Record<string, number> = {}) =>
    client.createObjective({
      as: human,
      project: P,
      title: 'Arithmetic helpers',
      description: 'Fix add() and add mul().',
      planner: rev,
      limits,
    });
  const task = (over: Partial<Planned> & { key: string }): Planned => ({
    title: `Task ${over.key}`,
    description: 'do it',
    acceptanceCriteria: ['the unit test passes'],
    dependsOn: [],
    assignee: claude.id,
    scope: ['src/'],
    ...over,
  });
  const plan = (tasks: Planned[]): Step => ({
    ok: { summary: 'planned', plan: { tasks } } as never,
  });
  const approve: Step = {
    ok: { review: { verdict: 'approve', findings: [] }, summary: 'Looks right.' } as never,
  };
  const ownerMessages = async () =>
    (await client.listMessages({ limit: 200 } as never))
      .filter(
        (m: { to?: { id: string } | null; from: { kind: string } }) =>
          m.to?.id === human.id && m.from.kind === 'system',
      )
      .map((m: { subject?: string; body: string }) => m) as Array<{
      subject?: string;
      body: string;
    }>;
  const runs = () => client.listRuns({ project: P });
  return {
    client,
    human,
    claude,
    codex,
    rev,
    repo,
    work,
    create,
    task,
    plan,
    approve,
    ownerMessages,
    runs,
    advance: (ms: number) => (t += ms),
  };
}

describe('a usage limit and the tasks of an objective', () => {
  /** Another agent of the same person is connected and could take over: codex. */
  const two = async () => {
    const x = await setup();
    writeFileSync(join(x.repo, 'src', 'math.js'), FIXED);
    g(x.repo, 'commit', '-qam', 'fix add');
    const obj = await x.create({ maxConcurrentRuns: 1, maxDurationMinutes: 10 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/math.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
      ]),
    );
    const get = async () => (await x.client.getObjective(obj.id)).objective;
    const [a, b] = (await get()).tasks.map((e) => e.taskId) as [string, string];
    const limit = async () => {
      const r = await s.call<{ handoffs: unknown[]; warnedTaskIds: string[] }>(
        'POST',
        `/agents/${x.claude.id}/usage`,
        { limited: true },
      );
      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ handoffs: [], warnedTaskIds: [] });
      for (const id of [a, b]) {
        expect((await x.client.getTask(id)).task.assignee).toEqual(x.claude);
        expect((await s.call('GET', `/handoffs?taskId=${id}`)).data).toEqual([]);
      }
    };
    return { x, obj, a, b, get, limit };
  };

  it('running: they stay where the owner planned them', async () => {
    const { get, limit } = await two();
    await limit();
    expect((await get()).status).toBe('running');
  }, 60_000);

  it.each(['cancelled', 'blocked'])(
    '%s: nobody is told to go on with them',
    async (status) => {
      const { x, obj, get, limit } = await two();
      if (status === 'cancelled') await x.client.cancelObjective(obj.id, { as: x.human });
      else {
        x.advance(11 * 60_000);
        expect(expireOverdueObjectives(s.app.ctx)).toBe(1);
      }
      expect((await get()).status).toBe(status);
      await limit();
    },
    60_000,
  );

  it('ready for approval: one that the owner reopens stays too', async () => {
    const { x, a, b, get, limit } = await two();
    for (const path of ['src/math.js', 'src/b.js']) {
      await x.work(x.claude.id, { ok: { writeFile: { path, content: `// more\n${FIXED}` } } });
      await x.work(x.rev.id, x.approve);
    }
    expect((await get()).status).toBe('ready_for_approval');
    await x.client.updateTask(a, { as: x.human, state: 'in_progress' });
    await limit();
    // The owner's approvals still count, and nothing else completes it.
    for (const taskId of [a, b]) {
      expect((await get()).status).not.toBe('completed');
      const { latestCommit } = (await x.client.getTask(taskId)).task.verification;
      await x.client.approve({ as: x.human, taskId, commit: latestCommit! });
    }
    expect((await get()).status).toBe('completed');
  }, 60_000);
});

describe('objectives (1.9.0)', () => {
  it('one objective → plan → dependent tasks implemented, reviewed, corrected → owner approves → completed, with no human step in between', async () => {
    const x = await setup();
    const obj = await x.create();
    expect(obj.status).toBe('planning');
    // The planner (managed Codex) decomposes; its plan run needed no approval (the owner created it).
    expect(
      await x.work(
        x.rev.id,
        x.plan([
          x.task({ key: 'add', title: 'Fix add()', scope: ['src/math.js'] }),
          x.task({ key: 'mul', title: 'Add mul()', dependsOn: ['add'], scope: ['src/mul.js'] }),
        ]),
      ),
    ).toMatchObject({ succeeded: 1 });
    let d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('running');
    expect(d.progress.total).toBe(2);
    // Only the first task started: the second waits for its dependency to be reviewed.
    expect((await x.runs()).filter((r) => r.mode === 'implement')).toHaveLength(1);

    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    // A corrective round: the reviewer asks for changes once.
    await x.work(x.rev.id, {
      ok: {
        summary: 'Needs a doc comment.',
        review: {
          verdict: 'request_changes',
          findings: [{ severity: 'major', summary: 'document add()', file: 'src/math.js' }],
        },
      } as never,
    });
    await x.work(x.claude.id, {
      ok: { writeFile: { path: 'src/math.js', content: `/** Sum. */\n${FIXED}` } },
    });
    await x.work(x.rev.id, x.approve);
    // The dependency is reviewed: the second task starts from its branch.

    const mulRun = (await x.runs()).find((r) => r.mode === 'implement' && r.status === 'queued')!;
    expect(mulRun.workspace!.baseRef).toMatch(/^ycs\/run_/);
    expect(mulRun.workspace!.scope).toEqual(['src/mul.js']);
    await x.work(x.claude.id, {
      ok: { writeFile: { path: 'src/mul.js', content: 'exports.mul = (a, b) => a * b;\n' } },
    });
    await x.work(x.rev.id, x.approve);

    d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('ready_for_approval');
    expect(d.progress).toMatchObject({ reviewed: 2, approved: 0, total: 2, openRuns: 0 });
    const [addRow, mulRow] = d.progress.tasks;
    expect(addRow!.fixRounds).toBe(1);
    // The dependent commit builds on the reviewed dependency; main is untouched.
    expect(
      g(x.repo, 'merge-base', '--is-ancestor', addRow!.latestCommit!, mulRow!.latestCommit!),
    ).toBe('');
    expect(g(x.repo, 'rev-list', '--count', 'main')).toBe('1');

    // Final human approval, per task commit.
    for (const row of d.progress.tasks)
      await x.client.approve({ as: x.human, taskId: row.taskId, commit: row.latestCommit! });
    d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('completed');
    expect((await x.ownerMessages()).map((m) => m.subject)).toEqual([
      'Plan accepted: Arithmetic helpers',
      'Progress: Arithmetic helpers',
      'Ready for your approval: Arithmetic helpers',
      'Completed: Arithmetic helpers',
    ]);
  }, 120_000);

  it('the plan is held to the limits and the policies; a violating plan goes back once with the reason, and a second one blocks the objective', async () => {
    const cases: Array<[string, (x: Awaited<ReturnType<typeof setup>>) => Planned[], RegExp]> = [
      [
        'too many tasks',
        (x) => [x.task({ key: 'a' }), x.task({ key: 'b' })],
        /2 tasks; the limit is 1/,
      ],
      [
        'unknown assignee',
        (x) => [x.task({ key: 'a', assignee: x.codex.id })],
        /no enabled autonomy policy/,
      ],
      [
        'scope outside the policy',
        (x) => [x.task({ key: 'a', scope: ['test/'] })],
        /outside its assignee's scope/,
      ],
      ['protected scope', (x) => [x.task({ key: 'a', scope: ['src/secret/'] })], /protected paths/],
      [
        'forward dependency',
        (x) => [x.task({ key: 'a', dependsOn: ['a'] })],
        /not an earlier task/,
      ],
    ];
    for (const [name, tasks, why] of cases) {
      const x = await setup();
      const obj = await x.create({ maxTasks: 1 });
      await x.work(x.rev.id, x.plan(tasks(x)));
      // (1.26.0) Once more, told why; nothing started meanwhile and the owner is not asked yet.
      expect((await x.client.getObjective(obj.id)).objective.status, name).toBe('planning');
      expect(await x.ownerMessages(), name).toEqual([]);
      const again = (await x.runs()).find((r) => r.status === 'queued')!;
      expect(again.mode, name).toBe('plan');
      expect(again.instructions, name).toMatch(/Your previous plan was not accepted: /);
      expect(again.instructions, name).toMatch(why);
      await x.work(x.rev.id, x.plan(tasks(x)));
      const d = await x.client.getObjective(obj.id);
      expect(d.objective.status, name).toBe('blocked');
      expect(d.objective.statusReason, name).toMatch(why);
      expect(
        (await x.runs()).filter((r) => r.mode === 'implement'),
        name,
      ).toHaveLength(0);
      expect((await x.ownerMessages())[0]!.subject, name).toMatch(/^Needs you/);
      await s.close();
      s.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('an approval that names no commit does not start a dependent task', async () => {
    const x = await setup();
    await x.create();
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/math.js'] }),
        x.task({ key: 'b', dependsOn: ['a'], scope: ['src/b.js'] }),
      ]),
    );
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    const implementing = async () => (await x.runs()).filter((r) => r.mode === 'implement');
    const [first] = await implementing();
    const review = await x.client.createReview({
      project: P,
      as: x.claude,
      taskId: first!.taskId,
      reviewer: x.codex,
      requirements: 'r',
    });
    await x.client.submitReviewResult(review.id, {
      as: x.codex,
      verdict: 'approve',
      summary: 'fine',
      findings: [],
    });
    const { task } = await x.client.getTask(first!.taskId);
    expect(task.verification).toMatchObject({ independentReview: 'approve', reviewUnpinned: true });
    expect(await implementing()).toHaveLength(1);
    // The pinned review does.
    await x.work(x.rev.id, x.approve);
    expect(await implementing()).toHaveLength(2);
  }, 60_000);

  it('a dependent of a task whose run was cancelled waits for the owner', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/math.js'] }),
        x.task({ key: 'b', dependsOn: ['a'], scope: ['src/b.js'] }),
      ]),
    );
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    const implementing = async () => (await x.runs()).filter((r) => r.mode === 'implement');
    const [first] = await implementing();
    const implement = (taskId: string, baseRef?: string) =>
      x.client.createRun({
        ...{ as: x.human, taskId, agent: x.claude, mode: 'implement' },
        workspace: { repository: REPO, scope: ['src/'], test: 'unit', baseRef },
      } as never);
    await x.client.updateTask(first!.taskId, { as: x.human, state: 'in_progress' });
    const extra = await implement(first!.taskId);
    await x.client.cancelRun(extra.id, { as: x.human });
    // The approval still counts for task a, but does not set the agents to work on task b.
    await x.work(x.rev.id, x.approve);
    expect((await x.client.getTask(first!.taskId)).task.state).toBe('completed');
    expect((await implementing()).filter((r) => r.status === 'queued')).toEqual([]);
    const { objective } = await x.client.getObjective(obj.id);
    expect(objective.status).toBe('running');
    const told = (await x.ownerMessages()).filter((m) => m.subject?.startsWith('Progress'));
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toContain(extra.id);
    // The owner starts it: the objective goes on.
    const b = objective.tasks.find((t) => t.key === 'b')!;
    const branch = (await x.client.getRun(first!.id)).result!.workspace!.branch!;
    expect(told[0]!.body).toContain(branch);
    expect((await implement(b.taskId, branch)).status).toBe('queued');
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/b.js', content: FIXED } } });
    await x.work(x.rev.id, x.approve);
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('ready_for_approval');
  }, 60_000);

  for (const outcome of ['blocked', 'declined'] as const)
    it(`work reported as ${outcome} starts no dependent task, whatever is said about it later`, async () => {
      const x = await setup();
      const obj = await x.create();
      await x.work(
        x.rev.id,
        x.plan([
          x.task({ key: 'a', scope: ['src/math.js'] }),
          x.task({ key: 'b', dependsOn: ['a'], scope: ['src/b.js'] }),
          x.task({ key: 'c', scope: ['src/c.js'] }), // keeps the objective running
        ]),
      );
      const partial = { path: 'src/math.js', content: FIXED };
      await x.work(x.claude.id, { ok: { writeFile: partial, outcome, summary: 'Half done.' } });
      const implementing = async () => (await x.runs()).filter((r) => r.mode === 'implement');
      const done = (await implementing()).find((r) => r.status === 'succeeded')!;
      const { commit, test } = done.result!.workspace!;
      expect(test).toMatchObject({ name: 'unit', exitCode: 0 });
      expect((await x.client.getTask(done.taskId)).reviews).toEqual([]);
      const { objective } = await x.client.getObjective(obj.id);
      expect(objective.status).toBe('running');
      const as = x.claude;
      const review = await x.client.createReview({
        ...{ project: P, as, taskId: done.taskId, reviewer: x.rev, repository: REPO },
        ...{ commit: commit!, requirements: 'r' },
      });
      await x.client.submitReviewResult(review.id, {
        ...{ as: x.rev, verdict: 'approve', summary: 'fine', findings: [] },
      });
      expect((await x.client.getTask(done.taskId)).task.state).toBe('blocked');
      // Not even when the implementer then calls the task completed itself.
      for (const state of ['in_progress', 'completed'] as const)
        await x.client.updateTask(done.taskId, { as, state });
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/c.js', content: FIXED } } });
      const b = objective.tasks.find((t) => t.key === 'b')!;
      expect((await implementing()).filter((r) => r.taskId === b.taskId)).toEqual([]);
    }, 60_000);

  it('a dependency in another repository keeps the order, not the branch', async () => {
    const x = await setup();
    const site = join(dir, 'site');
    g(dir, 'clone', '-q', x.repo, site);
    g(site, 'config', 'user.name', 'Test Owner');
    g(site, 'config', 'user.email', 'owner@example.test');
    await allowRepository('site', site, {
      baseBranch: 'main',
      tests: { unit: [process.execPath, '-e', '0'] },
    });
    addRepository(s.app.ctx, (await x.client.listProjects())[0]!.id, { name: 'site' });
    const { agent } = (
      await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
        agent: {
          agentKey: 'test:site',
          provider: 'claude-code',
          displayName: 'Site',
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'alan', displayName: 'Alan' },
        session: { project: P, repository: 'site', providerSessionRef: 'site-1' },
      })
    ).data;
    await x.client.setAutonomyPolicy(agent.id, {
      as: x.human,
      reviewer: x.rev,
      project: P,
      repository: 'site',
      scope: ['src/'],
      test: 'unit',
    });
    const obj = await x.create();
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'api', scope: ['src/math.js'] }),
        x.task({ key: 'ui', dependsOn: ['api'], assignee: agent.id, scope: ['src/ui.js'] }),
      ]),
    );
    const ui = async () => (await x.runs()).find((r) => r.agent.id === agent.id);
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    expect(await ui()).toBeUndefined(); // still after its dependency's review
    await x.work(x.rev.id, x.approve);
    expect((await ui())!.workspace).toMatchObject({ repository: 'site' });
    expect((await ui())!.workspace!.baseRef).toBeUndefined();
    await x.work(agent.id, { ok: { writeFile: { path: 'src/ui.js', content: '1;\n' } } });
    expect((await ui())!.status).toBe('succeeded');
    await x.work(x.rev.id, x.approve);
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('ready_for_approval');
  }, 60_000);

  it('cancelling the only task of an objective stops it, and says so', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a' })]));
    const run = (await x.runs()).find((r) => r.mode === 'implement')!;
    await x.client.updateTask(run.taskId, { as: x.human, state: 'cancelled', via: 'cli' });
    expect((await x.client.getRun(run.id)).status).toBe('cancelled');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('blocked');
    expect((await x.ownerMessages()).some((m) => m.subject?.startsWith('Needs you'))).toBe(true);
  }, 60_000);

  it('at most maxConcurrentRuns tasks are in flight', async () => {
    const x = await setup();
    await x.create({ maxConcurrentRuns: 2 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/a.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
        x.task({ key: 'c', scope: ['src/c.js'] }),
      ]),
    );
    const impl = (await x.runs()).filter((r) => r.mode === 'implement');
    expect(impl).toHaveLength(2);
    expect(impl.every((r) => r.status === 'queued')).toBe(true);
  }, 60_000);

  it('past the duration limit no run is claimed, and the owner is told', async () => {
    const x = await setup();
    const obj = await x.create({ maxDurationMinutes: 10 });
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    x.advance(11 * 60_000);
    expect(
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } }),
    ).toMatchObject({ claimed: 0 });
    const d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('blocked');
    expect(d.objective.statusReason).toMatch(/duration limit of 10 minutes/);
    expect((await x.runs()).filter((r) => r.mode === 'implement')[0]!.status).toBe('cancelled');
  }, 60_000);

  it('agents cannot create, cancel or plan objectives themselves, and limits cannot be raised', async () => {
    const x = await setup();
    await expect(
      x.client.createObjective({
        as: x.claude as never,
        project: P,
        title: 't',
        description: 'd',
        planner: x.rev,
      }),
    ).rejects.toMatchObject({ status: 400 });
    // The owner's limits are bounded by the protocol.
    await expect(x.create({ maxTasks: 50 })).rejects.toMatchObject({ status: 400 });
    const obj = await x.create();
    await expect(x.client.cancelObjective(obj.id, { as: x.claude as never })).rejects.toMatchObject(
      { status: 400 },
    );
    // No route changes an objective's limits.
    const patch = await s.call('PATCH', `/objectives/${obj.id}`, {
      as: x.human,
      limits: { maxTasks: 20 },
    });
    expect(patch.status).toBe(404);
    // Plan runs exist only through objectives.
    const t = await x.client.createTask({ project: P, as: x.human, title: 'x', assignee: x.rev });
    await expect(
      x.client.createRun({ as: x.human, taskId: t.id, agent: x.rev, mode: 'plan' as never }),
    ).rejects.toMatchObject({ status: 403 });
    // The owner can cancel; its runs stop.
    expect((await x.client.cancelObjective(obj.id, { as: x.human })).status).toBe('cancelled');
    expect((await x.runs()).find((r) => r.mode === 'plan')!.status).toBe('cancelled');
  }, 60_000);
});

describe('who starts the runs of an objective', () => {
  /** `a` is queued; `b` waits for its review, `c` for the one free slot. */
  const planned = async (maxConcurrentRuns = 1) => {
    const x = await setup();
    const obj = await x.create({ maxConcurrentRuns });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/math.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'], dependsOn: ['a'] }),
        x.task({ key: 'c', scope: ['src/c.js'] }),
      ]),
    );
    const { objective } = await x.client.getObjective(obj.id);
    const [a, b, c] = objective.tasks.map((t) => t.taskId) as [string, string, string];
    const runsOf = async (id: string) => (await x.runs()).filter((r) => r.taskId === id);
    return { ...x, obj, a, b, c, runsOf };
  };
  const workspace = { repository: REPO, scope: ['src/'], test: 'unit' };

  it('an agent cannot start one early, beside the others, or with a wider scope', async () => {
    const x = await planned();
    for (const as of [x.rev, x.claude])
      for (const taskId of [x.a, x.b, x.c])
        for (const more of [{ mode: 'implement', workspace }, {}])
          expect(
            await s.call('POST', '/runs', { as, taskId, agent: x.claude, ...more }),
          ).toMatchObject({ status: 403, error: { code: 'forbidden' } });
    expect(await x.runsOf(x.b)).toEqual([]);
    expect(await x.runsOf(x.c)).toEqual([]);
    expect((await x.runsOf(x.a)).map((r) => r.workspace!.scope)).toEqual([['src/math.js']]);
  }, 60_000);

  it('nor by a standing run policy, a delegation or a review request', async () => {
    const x = await planned();
    await s.call('POST', `/agents/${x.claude.id}/run-policy`, {
      as: x.human,
      autoApprove: [x.rev],
    });
    expect(
      (await s.call('POST', '/runs', { as: x.rev, taskId: x.b, agent: x.claude })).status,
    ).toBe(403);
    // The managed reviewer can be delegated to and asked for a review; both request runs.
    s.app.db.run(
      "UPDATE agents SET doc = json_set(doc, '$.capabilities', json('[\"managed_runs\"]')) WHERE id = ?",
      x.claude.id,
    );
    const said = await s.call('POST', '/messages', {
      ...{ project: P, as: x.rev, to: x.claude, taskId: x.b },
      ...{ kind: 'delegation', body: 'Start now.' },
    });
    expect(said.status).toBe(201); // the message itself is delivered
    const sha = 'b'.repeat(40);
    const asked = await s.call('POST', '/reviews', {
      ...{ project: P, as: x.claude, taskId: x.b, implementer: x.claude, reviewer: x.rev },
      ...{ repository: REPO, commit: sha, requirements: 'Works.' },
    });
    expect(asked.status).toBe(201);
    expect(await x.runsOf(x.b)).toEqual([]);
  }, 60_000);

  it('a further review of a task that ran waits for a free slot', async () => {
    const x = await planned();
    writeFileSync(join(x.repo, 'src', 'math.js'), FIXED);
    g(x.repo, 'commit', '-qam', 'fix add');
    const write = (path: string) => ({ ok: { writeFile: { path, content: `// more\n${FIXED}` } } });
    await x.work(x.claude.id, write('src/math.js'));
    await x.work(x.rev.id, x.approve);
    expect((await x.runsOf(x.b)).map((r) => r.status)).toEqual(['queued']); // takes the slot
    const before = (await x.runsOf(x.a)).length;
    const again = () =>
      x.client.createReview({
        ...{ as: x.claude, project: P, repository: REPO, taskId: x.a, implementer: x.claude },
        ...{ reviewer: x.rev, commit: 'b'.repeat(40), requirements: 'Look again.' },
      });
    await again();
    expect(await x.runsOf(x.a)).toHaveLength(before);
    await x.client.cancelRun((await x.runsOf(x.b))[0]!.id, { as: x.human });
    await x.client.cancelRun((await x.runsOf(x.c))[0]!.id, { as: x.human });
    await again();
    expect((await x.runsOf(x.a)).map((r) => [r.mode, r.status])).toContainEqual([
      'review',
      'queued',
    ]);
  }, 60_000);

  it('a task that never ran is not put to review, also with a slot free', async () => {
    const x = await planned(2);
    await x.client.cancelRun((await x.runsOf(x.c))[0]!.id, { as: x.human });
    await x.client.createReview({
      ...{ as: x.claude, project: P, repository: REPO, taskId: x.b, implementer: x.claude },
      ...{ reviewer: x.rev, commit: 'b'.repeat(40), requirements: 'Works.' },
    });
    expect(await x.runsOf(x.b)).toEqual([]);
  }, 60_000);

  it('nobody but its owner can leave a run waiting that would hold the objective up', async () => {
    const x = await planned();
    const other = (
      await s.call<{ agent: { id: string; developerId: string } }>('POST', '/agents/register', {
        agent: { agentKey: 'maya:bot', provider: 'other', displayName: 'M', origin: 'test_client' },
        developer: { handle: 'maya', displayName: 'Maya' },
        session: { project: P },
      })
    ).data.agent;
    const maya = { kind: 'human', id: other.developerId };
    for (const as of [maya, { kind: 'agent', id: other.id }])
      expect((await s.call('POST', '/runs', { as, taskId: x.b, agent: x.claude })).status).toBe(
        403,
      );
    expect(await x.runsOf(x.b)).toEqual([]);
  }, 60_000);

  it('its owner still can', async () => {
    const x = await planned();
    const r = await s.call<{ status: string }>('POST', '/runs', {
      ...{ as: x.human, taskId: x.b, agent: x.claude, mode: 'implement', workspace },
    });
    expect(r).toMatchObject({ status: 201, data: { status: 'queued' } });
  }, 60_000);
});

describe('ownership changes inside an objective (1.9.3)', () => {
  for (const action of ['reassign', 'unassign', 'transfer', 'handoff'] as const)
    it(`${action}: the task's run is revoked and the objective stops when nothing can continue`, async () => {
      const x = await setup();
      const obj = await x.create();
      await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
      const [impl] = (await x.runs()).filter((r) => r.mode === 'implement');
      expect(impl!.status).toBe('queued');
      const taskId = impl!.taskId;
      const res =
        action === 'reassign'
          ? await s.call('POST', `/tasks/${taskId}/assign`, { as: x.human, assignee: x.codex })
          : action === 'unassign'
            ? await s.call('POST', `/tasks/${taskId}/assign`, { as: x.human, assignee: null })
            : action === 'transfer'
              ? await s.call('POST', `/tasks/${taskId}/transfer`, {
                  as: x.human,
                  to: x.codex,
                  note: 'owner moved it',
                })
              : await s.call('POST', '/handoffs', {
                  as: x.human,
                  taskId,
                  to: x.codex,
                  reassign: true,
                  progress: 'owner moved it',
                  nextAction: 'continue',
                });
      expect(res.status).toBe(action === 'handoff' ? 201 : 200);
      expect((await x.client.getRun(impl!.id)).status).toBe('cancelled');
      // Documented in autonomy.md: the objective stops when nothing can continue, and says so,
      // instead of waiting silently for its deadline.
      const d = await x.client.getObjective(obj.id);
      expect(d.objective.status).toBe('blocked');
      expect(d.objective.statusReason).toMatch(/no task can continue/);
      expect((await x.ownerMessages()).map((m) => m.subject)).toContain(
        `Needs you: Arithmetic helpers`,
      );
    }, 60_000);
});

describe('ownership changes inside an objective: other work continues (1.9.3)', () => {
  it('reassigning one task while another is in flight keeps the objective running', async () => {
    const x = await setup();
    const obj = await x.create({ maxConcurrentRuns: 2 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/a.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
      ]),
    );
    const impl = (await x.runs()).filter((r) => r.mode === 'implement');
    expect(impl.map((r) => r.status)).toEqual(['queued', 'queued']);
    const res = await s.call('POST', `/tasks/${impl[0]!.taskId}/assign`, {
      as: x.human,
      assignee: x.codex,
    });
    expect(res.status).toBe(200);
    expect((await x.client.getRun(impl[0]!.id)).status).toBe('cancelled');
    expect((await x.client.getRun(impl[1]!.id)).status).toBe('queued');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
  }, 60_000);
});

describe('cancelling an objective run directly (1.9.3)', () => {
  const needsYou = async (x: Awaited<ReturnType<typeof setup>>) =>
    (await x.ownerMessages()).filter((m) => m.subject === 'Needs you: Arithmetic helpers').length;

  it('a cancelled queued run with nothing else to do stops the objective once, and says so', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    const [impl] = (await x.runs()).filter((r) => r.mode === 'implement');
    // Someone who may not cancel it changes nothing, objective included.
    const refused = await s.call('POST', `/runs/${impl!.id}/cancel`, { as: x.codex });
    expect(refused.status).toBe(403);
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    expect((await x.client.cancelRun(impl!.id, { as: x.human })).status).toBe('cancelled');
    const d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('blocked');
    expect(d.objective.statusReason).toMatch(/no task can continue/);
    expect(await needsYou(x)).toBe(1);
    // Cancelling again is refused before anything else happens: no second notice.
    const again = await s.call('POST', `/runs/${impl!.id}/cancel`, { as: x.human });
    expect(again.status).toBe(400);
    expect(await needsYou(x)).toBe(1);
  }, 60_000);

  it('a cancelled queued run lets the next runnable task start instead of stopping early', async () => {
    const x = await setup();
    const obj = await x.create({ maxConcurrentRuns: 1 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/a.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
      ]),
    );
    const first = (await x.runs()).filter((r) => r.mode === 'implement');
    expect(first).toHaveLength(1); // b waits for the concurrency limit
    await x.client.cancelRun(first[0]!.id, { as: x.human });
    const impl = (await x.runs()).filter((r) => r.mode === 'implement');
    expect(impl).toHaveLength(2);
    const next = impl.find((r) => r.id !== first[0]!.id)!;
    expect(next.status).toBe('queued');
    expect(next.taskId).not.toBe(first[0]!.taskId);
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    expect(await needsYou(x)).toBe(0);
  }, 60_000);

  it('a cancel request for a running run does not stop the objective until the worker reports', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    const claimed = (
      await s.call<{ run: { id: string; lease: { token: string } } }>('POST', '/runs/claim', {
        as: x.claude,
        workerId: 'w',
        leaseSeconds: 60,
      })
    ).data.run;
    expect((await x.client.cancelRun(claimed.id, { as: x.human })).status).toBe('running');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    await s.call('POST', `/runs/${claimed.id}/complete`, {
      as: x.claude,
      leaseToken: claimed.lease.token,
      outcome: 'cancelled',
    });
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('blocked');
    expect(await needsYou(x)).toBe(1);
  }, 60_000);

  it('cancelling the queued planning run stops the objective', async () => {
    const x = await setup();
    const obj = await x.create();
    const [planRun] = (await x.runs()).filter((r) => r.mode === 'plan');
    expect(planRun!.status).toBe('queued');
    await x.client.cancelRun(planRun!.id, { as: x.human });
    const d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('blocked');
    expect(d.objective.statusReason).toMatch(/planning run cancelled/);
  }, 60_000);
});

describe('runs ended by a later claim (1.9.3)', () => {
  type Claimed = { id: string; taskId: string; attempts: number; lease: { token: string } } | null;
  const claim = async (agent: { kind: 'agent'; id: string }) =>
    (
      await s.call<{ run: Claimed }>('POST', '/runs/claim', {
        as: agent,
        workerId: 'w',
        leaseSeconds: 30,
      })
    ).data.run;
  const needsYou = async (x: Awaited<ReturnType<typeof setup>>) =>
    (await x.ownerMessages()).filter((m) => m.subject === 'Needs you: Arithmetic helpers').length;
  const expire = (x: Awaited<ReturnType<typeof setup>>) => x.advance(31_000);

  it('an expired lease with a pending cancel: the claim cancels it and the objective stops once', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    const held = (await claim(x.claude))!;
    expect((await x.client.cancelRun(held.id, { as: x.human })).status).toBe('running');
    expire(x); // the worker died without reporting
    expect(await claim(x.claude)).toBeNull();
    expect((await x.client.getRun(held.id)).status).toBe('cancelled');
    const d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('blocked');
    expect(d.objective.statusReason).toMatch(/no task can continue/);
    expect(await needsYou(x)).toBe(1);
    // Later claims find nothing and change nothing.
    expect(await claim(x.claude)).toBeNull();
    expect(await needsYou(x)).toBe(1);
  }, 60_000);

  it('the last attempt lost: the claim fails it and the objective stops once', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    let r = (await claim(x.claude))!;
    const id = r.id;
    const max = (await x.client.getRun(id)).maxAttempts;
    while (r) {
      expire(x);
      r = await claim(x.claude); // reclaims until the attempts are used up, then fails it
      if (r) expect(r.id).toBe(id);
    }
    const run = await x.client.getRun(id);
    expect(run).toMatchObject({ status: 'failed', attempts: max });
    const d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('blocked');
    // The same visible result as a worker reporting a permanent failure through /complete
    // (next test): the autonomy loop blocks the task, then the objective stops.
    expect((await x.client.getTask(run.taskId)).task.state).toBe('blocked');
    expect(d.objective.statusReason).toMatch(/no task can continue; blocked: Task a/);
    const subjects = async () => (await x.ownerMessages()).map((m) => m.subject);
    expect(await subjects()).toEqual([
      'Plan accepted: Arithmetic helpers',
      'Needs you: Task a',
      'Needs you: Arithmetic helpers',
    ]);
    expect(await claim(x.claude)).toBeNull();
    expect(await subjects()).toHaveLength(3);
  }, 60_000);

  it('(parity) a permanent failure reported through /complete has the same visible result', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    const r = (await claim(x.claude))!;
    await s.call('POST', `/runs/${r.id}/complete`, {
      as: x.claude,
      leaseToken: r.lease.token,
      outcome: 'failed',
      errorKind: 'bad_output',
      message: 'unusable output',
    });
    expect((await x.client.getRun(r.id)).status).toBe('failed');
    expect((await x.client.getTask(r.taskId)).task.state).toBe('blocked');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('blocked');
    expect((await x.ownerMessages()).map((m) => m.subject)).toEqual([
      'Plan accepted: Arithmetic helpers',
      'Needs you: Task a',
      'Needs you: Arithmetic helpers',
    ]);
  }, 60_000);

  it('with a task waiting for the concurrency limit, the claim lets it start instead of stopping', async () => {
    const x = await setup();
    const obj = await x.create({ maxConcurrentRuns: 1 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/a.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
      ]),
    );
    const held = (await claim(x.claude))!;
    await x.client.cancelRun(held.id, { as: x.human });
    expire(x);
    await claim(x.claude); // cancels the dead run
    expect((await x.client.getRun(held.id)).status).toBe('cancelled');
    const next = (await x.runs()).find((r) => r.mode === 'implement' && r.taskId !== held.taskId);
    expect(next?.status).toBe('queued');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    expect(await needsYou(x)).toBe(0);
    expect((await claim(x.claude))?.id).toBe(next!.id);
  }, 60_000);

  it('with another run already queued, claims hand it out and end the dead run; the objective keeps running', async () => {
    const x = await setup();
    const obj = await x.create({ maxConcurrentRuns: 2 });
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'a', scope: ['src/a.js'] }),
        x.task({ key: 'b', scope: ['src/b.js'] }),
      ]),
    );
    const held = (await claim(x.claude))!;
    await x.client.cancelRun(held.id, { as: x.human });
    expire(x);
    // Claims take candidates oldest first: the other task's queued run may be handed out before
    // the dead run is reached. Keep claiming (as live workers do) until the dead run is ended.
    const handedOut: string[] = [];
    for (let i = 0; i < 3 && (await x.client.getRun(held.id)).status === 'running'; i++) {
      const r = await claim(x.claude);
      if (r) handedOut.push(r.taskId);
    }
    expect((await x.client.getRun(held.id)).status).toBe('cancelled');
    expect(handedOut).toHaveLength(1);
    expect(handedOut[0]).not.toBe(held.taskId);
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    expect(await needsYou(x)).toBe(0);
  }, 60_000);
});

describe('ownership changes of the planning task (1.9.3)', () => {
  for (const action of ['reassign', 'unassign', 'transfer', 'handoff'] as const)
    it(`${action}: the revoked plan run stops the planning objective once, and says so`, async () => {
      const x = await setup();
      const obj = await x.create();
      const [planRun] = (await x.runs()).filter((r) => r.mode === 'plan');
      expect(planRun!.status).toBe('queued');
      const taskId = planRun!.taskId;
      const change = () =>
        action === 'reassign'
          ? s.call('POST', `/tasks/${taskId}/assign`, { as: x.human, assignee: x.codex })
          : action === 'unassign'
            ? s.call('POST', `/tasks/${taskId}/assign`, { as: x.human, assignee: null })
            : action === 'transfer'
              ? s.call('POST', `/tasks/${taskId}/transfer`, {
                  as: x.human,
                  to: x.codex,
                  note: 'owner moved it',
                })
              : s.call('POST', '/handoffs', {
                  as: x.human,
                  taskId,
                  to: x.codex,
                  reassign: true,
                  progress: 'owner moved it',
                  nextAction: 'continue',
                });
      expect((await change()).status).toBe(action === 'handoff' ? 201 : 200);
      expect((await x.client.getRun(planRun!.id)).status).toBe('cancelled');
      const d = await x.client.getObjective(obj.id);
      expect(d.objective.status).toBe('blocked');
      expect(d.objective.statusReason).toMatch(/the planning run cancelled/);
      const needsYou = async () =>
        (await x.ownerMessages()).filter((m) => m.subject === 'Needs you: Arithmetic helpers')
          .length;
      expect(await needsYou()).toBe(1);
      // A further ownership change of the same task adds nothing.
      if (action !== 'unassign')
        await s.call('POST', `/tasks/${taskId}/assign`, { as: x.human, assignee: x.claude });
      expect(await needsYou()).toBe(1);
    }, 60_000);

  it('reassigning the planning task to the same planner keeps the plan run and the objective', async () => {
    const x = await setup();
    const obj = await x.create();
    const [planRun] = (await x.runs()).filter((r) => r.mode === 'plan');
    const res = await s.call('POST', `/tasks/${planRun!.taskId}/assign`, {
      as: x.human,
      assignee: x.rev,
    });
    expect(res.status).toBe(200);
    expect((await x.client.getRun(planRun!.id)).status).toBe('queued');
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('planning');
  }, 60_000);
});

describe('who may review the work of an objective', () => {
  it('an implementer that approves its own commit starts nothing and is not a review', async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'add', scope: ['src/math.js'] }),
        x.task({ key: 'mul', dependsOn: ['add'], scope: ['src/mul.js'] }),
      ]),
    );
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    const { taskId } = (await x.client.getObjective(obj.id)).progress.tasks[0]!;
    const commit = (await x.client.getTask(taskId)).task.verification.latestCommit!;
    // With its own credential it names somebody else as the implementer and itself as the reviewer.
    await x.client
      .createReview({
        ...{ as: x.claude, project: P, repository: REPO, taskId, commit },
        ...{ implementer: x.rev, reviewer: x.claude, requirements: 'Works.' },
      })
      .then((r) =>
        x.client.submitReviewResult(r.id, { as: x.claude, verdict: 'approve', summary: 'Fine.' }),
      )
      .catch(() => {});
    await x.client.updateTask(taskId, { as: x.claude, state: 'completed' }).catch(() => {});
    // Whatever makes the objective look at its tasks again.
    advanceObjective(s.app.ctx, obj.id);
    expect((await x.client.getTask(taskId)).task.verification.independentReview).toBeNull();
    expect((await x.client.getObjective(obj.id)).progress.reviewed).toBe(0);
    expect((await x.runs()).filter((r) => r.mode === 'implement')).toHaveLength(1);
  }, 60_000);

  /** Two tasks, the second built on the first, whose commit awaits the policy's reviewer. */
  const awaiting = async () => {
    const x = await setup();
    const obj = await x.create();
    await x.work(
      x.rev.id,
      x.plan([
        x.task({ key: 'add', scope: ['src/math.js'] }),
        x.task({ key: 'mul', dependsOn: ['add'], scope: ['src/mul.js'] }),
      ]),
    );
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    const { taskId } = (await x.client.getObjective(obj.id)).progress.tasks[0]!;
    const commit = (await x.client.getTask(taskId)).task.verification.latestCommit!;
    const { agent } = (
      await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
        agent: {
          ...{ agentKey: 'test:third', provider: 'other', displayName: 'Third' },
          ...{ origin: 'test_client', capabilities: [] },
        },
        developer: { handle: 'alan', displayName: 'Alan' },
        session: { project: P, providerSessionRef: 'third-1' },
      })
    ).data;
    const third = { kind: 'agent' as const, id: agent.id };
    const approve = async (as: typeof third | typeof x.human) => {
      const r = await x.client.createReview({
        ...{ as, project: P, repository: REPO, taskId, commit },
        ...{ implementer: x.claude, reviewer: as, requirements: 'Works.' },
      });
      await x.client.submitReviewResult(r.id, { as, verdict: 'approve', summary: 'Fine.' });
    };
    const object = async (as: typeof third) => {
      const r = await x.client.createReview({
        ...{ as, project: P, repository: REPO, taskId, commit },
        ...{ implementer: x.claude, reviewer: as, requirements: 'Works.' },
      });
      await x.client.submitReviewResult(r.id, {
        ...{ as, verdict: 'request_changes', summary: 'No.' },
        findings: [{ severity: 'major', summary: 'Handle NaN.' }],
      });
    };
    const complete = () => x.client.updateTask(taskId, { as: x.claude, state: 'completed' });
    const reviewed = async () => (await x.client.getObjective(obj.id)).progress.reviewed;
    const started = async () => (await x.runs()).filter((r) => r.mode === 'implement').length - 1;
    return { x, obj, taskId, third, approve, object, complete, reviewed, started };
  };

  it("another agent's approval starts nothing; the policy's reviewer still decides", async () => {
    const { x, third, approve, complete, reviewed, started } = await awaiting();
    await complete();
    await approve(third);
    expect([await reviewed(), await started()]).toEqual([0, 0]);
    await x.work(x.rev.id, x.approve);
    expect([await reviewed(), await started()]).toEqual([1, 1]);
  }, 60_000);

  it("nor does it displace the changes the policy's reviewer asked for", async () => {
    const { x, taskId, third, approve, complete, reviewed, started } = await awaiting();
    const [review] = (await x.client.getTask(taskId)).reviews;
    await x.client.submitReviewResult(review!.id, {
      ...{ as: x.rev, verdict: 'request_changes', summary: 'No.' },
      findings: [{ severity: 'major', summary: 'Handle NaN.' }],
    });
    const before = await started(); // the fix run
    await complete();
    await approve(third);
    expect([await reviewed(), await started()]).toEqual([0, before]);
  }, 60_000);

  it('reassigning the task does not change who may approve it', async () => {
    const { x, obj, taskId, third, approve, complete, reviewed, started } = await awaiting();
    // Another implementer, whose own policy names another reviewer.
    const { agent } = (
      await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
        agent: {
          ...{ agentKey: 'test:other', provider: 'other', displayName: 'Other' },
          ...{ origin: 'test_client', capabilities: ['managed_runs'] },
        },
        developer: { handle: 'alan', displayName: 'Alan' },
        session: { project: P, providerSessionRef: 'other-1' },
      })
    ).data;
    const other = { kind: 'agent' as const, id: agent.id };
    await x.client.setAutonomyPolicy(other.id, {
      ...{ as: x.human, reviewer: third, project: P, repository: REPO },
      ...{ scope: ['src/'], test: 'unit' },
    });
    await complete();
    await x.client.updateTask(taskId, { as: x.claude, state: 'in_progress' });
    await expect(x.client.assignTask(taskId, { as: x.claude, assignee: other })).rejects.toThrow(
      'only that person can assign it',
    );
    await x.client.assignTask(taskId, { as: x.human, assignee: other });
    await approve(third);
    await x.client.updateTask(taskId, { as: other, state: 'in_progress' });
    await x.client.updateTask(taskId, { as: other, state: 'completed' });
    advanceObjective(s.app.ctx, obj.id);
    expect([await reviewed(), await started()]).toEqual([0, 0]);
    await approve(x.human);
    expect([await reviewed(), await started()]).toEqual([1, 1]);
  }, 60_000);

  it('another agent can object after the approval, and withdraw that in a new review', async () => {
    const { x, third, approve, object, reviewed, started } = await awaiting();
    await x.work(x.rev.id, x.approve);
    await object(third);
    expect(await reviewed()).toBe(0);
    await approve(third);
    expect([await reviewed(), await started()]).toEqual([1, 1]);
  }, 60_000);

  it("a person may approve instead of the policy's reviewer", async () => {
    const { x, approve, complete, reviewed, started } = await awaiting();
    await complete();
    await approve(x.human);
    expect([await reviewed(), await started()]).toEqual([1, 1]);
  }, 60_000);
});

describe('objective deadlines (1.9.2)', () => {
  it('the owner can still approve after the deadline: an objective ready for approval completes', async () => {
    const x = await setup();
    const obj = await x.create({ maxDurationMinutes: 10 });
    await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
    await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
    await x.work(x.rev.id, x.approve);
    let d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('ready_for_approval');
    // The owner comes back long after the agents' time is up.
    x.advance(3 * 60 * 60_000);
    expect(expireOverdueObjectives(s.app.ctx)).toBe(0);
    await x.client.approve({
      as: x.human,
      taskId: d.progress.tasks[0]!.taskId,
      commit: d.progress.tasks[0]!.latestCommit!,
    });
    d = await x.client.getObjective(obj.id);
    expect(d.objective.status).toBe('completed');
    expect((await x.ownerMessages()).map((m) => m.subject)).not.toContain(
      'Needs you: Arithmetic helpers',
    );
  }, 60_000);

  describe('changes requested after the objective was ready for approval', () => {
    /** One reviewed task; then the reviewer changes its mind about the same commit. */
    const reopened = async (after = 0) => {
      const x = await setup();
      const obj = await x.create({ maxDurationMinutes: 10 });
      await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
      await x.work(x.rev.id, x.approve);
      const status = async () => (await x.client.getObjective(obj.id)).objective.status;
      expect(await status()).toBe('ready_for_approval');
      // A server that starts now must watch it, or nothing would end a fix nobody claims.
      expect(nextObjectiveDeadline(s.app.ctx)).not.toBeNull();
      x.advance(after);
      if (after) expect(nextObjectiveDeadline(s.app.ctx)).toBeNull();
      const { taskId } = (await x.client.getObjective(obj.id)).progress.tasks[0]!;
      const [review] = (await x.client.getTask(taskId)).reviews;
      await x.client.submitReviewResult(review!.id, {
        ...{ as: x.rev, verdict: 'request_changes', summary: 'On reflection, no.' },
        findings: [{ severity: 'major', summary: 'Handle NaN.' }],
      });
      const open = async () =>
        (await x.runs()).filter((r) => ['queued', 'running', 'paused'].includes(r.status));
      const subjects = async () => (await x.ownerMessages()).map((m) => m.subject);
      return { x, status, open, subjects };
    };

    it('it runs again, and is ready again once the fix is reviewed', async () => {
      const { x, status, open, subjects } = await reopened();
      expect(await open()).toHaveLength(1);
      expect(await status()).toBe('running');
      const content = `/** NaN is refused. */\n${FIXED}`;
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content } } });
      expect(await status()).toBe('running');
      await x.work(x.rev.id, x.approve);
      expect(await status()).toBe('ready_for_approval');
      expect((await subjects()).filter((m) => m?.startsWith('Ready for your'))).toHaveLength(2);
    }, 60_000);

    it('its deadline applies to the fix nobody claims', async () => {
      const { x, status, open, subjects } = await reopened();
      x.advance(11 * 60_000);
      expect(expireOverdueObjectives(s.app.ctx)).toBe(1);
      expect(await status()).toBe('blocked');
      expect(await open()).toEqual([]);
      expect(await subjects()).toContain('Needs you: Arithmetic helpers');
    }, 60_000);

    it("after the deadline the agents' time is over: no fix waits, and the owner is told", async () => {
      const { status, open, subjects } = await reopened(11 * 60_000);
      expect(await status()).toBe('blocked');
      expect(await open()).toEqual([]);
      expect(await subjects()).toContain('Needs you: Arithmetic helpers');
    }, 60_000);
  });

  describe('code changed after the objective was ready for approval', () => {
    const ready = async () => {
      const x = await setup();
      const obj = await x.create({ maxDurationMinutes: 10 });
      await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
      await x.work(x.claude.id, { ok: { writeFile: { path: 'src/math.js', content: FIXED } } });
      await x.work(x.rev.id, x.approve);
      const detail = () => x.client.getObjective(obj.id);
      const { taskId, latestCommit } = (await detail()).progress.tasks[0]!;
      const status = async () => (await detail()).objective.status;
      expect(await status()).toBe('ready_for_approval');
      const commit = (sha: string) =>
        x.client.recordEvidence({
          ...{ project: P, as: x.claude, taskId, kind: 'commit' as const },
          ...{ ref: sha, summary: 'changed by hand' },
        });
      const warnings = async () =>
        (await x.ownerMessages()).filter((m) => m.subject?.startsWith('Changed after review'));
      return { x, taskId, latestCommit: latestCommit!, status, commit, warnings };
    };
    const NEW = 'a'.repeat(40);

    it('a new commit reopens it and tells the owner once; the owner can still complete it', async () => {
      const { x, taskId, status, commit, warnings } = await ready();
      await commit(NEW);
      expect(await status()).toBe('running');
      expect(await warnings()).toHaveLength(1);
      expect((await warnings())[0]!.body).toContain(taskId);
      await commit('b'.repeat(40));
      advanceObjective(s.app.ctx, (await x.client.listObjectives(P))[0]!.id);
      expect(await status()).toBe('running');
      expect(await warnings()).toHaveLength(1);
      const review = await x.client.createReview({
        ...{ project: P, as: x.claude, taskId, implementer: x.claude, reviewer: x.human },
        ...{ repository: REPO, commit: 'b'.repeat(40), requirements: 'Look again.' },
      });
      await x.client.submitReviewResult(review.id, {
        ...{ as: x.human, verdict: 'approve', summary: 'Fine.', findings: [] },
      });
      // Reviewed, but the loop never tested this commit: it waits for the owner, not for good.
      expect(await status()).toBe('running');
      await x.client.approve({ as: x.human, taskId, commit: 'b'.repeat(40) });
      expect(await status()).toBe('completed');
    }, 60_000);

    it('an observed edit reopens it too; the same commit again does not', async () => {
      const { x, taskId, latestCommit, status, commit } = await ready();
      await commit(latestCommit);
      expect(await status()).toBe('ready_for_approval');
      const { session } = (
        await s.call<{ session: { id: string } }>('POST', '/agents/register', {
          agent: {
            agentKey: 'test:claude',
            provider: 'claude-code',
            displayName: 'Test Claude',
            origin: 'test_client',
          },
          developer: { handle: 'alan', displayName: 'Alan' },
          session: { project: P, providerSessionRef: 'edits' },
        })
      ).data;
      const r = await x.client.ingestEvents({
        events: [
          {
            ...{ sessionId: session.id, eventKey: 'late-edit-1', taskId, source: 'observed' },
            occurredAt: '2026-12-14T09:00:00Z',
            data: { type: 'files_changed', files: ['src/math.js'] },
          },
        ],
      });
      expect(r.results[0]!.status).toBe('created');
      expect(await status()).toBe('running');
    }, 60_000);

    describe('with two tasks, the second built on the first', () => {
      const file = (path: string, content: string) => ({ ok: { writeFile: { path, content } } });
      const MUL = 'exports.mul = (a, b) => a * b;\n';
      const two = async () => {
        const x = await setup();
        const obj = await x.create({ maxDurationMinutes: 10 });
        await x.work(
          x.rev.id,
          x.plan([
            x.task({ key: 'a', scope: ['src/math.js'] }),
            x.task({ key: 'b', dependsOn: ['a'], scope: ['src/mul.js'] }),
          ]),
        );
        await x.work(x.claude.id, file('src/math.js', FIXED));
        await x.work(x.rev.id, x.approve);
        await x.work(x.claude.id, file('src/mul.js', MUL));
        await x.work(x.rev.id, x.approve);
        const get = async () => x.client.getObjective(obj.id);
        const status = async () => (await get()).objective.status;
        expect(await status()).toBe('ready_for_approval');
        const [a, b] = (await get()).progress.tasks;
        const commit = (sha: string, taskId = a!.taskId) =>
          s.call('POST', '/evidence', {
            ...{ project: P, as: x.claude, taskId, kind: 'commit', ref: sha, summary: 'c' },
          });
        const approve = (task: typeof a, sha = task!.latestCommit!) =>
          x.client.approve({ as: x.human, taskId: task!.taskId, commit: sha });
        const review = async (
          as: typeof x.rev,
          taskId: string,
          sha: string,
          verdict: 'approve' | 'request_changes',
        ) => {
          const r = await x.client.createReview({
            ...{ as, project: P, repository: REPO, taskId, commit: sha },
            ...{ implementer: x.claude, reviewer: as, requirements: 'Works.' },
          });
          await x.client.submitReviewResult(r.id, {
            ...{ as, verdict, summary: 'S.' },
            findings: verdict === 'approve' ? [] : [{ severity: 'major', summary: 'No.' }],
          });
        };
        const waits = async () => (await get()).objective.awaitingOwner ?? [];
        const told = async () =>
          (await x.ownerMessages()).filter((m) => m.subject?.startsWith('Changed after review'));
        return { x, a: a!, b: b!, status, commit, approve, review, waits, told };
      };
      const D = 'd'.repeat(40);

      it('it stays open, whatever else is recorded or approved', async () => {
        const { b, a, status, commit, approve, waits, told } = await two();
        await commit(D);
        await approve(b);
        expect(await status()).toBe('running');
        await commit('e'.repeat(40));
        expect([await status(), await waits()]).toEqual(['running', [a.taskId]]);
        expect(await told()).toHaveLength(1);
      }, 60_000);

      it('a change to each is told, once each', async () => {
        const { a, b, commit, waits, told } = await two();
        await commit(D);
        await commit(D, b.taskId);
        await commit('e'.repeat(40));
        expect(await waits()).toEqual([a.taskId, b.taskId]);
        expect(await told()).toHaveLength(2);
      }, 60_000);

      it('a change while the other is being fixed is told when that is done', async () => {
        const { x, a, b, status, commit, waits, told } = await two();
        const [review] = (await x.client.getTask(b.taskId)).reviews;
        await x.client.submitReviewResult(review!.id, {
          ...{ as: x.rev, verdict: 'request_changes', summary: 'No.' },
          findings: [{ severity: 'major', summary: 'Say what it does.' }],
        });
        expect([await waits(), await told()]).toEqual([[], []]); // agents fix it
        await commit(D);
        await x.work(x.claude.id, file('src/mul.js', `/** Product. */\n${MUL}`));
        await x.work(x.rev.id, x.approve);
        expect([await status(), await waits()]).toEqual(['running', [a.taskId]]);
        expect(await told()).toHaveLength(1);
      }, 60_000);

      it('the owner can take their time between the steps', async () => {
        const { x, a, b, status, commit, approve, waits } = await two();
        await commit(D);
        await x.client.updateTask(a.taskId, { as: x.human, state: 'in_progress' });
        await approve(b);
        expect([await status(), await waits()]).toEqual(['running', [a.taskId]]);
      }, 60_000);

      it.each(['approve', 'request_changes'] as const)(
        "another agent's %s of the new commit neither ends it nor makes it ready",
        async (verdict) => {
          const { a, status, commit, review, waits, told } = await two();
          await commit(D);
          const { agent } = (
            await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
              agent: {
                ...{ agentKey: 'test:third', provider: 'other', displayName: 'Third' },
                ...{ origin: 'test_client', capabilities: [] },
              },
              developer: { handle: 'alan', displayName: 'Alan' },
              session: { project: P, providerSessionRef: 'third-1' },
            })
          ).data;
          await review({ kind: 'agent', id: agent.id }, a.taskId, D, verdict);
          expect([await status(), await waits()]).toEqual(['running', [a.taskId]]);
          expect(await told()).toHaveLength(1);
        },
        60_000,
      );

      it('the owner is told again when their run of it is cancelled', async () => {
        const { x, a, status, commit, waits, told } = await two();
        await commit(D);
        await x.client.updateTask(a.taskId, { as: x.human, state: 'in_progress' });
        const run = await x.client.createRun({
          ...{ as: x.human, taskId: a.taskId, agent: x.claude, mode: 'implement' },
          workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
        } as never);
        await x.client.cancelRun(run.id, { as: x.human });
        expect([await status(), await waits()]).toEqual(['running', [a.taskId]]);
        expect(await told()).toHaveLength(2);
      }, 60_000);

      it('the owner can approve the new commit instead', async () => {
        const { a, b, status, commit, approve, waits } = await two();
        await commit(D);
        await approve(a, D);
        await approve(b);
        expect([await status(), await waits()]).toEqual(['completed', []]);
      }, 60_000);
    });

    describe('two independent tasks, the first changed before the second is done', () => {
      const two = async () => {
        const x = await setup();
        // The test passes from the start, so that b can be finished without a.
        writeFileSync(join(x.repo, 'src', 'math.js'), FIXED);
        g(x.repo, 'commit', '-qam', 'fix add');
        const obj = await x.create({ maxConcurrentRuns: 1, maxDurationMinutes: 10 });
        await x.work(
          x.rev.id,
          x.plan([
            x.task({ key: 'a', scope: ['src/math.js'] }),
            x.task({ key: 'b', scope: ['src/b.js'] }),
          ]),
        );
        const write = (path: string) => ({
          ok: { writeFile: { path, content: `// more\n${FIXED}` } },
        });
        await x.work(x.claude.id, write('src/math.js'));
        await x.work(x.rev.id, x.approve);
        const get = async () => (await x.client.getObjective(obj.id)).objective;
        const [a, b] = (await get()).tasks.map((e) => e.taskId) as [string, string];
        const LATE = g(x.repo, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'late');
        await s.call('POST', '/evidence', {
          ...{ project: P, as: x.claude, taskId: a, kind: 'commit', ref: LATE, summary: 'late' },
        });
        await x.work(x.claude.id, write('src/b.js'));
        await x.work(x.rev.id, x.approve);
        expect(await get()).toMatchObject({ status: 'running', awaitingOwner: [a] });
        const review = (as: typeof x.rev) =>
          x.client.createReview({
            ...{ as, project: P, repository: REPO, taskId: a, commit: LATE },
            ...{ implementer: x.claude, reviewer: x.rev, requirements: 'Works.' },
          });
        const approve = async (taskId: string) => {
          const { latestCommit } = (await x.client.getObjective(obj.id)).progress.tasks.find(
            (e) => e.taskId === taskId,
          )!;
          await x.client.approve({ as: x.human, taskId, commit: latestCommit! });
        };
        const told = async (taskId: string) =>
          (await x.ownerMessages()).filter(
            (m) => m.subject?.startsWith('Needs you') && m.body.includes(taskId),
          );
        return { x, a, b, get, review, approve, told };
      };

      it('the owner approves the change, and is told that the other needs approval too', async () => {
        const { a, b, get, approve, told } = await two();
        expect(await told(b)).toHaveLength(0);
        await approve(a);
        expect(await get()).toMatchObject({ status: 'running', awaitingOwner: [b] });
        expect(await told(b)).toHaveLength(1);
        await approve(b);
        expect(await get()).toMatchObject({ status: 'completed', awaitingOwner: [] });
      }, 60_000);

      it('the reviewer approves the change first: the owner is told about both', async () => {
        const { x, a, b, get, review, approve, told } = await two();
        await x.client.submitReviewResult((await review(x.rev)).id, {
          ...{ as: x.rev, verdict: 'approve', summary: 'S.', findings: [] },
        });
        expect(await get()).toMatchObject({ status: 'running', awaitingOwner: [a, b] });
        expect(await told(b)).toHaveLength(1);
        await approve(a);
        expect(await get()).toMatchObject({ status: 'running', awaitingOwner: [b] });
        await approve(b);
        expect((await get()).status).toBe('completed');
      }, 60_000);

      it('the review loop stops at the untested change: the owner can still approve it', async () => {
        const { x, a, b, get, review, approve, told } = await two();
        await review(x.claude);
        expect(await x.work(x.rev.id, x.approve)).toMatchObject({ succeeded: 1 });
        expect((await x.client.getTask(a)).task.state).toBe('blocked');
        expect(await get()).toMatchObject({ status: 'running', awaitingOwner: [a, b] });
        expect(await told(b)).toHaveLength(1);
        await approve(a);
        await approve(b);
        expect((await get()).status).toBe('completed');
      }, 60_000);

      it('the deadline timer names the task it waited for', async () => {
        const { x, get } = await two();
        x.advance(11 * 60_000);
        expect(expireOverdueObjectives(s.app.ctx)).toBe(1);
        expect(await get()).toMatchObject({
          status: 'blocked',
          statusReason: expect.stringContaining('it waited for you about Task a'),
        });
      }, 60_000);
    });

    describe('a task that never started waits for its owner, who is told why', () => {
      const setupThree = async () => {
        const x = await setup();
        // Its test passes from the start, so that b can be finished without a.
        writeFileSync(join(x.repo, 'src', 'math.js'), FIXED);
        g(x.repo, 'commit', '-qam', 'fix add');
        const obj = await x.create({ maxConcurrentRuns: 1, maxDurationMinutes: 10 });
        const task = (key: string, dependsOn?: string) =>
          x.task({
            key,
            scope: [key === 'a' ? 'src/math.js' : `src/${key}.js`],
            ...(dependsOn ? { dependsOn: [dependsOn] } : {}),
          });
        await x.work(x.rev.id, x.plan([task('a'), task('b'), task('c', 'a')]));
        const write = (key: string) => ({
          ok: {
            writeFile: {
              path: key === 'a' ? 'src/math.js' : `src/${key}.js`,
              content: `// ${key}\n${FIXED}`,
            },
          },
        });
        const get = () => x.client.getObjective(obj.id);
        const [a, b, c] = (await get()).objective.tasks.map((e) => e.taskId);
        return { x, a: a!, b: b!, c: c!, get, write };
      };
      const LATE = 'd'.repeat(40);

      it.each(['reviewer', 'owner'] as const)(
        'the %s approves the late commit',
        async (who) => {
          const { x, a, b, c, get, write } = await setupThree();
          await x.work(x.claude.id, write('a'));
          await x.work(x.rev.id, x.approve);
          await s.call('POST', '/evidence', {
            ...{ project: P, as: x.claude, taskId: a, kind: 'commit', ref: LATE, summary: 'late' },
          });
          await x.work(x.claude.id, write('b'));
          await x.work(x.rev.id, x.approve);
          expect((await get()).objective).toMatchObject({ status: 'running', awaitingOwner: [a] });
          // b is done: nothing runs any more, and nothing but the owner moves the objective.
          expect((await get()).objective.reportedReviewed).toContain(b);
          expect((await x.runs()).filter((r) => r.status !== 'succeeded')).toEqual([]);
          if (who === 'owner') await x.client.approve({ as: x.human, taskId: a, commit: LATE });
          else {
            const r = await x.client.createReview({
              ...{ as: x.rev, project: P, repository: REPO, taskId: a, commit: LATE },
              ...{ implementer: x.claude, reviewer: x.rev, requirements: 'Works.' },
            });
            await x.client.submitReviewResult(r.id, {
              ...{ as: x.rev, verdict: 'approve', summary: 'S.', findings: [] },
            });
          }
          const o = (await get()).objective;
          expect(o).toMatchObject({
            status: 'running',
            awaitingOwner: [c],
          });
          advanceObjective(s.app.ctx, o.id);
          const told = (await x.ownerMessages()).filter((m) => m.subject?.startsWith('Needs you'));
          expect(told).toHaveLength(1);
          expect(told[0]!.body).toContain(c);
          // Work that the loop did not see tested or reviewed is not built upon.
          expect((await x.runs()).filter((r) => r.taskId === c)).toEqual([]);

          // The owner starts it as told, and cancels: it still waits, and they hear of it again.
          const needsYou = async () =>
            (await x.ownerMessages()).filter((m) => m.subject?.startsWith('Needs you'));
          const start = () =>
            x.client.createRun({
              ...{ as: x.human, taskId: c, agent: x.claude, mode: 'implement' },
              workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
            } as never);
          await x.client.cancelRun((await start()).id, { as: x.human });
          expect((await get()).objective.status).toBe('running');
          expect((await get()).objective.awaitingOwner).toContain(c);
          expect(await needsYou()).toHaveLength(2);

          // The next run succeeds and is reviewed. The late commit is still untested: the owner decides.
          await start();
          await x.work(x.claude.id, write('c'));
          await x.work(x.rev.id, x.approve);
          expect((await get()).objective).toMatchObject({
            status: 'running',
            awaitingOwner: who === 'owner' ? [b, c] : [a, b, c],
          });
          expect(await needsYou()).toHaveLength(3);
          for (const p of (await get()).progress.tasks)
            await x.client.approve({ as: x.human, taskId: p.taskId, commit: p.latestCommit! });
          expect((await get()).objective).toMatchObject({ status: 'completed', awaitingOwner: [] });
        },
        60_000,
      );
    });

    it('the deadline applies again', async () => {
      const { x, status, commit } = await ready();
      await commit(NEW);
      x.advance(11 * 60_000);
      expect(expireOverdueObjectives(s.app.ctx)).toBe(1);
      expect(await status()).toBe('blocked');
    }, 60_000);
  });

  it('an overdue objective stops even when no worker comes back: planning and running', async () => {
    for (const phase of ['planning', 'running'] as const) {
      const x = await setup();
      const obj = await x.create({ maxDurationMinutes: 10 });
      if (phase === 'running')
        await x.work(x.rev.id, x.plan([x.task({ key: 'a', scope: ['src/math.js'] })]));
      expect((await x.client.getObjective(obj.id)).objective.status).toBe(phase);
      expect(expireOverdueObjectives(s.app.ctx), phase).toBe(0);
      x.advance(11 * 60_000);
      expect(expireOverdueObjectives(s.app.ctx), phase).toBe(1);
      const d = await x.client.getObjective(obj.id);
      expect(d.objective.status, phase).toBe('blocked');
      expect(d.objective.statusReason, phase).toMatch(/duration limit of 10 minutes/);
      // Nothing is left queued for a worker that comes back later.
      const open = (await x.runs()).filter((r) =>
        ['queued', 'running', 'awaiting_approval', 'paused'].includes(r.status),
      );
      expect(open, phase).toHaveLength(0);
      expect((await x.ownerMessages()).at(-1)!.subject, phase).toBe(
        'Needs you: Arithmetic helpers',
      );
      await s.close();
      s.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('after a restart, the backend stops an objective that went overdue while it was down', async () => {
    const x = await setup();
    const obj = await x.create({ maxDurationMinutes: 10 });
    const first = s;
    await first.close();
    // Same database, 11 minutes later; no worker and no request touches the objective.
    const later = Date.parse(obj.deadline) + 60_000;
    s = await startServer(first.dbPath, () => new Date(later));
    await new Promise((r) => setTimeout(r, 1600));
    const row = s.app.db.get('SELECT status FROM objectives WHERE id = ?', obj.id) as {
      status: string;
    };
    expect(row.status).toBe('blocked');
    await s.close();
    first.cleanup();
  }, 60_000);
});

describe('an objective too long for its planner', () => {
  it('is refused with the reason, and nothing is left behind', async () => {
    const x = await setup();
    const create = (length: number) =>
      x.client.createObjective({
        as: x.human,
        project: P,
        title: 'Long',
        description: 'd'.repeat(length),
        planner: x.rev,
      });
    await expect(create(20_000)).rejects.toThrow(/description is \d+ characters too long/);
    expect(s.app.db.all('SELECT id FROM objectives')).toEqual([]);
    expect((await create(15_000)).status).toBe('planning');
  }, 60_000);
});

describe('what an objective is waiting for (1.9.2, client-side)', () => {
  it('real runs: an unclaimed plan run, then a lapsed lease', async () => {
    const x = await setup();
    const t0 = Date.parse('2026-12-14T09:00:00Z');
    await x.create();
    let st = stalledRuns(await x.runs(), new Date(t0 + 10 * 60_000));
    expect(st).toMatchObject([{ mode: 'plan', kind: 'unclaimed', minutes: 10 }]);
    // A worker claims it and then vanishes (no heartbeat, no completion).
    await x.client.claimRun({ as: x.rev, workerId: 'gone', leaseSeconds: 30 });
    expect(stalledRuns(await x.runs(), new Date(t0 + 10_000))).toEqual([]);
    st = stalledRuns(await x.runs(), new Date(t0 + 3 * 60_000));
    expect(st).toMatchObject([{ mode: 'plan', kind: 'lease_lapsed', minutes: 2 }]);
    expect(st[0]!.why).toContain('(gone) stopped heartbeating');
  }, 60_000);
});

describe('an objective at the limit of a plan', () => {
  const HOUR = 3_600_000;
  /** Of the clock that `setup` starts with. */
  const at = (ms: number) => new Date(Date.parse('2026-12-14T09:00:00Z') + ms).toISOString();
  const RESET = at(2 * HOUR);
  const full = (usedPercent = 98, resetsAt = RESET, kind: 'five_hour' | 'week' = 'five_hour') => ({
    usedPercent,
    windows: [{ kind, usedPercent, resetsAt }],
  });
  /** It reports this while it answers. Without a stop it is done a moment later. */
  const reports = (usage: ReturnType<typeof full>, more: object = {}) =>
    ({ hangMs: 1500, usage, ...more }) as Step;
  const fix: Step = { ok: { writeFile: { path: 'src/math.js', content: FIXED } } };
  const WAITS = 'Waits for a limit: Arithmetic helpers';

  type X = Awaited<ReturnType<typeof setup>>;
  const begin = async (keys = ['a'], limits: Record<string, number> = {}) => {
    const x = await setup();
    const obj = await x.create(limits);
    const tasks = keys.map((key) => x.task({ key, scope: [key === 'a' ? 'src/' : `src/${key}/`] }));
    await x.work(x.rev.id, x.plan(tasks));
    return { x, obj };
  };
  const runOf = async (x: X, mode: string) => (await x.runs()).filter((r) => r.mode === mode);
  const waits = async (x: X) => (await x.ownerMessages()).filter((m) => m.subject === WAITS);
  const report = async (agent: { id: string }, body: object) =>
    expect((await s.call('POST', `/agents/${agent.id}/usage`, body)).status).toBe(200);
  const claim = async (agent: { kind: 'agent'; id: string }) =>
    (
      await s.call<{ run: { id: string; lease: { token: string } } | null }>(
        'POST',
        '/runs/claim',
        { as: agent, workerId: 'by-hand', leaseSeconds: 30 },
      )
    ).data.run;
  const beat = async (agent: object, run: { id: string; lease: { token: string } }) =>
    (
      await s.call<{ limitReached?: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
        ...{ as: agent, leaseToken: run.lease.token, leaseSeconds: 30 },
      })
    ).data;

  it('an implementation stops on the way, keeps what it has, and goes on after the reset', async () => {
    const { x, obj } = await begin();
    const half = { path: 'src/half.js', content: '// written before the limit\n' };
    const sim = new SimulatedExecutor([reports(full(), { writeFiles: [half] }), fix]);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 0, failed: 1 });
    const [run] = await runOf(x, 'implement');
    expect(run).toMatchObject({
      status: 'paused',
      attempts: 0,
      pause: { kind: 'usage_limit', until: RESET },
      checkpoint: { providerSessionId: `sim-${run!.id}` },
    });
    expect(run!.limitReached).toBeUndefined();
    expect((await x.client.getTask(run!.taskId)).task).toMatchObject({
      assignee: x.claude,
      state: 'in_progress',
    });
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    // Until then nothing is asked of the provider.
    x.advance(2 * HOUR - 60_000);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ claimed: 0 });
    expect(sim.calls).toHaveLength(1);
    x.advance(61_000);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 1 });
    expect(sim.calls[1]!.sessionId).toBe(`sim-${run!.id}`);
    const done = await x.client.getRun(run!.id);
    expect(done).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(done.result!.workspace!.changedFiles.sort()).toEqual(['src/half.js', 'src/math.js']);
    expect(done.result!.workspace!.test).toMatchObject({ exitCode: 0 });
  }, 60_000);

  it('so do a plan and a review', async () => {
    const x = await setup();
    const obj = await x.create({ maxDurationMinutes: 600 });
    const plan = x.plan([x.task({ key: 'a' })]);
    expect(await x.work(x.rev.id, new SimulatedExecutor([reports(full()), plan]))).toMatchObject({
      failed: 1,
    });
    expect((await runOf(x, 'plan'))[0]).toMatchObject({ status: 'paused', attempts: 0 });
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('planning');
    x.advance(2 * HOUR + 1000);
    await x.work(x.rev.id, plan);
    await x.work(x.claude.id, fix);
    const later = at(4 * HOUR);
    const review = new SimulatedExecutor([reports(full(99, later)), x.approve]);
    expect(await x.work(x.rev.id, review)).toMatchObject({ failed: 1 });
    expect((await runOf(x, 'review'))[0]).toMatchObject({
      status: 'paused',
      pause: { kind: 'usage_limit', until: later },
    });
    // It is the reviewer's limit. The work itself is neither reviewed nor given up.
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('running');
    x.advance(2 * HOUR);
    expect(await x.work(x.rev.id, review)).toMatchObject({ succeeded: 1 });
    expect((await x.client.getObjective(obj.id)).objective.status).toBe('ready_for_approval');
  }, 60_000);

  it('a failing test does not go back to the AI at the limit, only after the reset', async () => {
    const { x } = await begin();
    const wrong: Step = {
      ok: { writeFile: { path: 'src/math.js', content: 'exports.add = () => 0;\n' } },
    };
    const sim = new SimulatedExecutor([wrong, fix, fix]);
    let told = 0;
    const log = (m: string) => {
      if (/ test failed; repair /.test(m) && !told++) reportUsage(s.app.ctx, x.claude.id, full());
    };
    expect(await x.work(x.claude.id, sim, undefined, log)).toMatchObject({ failed: 1 });
    expect(told).toBe(1);
    const [run] = await runOf(x, 'implement');
    expect(run).toMatchObject({
      ...{ status: 'paused', attempts: 0 },
      pause: { kind: 'usage_limit', until: RESET },
    });
    expect(await x.work(x.claude.id, sim)).toMatchObject({ claimed: 0 });
    x.advance(2 * HOUR + 1000);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 1 });
    const done = await x.client.getRun(run!.id);
    expect(done).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(done.result!.workspace).toMatchObject({
      ...{ changedFiles: ['src/math.js'], scopeViolations: [] },
      test: { exitCode: 0 },
    });
    expect(done.result!.workspace!.commit).toBeTruthy();
  }, 60_000);

  it('nothing of it is started at the limit, other work is, and the owner hears once', async () => {
    const { x } = await begin(['a', 'b'], { maxConcurrentRuns: 2 });
    await report(x.claude, full());
    const other = await x.client.createTask({
      ...{ project: P, as: x.human, title: 'Beside it', assignee: x.claude },
    });
    const asked = await x.client.createRun({
      ...{ as: x.human, taskId: other.id, agent: x.claude, mode: 'implement' },
      workspace: { repository: REPO, scope: ['src/c/'], test: 'unit' },
    });
    expect((await claim(x.claude))?.id).toBe(asked.id);
    expect(await claim(x.claude)).toBeNull();
    const its = (await runOf(x, 'implement')).filter((r) => r.id !== asked.id);
    expect(its).toHaveLength(2);
    for (const r of its)
      expect(r).toMatchObject({
        ...{ status: 'paused', attempts: 0 },
        pause: { kind: 'usage_limit', until: RESET },
      });
    const told = await waits(x);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toContain('has used 98% of its limit');
    expect(told[0]!.body).toContain(RESET);
    expect(told[0]!.body).not.toContain('deadline');
    x.advance(2 * HOUR + 1000);
    const next = [(await claim(x.claude))?.id, (await claim(x.claude))?.id];
    // The run beside it lost its worker meanwhile, and comes first or not.
    expect(its.map((r) => r.id).filter((id) => next.includes(id)).length).toBeGreaterThan(0);
    expect(await waits(x)).toHaveLength(1);
  }, 60_000);

  it('a limit that outlasts the deadline is named, before and at the end', async () => {
    const { x, obj } = await begin(['a'], { maxDurationMinutes: 60 });
    await report(x.claude, full());
    expect(await claim(x.claude)).toBeNull();
    const [told] = await waits(x);
    expect(told!.body).toContain(`after the deadline of the objective, ${obj.deadline}`);
    x.advance(61 * 60_000);
    expect(expireOverdueObjectives(s.app.ctx)).toBe(1);
    const { objective } = await x.client.getObjective(obj.id);
    expect(objective.status).toBe('blocked');
    expect(objective.statusReason).toMatch(
      /waited for the limit of .+, which resets 2026-12-14T11/,
    );
  }, 60_000);

  it('its owner can let it go on all the same, their AI cannot', async () => {
    const { x } = await begin();
    await x.work(x.claude.id, new SimulatedExecutor([reports(full()), fix]));
    const [run] = await runOf(x, 'implement');
    expect(run!.status).toBe('paused');
    await x.client.resumeRun(run!.id, { as: x.rev });
    expect(await claim(x.claude)).toBeNull();
    expect((await x.client.getRun(run!.id)).status).toBe('paused');
    await x.client.resumeRun(run!.id, { as: x.human });
    // The numbers have not changed, and the provider still answers.
    const sim = new SimulatedExecutor([reports(full(99)), { error: 'usage_limit' }]);
    await x.work(x.claude.id, sim);
    expect(sim.calls).toHaveLength(2);
    // Refused by the provider itself: what the owner said was about the pause before.
    expect((await x.client.getRun(run!.id)).status).toBe('paused');
    x.advance(30 * 60_000);
    expect(await claim(x.claude)).toBeNull();
  }, 60_000);

  it('a limit that resets in minutes ends nothing that is under way, and starts nothing', async () => {
    const { x } = await begin(['a', 'b'], { maxConcurrentRuns: 2 });
    const soon = at(10 * 60_000);
    expect(
      await x.work(x.claude.id, new SimulatedExecutor([reports(full(98, soon)), fix])),
    ).toMatchObject({ succeeded: 1 });
    expect(await claim(x.claude)).toBeNull();
    expect((await runOf(x, 'implement')).map((r) => r.status).sort()).toEqual([
      'paused',
      'succeeded',
    ]);
    expect(await waits(x)).toEqual([]);
    x.advance(10 * 60_000 + 1000);
    expect(await claim(x.claude)).not.toBeNull();
  }, 60_000);

  it('a week is used until it is gone, like in a chat', async () => {
    const { x } = await begin();
    const sim = new SimulatedExecutor([reports(full(99, at(50 * HOUR), 'week')), fix]);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 1 });
  }, 60_000);

  it('an answer that is there already is handed in without the provider', async () => {
    const { x } = await begin();
    await expect(
      x.work(x.claude.id, fix, (phase) => {
        if (phase === 'executed') throw new SimulatedCrash('killed');
      }),
    ).rejects.toBeInstanceOf(SimulatedCrash);
    await report(x.claude, full());
    x.advance(31_000);
    const sim = new SimulatedExecutor([fix]);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 1 });
    expect(sim.calls).toEqual([]);
  }, 60_000);

  it('a worker that is lost at the limit leaves a run that waits, and is not stopped again', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const held = (await claim(x.claude))!;
    expect((await beat(x.claude, held)).limitReached).toBeUndefined();
    await report(x.claude, full());
    expect((await beat(x.claude, held)).limitReached).toBe(true);
    x.advance(31_000);
    expect(await claim(x.claude)).toBeNull();
    const waiting = await x.client.getRun(held.id);
    expect(waiting).toMatchObject({ status: 'paused', pause: { until: RESET } });
    expect(waiting.lease).toBeUndefined();
    x.advance(2 * HOUR);
    const again = (await claim(x.claude))!;
    expect(again.id).toBe(held.id);
    expect((await beat(x.claude, again)).limitReached).toBeUndefined();
    // The same when it was lost until the limit was over.
    await report(x.claude, full(98, at(4 * HOUR)));
    expect((await beat(x.claude, again)).limitReached).toBe(true);
    x.advance(2 * HOUR);
    expect((await beat(x.claude, (await claim(x.claude))!)).limitReached).toBeUndefined();
  }, 60_000);

  /** It fails for a reason of its own, or is lost, until only its last attempt is left. */
  const toLastAttempt = async (x: X) => {
    for (const minutes of [2, 5]) {
      const run = (await claim(x.claude))!;
      await x.client.completeRun(run.id, {
        ...{ as: x.claude, leaseToken: run.lease.token, outcome: 'failed' },
        errorKind: 'error',
      });
      x.advance(minutes * 60_000);
    }
    const last = (await claim(x.claude))!;
    expect(await x.client.getRun(last.id)).toMatchObject({ attempts: 3, maxAttempts: 3 });
    return last;
  };

  it('a worker that is lost on the last attempt, asked to stop at the limit, costs no attempt', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const held = await toLastAttempt(x);
    await report(x.claude, full());
    x.advance(31_000);
    expect(await claim(x.claude)).toBeNull();
    expect(await x.client.getRun(held.id)).toMatchObject({
      ...{ status: 'paused', attempts: 2 },
      pause: { kind: 'usage_limit', until: RESET },
    });
    expect(await waits(x)).toHaveLength(1);
    x.advance(2 * HOUR);
    expect((await claim(x.claude))?.id).toBe(held.id);
    expect((await x.client.getRun(held.id)).attempts).toBe(3);
    // The same when the limit was over before anybody noticed.
    await report(x.claude, full(98, at(3 * HOUR)));
    x.advance(2 * HOUR);
    expect((await claim(x.claude))?.id).toBe(held.id);
    expect((await x.client.getRun(held.id)).attempts).toBe(3);
    // It is no attempt more either: lost without a limit, that was the last one.
    x.advance(31_000);
    expect(await claim(x.claude)).toBeNull();
    expect((await x.client.getRun(held.id)).status).toBe('failed');
  }, 60_000);

  it('nor does the server end it before a worker comes back', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const held = await toLastAttempt(x);
    await report(x.claude, full());
    x.advance(31_000);
    expect(reapExpiredRuns(s.app.ctx)).toEqual([]);
    expect(await claim(x.claude)).toBeNull();
    expect(await x.client.getRun(held.id)).toMatchObject({
      ...{ status: 'paused', attempts: 2 },
      pause: { kind: 'usage_limit', until: RESET },
    });
    const log = await x.client.listRunEvents(held.id);
    expect(log.at(-1)).toMatchObject({ event: 'run.paused', workerId: 'by-hand' });
    expect(log.at(-1)!.message).toContain('usage_limit');
    // Lost once more after the limit, that was the last one.
    x.advance(2 * HOUR);
    expect((await claim(x.claude))?.id).toBe(held.id);
    x.advance(31_000);
    expect(reapExpiredRuns(s.app.ctx)).toEqual([held.id]);
    expect((await x.client.getRun(held.id)).status).toBe('failed');
  }, 60_000);

  it('a pause of its person says nothing about the rest of the plan', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const as = { as: x.human };
    const first = (await claim(x.claude))!;
    await x.client.pauseRun(first.id, { ...as, note: 'usage_limit: not now' });
    await x.client.resumeRun(first.id, as);
    const run = (await claim(x.claude))!;
    expect(run.id).toBe(first.id);
    await report(x.claude, full());
    expect((await beat(x.claude, run)).limitReached).toBe(true);
    // Nor does one that began at the limit.
    await x.client.pauseRun(run.id, as);
    await x.client.resumeRun(run.id, as);
    expect(await claim(x.claude)).toBeNull();
    expect(await waits(x)).toHaveLength(1);
    // Now it waits for the limit, and its person says that it goes on.
    await x.client.resumeRun(run.id, as);
    const again = (await claim(x.claude))!;
    expect(again.id).toBe(run.id);
    await report(x.claude, full(99));
    expect((await beat(x.claude, again)).limitReached).toBeUndefined();
  }, 60_000);

  it('nor does it to resume what waited for a sign-in', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const run = (await claim(x.claude))!;
    await x.client.completeRun(run.id, {
      ...{ as: x.claude, leaseToken: run.lease.token, outcome: 'failed' },
      ...{ errorKind: 'auth', message: 'signed out' },
    });
    await report(x.claude, full());
    await x.client.resumeRun(run.id, { as: x.human });
    expect(await claim(x.claude)).toBeNull();
    expect((await x.client.getRun(run.id)).pause).toMatchObject({ kind: 'usage_limit' });
  }, 60_000);

  it('a worker that was lost on the last attempt before the limit has used it', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    const held = await toLastAttempt(x);
    x.advance(31_000);
    await report(x.claude, full());
    expect(await claim(x.claude)).toBeNull();
    expect(await x.client.getRun(held.id)).toMatchObject({ status: 'failed', attempts: 3 });
  }, 60_000);

  it('the owner hears of a reset in minutes that is after the deadline', async () => {
    for (const minutes of [10, 12]) {
      const { x, obj } = await begin(['a'], { maxDurationMinutes: 10 });
      await report(x.claude, full(98, at(minutes * 60_000)));
      expect(await claim(x.claude)).toBeNull();
      const told = await waits(x);
      expect(told).toHaveLength(1);
      expect(told[0]!.body).toContain(`after the deadline of the objective, ${obj.deadline}`);
      await s.close();
      s.cleanup();
    }
  }, 60_000);

  it('the owner hears again when the reset is put off, and not when it moves by minutes', async () => {
    const { x, obj } = await begin(['a'], { maxDurationMinutes: 240 });
    const until = async (reset: string, wait: number) => {
      await report(x.claude, full(98, reset));
      x.advance(wait);
      expect(await claim(x.claude)).toBeNull();
      return (await waits(x)).length;
    };
    // In minutes: worth no message. Then it is hours after all.
    expect(await until(at(10 * 60_000), 0)).toBe(0);
    expect(await until(RESET, 11 * 60_000)).toBe(1);
    expect(await until(at(2 * HOUR + 10 * 60_000), 110 * 60_000)).toBe(1);
    // Longer than the objective has. What the owner was told is wrong now.
    expect(await until(at(5 * HOUR), 10 * 60_000)).toBe(2);
    const bodies = (await waits(x)).map((m) => m.body);
    expect(bodies.filter((b) => b.includes(`goes on by itself after ${RESET}`))).toHaveLength(1);
    expect(
      bodies.filter((b) => b.includes(`after the deadline of the objective, ${obj.deadline}`)),
    ).toHaveLength(1);
  }, 60_000);

  it('a second run that waits minutes longer than the owner was told is not worth a message', async () => {
    for (const [minutes, messages] of [
      [10, 1],
      [20, 2],
    ] as const) {
      const { x } = await begin(['a', 'b'], { maxConcurrentRuns: 2 });
      const run = (await claim(x.claude))!;
      await report(x.claude, full());
      await x.client.completeRun(run.id, {
        ...{ as: x.claude, leaseToken: run.lease.token, outcome: 'failed' },
        errorKind: 'usage_limit',
      });
      const until = at(2 * HOUR + minutes * 60_000);
      await report(x.claude, full(98, until));
      expect(await claim(x.claude)).toBeNull();
      const paused = (await runOf(x, 'implement')).map((r) => r.pause!.until).sort();
      expect(paused).toEqual([RESET, until]);
      expect(await waits(x)).toHaveLength(messages);
      await s.close();
      s.cleanup();
    }
  }, 60_000);

  it('the owner hears again when it goes on before the deadline after all', async () => {
    const { x } = await begin(['a', 'b'], { maxConcurrentRuns: 2 });
    await report(x.claude, full(100, at(50 * HOUR), 'week'));
    const waiting = (await runOf(x, 'implement')).map((r) => r.id);
    expect(await claim(x.claude)).toBeNull();
    expect((await waits(x))[0]!.body).toContain('after the deadline');
    // The provider gave the week back, and one run is asked for again.
    await report(x.claude, {
      windows: [
        { kind: 'week', usedPercent: 10, resetsAt: at(50 * HOUR) },
        { kind: 'five_hour', usedPercent: 98, resetsAt: RESET },
      ],
    });
    await x.client.resumeRun(waiting[0]!, { as: x.rev });
    expect(await claim(x.claude)).toBeNull();
    const told = await waits(x);
    expect(told).toHaveLength(2);
    expect(told.some((m) => m.body.includes(`goes on by itself after ${RESET}`))).toBe(true);
  }, 60_000);

  it('the owner hears of each wait, also while another run still waits from the one before', async () => {
    const { x } = await begin(['a', 'b'], { maxConcurrentRuns: 2, maxDurationMinutes: 1000 });
    await report(x.claude, full());
    expect(await claim(x.claude)).toBeNull();
    expect(await waits(x)).toHaveLength(1);
    x.advance(2 * HOUR + 1000);
    // One worker: the other run is still paused when this one reaches the next limit.
    const run = (await claim(x.claude))!;
    await report(x.claude, full(98, at(7 * HOUR)));
    expect((await beat(x.claude, run)).limitReached).toBe(true);
    await x.client.completeRun(run.id, {
      ...{ as: x.claude, leaseToken: run.lease.token, outcome: 'failed' },
      errorKind: 'usage_limit',
    });
    expect(await claim(x.claude)).toBeNull();
    expect((await runOf(x, 'implement')).map((r) => r.pause?.until)).toEqual([
      at(7 * HOUR),
      at(7 * HOUR),
    ]);
    expect(await waits(x)).toHaveLength(2);
  }, 60_000);

  it('a limit without a reset time that comes back after it was over is told again', async () => {
    const { x } = await begin(['a', 'b'], { maxDurationMinutes: 600 });
    await x.work(x.claude.id, { error: 'usage_limit' });
    expect(await waits(x)).toHaveLength(1);
    x.advance(HOUR + 1000);
    expect(await x.work(x.claude.id, fix)).toMatchObject({ succeeded: 1 });
    await x.work(x.rev.id, x.approve);
    // Nothing keeps the next run from its provider, which refuses it.
    const sim = new SimulatedExecutor([{ error: 'usage_limit' }]);
    await x.work(x.claude.id, sim);
    expect(sim.calls).toHaveLength(1);
    expect(await waits(x)).toHaveLength(2);
  }, 60_000);

  it('without a reset time it is tried every hour, and the owner hears once', async () => {
    const { x } = await begin(['a'], { maxDurationMinutes: 600 });
    await report(x.claude, { limited: true });
    expect(await claim(x.claude)).toBeNull();
    x.advance(59 * 60_000);
    expect(await claim(x.claude)).toBeNull();
    for (let i = 0; i < 2; i++) {
      x.advance(HOUR);
      const run = (await claim(x.claude))!;
      await x.client.completeRun(run.id, {
        ...{ as: x.claude, leaseToken: run.lease.token, outcome: 'failed' },
        errorKind: 'usage_limit',
      });
      expect(await claim(x.claude)).toBeNull();
    }
    const told = await waits(x);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toContain('every hour');
    expect((await x.ownerMessages()).some((m) => m.subject?.startsWith('Paused at'))).toBe(false);
  }, 60_000);

  it('a refusal by the provider is told once too, as a wait of the objective', async () => {
    const { x } = await begin();
    await x.work(x.claude.id, { error: 'usage_limit' });
    expect((await runOf(x, 'implement'))[0]!.pause).toMatchObject({ kind: 'usage_limit' });
    const told = (await x.ownerMessages()).map((m) => m.subject);
    expect(told).toEqual(['Plan accepted: Arithmetic helpers', WAITS]);
  }, 60_000);

  it('a run outside an objective goes on until its provider refuses, as before', async () => {
    const x = await setup();
    const t = await x.client.createTask({
      ...{ project: P, as: x.human, title: 'On its own', assignee: x.claude },
    });
    await x.client.createRun({
      ...{ as: x.human, taskId: t.id, agent: x.claude, mode: 'implement' },
      workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
    });
    const sim = new SimulatedExecutor([reports(full()), fix]);
    expect(await x.work(x.claude.id, sim)).toMatchObject({ succeeded: 1 });
  }, 60_000);
});
