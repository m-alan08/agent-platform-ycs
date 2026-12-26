/** The practice repository: works as it is, goes back to its start, and never resets another one. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FILES, ROUNDS, make, reset } from '../scripts/practice-repo.mjs';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'ycs-practice-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.test'];

it('has tests of its own that pass, and rounds of both kinds', () => {
  const shop = join(dir, 'shop');
  make(shop);
  execFileSync(process.execPath, ['--test'], { cwd: shop, env: { PATH: process.env.PATH } });
  expect(g(shop, 'status', '--porcelain')).toBe('');
  expect(new Set(ROUNDS.map((r) => r.clash))).toEqual(new Set([true, false]));
  expect(() => make(shop)).toThrow('not empty');
});

it('goes back to its start, here and on the server', () => {
  const shop = join(dir, 'shop');
  const origin = join(dir, 'origin.git');
  make(shop);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  g(shop, 'remote', 'add', 'origin', origin);
  writeFileSync(join(shop, 'src/price.js'), 'broken\n');
  g(shop, ...who, 'commit', '-qam', 'A round');
  g(shop, 'push', '-q', 'origin', 'main', 'main:agentycs/cht_1', 'main:somebody');
  writeFileSync(join(shop, 'left-over.txt'), 'x');
  expect(reset(shop, { push: true })).toEqual(['refs/heads/agentycs/cht_1']);
  expect(readFileSync(join(shop, 'src/price.js'), 'utf8')).toBe(FILES['src/price.js']);
  expect(existsSync(join(shop, 'left-over.txt'))).toBe(false);
  expect(g(origin, 'rev-parse', 'main')).toBe(g(shop, 'rev-parse', 'start'));
  // A branch that no chat made is somebody's.
  expect(g(origin, 'branch', '--list', '--format=%(refname:short)').split('\n')).toEqual([
    'main',
    'somebody',
  ]);
});

it('leaves every other repository alone', () => {
  g(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'mine.txt'), 'work\n');
  g(dir, 'add', '-A');
  g(dir, ...who, 'commit', '-qm', 'Mine');
  g(dir, 'tag', 'start');
  writeFileSync(join(dir, 'mine.txt'), 'not yet committed\n');
  expect(() => reset(dir, { push: true })).toThrow('not a practice repository');
  expect(readFileSync(join(dir, 'mine.txt'), 'utf8')).toBe('not yet committed\n');
});
