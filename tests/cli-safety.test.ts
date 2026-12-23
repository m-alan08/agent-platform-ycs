/** The CLI must not guess: a mistyped flag, a broken file or hostile text, through the real CLI. */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const CLI = join(__dirname, '..', 'packages', 'client', 'bin', 'ycs.mjs');
const P = 'agent-platform-ycs';
let dir: string;
let s: Awaited<ReturnType<typeof startServer>>;
let ids: Awaited<ReturnType<typeof bootstrap>>;
let client: YcsClient;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-safety-'));
  s = await startServer();
  ids = await bootstrap(s);
  client = new YcsClient({ baseUrl: s.url });
});
afterEach(async () => {
  await s.close();
  s.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const sessionFile = () => join(dir, 'session.json');
const ycs = (args: string[], cwd = dir) =>
  new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
    const env = {
      ...process.env,
      HOME: join(dir, 'home'),
      YCS_API_URL: s.url,
      YCS_SESSION_FILE: sessionFile(),
      YCS_TOKEN: '',
    };
    execFile('node', [CLI, ...args], { cwd, env }, (e, stdout, stderr) =>
      resolve({ stdout, stderr, code: e ? Number((e as { code?: unknown }).code ?? 1) : 0 }),
    );
  });
const register = () =>
  ycs([
    ...['register', '--project', P, '--key', 'cc:alan', '--provider', 'claude-code'],
    ...['--name', 'CC', '--dev', 'alan', '--json'],
  ]);

it('never unassigns a task because of a mistyped, valueless or help flag', async () => {
  const task = await client.createTask({
    project: P,
    as: ref(ids.human),
    title: 'Owned',
    assignee: ref(ids.codex),
  });
  const assign = (...args: string[]) =>
    ycs(['task', 'assign', task.id, '--as-human', 'alan', ...args]);

  const typo = await assign('--too', 'test:claude');
  expect(typo.code).toBe(1);
  expect(typo.stderr).toContain('unknown option --too');
  const bare = await assign('--to');
  expect(bare.code).toBe(1);
  expect(bare.stderr).toContain('--to needs a value');
  const help = await assign('--help');
  expect(help.code).toBe(0);
  expect(help.stdout).toContain('YCS platform CLI');
  expect((await client.getTask(task.id)).task.assignee).toEqual(ref(ids.codex));

  // The documented way still works.
  expect((await assign()).code).toBe(0);
  expect((await client.getTask(task.id)).task.assignee).toBeUndefined();
});

it('prints untrusted message text without terminal control sequences', async () => {
  await register();
  const me = (await client.listAgents()).find((a) => a.agent.agentKey === 'cc:alan')!.agent.id;
  await client.sendMessage({
    project: P,
    as: ref(ids.codex),
    to: { kind: 'agent', id: me },
    subject: 'hi\u001b[2J',
    body: 'line one\r\n\tindented\u001b]52;c;cm0gLXJm\u0007\u009b31m\rspoofed — ünïcode ✓',
  });
  const r = await ycs(['inbox', '--peek']);
  // eslint-disable-next-line no-control-regex
  expect(r.stdout).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  expect(r.stdout).toContain('│ line one\n');
  expect(r.stdout).toContain('│ \tindented');
  expect(r.stdout).toContain('ünïcode ✓');
});

it('explains an unreadable session file, and stays silent in hooks', async () => {
  writeFileSync(sessionFile(), '{ "agentId": ');
  const r = await ycs(['whoami']);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain(sessionFile());
  expect(r.stderr).not.toContain('    at ');
  const hook = await ycs(['inbox', '--brief']);
  expect(hook).toEqual({ stdout: '', stderr: '', code: 0 });
});

it('reports a test command that cannot start and records nothing', async () => {
  await register();
  const r = await ycs(['test', '--', 'no-such-command-ycs']);
  expect(r.code).toBe(127);
  expect(r.stderr).toContain('no-such-command-ycs');
  expect(r.stderr).not.toContain('    at ');
  expect((await client.listEvents()).filter((e) => e.data.type === 'test_run')).toHaveLength(0);
});

it('lists the tasks of --project, and of the person with --mine --as-human', async () => {
  await client.createProject({ slug: 'other', name: 'Other', repositories: [] });
  const as = ref(ids.human);
  await client.createTask({ project: P, as, title: 'here', assignee: as });
  await client.createTask({ project: P, as, title: 'not mine' });
  await client.createTask({ project: 'other', as, title: 'elsewhere', assignee: as });
  await register();
  const titles = async (...args: string[]) =>
    (JSON.parse((await ycs(['tasks', '--json', ...args])).stdout) as Array<{ title: string }>)
      .map((t) => t.title)
      .sort();
  expect(await titles()).toEqual(['here', 'not mine']);
  expect(await titles('--project', 'other')).toEqual(['elsewhere']);
  expect(await titles('--mine', '--as-human', 'alan')).toEqual(['here']);
  expect((await ycs(['tasks', '--project', 'nope'])).stderr).toContain('nope');
});

it('names changed files exactly and no branch on a detached HEAD', async () => {
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@x.test', ...a], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
  writeFileSync(join(repo, 'café "x".ts'), '1');
  git('add', '.');
  git('commit', '-q', '-m', 'change');
  await register();
  const review = async () =>
    JSON.parse(
      (
        await ycs(
          [
            ...['review', 'request', '--to', 'test:codex', '--requirements', 'r'],
            ...['--base', 'main', '--json'],
          ],
          repo,
        )
      ).stdout,
    ) as { changedFiles: string[]; branch?: string };
  const first = await review();
  expect(first.changedFiles.map((f) => f.normalize('NFC'))).toEqual(['café "x".ts']);
  expect(first.branch).toBe('work');
  git('checkout', '-q', '--detach');
  expect((await review()).branch).toBeUndefined();
});
