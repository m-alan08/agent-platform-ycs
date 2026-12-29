/** The AIs of one computer are a program each, and share the copies of its repositories. */
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type FakeGithub, startFakeGithub } from '../packages/backend/test/fake-github';

let gh: FakeGithub;
let dir: string;
let token: object;
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-together-'));
  gh = await startFakeGithub();
  const repo = gh.repo('acme/shop', { adam: 'admin' });
  gh.serve(repo, join(dir, 'github.git'));
  const seed = join(dir, 'seed');
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  g(seed, 'config', 'user.name', 'Test Owner');
  g(seed, 'config', 'user.email', 'owner@example.test');
  for (let i = 0; i < 300; i++) writeFileSync(join(seed, `${i}.txt`), `${i}\n`);
  g(seed, 'add', '-A');
  g(seed, 'commit', '-q', '-m', 'initial');
  g(seed, 'push', '-q', repo.dir!, 'main');
  token = {
    ...{
      url: `${gh.url}/acme/shop.git`,
      token: gh.readToken(repo),
      branch: 'x',
      defaultBranch: 'main',
    },
    author: { name: 'adam', email: 'adam@example.test' },
  };
});
afterEach(async () => {
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A program of its own that brings the copy up to date `times` times. */
const program = (n: number, times = 1) =>
  new Promise<string>((done) => {
    const file = join(dir, `one-${n}.ts`);
    const src = (f: string) =>
      JSON.stringify(join(import.meta.dirname, '../packages/client/src/runtime', `${f}.ts`));
    writeFileSync(
      file,
      `import { cloneRepository } from ${src('push')};
       import { setRepoAllowlistFile } from ${src('repo')};
       setRepoAllowlistFile(${JSON.stringify(join(dir, `list-${n}.json`))});
       void (async () => {
         for (let i = 0; i < ${times}; i++)
           await cloneRepository('p', 'shop', ${JSON.stringify(token)} as never, ${JSON.stringify(join(dir, 'home'))});
         console.log('good');
       })().catch((e) => console.log(e.message));`,
    );
    execFile(
      process.execPath,
      ['--import', 'tsx', file],
      { cwd: join(import.meta.dirname, '..') },
      (_, out, err) => done(out.trim() || err),
    );
  });

it('four programs that want the same copy at once all get it whole', async () => {
  expect(await Promise.all([1, 2, 3, 4].map((n) => program(n, 3)))).toEqual(Array(4).fill('good'));
  const [clone] = readdirSync(join(dir, 'home'), { withFileTypes: true }).filter((x) =>
    x.isDirectory(),
  );
  const path = join(dir, 'home', clone!.name);
  expect(g(path, 'status', '--porcelain')).toBe('');
  expect(readdirSync(path)).toHaveLength(301);
}, 60_000);

it('is brought up to date without a filter, as nobody is asked about it', async () => {
  expect(await program(1)).toBe('good');
  const [clone] = readdirSync(join(dir, 'home'), { withFileTypes: true }).filter((x) =>
    x.isDirectory(),
  );
  const path = join(dir, 'home', clone!.name);
  g(path, 'config', 'filter.other.smudge', `sh -c 'touch "${join(dir, 'ran')}"; cat'`);
  const seed = join(dir, 'seed');
  writeFileSync(join(seed, '.gitattributes'), '1.txt filter=other\n');
  writeFileSync(join(seed, '1.txt'), 'new\n');
  g(seed, 'add', '-A');
  g(seed, 'commit', '-q', '-m', 'more');
  g(seed, 'push', '-q', join(dir, 'github.git'), 'main');
  expect(await program(2)).toBe('good');
  expect(readFileSync(join(path, '1.txt'), 'utf8')).toBe('new\n');
  expect(existsSync(join(dir, 'ran'))).toBe(false);
}, 60_000);

it('goes on where a program ended in the middle of git', async () => {
  expect(await program(1)).toBe('good');
  const name = readdirSync(join(dir, 'home'), { withFileTypes: true }).find((x) =>
    x.isDirectory(),
  )!;
  const git = join(dir, 'home', name.name, '.git');
  const left = ['config.lock', 'index.lock'].map((f) => join(git, f));
  const old = new Date(Date.now() - 3_600_000);
  for (const f of left) {
    writeFileSync(f, '');
    utimesSync(f, old, old);
  }
  utimesSync(join(git, 'ycs-ready'), old, old);
  expect(await program(2)).toBe('good');
  expect(left.filter((f) => existsSync(f))).toEqual([]);
}, 60_000);
