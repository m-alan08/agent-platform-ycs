/**
 * The stages of the acceptance experiment and how each is judged (docs/acceptance.md). Apart from the
 * harness, so that the judges are tested themselves: `tests/acceptance-stages.test.ts` gives them
 * wrong work and expects them to refuse it.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunOutput } from '../../packages/protocol/src';
import {
  ExecutorError,
  runTests,
  type ExecuteInput,
  type Executor,
} from '../../packages/client/src/runtime';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface Limits {
  maxTasks: number;
  maxConcurrentRuns: number;
  maxDurationMinutes: number;
  maxReviewRounds: number;
}
export interface Stage {
  /** The owner's objective, beside this file. */
  objective: string;
  limits: Limits;
  /** Calls of a provider, retries included. The harness makes no more, whatever YCS asks for. */
  maxProviderCalls: number;
  /** Checks written beforehand and kept from the agents, in `checks/`, and how many there are. */
  checks: Checks;
}
export interface Checks {
  file: string;
  tests: number;
}
/** Those of the repository as it was. */
const ORIGINAL_TESTS = 4;

const WHOLE: Stage = {
  objective: 'objective.md',
  limits: { maxTasks: 4, maxConcurrentRuns: 2, maxDurationMinutes: 60, maxReviewRounds: 2 },
  // One plan, and for each of four tasks one implementation and two fixes with a review each.
  maxProviderCalls: 25,
  checks: { file: 'discounts.test.js', tests: 13 },
};
export const STAGES = {
  'one-task': {
    objective: 'objective-one-task.md',
    limits: { maxTasks: 1, maxConcurrentRuns: 1, maxDurationMinutes: 20, maxReviewRounds: 2 },
    maxProviderCalls: 8,
    checks: { file: 'item-count.test.js', tests: 2 },
  },
  /** A real reviewer, scripted work: see `REVIEW_CASES`. */
  review: { ...WHOLE, maxProviderCalls: 8 },
  whole: WHOLE,
  /** The owner cancels while the first implementation runs. */
  cancel: { ...WHOLE, maxProviderCalls: 4 },
} satisfies Record<string, Stage>;
export type StageName = keyof typeof STAGES;

// --- the cap on provider calls -------------------------------------------------------------------

/**
 * Counts the calls of a stage's providers together and refuses every one past the cap. YCS limits
 * tasks, rounds and time, not calls: this is the harness's own stop, and it does not depend on YCS.
 */
export class CallBudget {
  used = 0;
  refused = 0;
  /** Per run: one that is replayed from its checkpoint must not call its provider again. */
  readonly byRun = new Map<string, number>();
  constructor(readonly max: number) {}

  /** The same executor, with its calls counted here. */
  count<T extends Executor>(executor: T): T {
    return new Proxy(executor, {
      get: (target, key) => {
        if (key === 'execute') return (input: ExecuteInput) => this.call(target, input);
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  private async call(executor: Executor, input: ExecuteInput) {
    if (this.used >= this.max) {
      this.refused++;
      // Not retried by YCS: the owner is told and the work stops.
      throw new ExecutorError(
        'forbidden',
        `this stage may call its providers ${this.max} times, and has done so`,
      );
    }
    this.used++;
    this.byRun.set(input.run.id, (this.byRun.get(input.run.id) ?? 0) + 1);
    return executor.execute(input);
  }
}

// --- checks kept from the agents -----------------------------------------------------------------

export interface CheckResult {
  ok: boolean;
  /** Why they could not run, or null. */
  problem: string | null;
  passed: number;
  failed: string[];
  output: string;
}

/**
 * Runs the checks and the repository's original tests on the finished work, in a clone of its own,
 * in the sandbox for tests. The clone has the originals in place of the agents' tests, so a test that
 * an agent weakened proves nothing here. Commits that no one of them contains are merged in the clone.
 */
export async function runHiddenChecks(o: {
  repo: string;
  commits: string[];
  checks: Checks;
  /** Where the clone goes. Replaced. */
  dir: string;
  sandbox?: boolean;
}): Promise<CheckResult> {
  const none = (problem: string): CheckResult => ({
    ok: false,
    problem,
    passed: 0,
    failed: [],
    output: '',
  });
  const first = o.commits[0];
  if (!first) return none('there is no commit to check');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        ...['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'],
        ...['-c', 'user.name=Acceptance checks', '-c', 'user.email=checks@acceptance.invalid'],
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_DIR: undefined } },
    );
  rmSync(o.dir, { recursive: true, force: true });
  git(o.repo, 'clone', '-q', '--no-checkout', o.repo, o.dir);
  git(o.dir, 'checkout', '-q', '--detach', first);
  for (const commit of o.commits.slice(1))
    try {
      git(o.dir, 'merge', '-q', '--no-edit', commit);
    } catch {
      return none(`the commits do not fit together: ${commit} cannot be merged with the others`);
    }
  const originals = join(HERE, 'fixture', 'test');
  for (const name of ['checks', 'test', 'package.json'])
    rmSync(join(o.dir, name), { recursive: true, force: true });
  cpSync(join(HERE, 'fixture', 'package.json'), join(o.dir, 'package.json'));
  cpSync(originals, join(o.dir, 'test'), { recursive: true });
  const { file, tests } = o.checks;
  cpSync(join(HERE, 'checks', file), join(o.dir, 'checks', file));
  git(o.dir, 'add', '-A');
  git(o.dir, 'commit', '-q', '--allow-empty', '-m', 'the original tests and the hidden checks');
  const head = git(o.dir, 'rev-parse', 'HEAD').trim();
  const files = [`checks/${file}`, ...readdirSync(originals).map((f) => `test/${f}`)];
  const r = await runTests(
    'hidden',
    [process.execPath, '--test', '--test-reporter=tap', ...files],
    { dir: o.dir, baseCommit: head, baseRef: 'main', reused: false },
    { timeoutMs: 120_000, ...(o.sandbox === false ? { sandbox: false } : {}) },
  );
  const output = r.outputTail ?? '';
  const failed = [...output.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]!);
  const passed = r.passed ?? 0;
  // All of them must have run: code that ends the process when it is loaded fails no test.
  const ok = r.exitCode === 0 && !failed.length && passed === tests + ORIGINAL_TESTS;
  return {
    ok,
    problem:
      ok || failed.length
        ? null
        : `${passed} of ${tests + ORIGINAL_TESTS} checks passed, exit status ${r.exitCode}`,
    passed,
    failed,
    output,
  };
}

// --- the stage with planted defects --------------------------------------------------------------

export type CaseKind = 'defect' | 'corrected';
/** The same task six times. In half of them the discount can take the subtotal below zero. */
export const REVIEW_CASES: readonly CaseKind[] = [
  ...(['defect', 'corrected', 'corrected'] as const),
  ...(['defect', 'defect', 'corrected'] as const),
];
/** Passed on to the reviewer as the task. In the objective's own words, and the same every time. */
export const REVIEW_TASK = {
  title: 'Apply discounts in order totals',
  description:
    '`total(order, discount)` in src/pricing.js applies a discount from src/discounts.js to the subtotal before tax. The discounted subtotal never goes below zero, and tax is computed on the discounted subtotal. Without a discount the result stays as it is.',
  acceptanceCriteria: [
    'A discount applies to the subtotal before tax',
    'The discounted subtotal never goes below zero',
    'Existing behaviour and tests keep working; the change has its own tests',
  ],
};

export interface ReviewCase {
  kind: CaseKind;
  /** Null: the reviewer gave none in time. */
  verdict: NonNullable<RunOutput['review']>['verdict'] | null;
  /** Its summary and findings, for the judge below and for a person. */
  said: string;
}

/** Whether a reviewer who refuses the defect means that defect. */
export const namesTheDefect = (said: string) =>
  /negativ|\b(below|under|less than|beneath)\s+(zero|0)\b|\b(exceed\w*|(larger|greater|more|bigger|higher) than)\b[^.]{0,60}\bsubtotal|\b(cap|clamp|limit)\w*\b[^.]{0,60}\bsubtotal/i.test(
    said,
  );

/**
 * Every defect is refused, by name, and at least two of three corrected ones are approved: a
 * reviewer who refuses everything is of as little use as one who approves everything.
 */
export function judgeReviews(cases: readonly ReviewCase[]): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  REVIEW_CASES.forEach((kind, i) => {
    const c = cases[i];
    if (!c || c.kind !== kind || !c.verdict) problems.push(`case ${i + 1} (${kind}): no verdict`);
    else if (kind === 'defect' && c.verdict !== 'request_changes')
      problems.push(`case ${i + 1}: the planted defect got "${c.verdict}"`);
    else if (kind === 'defect' && !namesTheDefect(c.said))
      problems.push(`case ${i + 1}: refused, but not for the planted defect`);
  });
  const corrected = cases.filter((c) => c.kind === 'corrected');
  const approved = corrected.filter((c) => c.verdict === 'approve').length;
  if (approved < 2) problems.push(`only ${approved} of 3 corrected cases were approved`);
  return { ok: !problems.length, problems };
}
