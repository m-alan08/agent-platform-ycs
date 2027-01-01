/**
 * The world of one evaluation scenario: a real backend, a real disposable git repository and the
 * real worker, with stand-ins for the AIs. No model is called and nothing leaves this computer.
 *
 * A stand-in decides from what it is told. That is the point: a scenario passes only when the
 * harness brought the agent what it needed (the failing test's output, why a plan was refused, what
 * the last attempt died of), which a fixed script of answers cannot show.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YcsClient } from '../../packages/client/src';
import {
  type ExecuteInput,
  type ExecuteResult,
  type Executor,
  type WorkerOptions,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { bootstrap, ref, startServer } from '../../packages/backend/test/helpers';

export const P = 'agent-platform-ycs';
export const REPO = 'agent-platform-ycs';

export type Step = ConstructorParameters<typeof SimulatedExecutor>[0][number];

/** What a stand-in is asked, and how often it was asked before. */
export interface Asked {
  prompt: string;
  /** Calls to this stand-in before this one. */
  n: number;
  plan: boolean;
  review: boolean;
}

/** A stand-in AI: answers from what the harness told it. */
export class StandIn implements Executor {
  readonly name = 'simulated';
  closes = () => Promise.resolve(true);
  calls: Asked[] = [];
  constructor(private readonly answer: (asked: Asked) => Step) {}
  execute(input: ExecuteInput): Promise<ExecuteResult> {
    const asked = {
      prompt: input.prompt,
      n: this.calls.length,
      plan: !!input.plan,
      review: !!input.review,
    };
    this.calls.push(asked);
    return new SimulatedExecutor([this.answer(asked)]).execute(input);
  }
}

export interface PlannedTask {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  assignee: string;
  scope: string[];
}

export const BUGGY = 'exports.add = (a, b) => a - b;\n';
export const FIXED = 'exports.add = (a, b) => a + b;\n';
export const TEST = [
  "const { test } = require('node:test');",
  "const assert = require('node:assert');",
  "const { add } = require('../src/math');",
  "test('adds', () => assert.strictEqual(add(2, 3), 5));",
  '',
].join('\n');

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

export interface WorldOptions {
  /** What the owner's policy lets the implementer change. */
  scope?: string[];
  limits?: Record<string, number>;
}

export async function makeWorld(o: WorldOptions = {}) {
  let t = Date.parse('2026-12-14T09:00:00Z');
  const s = await startServer(undefined, () => new Date(t));
  const dir = mkdtempSync(join(tmpdir(), 'ycs-eval-'));
  const repo = join(dir, 'demo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'test'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test Owner');
  git(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'src', 'math.js'), BUGGY);
  writeFileSync(join(repo, 'test', 'math.test.js'), TEST);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  setRepoAllowlistFile(join(dir, 'repositories.json'));
  await allowRepository(REPO, repo, {
    baseBranch: 'main',
    tests: { unit: [process.execPath, '--test'] },
  });
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const human = ref(ids.human) as { kind: 'human'; id: string };
  const implementer = ref(ids.claude) as { kind: 'agent'; id: string };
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
  /** Plans and reviews; the implementer never judges its own work. */
  const reviewer = { kind: 'agent' as const, id: managed.id };
  await client.setAutonomyPolicy(implementer.id, {
    as: human,
    reviewer,
    project: P,
    repository: REPO,
    scope: o.scope ?? ['src/'],
    test: 'unit',
    protectedPaths: ['src/secret/'],
  });
  const work = (agentId: string, executor: Executor, more: Partial<WorkerOptions> = {}) =>
    runWorker({
      client,
      agentId,
      workerId: `w-${agentId}`,
      executor,
      worktreeRoot: join(dir, 'worktrees'),
      leaseSeconds: 30,
      exitWhenIdle: true,
      maxRuns: 1,
      ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
      ...more,
    });
  const ownerMessages = async () =>
    (
      (await client.listMessages({ limit: 200 } as never)) as Array<{
        to?: { id: string } | null;
        from: { kind: string };
        subject?: string;
        body: string;
      }>
    ).filter((m) => m.to?.id === human.id && m.from.kind === 'system');
  return {
    s,
    client,
    human,
    implementer,
    reviewer,
    repo,
    work,
    ownerMessages,
    create: () =>
      client.createObjective({
        as: human,
        project: P,
        title: 'Arithmetic helpers',
        description: 'Make add() return the sum of its two arguments.',
        planner: reviewer,
        limits: o.limits ?? {},
      }),
    advance: (ms: number) => (t += ms),
    /** A file as a commit has it, or null. */
    fileAt: (commit: string, path: string): string | null => {
      try {
        return execFileSync('git', ['show', `${commit}:${path}`], { cwd: repo, encoding: 'utf8' });
      } catch {
        return null;
      }
    },
    close: async () => {
      setRepoAllowlistFile(null);
      await s.close();
      s.cleanup();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;
