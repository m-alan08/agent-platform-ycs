/**
 * (1.16.0) The dashboard signed in by a cookie instead of a key. The E numbers are the edge cases of
 * master-plans/2026-12-24-works-like-a-normal-ai.md.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectRepoResponse, GithubRepos, Me, SignInResponse } from '@ycs/protocol';
import { addMember, createWorkspace, issueCredential, removeMember } from '@ycs/storage';
import { Browser, type FakeGithub, signIn, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

const HOUR = 3_600_000;
const DASHBOARD = 'http://localhost:3317';
let gh: FakeGithub;
let s: Awaited<ReturnType<typeof startServer>>;
let clock: number;
let origin: string;

beforeEach(async () => {
  clock = Date.parse('2030-01-01T00:00:00.000Z');
  gh = await startFakeGithub();
  s = await startServer(undefined, () => new Date(clock), gh.options());
  origin = s.url.replace(/\/v1$/, '');
});
afterEach(async () => {
  await s.close();
  await gh.close();
  s.cleanup();
});

/** What a page of the dashboard asks for in this browser. */
const dashboard =
  (b: Browser, headers: Record<string, string> = { Origin: DASHBOARD }) =>
  async <T = unknown>(method: string, path: string, body?: unknown) => {
    const res = await b.open(`${s.url}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as { data: T; error?: { code: string; message: string } };
    return { status: res.status, headers: res.headers, ...json };
  };
async function enter(login: string, b = new Browser(login)) {
  const end = await b.follow(`${origin}/auth/github/start?return=/`, (u) =>
    u.startsWith(DASHBOARD),
  );
  expect(end.url).toBe(`${DASHBOARD}/#signed-in`);
  return { browser: b, call: dashboard(b) };
}
async function founder(login: string, repo: string) {
  const { id } = gh.repo(repo, { [login]: 'admin' });
  const who = await enter(login);
  const r = await who.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: id });
  expect(r.status).toBe(200);
  return { ...who, connected: r.data };
}
const credentials = () =>
  s.app.db.all<{ id: string; revoked_at: string | null; expires_at: string }>(
    "SELECT id, revoked_at, expires_at FROM credentials WHERE kind = 'human' ORDER BY rowid",
  );

describe('F10: a browser signed in with GitHub', () => {
  it('holds a cookie no script can read, and no answer carries a key', async () => {
    const { id } = gh.repo('acme/lab', { fay: 'admin' });
    const b = new Browser('fay');
    const callback = await b.follow(`${origin}/auth/github/start?return=/`, (u) =>
      u.includes('/auth/github/callback'),
    );
    const cookies = (await b.open(callback.url)).headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith('ycs_session='))).toMatch(
      /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200$/,
    );
    const call = dashboard(b);
    // F11: signed in, but in no organization yet: this and nothing else.
    expect((await call('GET', '/me')).status).toBe(401);
    expect((await call('GET', '/projects')).status).toBe(401);
    expect((await call<GithubRepos>('GET', '/github/repos')).data.repos).toHaveLength(1);
    const connected = await call<ConnectRepoResponse>('POST', '/github/connect', { repoId: id });
    expect(connected.data).toMatchObject({ token: null, role: 'owner' });
    const me = await call<Me>('GET', '/me');
    expect(me.data).toMatchObject({ role: 'owner', projects: [connected.data.projectId] });
    expect(JSON.stringify([connected, me])).not.toMatch(/ycs_h_/);
    const value = /ycs_session=([^;]+)/.exec(b.cookie)![1]!;
    const stored = readFileSync(s.dbPath, 'latin1') + readFileSync(`${s.dbPath}-wal`, 'latin1');
    expect(stored.includes(value)).toBe(false);
  });

  it('ends after 12 hours, also when the organization changed meanwhile', async () => {
    const fay = await founder('fay', 'acme/lab');
    const own = gh.repo('fay/own', { fay: 'admin' });
    clock += HOUR;
    await enter('fay', fay.browser);
    clock += HOUR;
    const second = await fay.call<ConnectRepoResponse>('POST', '/github/connect', {
      repoId: own.id,
    });
    expect(second.data.expiresAt).toBe('2030-01-01T13:00:00.000Z');
    const there = await fay.call<SignInResponse>('POST', '/auth/switch', {
      workspaceId: fay.connected.workspace.id,
    });
    expect(there.data).toMatchObject({ token: null, expiresAt: '2030-01-01T13:00:00.000Z' });
    expect((await fay.call<Me>('GET', '/me')).data.workspace?.slug).toBe('acme');
    // One browser, one credential in force: the ones before it are over.
    const open = () => credentials().filter((c) => !c.revoked_at);
    expect(open()).toHaveLength(1);
    expect(open()[0]!.expires_at).toBe('2030-01-01T13:00:00.000Z');
    // Signing in again opens the organization used last, not the oldest.
    await fay.call('POST', '/auth/switch', { workspaceId: second.data.workspace.id });
    await enter('fay', fay.browser);
    expect((await fay.call<Me>('GET', '/me')).data.workspace?.slug).toBe('fay');
    clock += 12 * HOUR;
    expect((await fay.call('GET', '/me')).status).toBe(401);
  });

  it('refuses an organization the person is not in, and keeps the session', async () => {
    const fay = await founder('fay', 'acme/lab');
    const strange = createWorkspace(s.app.db, 'other', 'other', new Date(clock).toISOString());
    const r = await fay.call('POST', '/auth/switch', { workspaceId: strange.id });
    expect(r.status).toBe(404);
    expect((await fay.call('GET', '/me')).status).toBe(200);
  });

  it('loses everything with the membership, at the next request', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await enter('fay');
    const at = await fay.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: lab.id });
    const ann = await enter('ann');
    const me = await ann.call<Me>('GET', '/me');
    expect(me.data).toMatchObject({ role: 'member', projects: [at.data.projectId] });
    // The rights are the member's own, not the founder's.
    expect((await ann.call('POST', '/auth/invites', {})).status).toBe(403);
    const now = new Date(clock).toISOString();
    removeMember(s.app.db, at.data.workspace.id, me.data.developer!.id, now);
    expect((await ann.call('GET', '/me')).status).toBe(401);
    expect((await ann.call('GET', '/github/repos')).status).toBe(401);
    // Being let in again later does not bring the old session back.
    addMember(s.app.db, at.data.workspace.id, me.data.developer!.id, 'member', now);
    expect((await ann.call('GET', '/me')).status).toBe(401);
  });

  it('lets somebody in who was joined after signing in', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const ann = await enter('ann');
    expect((await ann.call('GET', '/me')).status).toBe(401);
    const fay = await enter('fay');
    await fay.call('POST', '/github/connect', { repoId: lab.id });
    expect((await ann.call<Me>('GET', '/me')).data.role).toBe('member');
  });

  it('opens the event stream and files with the cookie alone', async () => {
    const fay = await founder('fay', 'acme/lab');
    const stream = (headers: Record<string, string>) => {
      const end = new AbortController();
      return fetch(`${s.url}/stream`, {
        headers: { Cookie: fay.browser.cookie, ...headers },
        signal: end.signal,
      }).then((res) => ({ res, end }));
    };
    const { res, end } = await stream({ Origin: DASHBOARD });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    end.abort();
    expect((await stream({ Origin: 'https://evil.example' })).res.status).toBe(403);
    expect((await stream({})).res.status).toBe(403);

    const me = (await fay.call<Me>('GET', '/me')).data.developer!.id;
    const up = await fay.browser.open(`${s.url}/files?as=human:${me}&name=a.txt`, {
      method: 'PUT',
      headers: { Origin: DASHBOARD, 'Content-Type': 'application/octet-stream' },
      body: 'hello',
    });
    const { data } = (await up.json()) as { data: { id: string } };
    const file = (headers: Record<string, string>) =>
      fay.browser.open(`${s.url}/files/${data.id}`, { headers });
    expect(await (await file({ Origin: DASHBOARD })).text()).toBe('hello');
    // A link on another site that is opened with the cookie.
    expect((await file({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
  });
});

describe('E26: the cookie of somebody else', () => {
  it('counts only for requests the dashboard makes', async () => {
    const fay = await founder('fay', 'acme/lab');
    const from = (headers: Record<string, string>) => dashboard(fay.browser, headers);
    const evil = await from({ Origin: 'https://evil.example' })('POST', '/me/notice', {});
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    expect(evil.headers.get('access-control-allow-credentials')).toBeNull();
    const without: Array<Record<string, string>> = [
      {},
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'same-origin' },
    ];
    for (const headers of without)
      for (const [method, path] of [
        ['POST', '/auth/invites'],
        ['POST', '/github/connect'],
        ['DELETE', '/auth/session'],
      ] as const)
        expect((await from(headers)(method, path, { repoId: 1 })).status, path).toBe(403);
    // Reading can change something too: an inbox that is read counts as delivered.
    expect((await from({ 'Sec-Fetch-Site': 'cross-site' })('GET', '/me')).status).toBe(403);
    expect((await from({ 'Sec-Fetch-Site': 'same-origin' })('GET', '/me')).status).toBe(200);
    const ok = await fay.call('GET', '/me');
    expect(ok.headers.get('access-control-allow-origin')).toBe(DASHBOARD);
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('is worth nothing after signing out', async () => {
    const fay = await founder('fay', 'acme/lab');
    const stolen = { Cookie: fay.browser.cookie, Origin: DASHBOARD };
    const thief = async (path: string) => (await fetch(s.url + path, { headers: stolen })).status;
    expect(await thief('/me')).toBe(200);
    expect((await fay.call('DELETE', '/auth/session')).status).toBe(200);
    expect(fay.browser.cookie).not.toContain('ycs_session');
    expect(await thief('/me')).toBe(401);
    expect(await thief('/github/repos')).toBe(401);
    expect(credentials().every((c) => c.revoked_at)).toBe(true);
    expect((await fay.call('DELETE', '/auth/session')).status).toBe(200);
  });

  it('never goes before a credential in the header', async () => {
    const fay = await founder('fay', 'acme/lab');
    const wrong = { Origin: DASHBOARD, Authorization: 'Bearer ycs_h_nonsense' };
    expect((await dashboard(fay.browser, wrong)('GET', '/me')).status).toBe(401);
  });

  it('is still served when the address is blocked for guessing', async () => {
    const fay = await founder('fay', 'acme/lab');
    const guess = { Authorization: `Bearer ycs_h_${'x'.repeat(40)}` };
    for (let i = 0; i < 21; i++) await s.call('GET', '/me', undefined, guess);
    expect((await s.call('GET', '/me', undefined, guess)).status).toBe(429);
    expect((await fay.call('GET', '/me')).status).toBe(200);
  });
});

describe('E27: a browser that still holds a key', () => {
  const trade = (b: Browser, token: string) =>
    dashboard(b, { Origin: DASHBOARD, Authorization: `Bearer ${token}` })<{ cookie: boolean }>(
      'POST',
      '/auth/session',
      {},
    );

  it('trades the one of a GitHub sign-in for a cookie with the same end', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const first = await enter('fay');
    await first.call('POST', '/github/connect', { repoId: lab.id });
    clock += HOUR;
    // The dashboard of before 1.16: a code, and a key for it.
    const { token } = await signIn(origin, 'fay');
    clock += HOUR;
    const b = new Browser('fay');
    expect((await trade(b, token!)).data).toEqual({ cookie: true });
    expect((await dashboard(b)<Me>('GET', '/me')).data.role).toBe('owner');
    // A second tab does the same, and neither ends the other.
    expect((await trade(b, token!)).data).toEqual({ cookie: true });
    expect((await dashboard(b)('GET', '/me')).status).toBe(200);
    clock += 11 * HOUR - 1;
    expect((await dashboard(b)('GET', '/me')).status).toBe(200);
    clock += 1;
    expect((await dashboard(b)('GET', '/me')).status).toBe(401);
    expect((await trade(new Browser('fay'), token!)).status).toBe(401);
  });

  it('ends the key too when that browser signs out', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    await (await enter('fay')).call('POST', '/github/connect', { repoId: lab.id });
    const { token } = await signIn(origin, 'fay');
    const b = new Browser('fay');
    await trade(b, token!);
    await dashboard(b)('DELETE', '/auth/session');
    const bearer = { Authorization: `Bearer ${token}` };
    expect((await s.call('GET', '/me', undefined, bearer)).status).toBe(401);
  });

  it('leaves the key of an invite as it is, for the command line and the browser', async () => {
    const fay = await founder('fay', 'acme/lab');
    const me = (await fay.call<Me>('GET', '/me')).data;
    const { token } = issueCredential(s.app.db, {
      kind: 'human',
      workspaceId: me.workspace!.id,
      developerId: me.developer!.id,
      label: 'cli',
      nowIso: new Date(clock).toISOString(),
    });
    const b = new Browser('fay');
    const r = await trade(b, token);
    expect(r.data).toEqual({ cookie: false });
    expect(b.cookie).toBe('');
    clock += 100 * HOUR;
    const bearer = { Authorization: `Bearer ${token}` };
    expect((await s.call('GET', '/me', undefined, bearer)).status).toBe(200);
  });
});

describe('F11: what is missing after signing in', () => {
  it('says whether the app or push access is missing', async () => {
    const missing = async (login: string) =>
      (await (await enter(login)).call<GithubRepos>('GET', '/github/repos')).data;
    gh.repo('acme/lab', { fay: 'admin', ann: 'pull' });
    gh.repo('gus/own', { gus: 'admin' }, { installed: false });
    expect(await missing('gus')).toMatchObject({ repos: [], missing: 'app' });
    expect(await missing('ann')).toMatchObject({ repos: [], missing: 'push' });
    expect((await missing('fay')).missing).toBeUndefined();
  });
});
