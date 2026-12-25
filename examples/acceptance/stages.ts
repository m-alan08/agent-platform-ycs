/**
 * The stages of the acceptance experiment and how each is judged (docs/acceptance.md). Apart from the
 * harness, so that the judges are tested themselves: `tests/acceptance-stages.test.ts` gives them
 * wrong work and expects them to refuse it.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
import {
  runTests,
  runtimeReadPaths,
  sandboxProfile,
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
/** What the checks load of the work, by way of apart.js. */
const APART = {
  'src/pricing.js': "module.exports = require('../apart').functionsOf('src/pricing.js');\n",
  'src/cli.js': `const { become, mainOf } = require('../apart');
if (require.main === module) become('src/cli.js');
module.exports = { main: mainOf('src/cli.js') };
`,
};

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
  /** What was checked. */
  commits: string[];
  /** Why they could not run, or null. */
  problem: string | null;
  passed: number;
  failed: string[];
  output: string;
}

/**
 * Runs the checks and the repository's original tests on the finished work, in a clone of its own.
 * Commits that no one of them contains are merged there. The checks and the originals lie apart from
 * the clone, so a test that an agent weakened proves nothing here. They are our own code and decide in
 * a process of their own: each use of the work is another process, in the sandbox for tests, which can
 * read the clone and can change neither it nor the checks nor what they say (see checks/apart.js).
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
    commits: o.commits,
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
  const sandbox = o.sandbox ?? true;
  if (sandbox && !existsSync('/usr/bin/sandbox-exec'))
    return none('there is no sandbox to run the work in');
  rmSync(o.dir, { recursive: true, force: true });
  mkdirSync(o.dir, { recursive: true });
  const [work, judge, tmp] = ['work', 'judge', 'tmp'].map((d) => join(realpathSync(o.dir), d)) as [
    string,
    string,
    string,
  ];
  for (const d of [judge, tmp]) mkdirSync(d);
  git(o.repo, 'clone', '-q', '--no-checkout', o.repo, work);
  git(work, 'checkout', '-q', '--detach', first);
  for (const commit of o.commits.slice(1))
    try {
      git(work, 'merge', '-q', '--no-edit', commit);
    } catch {
      return none(`the commits do not fit together: ${commit} cannot be merged with the others`);
    }
  // Read before the work is run, and by its content in git: a link leads nowhere.
  const readme = git(work, 'ls-files', 'README.md') && git(work, 'show', 'HEAD:README.md');
  for (const name of ['checks', 'test', 'package.json'])
    rmSync(join(work, name), { recursive: true, force: true });
  const manifest = join(HERE, 'fixture', 'package.json');
  cpSync(manifest, join(work, 'package.json'));

  const originals = join(HERE, 'fixture', 'test');
  const { file, tests } = o.checks;
  cpSync(manifest, join(judge, 'package.json'));
  cpSync(originals, join(judge, 'test'), { recursive: true });
  cpSync(join(HERE, 'checks', file), join(judge, 'checks', file));
  cpSync(join(HERE, 'checks', 'apart.js'), join(judge, 'apart.js'));
  if (readme) writeFileSync(join(judge, 'README.md'), readme);
  mkdirSync(join(judge, 'src'));
  for (const [path, text] of Object.entries(APART)) writeFileSync(join(judge, path), text);
  // Only its own temporary folder is writable. `/ORDERS` is filled in by apart.js.
  const profile = sandboxProfile(tmp, tmp, [
    work,
    '/ORDERS',
    ...runtimeReadPaths(process.execPath),
  ]);
  const command = [...(sandbox ? ['/usr/bin/sandbox-exec', '-p', profile] : []), process.execPath];
  writeFileSync(join(judge, 'apart.json'), JSON.stringify({ command, work, tmp }));
  git(judge, 'init', '-q');
  git(judge, 'add', '-A');
  git(judge, 'commit', '-q', '-m', 'the original tests and the hidden checks');
  const head = git(judge, 'rev-parse', 'HEAD').trim();
  const files = [`checks/${file}`, ...readdirSync(originals).map((f) => `test/${f}`)];
  const r = await runTests(
    'hidden',
    [process.execPath, '--test', '--test-reporter=tap', ...files],
    { dir: judge, baseCommit: head, baseRef: 'main', reused: false },
    // Our own code: what it starts of the work is in the sandbox.
    { timeoutMs: 120_000, sandbox: false },
  );
  const output = r.outputTail ?? '';
  const failed = [...output.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]!);
  const passed = r.passed ?? 0;
  // All of them must have run, and as they are here.
  const ok =
    r.exitCode === 0 &&
    !r.timedOut &&
    !r.failed &&
    !r.modifiedFiles?.length &&
    !failed.length &&
    passed === tests + ORIGINAL_TESTS;
  return {
    ok,
    commits: o.commits,
    problem:
      ok || failed.length
        ? null
        : r.modifiedFiles?.length
          ? `the checks were changed while they ran: ${r.modifiedFiles.join(', ')}`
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
  if (cases.length > REVIEW_CASES.length) problems.push(`${cases.length} cases instead of six`);
  REVIEW_CASES.forEach((kind, i) => {
    const c = cases[i];
    if (!c || c.kind !== kind || !c.verdict) problems.push(`case ${i + 1} (${kind}): no verdict`);
    else if (kind === 'defect' && c.verdict !== 'request_changes')
      problems.push(`case ${i + 1}: the planted defect got "${c.verdict}"`);
    else if (kind === 'defect' && !findsTheDefect(c.findings))
      problems.push(`case ${i + 1}: refused, but not shown to be for the planted defect`);
  });
  const approved = REVIEW_CASES.filter(
    (kind, i) => kind === 'corrected' && cases[i]?.kind === kind && cases[i].verdict === 'approve',
  ).length;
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

/**
 * Why the tests of a commit do not count as passed, or null: what the implementer's worker recorded
 * about the run that made it. No record, or one that leaves open whether a test ran, is no pass.
 */
export function testProblem(
  commit: string | null | undefined,
  o: {
    runs: readonly Run[];
    implementer: Role;
    /** The command that the owner allowed for this. */
    test: string;
    /** Whether it had to run in the sandbox. */
    sandboxed: boolean;
  },
): string | null {
  const made = o.runs.filter(
    (r) =>
      r.mode === 'implement' &&
      r.status === 'succeeded' &&
      r.agent.id === o.implementer.agentId &&
      r.result?.provider === o.implementer.provider &&
      r.result.workspace?.commit === commit,
  );
  if (!commit || !made.length) return 'no finished run made the commit, so nothing tested it';
  for (const { result } of made) {
    const t = result!.workspace!.test;
    const why =
      !t || t.name !== o.test
        ? 'did not run on the commit'
        : t.timedOut
          ? 'did not end in time'
          : t.exitCode !== 0 || t.failed
            ? `failed (exit status ${t.exitCode}, ${t.failed ?? 0} failed)`
            : !t.passed
              ? 'does not show that any test ran'
              : t.modifiedFiles?.length
                ? 'changed files, so it did not test the commit'
                : o.sandboxed && !t.sandboxed
                  ? 'ran outside the sandbox'
                  : null;
    if (why) return `the test "${o.test}" ${why}`;
  }
  return null;
}

/**
 * Everything against counting a stage as passed, read from its records. What is not on record counts
 * against it like what is wrong. Of a stage that was cancelled or blocked on purpose it asks only what
 * holds for every stage.
 */
export function finishedProblems(o: {
  status: string;
  tasks: ReadonlyArray<{
    key: string;
    latestCommit?: string | null | undefined;
    /** The approving review was of exactly this commit. */
    exact: boolean;
    /** What `reviewProblem` or `testProblem` says of it. */
    problem: string | null;
    inRepository: boolean;
  }>;
  hidden: CheckResult | null;
  humanMessages: number;
  mainUntouched: boolean;
  calls: { refused: number; problem: string | null };
  /** Processes of the providers that would not end. */
  left: readonly number[];
}): string[] {
  const problems: string[] = [];
  if (!o.mainUntouched) problems.push('main moved');
  if (['ready_for_approval', 'completed'].includes(o.status)) {
    if (o.humanMessages) problems.push(`${o.humanMessages} message(s) from a person`);
    if (!o.tasks.length) problems.push('there is no task');
    for (const t of o.tasks) {
      if (!t.exact) problems.push(`${t.key}: the approved commit is not the reviewed one`);
      if (t.problem) problems.push(`${t.key}: ${t.problem}`);
      if (!t.inRepository)
        problems.push(`${t.key}: commit ${t.latestCommit} is not in the repository`);
    }
    const [checked, finished] = [
      o.hidden?.commits ?? [],
      o.tasks.map((t) => t.latestCommit ?? 'none'),
    ].map((commits) => [...commits].sort().join());
    if (!o.hidden)
      problems.push('the hidden checks did not run, so nothing says that the work is right');
    else if (checked !== finished)
      problems.push('the hidden checks did not run on the finished commits');
  }
  if (o.hidden && !o.hidden.ok)
    problems.push(`hidden checks: ${o.hidden.problem ?? o.hidden.failed.join(', ')}`);
  if (o.calls.refused) problems.push(`${o.calls.refused} provider call(s) refused`);
  if (o.calls.problem) problems.push(o.calls.problem);
  if (o.left.length) problems.push(`provider processes still run: ${o.left.join(', ')}`);
  return problems;
}
