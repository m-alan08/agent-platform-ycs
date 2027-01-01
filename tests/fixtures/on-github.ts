/**
 * A repository on GitHub with the app on it, and people who sign in: the real server, workers and git,
 * with the stand-in for GitHub. Each test gets a new one.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { YcsClient } from '../../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { type FakeGithub, signIn, startFakeGithub } from '../../packages/backend/test/fake-github';
import { startServer } from '../../packages/backend/test/helpers';

export type Step = NonNullable<ConstructorParameters<typeof SimulatedExecutor>[0]>[number];
export let gh: FakeGithub;
export let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;

beforeEach(async () => {
  for (const m of ['warn', 'error', 'log'] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), 'ycs-issue-'));
  gh = await startFakeGithub();
  s = await startServer(undefined, undefined, { ...gh.options(), managedRuns: 'on' });
});
afterEach(async () => {
  setRepoAllowlistFile(null);
  await s.close();
  await gh.close();
  s.cleanup();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const base = () => s.url.replace(/\/v1$/, '');

/** Adam's repository on GitHub with the app on it. `issues`: whether the app may read them. */
export async function world(o: { issues?: boolean } = {}) {
  const repo = gh.repo('acme/shop', { adam: 'admin' });
  if (o.issues !== false) gh.install(repo.owner).rights.issues = 'read';
  gh.serve(repo, join(dir, 'github.git'));
  const seed = join(dir, 'seed');
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  const who = (cwd: string) => {
    g(cwd, 'config', 'user.name', 'Test Owner');
    g(cwd, 'config', 'user.email', 'owner@example.test');
  };
  who(seed);
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  g(seed, 'add', '-A');
  g(seed, 'commit', '-q', '-m', 'initial');
  g(seed, 'push', '-q', repo.dir!, 'main');

  const first = await signIn(base(), 'adam');
  const call = new YcsClient({ baseUrl: s.url, token: first.setupToken! });
  const { token } = await call.connectRepo({ repoId: repo.id });
  const adam = await person(token!);
  const project = (await adam.me.listProjects())[0]!.id;

  async function person(token: string) {
    const me = new YcsClient({ baseUrl: s.url, token });
    const developer = (await me.me()).developer!;
    return { me, developer, token, as: { kind: 'human' as const, id: developer.id } };
  }
  /** A teammate with push access, signed in. */
  const joins = async (login: string) => {
    gh.allow(repo, login, 'push');
    return person((await signIn(base(), login)).token!);
  };
  /** A computer with its own clone, and one AI of this person on it. */
  const computer = async (name: string, by: Awaited<ReturnType<typeof person>>) => {
    const clone = join(dir, name);
    execFileSync('git', ['clone', '-q', repo.dir!, clone], { stdio: 'ignore' });
    who(clone);
    g(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git');
    const r = await by.me.register({
      agent: {
        ...{ agentKey: name, provider: 'other', displayName: name, origin: 'test_client' },
        capabilities: ['managed_runs'],
      },
      developer: { handle: by.developer.handle, displayName: by.developer.displayName },
      session: { project, repository: 'shop', providerSessionRef: name },
    } as Parameters<typeof by.me.register>[0]);
    const work = async (steps: Step[] = []) => {
      const list = join(dir, `${name}.json`);
      setRepoAllowlistFile(list);
      if (!existsSync(list))
        await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
      const ex = new SimulatedExecutor(steps);
      await runWorker({
        client: new YcsClient({ baseUrl: s.url, token: r.credential?.token ?? by.token }),
        agentId: r.agent.id,
        workerId: name,
        executor: ex,
        workRoot: join(dir, `${name}-runs`),
        worktreeRoot: join(dir, `${name}-trees`),
        leaseSeconds: 60,
        exitWhenIdle: true,
        log: () => {},
      });
      return ex;
    };
    return { id: r.agent.id, work };
  };
  return { repo, project, adam, joins, computer };
}
