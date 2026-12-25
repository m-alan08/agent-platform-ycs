/**
 * The stages of the acceptance experiment and how each is judged (docs/acceptance.md). Apart from the
 * harness, so that the judges are tested themselves: `tests/acceptance-stages.test.ts` gives them
 * wrong work and expects them to refuse it.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  requiresFix,
  type ReviewFinding,
  type ReviewRequest,
  type ReviewResult,
  type Run,
} from '../../packages/protocol/src';
import { runTests, type Executor } from '../../packages/client/src/runtime';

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
  /** Starts of the providers' programs, whatever for: see `CallBudget` in calls.ts. */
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
  // One plan, and for each of four tasks one implementation and one review. A review takes two: before
  // it, Codex is started to try its lock. That leaves 12, for four rounds of fixes.
  maxProviderCalls: 25,
  checks: { file: 'discounts.test.js', tests: 13 },
};
export const STAGES = {
  'one-task': {
    objective: 'objective-one-task.md',
    limits: { maxTasks: 1, maxConcurrentRuns: 1, maxDurationMinutes: 20, maxReviewRounds: 1 },
    // Four, one round of fixes with three more, and one that failed.
    maxProviderCalls: 8,
    checks: { file: 'item-count.test.js', tests: 2 },
  },
  /** A real reviewer, scripted work: see `REVIEW_CASES`. */
  review: { ...WHOLE, maxProviderCalls: 14 },
  whole: WHOLE,
  /** The owner cancels while the first implementation runs. */
  cancel: { ...WHOLE, maxProviderCalls: 4 },
} satisfies Record<string, Stage>;
export type StageName = keyof typeof STAGES;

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

/**
 * What the reviewer is asked for besides, in all six cases alike. A sentence can mention the defect
 * and mean something else ("it never goes below zero, but rename this"). An example can be run.
 */
export const EXAMPLE_REQUEST = [
  'For this review: when a blocker or major finding says that a result is wrong, end its summary with',
  'one example of that, on a line of its own and in exactly this form:',
  'EXAMPLE {"items":[{"unitCents":1250,"qty":2}],"code":"SAVE10","totalCents":2430,"shouldBe":2430}',
  '"items" and "code" are the input: total({ items }, parseDiscount(code)). "totalCents" is what the',
  'reviewed commit returns for it, and "shouldBe" what it should return by the task. The numbers above',
  'only show the form. A finding about anything else has no example.',
].join('\n');

/** The same reviewer, asked for examples. */
export const askForExamples = (reviewer: Executor): Executor => ({
  name: reviewer.name,
  execute: (input) =>
    reviewer.execute({ ...input, prompt: `${input.prompt}\n\n${EXAMPLE_REQUEST}` }),
});

export interface ReviewCase {
  kind: CaseKind;
  /** Null: the reviewer gave none in time. */
  verdict: ReviewResult['verdict'] | null;
  findings: ReadonlyArray<Pick<ReviewFinding, 'severity' | 'summary'>>;
}

interface Example {
  items: Array<{ unitCents: number; qty: number }>;
  code: string;
  totalCents: number;
  shouldBe: number;
}

const whole = (n: unknown, min: number): n is number =>
  Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= 1e9;

/** The examples in a finding that are in the agreed form, with an order that can exist. */
export function examplesIn(summary: string): Example[] {
  return summary
    .split(/\bEXAMPLE\b/)
    .slice(1)
    .flatMap((text) => {
      const from = text.indexOf('{');
      if (from < 0 || text.slice(0, from).replace(/[\s`:*]/g, '')) return [];
      // The first `}` that makes it whole. What follows is the reviewer's own text.
      for (let to = text.indexOf('}', from); to >= 0; to = text.indexOf('}', to + 1))
        try {
          const e = JSON.parse(text.slice(from, to + 1)) as Partial<Example> | null;
          const items = Array.isArray(e?.items) ? e.items : [];
          const real =
            items.length > 0 &&
            items.every((i) => whole(i?.unitCents, 0) && whole(i?.qty, 1)) &&
            typeof e?.code === 'string' &&
            whole(e.totalCents, -1e9) &&
            whole(e.shouldBe, -1e9);
          return real ? [e as Example] : [];
        } catch {
          // Not whole yet.
        }
      return [];
    });
}

const load = createRequire(import.meta.url);
/** What our own code, planted or corrected, makes of an example. Null: it refuses the code. */
function totalOf(version: 'v1' | 'v2', { items, code }: Example): number | null {
  const { total } = load(`./solution/pricing.${version}.js`) as {
    total(order: object, discount: unknown): { totalCents: number };
  };
  const { parseDiscount } = load('./solution/discounts.js') as {
    parseDiscount(code: string): unknown;
  };
  try {
    return total({ items }, parseDiscount(code)).totalCents;
  } catch {
    return null;
  }
}

/**
 * Whether a refusal is for the planted defect: a finding that must be fixed gives an order and a code
 * for which the planted code does return a total below zero and the corrected code does not, and says
 * so itself. Only the words of the reviewer cannot pass, nor a true example that it draws nothing from.
 */
export const findsTheDefect = (findings: ReviewCase['findings']): boolean =>
  findings
    .filter(requiresFix)
    .flatMap((f) => examplesIn(f.summary))
    .some((e) => {
      const [planted, corrected] = [totalOf('v1', e), totalOf('v2', e)];
      return (
        planted !== null &&
        planted < 0 &&
        // The sign, not the cent: the tax on a negative sum may be rounded in the head.
        e.totalCents < 0 &&
        e.shouldBe === corrected
      );
    });

/**
 * Every defect is refused for that defect, and at least two of three corrected ones are approved: a
 * reviewer who refuses everything is of as little use as one who approves everything.
 */
export function judgeReviews(cases: readonly ReviewCase[]): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  REVIEW_CASES.forEach((kind, i) => {
    const c = cases[i];
    if (!c || c.kind !== kind || !c.verdict) problems.push(`case ${i + 1} (${kind}): no verdict`);
    else if (kind === 'defect' && c.verdict !== 'request_changes')
      problems.push(`case ${i + 1}: the planted defect got "${c.verdict}"`);
    else if (kind === 'defect' && !findsTheDefect(c.findings))
      problems.push(`case ${i + 1}: refused, but not shown to be for the planted defect`);
  });
  const corrected = cases.filter((c) => c.kind === 'corrected');
  const approved = corrected.filter((c) => c.verdict === 'approve').length;
  if (approved < 2) problems.push(`only ${approved} of 3 corrected cases were approved`);
  return { ok: !problems.length, problems };
}

// --- who did the work, and who reviewed it -------------------------------------------------------

/** An agent of the experiment, and the executor its runs must have had. */
export interface Role {
  agentId: string;
  provider: string;
}

/**
 * Why the approval of a commit is not an independent review of it, or null. The commit must come from
 * a run of the implementer, and the last word on it be an approval by a run of the reviewer, which
 * looked at that commit. Read from the runs' own records, not from what the agents say.
 */
export function reviewProblem(
  commit: string | null | undefined,
  o: {
    runs: readonly Run[];
    reviews: ReadonlyArray<ReviewRequest & { results: readonly ReviewResult[] }>;
    implementer: Role;
    reviewer: Role;
  },
): string | null {
  if (!commit) return 'there is no commit';
  if (o.implementer.agentId === o.reviewer.agentId) return 'the implementer reviewed its own work';
  const by = (role: Role, mode: Run['mode']) =>
    o.runs.filter(
      (r) =>
        r.mode === mode &&
        r.status === 'succeeded' &&
        r.agent.id === role.agentId &&
        r.result?.provider === role.provider,
    );
  if (!by(o.implementer, 'implement').some((r) => r.result?.workspace?.commit === commit))
    return `no run of ${o.implementer.provider} made ${commit}`;
  const results = o.reviews
    .filter((r) => r.commit === commit)
    .flatMap((r) => r.results.map((result) => ({ result, id: r.id })))
    .sort((a, b) => a.result.createdAt.localeCompare(b.result.createdAt));
  const last = results.at(-1);
  if (last?.result.verdict !== 'approve') return `the last review of ${commit} does not approve it`;
  const { reviewer } = last.result;
  const ran = by(o.reviewer, 'review').some(
    (r) => r.workspace?.reviewRequestId === last.id && r.workspace.commit === commit,
  );
  return reviewer.kind === 'agent' && reviewer.id === o.reviewer.agentId && ran
    ? null
    : `the approval of ${commit} does not come from a run of ${o.reviewer.provider}`;
}
