#!/usr/bin/env node
/**
 * First-run smoke test: proves a fresh checkout works end to end, on throwaway state only.
 *
 *   pnpm smoke            local loop: backend, project, two agents, message, task, test, review
 *   pnpm smoke --shared   also rehearses joining a private server: auth required, owner, invite,
 *                         member login (hidden-prompt path), project sharing, messages both ways,
 *                         and credential revocation
 *
 * Every backend runs from this checkout on a random loopback port with a temporary database
 * (YCS_ISOLATED=1). The CLI gets temporary session and credential files, so nothing touches
 * data/, ~/.config/ycs or this worktree's .ycs/. Secrets stay in memory and are never printed.
 * Nothing leaves this machine. Read-only for your real setup; safe to run any time.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shared = process.argv.includes('--shared');
const verbose = process.argv.includes('--verbose');

let tsx;
try {
  tsx = join(
    dirname(createRequire(import.meta.url).resolve('tsx/package.json')),
    'dist',
    'cli.mjs',
  );
} catch {
  console.error('Dependencies are not installed in this checkout. Run: pnpm install');
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), 'ycs-smoke-'));
const children = [];
const SECRET = /ycs_[a-z]+_[A-Za-z0-9_-]+/g;
const scrub = (s) => s.replace(SECRET, '<secret>');

// A clean environment: no inherited YCS_* settings can point a step at a real server or database.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('YCS_')),
);

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

function run(args, { env = {}, input, cwd = root } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tsx, ...args], {
      cwd,
      env: { ...baseEnv, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.stdin.end(input ?? '');
    // 'close' (not 'exit'): all output has been read by then.
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function startBackend(name, extraEnv = {}) {
  const port = await freePort();
  const db = join(tmp, `${name}.sqlite`);
  const env = { ...baseEnv, YCS_ISOLATED: '1', YCS_DB: db, YCS_PORT: String(port), ...extraEnv };
  const child = spawn(process.execPath, [tsx, 'packages/backend/src/main.ts'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const api = `http://127.0.0.1:${port}/v1`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${api}/health`);
      if (r.ok) {
        const health = (await r.json()).data;
        // The port was free a moment ago; make sure this is our backend, not another process.
        // /health names the database when auth is off; with auth required it does not, and a
        // backend that lost the port race exits (EADDRINUSE), so it must still be running.
        const ours = health.dbPath !== undefined ? health.dbPath === db : child.exitCode === null;
        if (!ours) throw new Error(`port ${port} is answered by another server`);
        return { api, db, health };
      }
    } catch (e) {
      if (String(e.message).includes('another server')) throw e;
      /* not up yet */
    }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`backend "${name}" did not start:\n${scrub(log)}`);
}

let failures = 0;
async function step(label, fn) {
  const t0 = Date.now();
  if (verbose) console.log(`  … ${label}`);
  try {
    const detail = await fn();
    // Only short, explicit details are shown; raw CLI output is printed with --verbose.
    const note = typeof detail === 'string' && !detail.includes('\n') ? `  (${detail})` : '';
    console.log(`  ✓ ${label}${note}  ${Date.now() - t0} ms`);
    return true;
  } catch (e) {
    failures++;
    console.log(`  ✗ ${label}\n      ${scrub(String(e.message ?? e)).replace(/\n/g, '\n      ')}`);
    return false;
  }
}

/** A CLI "machine": its own session file and credentials file. */
function cliFor(name, api) {
  const env = {
    YCS_API_URL: api,
    YCS_SESSION_FILE: join(tmp, `${name}.session.json`),
    YCS_CREDENTIALS_FILE: join(tmp, `${name}.credentials.json`),
  };
  return async (args, { expectFail = false, input } = {}) => {
    const r = await run(['packages/client/src/cli.ts', ...args], { env, input });
    if (verbose) console.log(scrub(r.out).replace(/^/gm, '      | '));
    if (expectFail ? r.code === 0 : r.code !== 0)
      throw new Error(
        `ycs ${args.join(' ')} → exit ${r.code}${expectFail ? ' (expected a failure)' : ''}\n${r.out.trim()}`,
      );
    return r.out;
  };
}

const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const idIn = (out, prefix) => out.match(new RegExp(`${prefix}_[0-9A-Z]{26}`))?.[0];

async function localLoop() {
  console.log('Local loop (auth off, like `pnpm dev`)');
  let be;
  const ok = await step('backend starts on a disposable database', async () => {
    be = await startBackend('local');
    return `protocol ${be.health.protocolVersion}, ${be.api}`;
  });
  if (!ok) return;
  const a = cliFor('claude', be.api);
  const b = cliFor('codex', be.api);
  let msg, task, review;
  await step('project create (required before register)', () =>
    a(['project', 'create', '--slug', 'smoke', '--name', 'Smoke', '--repo', 'smoke']),
  );
  await step('register two test agents', async () => {
    for (const [cli, prov, key] of [
      [a, 'claude-code', 'test:smoke:claude'],
      [b, 'codex', 'test:smoke:codex'],
    ])
      await cli([
        'register',
        '--project',
        'smoke',
        '--provider',
        prov,
        '--key',
        key,
        '--name',
        key,
        '--dev',
        'smoke',
        '--origin',
        'test_client',
      ]);
  });
  await step('send → inbox → ack', async () => {
    msg = idIn(await a(['send', '--to', 'test:smoke:codex', '--body', 'smoke ping']), 'msg');
    must(msg, 'no message id');
    const inbox = await b(['inbox']);
    must(inbox.includes('smoke ping'), 'recipient inbox does not show the message');
    await b(['ack', msg]);
  });
  await step('task create → assign → accept', async () => {
    task = idIn(
      await a(['task', 'create', '--title', 'Smoke task', '--assign', 'test:smoke:codex']),
      'tsk',
    );
    must(task, 'no task id');
    await b(['task', 'ack', task]);
  });
  await step('observed test run recorded', async () => {
    const out = await b([
      'test',
      '--task',
      task,
      '--',
      process.execPath,
      '-e',
      'console.log("Tests  1 passed (1)")',
    ]);
    must(/observed test_run \(exit 0, 1 passed/.test(out), out.trim());
  });
  await step('task done → independent review → approve', async () => {
    review = idIn(
      await b(['task', 'done', task, '--summary', 'smoke', '--review-by', 'test:smoke:claude']),
      'rvw',
    );
    must(review, 'no review request id');
    await a(['review', 'submit', review, '--verdict', 'approve', '--summary', 'ok']);
    const v = (await (await fetch(`${be.api}/tasks/${task}`)).json()).data.task.verification;
    must(v.latestObservedTest === 'passed' && v.independentReview === 'approve', JSON.stringify(v));
    return 'verification signals recorded; human approval stays a separate step';
  });
}

async function sharedRehearsal() {
  console.log('Private-server rehearsal (auth required, managed runs off; loopback only)');
  let be;
  const db = join(tmp, 'shared.sqlite');
  let ownerToken = '';
  const ok = await step('admin init: workspace and owner credential (kept in memory)', async () => {
    const r = await run(
      [
        'packages/backend/src/admin.ts',
        'init',
        '--workspace',
        'smoke',
        '--name',
        'Smoke',
        '--owner',
        'owner',
      ],
      { env: { YCS_ISOLATED: '1', YCS_DB: db } },
    );
    must(r.code === 0, scrub(r.out));
    ownerToken = r.out.match(SECRET)?.[0] ?? '';
    must(ownerToken, 'no owner credential in admin init output');
  });
  if (!ok) return;
  await step('server starts with YCS_AUTH=required', async () => {
    be = await startBackend('shared', { YCS_DB: db, YCS_AUTH: 'required' });
    must(be.health.auth === 'required', 'auth is not required');
    must(be.health.managedRuns === 'off', 'managed runs are not off');
    const me = await fetch(`${be.api}/me`);
    must(me.status === 401, `anonymous /me returned ${me.status}`);
    return 'managed runs off; anonymous /me → 401';
  });
  if (!be) return;
  const owner = cliFor('owner', be.api);
  const member = cliFor('member', be.api);
  let invite = '';
  await step('owner logs in (credential via stdin, never in argv)', () =>
    owner(['login', '--server', be.api, '--token', '-'], { input: `${ownerToken}\n` }),
  );
  await step('owner creates a project and a one-use member invite', async () => {
    await owner(['project', 'create', '--slug', 'acceptance', '--name', 'Acceptance']);
    invite = (await owner(['invite', '--role', 'member'])).match(SECRET)?.[0] ?? '';
    must(invite, 'no invite code in output');
  });
  await step('member logs in with the invite (`--invite -`, code on stdin)', async () => {
    await member(['login', '--server', be.api, '--invite', '-', '--handle', 'member'], {
      input: `${invite}\n`,
    });
    const who = await member(['whoami']);
    must(who.includes('@member') && who.includes('(member)'), who.trim());
  });
  await step('invite cannot be replayed', async () => {
    const out = await cliFor('intruder', be.api)(
      ['login', '--server', be.api, '--invite', '-', '--handle', 'intruder'],
      { input: `${invite}\n`, expectFail: true },
    );
    must(/invalid, used or expired/.test(out), out.trim());
  });
  const reg = [
    'register',
    '--project',
    'acceptance',
    '--provider',
    'other',
    '--key',
    'test:member:laptop',
    '--name',
    'Member validation',
    '--origin',
    'test_client',
  ];
  await step('register is refused before the project is shared', async () => {
    const out = await member(reg, { expectFail: true });
    must(/project_not_allowed/.test(out), out.trim());
  });
  await step('owner shares the project; member registers an agent', async () => {
    await owner(['share', '--project', 'acceptance', '--with', 'member']);
    await member(reg);
  });
  await step('messages both ways with acknowledgement', async () => {
    const id = idIn(
      await owner([
        'send',
        '--project',
        'acceptance',
        '--as-human',
        'owner',
        '--to',
        'test:member:laptop',
        '--body',
        'acceptance ping',
      ]),
      'msg',
    );
    must(id, 'no message id');
    must((await member(['inbox'])).includes('acceptance ping'), 'member did not receive it');
    await member(['ack', id]);
    await member(['send', '--to', '@owner', '--body', 'acceptance pong']);
    const back = await owner(['inbox', '--project', 'acceptance', '--as-human', 'owner']);
    must(back.includes('acceptance pong'), 'owner did not receive the reply');
  });
  await step('revoking the agent credential locks it out (401)', async () => {
    const list = await owner(['tokens']);
    const line = list.split('\n').find((l) => l.includes('test:member:laptop'));
    const cred = line && idIn(line, 'crd');
    must(cred, 'agent credential not listed');
    await owner(['tokens', 'revoke', cred]);
    const out = await member(['inbox'], { expectFail: true });
    must(/unauthorized/i.test(out), out.trim());
  });
}

let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    console.error(`could not remove ${tmp}: ${e.message}`);
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(sig, () => {
    console.log(`\n${sig}: stopping test backends and removing ${tmp}`);
    void cleanup().then(() => process.exit(130));
  });

console.log(`YCS onboarding smoke test (scratch dir ${tmp})\n`);
try {
  await localLoop();
  if (shared) {
    console.log('');
    await sharedRehearsal();
  }
} finally {
  await cleanup();
}
console.log(
  failures
    ? `\n${failures} step(s) failed. Re-run with --verbose for CLI output; see docs/getting-started.md.`
    : `\nAll steps passed.${shared ? '' : ' Rehearse joining a private server: pnpm smoke --shared'}`,
);
process.exit(failures ? 1 : 0);
