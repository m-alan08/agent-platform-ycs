/** Regressions from Codex's PR review and the onboarding findings, through the real CLI. */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { newId } from '../packages/protocol/src';
import { Db, addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const ROOT = join(__dirname, '..');
const CLI = join(ROOT, 'packages', 'client', 'bin', 'ycs.mjs');
const P = 'agent-platform-ycs';
let dir: string;
let s: Awaited<ReturnType<typeof startServer>> | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-find-'));
});
afterEach(async () => {
  await s?.close();
  s?.cleanup();
  s = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const run = (file: string, args: string[], env: Record<string, string>, cwd = dir) =>
  new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
    execFile(file, args, { cwd, env: { ...process.env, ...env } }, (e, stdout, stderr) =>
      resolve({ stdout, stderr, code: e ? Number((e as { code?: unknown }).code ?? 1) : 0 }),
    );
  });
const cli =
  (env: Record<string, string> = {}, cwd?: string) =>
  (...args: string[]) =>
    run(
      'node',
      [CLI, ...args],
      {
        HOME: join(dir, 'home'),
        YCS_API_URL: s!.url,
        YCS_SESSION_FILE: join(dir, 'session.json'),
        YCS_TOKEN: '',
        ...env,
      },
      cwd,
    );
const register = (ycs: ReturnType<typeof cli>, project = P) =>
  ycs(
    ...['register', '--project', project, '--key', 'cc:alan', '--provider', 'claude-code'],
    ...['--name', 'CC', '--dev', 'alan', '--json'],
  );

/** Alan, owner of two projects on a server that requires credentials. */
async function shared() {
  s = await startServer(undefined, undefined, { auth: 'required' });
  const db = s.app.db;
  const now = new Date().toISOString();
  const token = db.tx(() => {
    const ws = createWorkspace(db, 'ycs', 'YCS', now);
    const dev = { schemaVersion: 1, id: newId('developer'), handle: 'alan', displayName: 'Alan' };
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      dev.id,
      dev.handle,
      JSON.stringify({ ...dev, createdAt: now }),
    );
    addMember(db, ws.id, dev.id, 'owner', now);
    return issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: dev.id,
      label: 'test',
      nowIso: now,
    }).token;
  });
  const owner = new YcsClient({ baseUrl: s.url, token });
  await owner.createProject({ slug: 'one', name: 'One', repositories: [] });
  await owner.createProject({ slug: 'two', name: 'Two', repositories: [] });
  return { token, owner };
}

it('task depend --on takes the dependency; task start --json prints only JSON; reviews name the full commit', async () => {
  s = await startServer();
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('-c', 'user.name=T', '-c', 'user.email=t@x.test', 'commit', '-q', '--allow-empty', '-m', 'x');
  const ycs = cli({}, repo);
  expect((await register(ycs)).stderr).toBe('');
  const human = ref(ids.human);
  const first = await client.createTask({ project: P, as: human, title: 'Payment export parser' });

  const started = await ycs(
    ...['task', 'start', '--title', 'Payment export parser tests', '--json'],
    ...['--intent', 'cover the parser', '--paths', 'src/'],
  );
  const { task, relatedBefore } = JSON.parse(started.stdout) as {
    task: { id: string };
    relatedBefore: Array<{ task: { id: string } }>;
  };
  expect(relatedBefore.map((r) => r.task.id)).toContain(first.id);

  const depend = await ycs('task', 'depend', task.id, '--on', first.id, '--json');
  expect(JSON.parse(depend.stdout)).toMatchObject({ dependsOn: [first.id] });

  const review = await ycs(
    ...['review', 'request', '--to', 'test:codex', '--requirements', 'check', '--task', task.id],
    '--json',
  );
  expect(review.stderr).toBe('');
  expect(JSON.parse(review.stdout)).toMatchObject({ commit: git('rev-parse', 'HEAD') });
});

it('tokens create --json returns the token; the same agent can join a second project', async () => {
  const { token } = await shared();
  const ycs = cli({ YCS_TOKEN: token });
  const made = JSON.parse((await ycs('tokens', 'create', '--label', 'x', '--json')).stdout) as {
    token: string;
  };
  expect((await new YcsClient({ baseUrl: s!.url, token: made.token }).me()).role).toBe('owner');

  expect((await register(ycs, 'one')).code).toBe(0);
  const second = await register(ycs, 'two');
  expect(second.stderr).toBe('');
  expect(second.code).toBe(0);
  const session = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')) as {
    token: string;
    project: string;
  };
  expect(session.project).toBe('two');
  const agent = new YcsClient({ baseUrl: s!.url, token: session.token });
  expect((await agent.listProjects()).map((p) => p.slug)).toContain('two');
});

it('a project that is not shared answers like an unknown one, in the name that was typed', async () => {
  const { owner } = await shared();
  const invite = await owner.createInvite({ role: 'member' });
  const guest = await new YcsClient({ baseUrl: s!.url }).acceptInvite({
    code: invite.code,
    handle: 'adam',
    displayName: 'Adam',
  });
  const adam = new YcsClient({ baseUrl: s!.url, token: guest.token });
  const say = (project: string) =>
    adam.summary({ project }).then(
      () => '',
      (e: Error) => e.message,
    );
  const real = await say('one');
  expect(real).toMatch(/"one".*ycs share/);
  expect((await say('nope')).replaceAll('nope', 'one')).toBe(real);
});

it('whoami says when the stored credential no longer works', async () => {
  const { token, owner } = await shared();
  const ycs = cli({ YCS_TOKEN: token });
  await register(ycs, 'one');
  const cred = (await owner.listCredentials()).find((c) => c.kind === 'agent')!;
  await owner.revokeCredential(cred.id);
  expect((await ycs('whoami')).stdout).toMatch(/problem .*revoked.*ycs diagnose/);
});

it('the summary names the next step after an approving review, and a real approval command', async () => {
  s = await startServer();
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const [human, claude, codex] = [ref(ids.human), ref(ids.claude), ref(ids.codex)];
  const task = await client.createTask({ project: P, as: human, title: 'T', assignee: claude });
  await client.updateTask(task.id, { as: claude, state: 'in_progress' });
  const review = await client.createReview({
    project: P,
    as: claude,
    taskId: task.id,
    reviewer: codex,
    requirements: 'check',
  });
  await client.submitReviewResult(review.id, { as: codex, verdict: 'approve', summary: 'ok' });
  const items = async () =>
    (await client.summary({ project: P })).items.filter((i) => i.taskId === task.id);
  expect(await items()).toMatchObject([
    { responsible: claude, action: expect.stringContaining(`ycs task done ${task.id}`) },
  ]);
  await client.updateTask(task.id, { as: claude, state: 'completed' });
  const [item] = await items();
  expect(item!.why).toMatch(/^No human has approved it yet, and it lacks a passing observed test/);
  expect(item!.action).toContain(`ycs task update ${task.id} --state verified --as-human`);
});

it('the operator can issue one credential to a member adopted by init', async () => {
  const dbPath = join(dir, 'data', 'ycs.sqlite');
  mkdirSync(join(dir, 'data'));
  const db = new Db(dbPath);
  for (const handle of ['alan', 'adam']) {
    const id = newId('developer');
    const at = new Date().toISOString();
    const doc = { schemaVersion: 1, id, handle, displayName: handle, createdAt: at };
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify(doc),
    );
  }
  db.close();
  const admin = (...args: string[]) =>
    run(
      // Not through pnpm: it need not be on PATH (corepack).
      join(ROOT, 'node_modules', '.bin', 'tsx'),
      [join(ROOT, 'packages', 'backend', 'src', 'admin.ts'), ...args],
      { YCS_DB: dbPath, YCS_ISOLATED: '1' },
      ROOT,
    );
  expect((await admin('init', '--workspace', 'ycs', '--owner', 'alan')).code).toBe(0);
  const issued = await admin('credential', '--handle', 'adam');
  expect(issued.stdout).toMatch(/ycs_h_\S+/);
  const again = await admin('credential', '--handle', 'adam');
  expect(again.code).not.toBe(0);
  expect(again.stderr).toMatch(/already has an active credential/);
  expect((await admin('credential', '--handle', 'eve')).stderr).toMatch(/no member/);
});

it('metrics never send a token to an untrusted server', async () => {
  let hits = 0;
  const server = createServer((_q, r) => {
    hits++;
    r.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
  const { port } = server.address() as { port: number };
  try {
    const r = await run('node', [join(ROOT, 'scripts', 'dogfood-metrics.mjs')], {
      YCS_API_URL: `http://0.0.0.0:${port}/v1`,
      YCS_TOKEN: 'ycs_h_synthetic',
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/refusing to send a credential/);
    expect(hits).toBe(0);
  } finally {
    server.close();
  }
});
