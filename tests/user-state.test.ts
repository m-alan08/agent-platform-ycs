/**
 * No test may reach the settings of the person who runs it. These look at where a file would be
 * written, and write only once it is known to be somewhere else.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, expect, it } from 'vitest';
import { setTrustFileForTests, trustFile } from '../packages/client/src/node';
import {
  agreedFile,
  allowRepository,
  consentFile,
  followFolder,
  loadAllowlist,
  repoAllowlistFile,
  setConsentFile,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';

const REAL = join(userInfo().homedir, '.config', 'ycs');
const within = (folder: string, path: string) => relative(folder, path).split(sep)[0] !== '..';
const files = () => [
  trustFile(),
  consentFile(),
  agreedFile(),
  followFolder('claude'),
  repoAllowlistFile(),
];

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-user-state-test-')));
let undone!: () => void;
const afterItsEnd = new Promise<void>((done) => (undone = done));
let late: Promise<string[]> | undefined;

// As most tests that have files of their own put them away.
afterEach(() => {
  setTrustFileForTests(null);
  setConsentFile(null);
  setRepoAllowlistFile(null);
  undone();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// `fails`: it is meant to reach its time limit, in the middle of setting up.
it.fails(
  'ends a test that takes too long',
  async () => {
    setTrustFileForTests(join(dir, 'trusted-servers.json'));
    setConsentFile(join(dir, 'runtime-consent.json'));
    setRepoAllowlistFile(join(dir, 'repositories.json'));
    late = afterItsEnd.then(async () => {
      const found = files();
      if (found.some((f) => within(REAL, f))) return found;
      const repo = join(dir, 'repo');
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args]);
      git('init', '-q', '-b', 'main', repo);
      git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'Start');
      await allowRepository('late', repo);
      return found;
    });
    await late;
  },
  50,
);

it('keeps what that test still does away from the real settings', async () => {
  const found = await late!;
  expect(found).toHaveLength(5);
  expect(found.filter((f) => within(REAL, f))).toEqual([]);
  // It did write, to where every test without a file of its own does.
  expect(found).toContain(repoAllowlistFile());
  expect(existsSync(repoAllowlistFile())).toBe(true);
  expect(Object.keys(loadAllowlist().repositories)).toEqual(['late']);
});

it('gives a stand-in computer settings in its own home', async () => {
  const src = (file: string) =>
    JSON.stringify(pathToFileURL(join(__dirname, '../packages/client/src', file)).href);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      ...['--import', 'tsx', '--import', join(__dirname, 'setup/own-home.ts')],
      ...['--input-type=module', '-e'],
      `const [n, r] = await Promise.all([import(${src('node.ts')}), import(${src('runtime/index.ts')})]);
       console.log(JSON.stringify([n.trustFile(), r.consentFile(), r.agreedFile(), r.followFolder('claude'), r.repoAllowlistFile()]));`,
    ],
    // As fake-docker.mjs starts it.
    { cwd: join(__dirname, '../packages/client'), env: { HOME: dir, PATH: process.env.PATH } },
  );
  const found = JSON.parse(stdout) as string[];
  expect(found).toHaveLength(5);
  expect(found.filter((f) => !within(dir, f))).toEqual([]);
});
