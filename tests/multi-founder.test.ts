/**
 * Two founders on "separate machines", simulated with fully isolated CLI processes: separate
 * HOME (developer credential files) and separate worktree session files, talking to one shared
 * backend with auth required. Not a geographically distributed test (see docs/pilot.md).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { newId } from '../packages/protocol/src';
import { YcsApiError, YcsClient, assertSafeTransport } from '../packages/client/src';
import { startServer } from '../packages/backend/test/helpers';

const run = promisify(execFile);
const CLI = join(__dirname, '..', 'packages', 'client', 'bin', 'ycs.mjs');
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function machine(name: string) {
  const home = join(dir, name, 'home');
  const sessionFile = join(dir, name, 'worktree', '.ycs', 'session.json');
  const env = {
    ...process.env,
    HOME: home,
    YCS_SESSION_FILE: sessionFile,
    YCS_API_URL: '',
    YCS_TOKEN: '',
  };
  const ycs = async (...args: string[]) => {
    const r = await run('node', [CLI, ...args], { env }).catch(
      (e: { stdout: string; stderr: string; code: number }) => e,
    );
    return { out: r.stdout + r.stderr, code: (r as { code?: number }).code ?? 0 };
  };
  /** Same, with `input` on stdin (secrets passed as "-" never appear in argv). */
  const ycsIn = (input: string, ...args: string[]) =>
    new Promise<{ out: string; code: number }>((resolve) => {
      const child = execFile('node', [CLI, ...args], { env }, (err, stdout, stderr) =>
        resolve({ out: stdout + stderr, code: (err as { code?: number } | null)?.code ?? 0 }),
      );
      child.stdin!.end(input);
    });
  return { ycs, ycsIn, home, sessionFile };
}

describe('multi-founder pilot (isolated clients, one shared server)', () => {
  it('runs invite → share → register → cross-founder message → ack → revoke', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-mf-'));
    s = await startServer(undefined, undefined, { auth: 'required' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const ownerToken = db.tx(() => {
      const ws = createWorkspace(db, 'ycs', 'YCS', now);
      const id = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        id,
        'alan',
        JSON.stringify({
          schemaVersion: 1,
          id,
          handle: 'alan',
          displayName: 'Alan',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, id, 'owner', now);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId: id,
        label: 'boot',
        nowIso: now,
      }).token;
    });
    const alan = machine('alan');
    const bob = machine('bob');

    expect((await alan.ycs('login', '--server', s.url, '--token', ownerToken)).out).toMatch(
      /as @alan \(owner\)/,
    );
    expect(statSync(join(alan.home, '.config', 'ycs', 'credentials.json')).mode & 0o777).toBe(
      0o600,
    );
    await alan.ycs('project', 'create', '--slug', 'pilot', '--name', 'Pilot');
    const inv = JSON.parse((await alan.ycs('invite', '--json')).out) as { code: string };
    expect(
      (
        await bob.ycsIn(
          `${inv.code}\n`,
          'login',
          '--server',
          s.url,
          '--invite',
          '-',
          '--handle',
          'bob',
          '--name',
          'Bob',
        )
      ).out,
    ).toMatch(/as @bob \(member\)/);

    const reg = (m: typeof alan, key: string, provider: string) =>
      m.ycs('register', '--project', 'pilot', '--provider', provider, '--key', key, '--name', key);
    expect((await reg(bob, 'codex:bob', 'codex')).code).not.toBe(0); // not shared yet
    await alan.ycs('share', '--project', 'pilot', '--with', 'bob');
    expect((await reg(alan, 'claude:alan', 'claude-code')).out).toMatch(/Registered/);
    expect((await reg(bob, 'codex:bob', 'codex')).out).toMatch(/Registered/);
    const bobSession = JSON.parse(readFileSync(bob.sessionFile, 'utf8')) as {
      token: string;
      credentialId: string;
    };
    expect(bobSession.token).toMatch(/^ycs_a_/);
    expect(statSync(bob.sessionFile).mode & 0o777).toBe(0o600);

    expect(
      (
        await alan.ycs(
          'send',
          '--to',
          'codex:bob',
          '--kind',
          'question',
          '--body',
          'cross-machine?',
        )
      ).out,
    ).toMatch(/Sent msg_/);
    const inbox = JSON.parse((await bob.ycs('inbox', '--json')).out) as {
      messages: Array<{ id: string; body: string }>;
      markedDelivered: number;
    };
    expect(inbox.markedDelivered).toBe(1);
    expect(inbox.messages[0]!.body).toBe('cross-machine?');
    expect((await bob.ycs('ack', inbox.messages[0]!.id, '--note', 'seen')).out).toMatch(
      /Acknowledged/,
    );

    // Bob's agent credential is revoked by its owner; the agent is locked out immediately.
    expect((await bob.ycs('tokens', 'revoke', bobSession.credentialId)).out).toMatch(/Revoked/);
    expect((await bob.ycs('inbox')).out).toMatch(/unauthorized/);
    // Re-registering with the developer credential issues a fresh agent credential.
    expect(
      (
        await bob.ycs(
          'register',
          '--project',
          'pilot',
          '--provider',
          'codex',
          '--key',
          'codex:bob',
          '--name',
          'codex:bob',
          '--api',
          s.url,
        )
      ).code,
    ).toBe(0);
  });

  it('CLI sends no credential to an https server nobody trusted on this machine', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-trust-cli-'));
    const home = join(dir, 'home');
    const cli = (...args: string[]) =>
      run('node', [CLI, ...args], {
        env: {
          ...process.env,
          HOME: home,
          YCS_SESSION_FILE: join(dir, 'session.json'),
          YCS_API_URL: 'https://ycs-host.example-tailnet.ts.net/v1',
          // Synthetic credential; the host is reserved-style and never contacted.
          YCS_TOKEN: 'ycs_h_synthetic_dev_token_abcdefghijklmnopqrstuvwxyz',
        },
      }).catch((e: { stdout: string; stderr: string; code: number }) => e);
    const refused = await cli('whoami');
    expect(refused.stdout + refused.stderr).toMatch(/not a trusted server on this machine/);
    expect((refused as { code?: number }).code).toBe(1);
    // Plain http cannot be trusted (refused before anything is written).
    const http = await cli('trust', 'add', 'http://ycs-host.example-tailnet.ts.net/v1');
    expect(http.stdout + http.stderr).toMatch(/only https/);

    // Regression (Codex audit msg_01M9Q051…): environment variables cannot move the trust list.
    // A forged list where $HOME or YCS_CREDENTIALS_FILE point still does not authorize the host.
    const forged = JSON.stringify({ servers: ['https://ycs-host.example-tailnet.ts.net/v1'] });
    mkdirSync(join(home, '.config', 'ycs'), { recursive: true });
    writeFileSync(join(home, '.config', 'ycs', 'trusted-servers.json'), forged);
    mkdirSync(join(dir, 'creds'), { recursive: true });
    writeFileSync(join(dir, 'creds', 'trusted-servers.json'), forged);
    const still = await run('node', [CLI, 'whoami'], {
      env: {
        ...process.env,
        HOME: home,
        YCS_CREDENTIALS_FILE: join(dir, 'creds', 'credentials.json'),
        YCS_SESSION_FILE: join(dir, 'session.json'),
        YCS_API_URL: 'https://ycs-host.example-tailnet.ts.net/v1',
        YCS_TOKEN: 'ycs_h_synthetic_dev_token_abcdefghijklmnopqrstuvwxyz',
      },
    }).catch((e: { stdout: string; stderr: string; code: number }) => e);
    expect(still.stdout + still.stderr).toMatch(/not a trusted server on this machine/);
  });

  it('a failed login does not leave the server trusted', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-mf-'));
    const adam = machine('adam');
    const r = await adam.ycsIn(
      'not-a-real-invite\n',
      'login',
      '--server',
      'https://ycs-host.invalid/v1',
      '--invite',
      '-',
      '--handle',
      'adam',
    );
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/removed from the trust list again/);
    expect(r.out).not.toContain('not-a-real-invite');
    expect((await adam.ycs('trust', 'list')).out).not.toContain('ycs-host.invalid');
  });

  it('never sends credentials over plain http to a remote host', () => {
    expect(() => assertSafeTransport('http://ycs.example.com/v1', 'ycs_h_x')).toThrow(YcsApiError);
    expect(() => new YcsClient({ baseUrl: 'http://10.0.0.5:4317/v1', token: 'ycs_h_x' })).toThrow(
      /https/,
    );
    expect(() => assertSafeTransport('https://ycs.example.com/v1', 'ycs_h_x')).not.toThrow();
    expect(() => assertSafeTransport('http://127.0.0.1:4317/v1', 'ycs_h_x')).not.toThrow();
  });
});
