/**
 * (1.18.0) The Agentycs app signs in through the person's own browser. The E numbers are the edge
 * cases of master-plans/2026-12-25-app-without-terminal.md.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatOptions, ConnectRepoResponse, Me, OwnAiKey } from '@ycs/protocol';
import { removeMember } from '@ycs/storage';
import { Browser, type FakeGithub, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

const DASHBOARD = 'http://localhost:3317';
const DAY = 24 * 3_600_000;
let gh: FakeGithub;
let s: Awaited<ReturnType<typeof startServer>>;
let clock: number;
let origin: string;

beforeEach(async () => {
  clock = Date.parse('2030-01-01T00:00:00.000Z');
  gh = await startFakeGithub();
  s = await startServer(undefined, () => new Date(clock), {
    ...gh.options(),
    managedRuns: 'on',
  });
  origin = s.url.replace(/\/v1$/, '');
});
afterEach(async () => {
  await s.close();
  await gh.close();
  s.cleanup();
});

const secret = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, app: createHash('sha256').update(verifier).digest('base64url') };
};
/** The person's browser, up to the page that leads back to the app. */
async function inBrowser(login: string, app: string) {
  const browser = new Browser(login);
  const { res } = await browser.follow(`${origin}/auth/github/start?app=${app}`);
  const html = await res!.text();
  const code = /href="agentycs:\/\/signed-in#([\w-]+)"/.exec(html)?.[1] ?? '';
  return { browser, res: res!, html, code };
}
const ask =
  (b: Browser) =>
  async <T = unknown>(method: string, path: string, body?: unknown) => {
    const res = await b.open(`${s.url}${path}`, {
      method,
      headers: {
        Origin: DASHBOARD,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as { data: T };
    return { status: res.status, headers: res.headers, ...json };
  };
async function app(login: string) {
  const { verifier, app } = secret();
  const { code } = await inBrowser(login, app);
  const call = ask(new Browser('the app: nobody is signed in to GitHub in it'));
  const r = await call('POST', '/auth/app', { code, verifier });
  expect(r.status).toBe(200);
  return { call, r };
}

describe('signing in to the app', () => {
  it('leads back with a code to click or to paste, and the browser itself stays signed out', async () => {
    const { verifier, app } = secret();
    const way = await inBrowser('fay', app);
    expect(way.res.headers.get('refresh')).toBe(`0; url=agentycs://signed-in#${way.code}`);
    expect(way.res.headers.get('cache-control')).toBe('no-store');
    expect(way.html).toContain(`<code>${way.code}</code>`);
    expect(way.browser.cookie).not.toContain('ycs_session');

    const call = ask(new Browser('x'));
    const r = await call('POST', '/auth/app', { code: ` ${way.code} `, verifier });
    expect(r.data).toEqual({ cookie: true });
    expect(r.headers.getSetCookie()[0]).toMatch(
      /^ycs_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000$/,
    );
    expect((await call('GET', '/github/repos')).status).toBe(200);
  });

  it('E21: a code without the secret of its app is worth nothing, and is used up', async () => {
    const mine = secret();
    const { code } = await inBrowser('fay', mine.app);
    const call = ask(new Browser('x'));
    expect((await call('POST', '/auth/app', { code, verifier: secret().verifier })).status).toBe(
      401,
    );
    expect((await call('POST', '/auth/app', { code, verifier: mine.verifier })).status).toBe(401);
    // Works once, and for five minutes.
    const again = await inBrowser('fay', mine.app);
    clock += 5 * 60_000 + 1;
    const late = await call('POST', '/auth/app', { code: again.code, verifier: mine.verifier });
    expect(late.status).toBe(401);
    // A code of the app is none of the dashboard's.
    const third = await inBrowser('fay', mine.app);
    expect((await call('POST', '/auth/github/exchange', { code: third.code })).status).toBe(401);
  });

  it('refuses something that is no hash of a secret', async () => {
    for (const bad of ['', 'x', 'a'.repeat(44), '<script>'])
      expect(
        (await fetch(`${origin}/auth/github/start?app=${encodeURIComponent(bad)}`)).status,
      ).toBe(400);
  });

  it('lasts for 90 days from the last use, whatever the organization', async () => {
    const { id } = gh.repo('acme/lab', { fay: 'admin' });
    const { call } = await app('fay');
    const joined = await call<ConnectRepoResponse>('POST', '/github/connect', { repoId: id });
    expect(joined.data).toMatchObject({ token: null, role: 'owner' });
    for (let i = 0; i < 3; i++) {
      clock += 80 * DAY;
      gh.repo('acme/lab', { fay: 'admin' });
      expect((await call<Me>('GET', '/me')).status).toBe(200);
    }
    clock += 91 * DAY;
    expect((await call('GET', '/me')).status).toBe(401);
  });

  it('E22: ends with the membership', async () => {
    const { id } = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await app('fay');
    const { data } = await fay.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: id });
    const ann = await app('ann');
    const me = await ann.call<Me>('GET', '/me');
    expect(me.data.role).toBe('member');
    removeMember(s.app.db, data.workspace.id, me.data.developer!.id, new Date(clock).toISOString());
    expect((await ann.call('GET', '/me')).status).toBe(401);
  });

  it('E23: signing out ends it at once', async () => {
    const { call } = await app('fay');
    expect((await call('DELETE', '/auth/session')).status).toBe(200);
    expect((await call('GET', '/github/repos')).status).toBe(401);
  });
});

describe('the AIs that the app runs', () => {
  const mac = { id: 'a'.repeat(20), name: 'Work Mac' };
  async function founder() {
    const { id } = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await app('fay');
    const { data } = await fay.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: id });
    const me = await fay.call<Me>('GET', '/me');
    const ais = async () =>
      (await fay.call<ChatOptions>('GET', `/chats/options?as=human:${me.data.developer!.id}`)).data
        .ais;
    return { ...fay, workspace: data.workspace.id, project: data.projectId, ais, me: me.data };
  }
  const withKey = (token: string, path: string) =>
    fetch(`${s.url}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const later = () => new Promise((r) => setTimeout(r, 50));

  it('get one key for every project of their person, also for one that comes later', async () => {
    const fay = await founder();
    const { data: key, status } = await fay.call<OwnAiKey>('POST', '/ais', {
      ai: 'claude',
      computer: mac,
    });
    expect(status).toBe(201);
    expect((await withKey(key.token, `/agents/${key.agentId}`)).status).toBe(200);
    expect((await fay.ais())[0]).toMatchObject({
      name: 'Claude',
      answers: true,
      projectIds: [fay.project],
    });
    const more = await fay.call<{ project: { id: string } }>('POST', '/projects', {
      slug: 'second',
      name: 'Second',
      repositories: [],
    });
    await later();
    expect((await fay.ais())[0]!.projectIds).toContain(more.data.project.id);

    // Connected again: a new key, the same AI.
    const again = await fay.call<OwnAiKey>('POST', '/ais', { ai: 'claude', computer: mac });
    expect(again.data.agentId).toBe(key.agentId);
    expect((await withKey(key.token, `/agents/${key.agentId}`)).status).toBe(401);
    expect((await withKey(again.data.token, `/agents/${key.agentId}`)).status).toBe(200);
  });

  it('E15: are named after their computer when there are two', async () => {
    const fay = await founder();
    await fay.call('POST', '/ais', { ai: 'grok', computer: mac });
    await fay.call('POST', '/ais', {
      ai: 'grok',
      computer: { id: 'b'.repeat(20), name: 'Laptop' },
    });
    expect((await fay.ais()).map((a) => a.name).sort()).toEqual([
      'Grok (Laptop)',
      'Grok (Work Mac)',
    ]);
  });

  it('end when their person disconnects them, and nobody else can', async () => {
    const fay = await founder();
    const { data: key } = await fay.call<OwnAiKey>('POST', '/ais', { ai: 'codex', computer: mac });
    const ann = await app('ann');
    await ann.call('GET', '/me');
    expect((await ann.call('DELETE', `/ais/${key.agentId}`)).status).toBe(404);
    // An AI cannot add or remove one.
    const byAi = await fetch(`${s.url}/ais/${key.agentId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${key.token}` },
    });
    expect(byAi.status).toBe(403);
    expect((await fay.call('DELETE', `/ais/${key.agentId}`)).status).toBe(200);
    expect((await withKey(key.token, `/agents/${key.agentId}`)).status).toBe(401);
    expect((await fay.ais()).filter((a) => a.answers)).toEqual([]);
    // And back.
    await fay.call('POST', '/ais', { ai: 'codex', computer: mac });
    expect((await fay.ais())[0]).toMatchObject({ name: 'ChatGPT', answers: true });
  });

  it('E23: end from any of their organizations, as at a sign-out', async () => {
    const repos = ['acme/lab', 'beta/lab'].map((name) => gh.repo(name, { fay: 'admin' }));
    const fay = await app('fay');
    const keys: OwnAiKey[] = [];
    for (const { id } of repos) {
      await fay.call('POST', '/github/connect', { repoId: id });
      const r = await fay.call<OwnAiKey>('POST', '/ais', { ai: 'claude', computer: mac });
      keys.push(r.data);
    }
    expect(keys[0]!.workspaceId).not.toBe(keys[1]!.workspaceId);
    for (const key of keys) {
      expect((await fay.call('DELETE', `/ais/${key.agentId}`)).status).toBe(200);
      expect((await withKey(key.token, `/agents/${key.agentId}`)).status).toBe(401);
    }
  });

  it('keeps their names from everybody else', async () => {
    const fay = await founder();
    const r = await fay.call('POST', '/agents/register', {
      agent: { agentKey: 'app:x', provider: 'codex', displayName: 'X' },
      developer: { handle: 'fay' },
      session: { project: fay.project },
    });
    expect(r.status).toBe(403);
  });
});
