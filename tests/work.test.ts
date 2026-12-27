/** Which lines were changed, and whether git can merge the two: always held against git itself. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certainClashes } from '../packages/protocol/src';
import { workOf } from '../packages/client/src/runtime';

let dir: string;
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const put = (tree: string, file: string, text: string) => writeFileSync(join(tree, file), text);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const [A, B] = ['a', 'b'].map((n) => () => join(dir, n)) as [() => string, () => string];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-work-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'T');
  g(repo, 'config', 'user.email', 't@example.test');
  put(repo, 'a.txt', `${lines(12).join('\n')}\n`);
  put(repo, 'b c ü.txt', 'one\ntwo\n');
  put(repo, '.gitignore', 'secret.txt\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'base');
  for (const t of [A(), B()]) g(repo, 'worktree', 'add', '-q', '-b', t.slice(-1), t);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fresh = () => {
  for (const t of [A(), B()]) {
    g(t, 'reset', '-q', '--hard', 'main');
    g(t, 'clean', '-qfdx');
  }
};
const both = async () => certainClashes(await workOf(A(), 'main'), await workOf(B(), 'main'));
/** What git says when both are committed. */
const gitSays = () => {
  for (const t of [A(), B()]) {
    g(t, 'add', '-A');
    g(t, 'commit', '-q', '--allow-empty', '-m', 'x');
  }
  try {
    g(join(dir, 'repo'), 'merge-tree', '--write-tree', 'a', 'b');
    return false;
  } catch (e) {
    if ((e as { status: number }).status !== 1) throw e;
    return true;
  }
};

describe('what an AI has changed so far', () => {
  it('is seen in every state of a file, without its text', async () => {
    fresh();
    put(A(), 'a.txt', `${['new', ...lines(12).slice(1)].join('\n')}\n`);
    g(A(), 'commit', '-qam', 'one');
    rmSync(join(A(), 'b c ü.txt'));
    put(A(), 'staged.txt', 'x\ny\n');
    g(A(), 'add', 'staged.txt');
    put(A(), 'plain.txt', 'my words\n');
    put(A(), 'secret.txt', 'ignored\n');
    put(A(), 'AGENTS.md', 'not for others\n');
    const work = await workOf(A(), 'main');
    expect(work.map((f) => [f.path, !!f.from, !!f.gone, f.lines])).toEqual([
      ['a.txt', true, false, 2],
      ['b c ü.txt', true, true, 2],
      ['plain.txt', false, false, 1],
      ['staged.txt', false, false, 2],
    ]);
    expect(JSON.stringify(work)).not.toMatch(/my words|new|line 1/);
  });

  it('lines that look like the head of a diff are lines', async () => {
    fresh();
    put(A(), 'a.txt', `${['--- a/x.txt', '@@ -1 +1 @@', ...lines(12).slice(2)].join('\n')}\n`);
    expect(await workOf(A(), 'main')).toMatchObject([{ path: 'a.txt', lines: 4 }]);
  });
});

describe('whether git can merge the two', () => {
  it('says what git says, for changes of every kind and distance', async () => {
    let seed = 7;
    const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const seen = { yes: 0, no: 0 };
    const change = () => {
      const l = lines(12);
      for (let i = 0; i <= r(2); i++) {
        const text = Array.from({ length: r(3) }, () => `new ${r(2)}`);
        l.splice(r(12), r(3), ...text);
      }
      return l.map((x) => `${x}\n`).join('');
    };
    for (let i = 0; i < 60; i++) {
      fresh();
      const [a, b] = [change(), change()];
      put(A(), 'a.txt', a);
      put(B(), 'a.txt', b);
      const said = (await both()).length > 0;
      const is = gitSays();
      // Never a clash that is none. One that is missed only shows as a line, as before.
      expect({ i, a, b, said: said && !is }).toEqual({ i, a, b, said: false });
      if (is) seen[said ? 'yes' : 'no'] += 1;
    }
    expect(seen.yes).toBeGreaterThan(12);
    expect(seen.no).toBe(0);
  }, 60_000);

  it.each([
    ['one deletes what the other changes', () => rmSync(join(A(), 'a.txt')), 'a.txt', true],
    ['both make the same file', () => put(A(), 'n.txt', 'one\n'), 'n.txt', true],
    ['one moves what the other changes', () => g(A(), 'mv', 'a.txt', 'm.txt'), 'a.txt', false],
  ])('%s', async (_, first, file, clash) => {
    fresh();
    first();
    put(B(), file, `${['two', ...lines(12).slice(1)].join('\n')}\n`);
    expect(await both()).toEqual(clash ? [file] : []);
    expect(gitSays()).toBe(clash);
  });
});
