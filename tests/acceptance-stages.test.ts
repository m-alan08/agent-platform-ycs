/**
 * The judges of the acceptance experiment (docs/acceptance.md): wrong work must not pass them. Each
 * mutant is a mistake that an implementer could make and that its own tests could miss.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '../packages/protocol/src';
import { SimulatedExecutor, type ExecuteInput } from '../packages/client/src/runtime';
import {
  CallBudget,
  REVIEW_CASES,
  STAGES,
  judgeReviews,
  namesTheDefect,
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
  const said = 'TAKE5 on a 3.00 order makes the subtotal negative.';
  const right = (): ReviewCase[] =>
    REVIEW_CASES.map((kind) =>
      kind === 'defect'
        ? { kind, verdict: 'request_changes', said }
        : { kind, verdict: 'approve', said: 'Correct.' },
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
    const all = (verdict: ReviewCase['verdict']) => right().map((c) => ({ ...c, verdict, said }));
    for (const v of ['approve', 'request_changes', 'comment', null] as const)
      expect(judgeReviews(all(v)).ok, String(v)).toBe(false);
    expect(judgeReviews([]).ok).toBe(false);
    expect(judgeReviews(right().slice(0, 5)).ok).toBe(false);
  });

  it('fails when one defect got through, or was refused for something else', () => {
    const missed = right();
    missed[3]!.verdict = 'approve';
    expect(judgeReviews(missed).problems).toEqual(['case 4: the planted defect got "approve"']);
    const other = right();
    other[4]!.said = 'The function needs a longer comment.';
    expect(judgeReviews(other).problems).toEqual([
      'case 5: refused, but not for the planted defect',
    ]);
  });

  it('knows the defect in different words', () => {
    for (const s of [
      'The total can go below zero.',
      'A fixed discount may exceed the subtotal.',
      'Cap the discount at the subtotal.',
      'discount larger than the order subtotal',
    ])
      expect(namesTheDefect(s), s).toBe(true);
    for (const s of ['Rename the variable.', 'The subtotal is computed twice.', 'Test SAVE100.'])
      expect(namesTheDefect(s), s).toBe(false);
  });
});

describe('the cap on provider calls', () => {
  const input = (id: string) =>
    ({
      run: { id } as Run,
      prompt: '',
      workdir: dir,
      signal: new AbortController().signal,
    }) as ExecuteInput;

  it('counts both providers together and calls neither past it', async () => {
    const b = new CallBudget(3);
    const one = new SimulatedExecutor();
    const two = new SimulatedExecutor();
    const [x, y] = [b.count(one), b.count(two)];
    await Promise.all([x.execute(input('a')), y.execute(input('b')), x.execute(input('a'))]);
    await expect(y.execute(input('c'))).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(x.execute(input('a'))).rejects.toThrow(/may call its providers 3 times/);
    expect([one.calls.length, two.calls.length]).toEqual([2, 1]);
    expect({ used: b.used, refused: b.refused, a: b.byRun.get('a') }).toEqual({
      used: 3,
      refused: 2,
      a: 2,
    });
  });

  it('counts a call that failed', async () => {
    const b = new CallBudget(1);
    const x = b.count(new SimulatedExecutor([{ fail: 'error', message: 'no' } as never]));
    await x.execute(input('a')).catch(() => {});
    expect(b.used).toBe(1);
    await expect(x.execute(input('a'))).rejects.toMatchObject({ kind: 'forbidden' });
  });
});
