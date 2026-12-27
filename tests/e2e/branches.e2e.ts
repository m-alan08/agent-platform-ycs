/**
 * A chat's changes become a pull request with one click (1.16.0), in real Chrome against an ISOLATED
 * backend, with the real worker, a stand-in AI and a stand-in GitHub that has a real git server. The
 * dashboard must already run (default http://127.0.0.1:3317). Usage: pnpm test:e2e:branches.
 * YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { type FakeRepo, signIn, startFakeGithub } from '../../packages/backend/test/fake-github';
import { YcsClient } from '../../packages/client/src/index';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-branches-'));
const gh = await startFakeGithub();
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  managedRuns: 'on',
  ...gh.options(base),
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const stop = new AbortController();
const workers: Promise<unknown>[] = [];
setRepoAllowlistFile(join(dir, 'repositories.json'));

/** A repository, its founder, and their AI on a computer that is on. */
async function team(name: string, isPrivate: boolean) {
  const repo = gh.repo(`${name}/shop`, { [name]: 'admin' }, { private: isPrivate });
  gh.serve(repo, join(dir, `${name}.git`));
  const clone = join(dir, name);
  git(dir, 'clone', '-q', repo.dir!, clone);
  writeFileSync(join(clone, 'a.txt'), 'one\n');
  git(clone, 'config', 'user.name', 'T');
  git(clone, 'config', 'user.email', 't@example.test');
  git(clone, 'checkout', '-q', '-B', 'main');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-q', '-m', 'initial');
  git(clone, 'push', '-q', 'origin', 'main');
  git(clone, 'remote', 'set-url', 'origin', `https://github.com/${name}/shop.git`);
  const first = await signIn(origin, name);
  const baseUrl = `${origin}/v1`;
  const { token } = await new YcsClient({ baseUrl, token: first.setupToken! }).connectRepo({
    repoId: repo.id,
  });
  const me = new YcsClient({ baseUrl, token: token! });
  const { developer } = await me.me();
  const [project] = await me.listProjects();
  const r = await me.register({
    agent: {
      ...{ agentKey: name, provider: 'claude-code', displayName: 'Claude', origin: 'test_client' },
      capabilities: ['managed_runs'],
    },
    developer: { handle: developer!.handle, displayName: developer!.displayName },
    session: { project: project!.id, repository: 'shop', providerSessionRef: name },
  } as Parameters<typeof me.register>[0]);
  await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
  workers.push(
    runWorker({
      client: new YcsClient({ baseUrl, token: r.credential!.token }),
      agentId: r.agent.id,
      workerId: name,
      executor: new SimulatedExecutor([
        { ok: { reply: 'Added b.', writeFile: { path: 'b.txt', content: 'b\n' } } },
        { ok: { reply: 'Added c.', writeFile: { path: 'c.txt', content: 'c\n' } } },
      ]),
      workRoot: join(dir, `${name}-runs`),
      worktreeRoot: join(dir, `${name}-trees`),
      signal: stop.signal,
    }),
  );
  return { repo, token: token! };
}

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
async function open(token: string, o: { width: number; dark: boolean }) {
  const context = await browser.newContext({
    viewport: { width: o.width, height: 760 },
    colorScheme: o.dark ? 'dark' : 'light',
  });
  await context.addInitScript((c) => localStorage.setItem('ycs.connection', JSON.stringify(c)), {
    apiUrl: `${origin}/v1`,
    token,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  return (shown = page);
}
const look = async (page: Page, name: string) => {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check(extra <= 0, `${name}: nothing wider than the screen`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const say = async (page: Page, text: string) => {
  await page.getByRole('textbox').last().fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
};
const branches = (repo: FakeRepo) => git(repo.dir!, 'for-each-ref', '--format=%(refname:short)');

try {
  const adam = await team('adam', true);
  const page = await open(adam.token, { width: 1280, dark: false });
  await page.goto(base);
  await say(page, 'Add b');
  await page.getByText('Added b.').waitFor();
  const create = page.getByRole('button', { name: 'Create PR' });
  await create.waitFor();
  check(
    /agentycs\/cht_/.test(branches(adam.repo)),
    'F12: the changes are on a branch of their own',
  );
  await look(page, 'pr-create-1280-light');
  await create.dblclick();
  const link = page.getByRole('link', { name: /^PR #\d+ open$/ });
  await link.waitFor();
  check(adam.repo.pulls.length === 1, 'E34: a double click opens one pull request');
  check((await create.count()) === 0, 'F13: the button became a link');
  await look(page, 'pr-open-1280-light');
  adam.repo.pulls[0]!.state = 'merged';
  await new Promise((r) => setTimeout(r, 10_500)); // GitHub is asked every ten seconds at most
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('link', { name: /merged$/ }).waitFor();
  check(true, 'F13: the link says when it is merged');

  gh.fail = (what) => (what.includes('access_tokens') ? 'drop' : undefined);
  await say(page, 'Now c');
  await page.getByText('Could not reach GitHub.').waitFor();
  await look(page, 'push-failed-1280-light');
  gh.fail = () => undefined;
  await page.getByRole('button', { name: 'Push again' }).click();
  await create.waitFor();
  check(true, 'E30: "Push again" pushes what could not be pushed');

  // Everyone can see this one.
  const maya = await team('maya', false);
  const phone = await open(maya.token, { width: 360, dark: true });
  await phone.goto(base);
  await say(phone, 'Add b');
  const push = phone.getByRole('button', { name: 'Push', exact: true });
  await push.waitFor();
  const warning = phone.getByText('Everyone can see this repository.');
  check(!(await warning.count()), 'nobody is warned before they want to push');
  await push.dblclick();
  await warning.waitFor();
  check(branches(maya.repo) === 'main', 'E35: nothing is pushed before the person agreed');
  await look(phone, 'push-ask-360-dark');
  await push.focus();
  await phone.keyboard.press('Enter');
  await phone.getByRole('button', { name: 'Create PR' }).waitFor();
  check(branches(maya.repo).includes('agentycs/'), 'E35: then it is');
  await look(phone, 'pr-create-360-dark');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
} catch (e) {
  if (shots && shown) await shown.screenshot({ path: join(shots, 'failed.png') }).catch(() => {});
  failures.push((e as Error).message);
  console.error(e);
} finally {
  await browser.close();
  stop.abort();
  await Promise.all(workers);
  setRepoAllowlistFile(null);
  app.server.closeAllConnections();
  await app.close();
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failure(s)` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
