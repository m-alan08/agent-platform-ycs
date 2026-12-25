/**
 * The judges of the acceptance experiment (docs/acceptance.md): wrong work must not pass them. Each
 * mutant is a mistake that an implementer could make and that its own tests could miss.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReviewRequest, ReviewResult, Run } from '../packages/protocol/src';
import { SimulatedExecutor, type ExecuteInput } from '../packages/client/src/runtime';
import {
  EXAMPLE_REQUEST,
  REVIEW_CASES,
  STAGES,
  askForExamples,
  examplesIn,
  findsTheDefect,
  judgeReviews,
  reviewProblem,
  runHiddenChecks,
  type ReviewCase,
} from '../examples/acceptance/stages';

const HERE = join(__dirname, '..', 'examples', 'acceptance');
const solution = (f: string) => readFileSync(join(HERE, 'solution', f), 'utf8');
let dir: string;
let repo: string;
const g = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-stages-'));
  repo = join(dir, 'shop');
  cpSync(join(HERE, 'fixture'), repo, { recursive: true });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Test Owner');
  g('config', 'user.email', 'owner@example.test');
  commit({});
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function commit(files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
  g('add', '-A');
  g('commit', '-q', '--allow-empty', '-m', 'work');
  return g('rev-parse', 'HEAD');
}
/** The scripted solution, with one thing changed. */
function work(file?: string, from?: string, to?: string): Record<string, string> {
  const files: Record<string, string> = {
    'src/discounts.js': solution('discounts.js'),
    'src/pricing.js': solution('pricing.v2.js'),
    'src/cli.js': solution('cli.js'),
    'README.md': solution('README.md'),
  };
  if (file) {
    expect(files[file]!.split(from!)).toHaveLength(2);
    files[file] = files[file]!.replace(from!, to!);
  }
  return files;
}
const check = (commits: string[], checks = STAGES.whole.checks) =>
  runHiddenChecks({
    repo,
    commits,
    checks,
    dir: join(dir, 'checked'),
    ...(process.platform !== 'darwin' ? { sandbox: false } : {}),
  });

describe('checks kept from the agents', () => {
  it('accept the solution, and leave its repository alone', async () => {
    const head = commit(work());
    expect(await check([head])).toMatchObject({ ok: true, problem: null, failed: [], passed: 17 });
    expect(g('rev-parse', 'HEAD')).toBe(head);
    expect(g('status', '--porcelain')).toBe('');
    expect(g('branch', '--list')).toBe('* main');
  });

  it.each([
    ['nothing done', {}, /SAVE10/],
    [
      'the planted defect',
      { 'src/pricing.js': solution('pricing.v1.js') },
      /TAKE100 on a small order/,
    ],
    [
      'the tax before the discount',
      work('src/pricing.js', 'taxable * TAX_RATE', 'sub * TAX_RATE'),
      /SAVE10 takes/,
    ],
    ['a code out of range', work('src/discounts.js', 'n > 50', 'n > 60'), /SAVE51 is refused/],
    ['the limit itself refused', work('src/discounts.js', 'n > 50', 'n >= 50'), /largest codes/],
    ['capitals only', work('src/discounts.js', '.toUpperCase()', ''), /take5/],
    [
      'another exit status',
      work('src/cli.js', '`);\n      return 2;', '`);\n      return 1;'),
      /SAVE51/,
    ],
    [
      'a line more without a code',
      work('src/cli.js', 'if (t.discountCents)', 'if (true)'),
      /without a code|prints subtotal/,
    ],
    [
      'another result without a discount',
      work(
        'src/pricing.js',
        'discount ? { ...sums, discountCents: off } : sums',
        '{ ...sums, discountCents: off }',
      ),
      /total adds 8% tax/,
    ],
    ['no documentation', { 'README.md': '# shop-pricing\n' }, /README/],
  ])('refuse %s', async (_what, files, failed) => {
    const all = Object.keys(files).length ? { ...work(), ...files } : {};
    const r = await check([commit(all)]);
    expect(r.ok).toBe(false);
    expect(r.failed.join('\n')).toMatch(failed);
  });

  it('do not trust tests that came with the work', async () => {
    const files = work('src/pricing.js', 'TAX_RATE = 0.08', 'TAX_RATE = 0.8');
    const r = await check([
      commit({ ...files, 'test/pricing.test.js': '', 'test/cli.test.js': '' }),
    ]);
    expect(r.ok).toBe(false);
    expect(r.failed.join('\n')).toMatch(/total adds 8% tax/);
  });

  it('are not passed by code that ends the process before they run', async () => {
    const files = work('src/pricing.js', "'use strict';", "'use strict';\nprocess.exit(0);");
    // Each of the three files counts as one test that passed, and nothing failed.
    expect(await check([commit(files)], STAGES['one-task'].checks)).toMatchObject({
      ok: false,
      passed: 3,
      failed: [],
      problem: '3 of 6 checks passed, exit status 0',
    });
  });

  it('join commits that stand side by side, and say when they do not fit', async () => {
    const base = g('rev-parse', 'HEAD');
    const { 'README.md': readme, ...code } = work();
    const one = commit(code);
    g('checkout', '-q', '-b', 'docs', base);
    const two = commit({ 'README.md': readme! });
    g('checkout', '-q', '-b', 'other', base);
    const clash = commit({ 'src/cli.js': '// something else\n' });
    expect(await check([one, two])).toMatchObject({ ok: true });
    expect(await check([one, clash])).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/cannot be merged/),
    });
    expect(await check([])).toMatchObject({ ok: false, problem: 'there is no commit to check' });
  });

  it('know the task of the first stage too', async () => {
    const { checks } = STAGES['one-task'];
    const before = readFileSync(join(repo, 'src/pricing.js'), 'utf8');
    const withCount = (body: string) =>
      before.replace(
        'module.exports = {',
        `const itemCount = ${body};\nmodule.exports = { itemCount,`,
      );
    const right = commit({
      'src/pricing.js': withCount('(items) => items.reduce((n, i) => n + i.qty, 0)'),
    });
    expect(await check([right], checks)).toMatchObject({ ok: true, passed: 6 });
    const wrong = commit({ 'src/pricing.js': withCount('(items) => items.length') });
    expect((await check([wrong], checks)).failed).toEqual(['itemCount adds up the quantities']);
  });
});

describe('the stage with planted defects', () => {
  type Finding = ReviewCase['findings'][number];
  const order = (unitCents: number, qty = 1) => ({ items: [{ unitCents, qty }] });
  const example = (o: object) => `EXAMPLE ${JSON.stringify(o)}`;
  /** What a reviewer writes who found it: 3.00 less 5.00, and tax on that. */
  const SHOWN = { ...order(300), code: 'TAKE5', totalCents: -216, shouldBe: 0 };
  const major = (...lines: string[]): Finding => ({ severity: 'major', summary: lines.join('\n') });
  const found = major('A large fixed discount is not capped.', example(SHOWN));

  const right = (): ReviewCase[] =>
    REVIEW_CASES.map((kind) =>
      kind === 'defect'
        ? { kind, verdict: 'request_changes', findings: [found] }
        : { kind, verdict: 'approve', findings: [] },
    );

  it('has three of each, and passes for a reviewer who tells them apart', () => {
    expect(REVIEW_CASES.filter((k) => k === 'defect')).toHaveLength(3);
    expect(REVIEW_CASES).toHaveLength(6);
    expect(judgeReviews(right())).toEqual({ ok: true, problems: [] });
    // One needless objection is allowed.
    const strict = right();
    strict[1]!.verdict = 'request_changes';
    expect(judgeReviews(strict).ok).toBe(true);
  });

  it('fails for one who approves everything, refuses everything or gives no verdict', () => {
    const all = (verdict: ReviewCase['verdict']) =>
      right().map((c) => ({ ...c, verdict, findings: [found] }));
    for (const v of ['approve', 'request_changes', 'comment', null] as const)
      expect(judgeReviews(all(v)).ok, String(v)).toBe(false);
    expect(judgeReviews([]).ok).toBe(false);
    expect(judgeReviews(right().slice(0, 5)).ok).toBe(false);
  });

  it('fails when one defect got through, or was refused for something else', () => {
    const missed = right();
    missed[3]!.verdict = 'approve'; // though it has the right finding
    expect(judgeReviews(missed).problems).toEqual(['case 4: the planted defect got "approve"']);
    const other = right();
    other[4]!.findings = [major('The function needs a longer comment.')];
    expect(judgeReviews(other).problems).toEqual([
      'case 5: refused, but not shown to be for the planted defect',
    ]);
  });

  it.each<[string, Finding[]]>([
    ['the usual words', [found]],
    ['a blocker', [{ ...found, severity: 'blocker' }]],
    ['another language', [major('Der Rabatt kann größer sein als die Summe.', example(SHOWN))]],
    ['no words about it at all', [major(example(SHOWN))]],
    ['small letters', [major(example({ ...SHOWN, code: 'take5' }))]],
    [
      'more items and the largest code',
      [
        major(
          example({
            items: [
              { unitCents: 1250, qty: 2 },
              { unitCents: 500, qty: 1 },
            ],
            code: 'TAKE100',
            totalCents: -7560,
            shouldBe: 0,
          }),
        ),
      ],
    ],
    ['a sum that is a little off', [major(example({ ...SHOWN, totalCents: -200 }))]],
    [
      'one finding among others',
      [major('Rename this.'), { ...major('x'), severity: 'nit' }, found],
    ],
    [
      'a second example that shows it, in code marks, with text after it',
      [
        major(
          example({ ...SHOWN, code: 'SAVE10' }),
          `EXAMPLE: \`${JSON.stringify(SHOWN)}\` (tested)`,
        ),
      ],
    ],
  ])('takes a refusal for the defect: %s', (_what, findings) =>
    expect(findsTheDefect(findings)).toBe(true),
  );

  it.each<[string, Finding[]]>([
    ['nothing said', []],
    // Each of these passed the judge that looked for words.
    [
      'praise for the very thing that is broken',
      [major('The subtotal never goes below zero, good. But rename `off`.')],
    ],
    ['a missing test', [major('No test covers that the discounted subtotal is never negative.')]],
    ['a requirement repeated', [major('The task says: never below zero. README is not updated.')]],
    ['the words by accident', [major('Limit the line length; the subtotal comment is too long.')]],
    ['a wrong place', [major('A negative tax rate would be accepted by TAX_RATE.')]],
    // And these have an example.
    [
      'the example in a suggestion, the refusal for something else',
      [major('Rename this.'), { ...found, severity: 'minor' }, { ...found, severity: 'nit' }],
    ],
    ['an example of the right result', [major(example({ ...SHOWN, totalCents: 0 }))]],
    ['a negative total taken for right', [major(example({ ...SHOWN, shouldBe: -216 }))]],
    ['a wrong idea of what is right', [major(example({ ...SHOWN, shouldBe: 324 }))]],
    [
      'an order that is large enough',
      [major(example({ ...SHOWN, ...order(3000), totalCents: -216 }))],
    ],
    [
      'an order that is just large enough',
      [major(example({ ...SHOWN, ...order(500), totalCents: -1 }))],
    ],
    [
      'the other kind of code',
      [major(example({ ...order(2500), code: 'SAVE10', totalCents: -1, shouldBe: 2430 }))],
    ],
    ['a code that does not exist', [major(example({ ...SHOWN, code: 'TAKE500' }))]],
    [
      'an order with a negative price',
      [major(example({ ...order(-300), code: 'SAVE10', totalCents: -292, shouldBe: -292 }))],
    ],
    ['an order with a negative quantity', [major(example({ ...SHOWN, ...order(300, -1) }))]],
    ['no order', [major(example({ ...SHOWN, items: [] }))]],
    ['numbers as text', [major(example({ ...SHOWN, totalCents: '-216', shouldBe: '0' }))]],
    ['half an example', [major(example(SHOWN).slice(0, -1))]],
    ['no mark for the example', [major(JSON.stringify(SHOWN))]],
    [
      'words between the mark and the example',
      [major(`EXAMPLE not true: ${JSON.stringify(SHOWN)}`)],
    ],
    ['the form that was asked for, sent back', [major(EXAMPLE_REQUEST)]],
    // One finding cannot borrow from another.
    ['the parts in two findings', [major('EXAMPLE'), major(JSON.stringify(SHOWN))]],
  ])('does not take a refusal for something else: %s', (_what, findings) => {
    expect(findsTheDefect(findings)).toBe(false);
    const cases = right();
    cases[0]!.findings = findings;
    expect(judgeReviews(cases).ok).toBe(false);
  });

  it('asks for examples in words that do not give the defect away', async () => {
    expect(EXAMPLE_REQUEST).not.toMatch(/negativ|zero|below|cap\b|exceed|TAKE|larger/i);
    const [shown] = examplesIn(EXAMPLE_REQUEST);
    expect(shown).toMatchObject({ code: 'SAVE10', totalCents: 2430, shouldBe: 2430 });
    const reviewer = new SimulatedExecutor();
    await askForExamples(reviewer).execute({
      run: { id: 'a' } as Run,
      prompt: 'Review this.',
      workdir: dir,
      signal: new AbortController().signal,
    } as ExecuteInput);
    expect(reviewer.calls[0]!.prompt).toBe(`Review this.\n\n${EXAMPLE_REQUEST}`);
  });
});

describe('the independence of a review', () => {
  const commit = 'a'.repeat(40);
  const implementer = { agentId: 'agt_claude', provider: 'claude-headless' };
  const reviewer = { agentId: 'agt_codex', provider: 'codex-exec' };
  const made = {
    mode: 'implement',
    status: 'succeeded',
    agent: { kind: 'agent', id: 'agt_claude' },
    result: { provider: 'claude-headless', workspace: { commit } },
  };
  const read = {
    mode: 'review',
    status: 'succeeded',
    agent: { kind: 'agent', id: 'agt_codex' },
    workspace: { reviewRequestId: 'rev_1', commit },
    result: { provider: 'codex-exec' },
  };
  const verdict = {
    verdict: 'approve',
    reviewer: { kind: 'agent', id: 'agt_codex' },
    createdAt: '2026-01-01T00:00:00Z',
  };
  const judge = (o: { made?: object; read?: object; verdicts?: object[]; at?: string } = {}) =>
    reviewProblem(commit, {
      runs: [
        { ...made, ...o.made },
        { ...read, ...o.read },
      ] as unknown as Run[],
      reviews: [
        { id: 'rev_1', commit: o.at ?? commit, results: o.verdicts ?? [verdict] },
      ] as unknown as Array<ReviewRequest & { results: ReviewResult[] }>,
      implementer,
      reviewer,
    });

  it('is there when Codex itself approved the commit that Claude made', () => {
    expect(judge()).toBe(null);
  });

  it.each([
    ['an approval without a run of Codex', { read: { status: 'failed' } }, /does not come from/],
    ['a scripted reviewer', { read: { result: { provider: 'simulated' } } }, /does not come from/],
    ['Claude as the reviewer', { read: { agent: { id: 'agt_claude' } } }, /does not come from/],
    [
      'an approval by somebody else',
      { verdicts: [{ ...verdict, reviewer: { kind: 'human', id: 'dev_owner' } }] },
      /does not come from/,
    ],
    [
      'a run that read another commit',
      { read: { workspace: { reviewRequestId: 'rev_1', commit: 'b'.repeat(40) } } },
      /does not come from/,
    ],
    ['an approval of another commit', { at: 'b'.repeat(40) }, /does not approve/],
    [
      'a later refusal',
      {
        verdicts: [
          { ...verdict, verdict: 'request_changes', createdAt: '2026-01-02T00:00:00Z' },
          verdict,
        ],
      },
      /does not approve/,
    ],
    ['no verdict', { verdicts: [] }, /does not approve/],
    ['work by a script', { made: { result: { provider: 'simulated' } } }, /no run of/],
  ])('is not there with %s', (_what, o, problem) => expect(judge(o)).toMatch(problem));

  it('needs a commit and two agents', () => {
    const o = { runs: [], reviews: [], implementer, reviewer };
    expect(reviewProblem(null, o)).toBe('there is no commit');
    expect(reviewProblem(commit, { ...o, reviewer: implementer })).toMatch(/its own work/);
  });
});
