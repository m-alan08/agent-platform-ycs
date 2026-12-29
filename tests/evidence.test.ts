/**
 * Workspace evidence consistency (1.9.2): every internally contradictory report is refused, and
 * every shape the real worker produces is accepted. Unit-level; the boundary behaviour is in
 * tests/autonomy.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROTECTED_PATHS } from '../packages/protocol/src';
import { pathInScope, workspaceEvidenceProblem } from '../packages/backend/src/services/evidence';
import { inScope } from '../packages/client/src/runtime/repo';

const sha = (c: string) => c.repeat(40);
const files = (n: number, dir = 'src') => Array.from({ length: n }, (_, i) => `${dir}/f${i}.js`);
const run = { scope: ['src/', 'test/'], protectedPaths: [...DEFAULT_PROTECTED_PATHS] };
const ws = (o: Record<string, unknown>) =>
  ({ baseCommit: sha('a'), diffStat: '', scopeViolations: [], ...o }) as never;
const check = (checked: number, hits: string[] = [], hitsTotal = hits.length) => ({
  protectedCheck: { checked, hits, hitsTotal },
});

describe('accepted: what the real worker produces', () => {
  it.each([
    ['a small commit', ws({ commit: sha('b'), changedFiles: files(3), ...check(3) })],
    [
      'the 2,000-path boundary (500 listed)',
      ws({ commit: sha('b'), changedFiles: files(500), changedFilesTotal: 2000, ...check(2000) }),
    ],
    [
      'a protected hit, nothing committed',
      ws({ changedFiles: ['src/a.js', 'src/package.json'], ...check(2, ['src/package.json']) }),
    ],
    [
      'a protected hit past the listed 500, nothing committed',
      ws({ changedFiles: files(500), changedFilesTotal: 501, ...check(501, ['src/zz/.npmrc']) }),
    ],
    [
      'scope violations, nothing committed',
      ws({ changedFiles: ['src/a.js', 'docs/x.md'], scopeViolations: ['docs/x.md'], ...check(2) }),
    ],
    [
      'planted agent configuration (no check: refused before staging)',
      ws({ changedFiles: ['src/CLAUDE.md'], scopeViolations: ['src/CLAUDE.md'] }),
    ],
    [
      'over the change limit, nothing committed',
      ws({
        changedFiles: files(500),
        changedFilesTotal: 2001,
        changeLimitExceeded: true,
        ...check(2001),
      }),
    ],
    ['no change at all', ws({ changedFiles: [], ...check(0) })],
  ])('%s', (_name, w) => expect(workspaceEvidenceProblem(w, run)).toBeNull());
});

describe('refused: evidence that contradicts itself or the run', () => {
  it.each([
    [
      '500 listed, total 1 (Codex)',
      ws({ commit: sha('b'), changedFiles: files(500), changedFilesTotal: 1, ...check(1) }),
      'must exceed',
    ],
    [
      'a total with a short list',
      ws({ commit: sha('b'), changedFiles: files(10), changedFilesTotal: 900, ...check(900) }),
      'exactly 500',
    ],
    [
      'a duplicated path',
      ws({ commit: sha('b'), changedFiles: ['src/a.js', 'src/a.js'], ...check(2) }),
      'twice',
    ],
    [
      'a check over fewer paths',
      ws({ commit: sha('b'), changedFiles: files(500), changedFilesTotal: 900, ...check(500) }),
      'covered 500 of 900',
    ],
    [
      'a check over more paths',
      ws({ commit: sha('b'), changedFiles: files(3), ...check(9) }),
      'covered 9 of 3',
    ],
    [
      'more hits than checked',
      ws({ changedFiles: ['src/package.json'], ...check(1, ['src/package.json'], 2) }),
      'hits among',
    ],
    [
      'hits listed short of the total',
      ws({ changedFiles: files(500), changedFilesTotal: 600, ...check(600, [], 3) }),
      'lists 0 of 3',
    ],
    [
      'a hit that is not protected',
      ws({ changedFiles: ['src/a.js'], ...check(1, ['src/a.js']) }),
      'not protected',
    ],
    [
      'a listed protected path missing from the check',
      ws({ commit: sha('b'), changedFiles: ['src/a.js', 'src/package.json'], ...check(2) }),
      'counted 0',
    ],
    [
      'a hit outside a complete list',
      ws({ changedFiles: ['src/a.js'], ...check(1, ['src/.npmrc']) }),
      'not among the changed',
    ],
    [
      'a violation outside a complete list',
      ws({ changedFiles: ['src/a.js'], scopeViolations: ['docs/x.md'], ...check(1) }),
      'not among the changed',
    ],
    [
      'more violations than changes',
      ws({
        changedFiles: ['src/a.js'],
        scopeViolations: files(500, 'docs'),
        scopeViolationsTotal: 501,
        ...check(1),
      }),
      'scope violations among',
    ],
    [
      'a commit with no changes',
      ws({ commit: sha('b'), changedFiles: [], diffStat: ' a.js | 1 +', ...check(0) }),
      'no changed paths',
    ],
    [
      'a commit over the limit',
      ws({ commit: sha('b'), changedFiles: files(500), changedFilesTotal: 2001, ...check(2001) }),
      'the limit is 2000',
    ],
    [
      'a commit despite violations',
      ws({
        commit: sha('b'),
        changedFiles: ['src/a.js', 'docs/x.md'],
        scopeViolations: ['docs/x.md'],
        ...check(2),
      }),
      'despite scope',
    ],
    [
      'a commit despite protected hits',
      ws({
        commit: sha('b'),
        changedFiles: ['src/package.json'],
        ...check(1, ['src/package.json']),
      }),
      'despite protected',
    ],
    [
      'a commit without the check',
      ws({ commit: sha('b'), changedFiles: ['src/a.js'] }),
      'without the protected-path check',
    ],
    [
      'a commit outside the run scope',
      ws({ commit: sha('b'), changedFiles: ['lib/a.js'], ...check(1) }),
      "outside the run's scope",
    ],
  ])('%s', (_name, w, why) => expect(workspaceEvidenceProblem(w, run)).toContain(why));

  it('a commit that takes back all that was saved before is one without a change to show', () =>
    expect(
      workspaceEvidenceProblem(
        ws({ commit: sha('b'), changedFiles: [], diffStat: '', ...check(0) }),
        run,
      ),
    ).toBeNull());

  it('an empty run scope (the worker commits nothing then) refuses any commit', () => {
    const w = ws({ commit: sha('b'), changedFiles: ['src/a.js'], ...check(1) });
    expect(workspaceEvidenceProblem(w, { ...run, scope: [] })).toContain("outside the run's scope");
  });
});

describe("the server's scope rule is the worker's", () => {
  const scopes = [['src/'], ['src/a.js'], ['./src/', 'README.md'], ['src'], ['a/b/']];
  const paths = [
    'src/a.js',
    'src',
    'srcx/a.js',
    './src/a.js',
    'README.md',
    'a/b/c',
    'a/bc',
    'src/../x',
  ];
  it.each(scopes)('scope %j', (...scope) => {
    for (const p of paths) expect([p, pathInScope(p, scope)]).toEqual([p, inScope(p, scope)]);
  });
});
