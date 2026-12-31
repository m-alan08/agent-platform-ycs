import { describe, expect, it } from 'vitest';
import { BranchName, RunWorkspace } from '../src';

describe('branch names', () => {
  it.each([
    'main',
    'feat/core-platform',
    'ycs/run_01jf3k',
    'release-1.2',
    'v1.0.x',
    'fix/#12+more',
    'ann@work',
    'HEAD',
    'a'.repeat(200),
  ])('takes %s', (name) => {
    expect(BranchName.safeParse(name).success).toBe(true);
  });

  // Git reads a name that begins with "-" as an option, and "a..b" or "@{-1}" as something else
  // than one branch. None of these is a branch name to git either.
  it.each([
    '-x',
    '--upload-pack=touch /tmp/x',
    '--orphan',
    'a..b',
    '@{-1}',
    'main@{1}',
    '@',
    '.hidden',
    'a/.b',
    'a//b',
    '/a',
    'a/',
    'a.',
    'a.lock',
    'a.lock/b',
    'a b',
    'a\tb',
    'a\u0000b',
    'a\u007fb',
    'a~1',
    'a^',
    'a:b',
    'a?',
    'a*',
    'a[b',
    'a\\b',
    '',
  ])('refuses %j', (name) => {
    expect(BranchName.safeParse(name).success).toBe(false);
  });

  it('holds for the branch a run starts from', () => {
    const ws = { repository: 'demo', scope: ['src/'] };
    expect(RunWorkspace.safeParse({ ...ws, baseRef: 'main' }).success).toBe(true);
    expect(RunWorkspace.safeParse({ ...ws, baseRef: '--help' }).success).toBe(false);
  });
});
