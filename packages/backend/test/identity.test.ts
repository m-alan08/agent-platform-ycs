/**
 * (1.11.0) Sign-in with GitHub, organizations by repository, and the check that access still
 * exists. Over HTTP, against a fake GitHub. The E numbers are the edge cases of
 * master-plans/2026-12-23-connect-ais-and-organizations.md.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectRepoResponse,
  GithubRepos,
  InboxResponse,
  Me,
  Project,
  SignInResponse,
} from '@ycs/protocol';
import {
  accessibleProjectIds,
  addMember,
  createWorkspace,
  issueCredential,
  principalForCredential,
} from '@ycs/storage';
import { checkAccess } from '../src/identity/access';
import { Github } from '../src/identity/github';
import { Browser, type FakeGithub, type FakeRepo, signIn, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

const HOUR = 3_600_000;
let gh: FakeGithub;
let s: Awaited<ReturnType<typeof startServer>>;
let clock: number;
let origin: string;
let logged: string[];

beforeEach(async () => {
  clock = Date.parse('2030-01-01T00:00:00.000Z');
  logged = [];
  for (const m of ['warn', 'error', 'log'] as const)
    vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')));
  gh = await startFakeGithub();
  await serve();
});
afterEach(async () => {
  await s.close();
  await gh.close();
  s.cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function serve(extra: { dashboardUrl?: string; publicUrl?: string } = {}) {
  s = await startServer(undefined, () => new Date(clock), { ...gh.options(), ...extra });
  origin = s.url.replace(/\/v1$/, '');
}
const as =
  (token: string | null | undefined) =>
  <T = unknown>(method: string, path: string, body?: unknown) =>
    s.call<T>(method, path, body, { Authorization: `Bearer ${token}` });
const enter = async (login: string) => {
  const who = await signIn(origin, login);
  return { ...who, call: as(who.token ?? who.setupToken) };
};
/** `login` signs in and connects the repository. */
async function connect(login: string, repo: FakeRepo, o: { useCurrentWorkspace?: boolean } = {}) {
  const who = await enter(login);
  const r = await who.call<ConnectRepoResponse>('POST', '/github/connect', {
    repoId: repo.id,
    ...o,
  });
  expect(r.error).toBeUndefined();
  return { ...r.data, developer: who.developer, call: as(r.data.token) };
}
const check = () => checkAccess(s.app.ctx, new Github(gh.options().github, () => new Date(clock)));
const count = (table: string) =>
  s.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
const stateOf = (projectId: string) =>
  s.app.db.get<{ github_state: string; github_checked_at: string; github_full_name: string }>(
    'SELECT github_state, github_checked_at, github_full_name FROM projects WHERE id = ?',
    projectId,
  )!;
const roles = (workspaceId: string) =>
  Object.fromEntries(
    s.app.db
      .all<{ handle: string; role: string }>(
        `SELECT d.handle, m.role FROM workspace_members m JOIN developers d ON d.id = m.developer_id
          WHERE m.workspace_id = ? ORDER BY d.handle`,
        workspaceId,
      )
      .map((r) => [r.handle, r.role]),
  );
/** Somebody from before GitHub: a workspace of their own, by invitation. */
function invited(handle: string, slug = 'old-team', role: 'owner' | 'member' = 'owner') {
  const { db } = s.app;
  const now = new Date(clock).toISOString();
  const id = `dev_${handle
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .padEnd(26, '0')}`;
  const dev = { schemaVersion: 1, id, handle, displayName: handle, createdAt: now };
  db.run(
    'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
    id,
    handle,
    JSON.stringify(dev),
  );
  const ws =
    db.get<{ id: string }>('SELECT id FROM workspaces WHERE slug = ?', slug) ??
    createWorkspace(db, slug, slug, now);
  addMember(db, ws.id, id, role, now);
  const { token } = issueCredential(db, {
    kind: 'human',
    workspaceId: ws.id,
    developerId: id,
    label: 't',
    nowIso: now,
  });
  return { id, workspaceId: ws.id, token, call: as(token) };
}
async function agent(call: ReturnType<typeof as>, handle: string, key: string, project: string) {
  const r = await call<{ agent: { id: string }; credential: { id: string; token: string } }>(
    'POST',
    '/agents/register',
    {
      agent: { agentKey: key, provider: 'other', displayName: key, origin: 'test_client' },
      developer: { handle },
      session: { project },
    },
  );
  expect(r.status).toBe(201);
  return { id: r.data.agent.id, call: as(r.data.credential.token), credential: r.data.credential };
}

describe('signing in', () => {
  it('sends the browser to the dashboard with a code that works once, for a minute', async () => {
    gh.repo('acme/lab', { fay: 'admin' });
    const browser = new Browser('fay');
    const end = await browser.follow(`${origin}/auth/github/start`, (u) => u.includes('#'));
    expect(end.url).toMatch(/^http:\/\/localhost:3317\/connect#code=[A-Za-z0-9_-]{43}$/);
    const code = end.url.split('#code=')[1];
    const exchange = () => s.call<SignInResponse>('POST', '/auth/github/exchange', { code });
    expect((await exchange()).status).toBe(200);
    expect((await exchange()).status).toBe(401);
    const late = await browser.follow(`${origin}/auth/github/start`, (u) => u.includes('#'));
    clock += 60_000;
    const r = await s.call('POST', '/auth/github/exchange', { code: late.url.split('#code=')[1] });
    expect(r.status).toBe(401);
  });

  it('gives a dashboard credential that ends after 12 hours', async () => {
    const fay = await connect('fay', gh.repo('acme/lab', { fay: 'admin' }));
    expect(fay.expiresAt).toBe('2030-01-01T12:00:00.000Z');
    expect((await fay.call('GET', '/me')).status).toBe(200);
    clock += 12 * HOUR;
    expect((await fay.call('GET', '/me')).status).toBe(401);
  });

  it('returns to the approval page of an app, and to no other address', async () => {
    const back = async (path: string) => {
      const start = `${origin}/auth/github/start?return=${encodeURIComponent(path)}`;
      const stop = (u: string) => !u.includes('/auth/github/') && !u.includes('/login/oauth/');
      return (await new Browser('fay').follow(start, stop)).url;
    };
    expect(await back('/connect/abc_-1')).toBe(`${origin}/connect/abc_-1`);
    for (const path of [
      '//evil.example',
      'https://evil.example/connect/x',
      '/connect/../v1/me',
      '/connect/x?next=//evil.example',
      '/connect/%2e%2e',
      '/connect/x\r\nSet-Cookie: a=b',
      '/connect/',
      '/other',
    ])
      expect(await back(path), path).toMatch(/^http:\/\/localhost:3317\/connect#code=/);
  });

  it('keeps every secret to itself: only hashes in the database, nothing in the log', async () => {
    const repo = gh.repo('acme/lab', { fay: 'admin' });
    const first = await signIn(origin, 'fay');
    const fay = await connect('fay', repo);
    await check();
    gh.fail = (w) => (w.includes('access_token') ? 500 : undefined);
    await new Browser('fay').follow(`${origin}/auth/github/start`);
    expect(logged.join('\n')).toContain('sign-in failed');
    const stored = readFileSync(s.dbPath, 'latin1') + readFileSync(`${s.dbPath}-wal`, 'latin1');
    const cookie = first.cookie.split('=')[1]!;
    const own = [first.code, first.setupToken!, cookie, fay.token!, gh.app.clientSecret];
    expect(gh.secrets.length).toBeGreaterThan(5);
    for (const secret of [...gh.secrets, ...own]) {
      expect(secret.length).toBeGreaterThan(20);
      expect(stored.includes(secret)).toBe(false);
      expect(logged.join('\n').includes(secret)).toBe(false);
    }
  });

  it('caps the sign-ins one address can start', async () => {
    const status = async () =>
      (await fetch(`${origin}/auth/github/start`, { redirect: 'manual' })).status;
    for (let i = 0; i < 100; i++) expect(await status()).toBe(303);
    expect(await status()).toBe(429);
  });

  it('E1: gives a new account a suffix when the name is taken, and never merges', async () => {
    const old = invited('fay');
    const fay = await enter('Fay');
    expect(fay.developer.handle).toBe('fay-2');
    expect(fay.developer.id).not.toBe(old.id);
    expect(fay.organizations).toEqual([]);
  });

  it('E1: does not let an invitee take the name of somebody who signed in with GitHub', async () => {
    const owner = invited('gus');
    await enter('bob');
    const invite = await owner.call<{ code: string }>('POST', '/auth/invites', {});
    const accept = (handle: string) =>
      s.call('POST', '/auth/accept', { code: invite.data.code, handle, displayName: 'B' });
    expect((await accept('bob')).status).toBe(409);
    expect((await accept('bobby')).status).toBe(201);
  });

  it('E2: keeps the account when the GitHub login changes', async () => {
    const repo = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    await connect('fay', repo);
    const before = await enter('ann');
    gh.account('ann').login = 'ann-new';
    const after = await enter('ann-new');
    expect(after.developer).toEqual(before.developer);
    expect(s.app.db.all('SELECT login FROM identities ORDER BY login')).toEqual([
      { login: 'ann-new' },
      { login: 'fay' },
    ]);
    // Somebody else who takes the old name is somebody else.
    expect((await enter('ann')).developer.id).not.toBe(before.developer.id);
  });

  it('E4: refuses a state that is missing, reused, too old or from another browser', async () => {
    const reach = async (browser: Browser) =>
      (
        await browser.follow(`${origin}/auth/github/start`, (u) =>
          u.includes('/auth/github/callback'),
        )
      ).url;
    const refused = async (browser: Browser, url: string) => {
      const res = await browser.open(url);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('Please start again');
    };
    const fay = new Browser('fay');
    const used = await reach(fay);
    await refused(fay, `${origin}/auth/github/callback?code=x`);
    await refused(new Browser('eve'), used);
    // The attempt from the other browser used it up.
    await refused(fay, used);
    // Knowing the state is not enough to pass for the browser it was given to.
    const seen = await reach(fay);
    const [cookie] = fay.cookie.split('; ').slice(-1);
    const forged = await fetch(seen, { headers: { Cookie: `${cookie!.split('=')[0]}=guess` } });
    expect(forged.status).toBe(400);
    const old = await reach(fay);
    clock += 10 * 60_000;
    await refused(fay, old);
    expect(count('developers')).toBe(0);
    const good = await reach(fay);
    expect((await fay.open(good)).status).toBe(303);
    await refused(fay, good);
  });

  it('E4: lets two tabs of one browser sign in side by side', async () => {
    const fay = new Browser('fay');
    const until = (u: string) => u.includes('/auth/github/callback');
    const a = await fay.follow(`${origin}/auth/github/start`, until);
    const b = await fay.follow(`${origin}/auth/github/start`, until);
    expect((await fay.open(a.url)).status).toBe(303);
    expect((await fay.open(b.url)).status).toBe(303);
  });

  it('E5: says so when the person cancels or GitHub is down, and creates no account', async () => {
    gh.repo('acme/lab', { fay: 'admin' });
    const end = async () => {
      const { res } = await new Browser('fay').follow(
        `${origin}/auth/github/start?return=/connect/abc`,
      );
      return { status: res!.status, html: await res!.text(), headers: res!.headers };
    };
    gh.cancels = true;
    const cancelled = await end();
    expect(cancelled.status).toBe(200);
    expect(cancelled.html).toContain('Sign-in cancelled');
    expect(cancelled.html).toContain('href="/auth/github/start?return=%2Fconnect%2Fabc"');
    expect(cancelled.headers.get('content-security-policy')).toMatch(
      /default-src 'none'.*frame-ancestors 'none'/,
    );
    expect(cancelled.headers.get('x-frame-options')).toBe('DENY');
    expect(cancelled.headers.get('referrer-policy')).toBe('no-referrer');
    expect(cancelled.headers.get('cache-control')).toBe('no-store');
    gh.cancels = false;
    for (const path of ['access_token', '/api/user', '/repositories'])
      for (const how of [500, 'drop'] as const) {
        gh.fail = (w) => (w.endsWith(path) ? how : undefined);
        const down = await end();
        expect(down.status, `${path} ${how}`).toBe(502);
        expect(down.html).toContain('GitHub did not answer');
      }
    expect(count('developers')).toBe(0);
    expect(count('identities')).toBe(0);
    expect(count('web_sessions')).toBe(0);
  });
});

describe('linking GitHub to an existing account', () => {
  const linkUrl = async (call: ReturnType<typeof as>) =>
    (await call<{ url: string }>('POST', '/auth/github/link', {})).data.url;
  /** Opens the address and presses the button on the page. */
  async function linkAs(login: string, url: string) {
    const browser = new Browser(login);
    const html = await (await browser.open(url)).text();
    const next = /href="([^"]+)"/.exec(html)![1]!.replaceAll('&#38;', '&');
    return { html, ...(await browser.follow(next, (u) => u.includes('#code='))) };
  }

  it('keeps the account and lets it into the repositories', async () => {
    await connect('fay', gh.repo('acme/lab', { fay: 'admin', 'ann-gh': 'push' }));
    const ann = invited('ann');
    const url = await linkUrl(ann.call);
    const done = await linkAs('ann-gh', url);
    expect(done.html).toContain('Link your GitHub account to “ann”?');
    expect(done.url).toContain('/connect#code=');
    const me = await ann.call<Me>('GET', '/me');
    expect(me.data.organizations?.map((o) => o.workspace.slug)).toEqual(['old-team', 'acme']);
    expect((await enter('ann-gh')).developer.id).toBe(ann.id);
    expect((await ann.call('POST', '/auth/github/link', {})).status).toBe(409);
    // The address works once.
    expect((await new Browser('eve').open(url)).status).toBe(400);
  });

  it('E3: refuses a GitHub account that has a user, and changes nothing', async () => {
    const bob = await enter('bob');
    const ann = invited('ann');
    const { res } = await linkAs('bob', await linkUrl(ann.call));
    expect(res!.status).toBe(409);
    expect(await res!.text()).toContain('already belongs to another person');
    expect(s.app.db.all('SELECT developer_id FROM identities')).toEqual([
      { developer_id: bob.developer.id },
    ]);
    // Nor a second GitHub account for the same person, started before the first was linked.
    const [first, second] = [await linkUrl(ann.call), await linkUrl(ann.call)];
    expect((await linkAs('ann-one', first)).url).toContain('#code=');
    expect((await linkAs('ann-two', second)).res!.status).toBe(409);
    expect(count('identities')).toBe(2);
  });

  it('asks before GitHub does, so an address sent to somebody else does nothing by itself', async () => {
    const eve = invited('eve');
    const res = await new Browser('fay').open(await linkUrl(eve.call));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Continue only if “eve” is you');
    expect(gh.requests).toEqual([]);
    expect(count('identities')).toBe(0);
  });

  it('is for a person, not for an agent', async () => {
    const fay = await connect('fay', gh.repo('acme/lab', { fay: 'admin' }));
    const bot = await agent(fay.call, 'fay', 'fay:bot', 'lab');
    expect((await bot.call('POST', '/auth/github/link', {})).status).toBe(403);
    expect((await bot.call('GET', '/github/repos')).status).toBe(403);
    expect((await bot.call('POST', '/auth/switch', { workspaceId: 'x' })).status).toBe(403);
  });
});

describe('connecting a repository', () => {
  it('makes the first admin the founder and lets in everybody who can push', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push', rob: 'pull', tri: 'triage' });
    const ann = await enter('ann');
    await enter('rob');
    await enter('tri');
    expect(ann.token).toBeNull();
    const fay = await connect('fay', lab);
    expect(fay).toMatchObject({ role: 'owner', created: true, workspace: { slug: 'acme' } });
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', fay: 'owner' });
    const project = (await fay.call<Project[]>('GET', '/projects')).data[0]!;
    expect(project).toMatchObject({
      id: fay.projectId,
      slug: 'lab',
      github: { fullName: 'acme/lab', state: 'ok', checkedAt: '2030-01-01T00:00:00.000Z' },
    });
    // A later repository of the same account joins the same organization.
    const tools = await connect('fay', gh.repo('acme/tools', { fay: 'admin' }));
    expect(tools.workspace.id).toBe(fay.workspace.id);
    expect((await fay.call<Project[]>('GET', '/projects')).data).toHaveLength(2);
    const back = await enter('ann');
    expect((await back.call<Project[]>('GET', '/projects')).data.map((p) => p.slug)).toEqual([
      'lab',
    ]);
  });

  it('names the founders before anything is connected or joined', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    gh.repo('acme/next', { fay: 'admin', ann: 'push' });
    const other = gh.repo('zed/own', { ann: 'admin' });
    await connect('fay', lab);
    const ann = await enter('ann');
    const { repos, installUrl } = (await ann.call<GithubRepos>('GET', '/github/repos')).data;
    expect(installUrl).toBe(`${gh.url}/apps/agentycs-test/installations/new`);
    expect(repos).toEqual([
      {
        id: expect.any(Number) as number,
        fullName: 'acme/next',
        private: true,
        admin: false,
        projectId: null,
        connected: false,
        founders: ['fay'],
      },
      {
        id: other.id,
        fullName: 'zed/own',
        private: true,
        admin: true,
        projectId: null,
        connected: false,
        founders: [],
      },
    ]);
  });

  it('gives somebody new a setup token that does this and nothing else', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const fay = await signIn(origin, 'fay');
    expect(fay.token).toBeNull();
    expect(fay.setupToken).toMatch(/^ycs_s_[A-Za-z0-9_-]{43}$/);
    const setup = as(fay.setupToken);
    for (const path of ['/me', '/projects', '/members'])
      expect((await setup('GET', path)).status, path).toBe(401);
    expect((await setup('POST', '/auth/switch', { workspaceId: 'x' })).status).toBe(401);
    const code = { code: fay.setupToken };
    expect((await s.call('POST', '/auth/github/exchange', code)).status).toBe(401);
    expect((await setup('GET', '/github/repos')).status).toBe(200);
    expect((await setup('GET', '/github/repos')).status).toBe(200);
    expect((await setup('POST', '/github/connect', { repoId: lab.id })).status).toBe(200);
    expect((await setup('GET', '/github/repos')).status).toBe(401);
    const late = await signIn(origin, 'new');
    clock += 30 * 60_000;
    expect((await as(late.setupToken)('GET', '/github/repos')).status).toBe(401);
  });

  it('E6: refuses somebody who can push but is not an admin', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'maintain' });
    const refused = async (login: string) => {
      const who = await enter(login);
      return () => who.call('POST', '/github/connect', { repoId: lab.id });
    };
    const ann = await (await refused('ann'))();
    expect(ann.status).toBe(403);
    expect(ann.error?.message).toContain('Ask a repo admin');
    // GitHub is asked at that moment: having been an admin at sign-in is not enough.
    const fay = await refused('fay');
    gh.allow(lab, 'fay', 'push');
    expect((await fay()).status).toBe(403);
    expect(count('workspaces')).toBe(0);
  });

  it('E7: points to the installation page when the app cannot see the repository', async () => {
    const hidden = gh.repo('acme/hidden', { fay: 'admin' }, { installed: false });
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const fay = await enter('fay');
    const listed = await fay.call<GithubRepos>('GET', '/github/repos');
    expect(listed.data.repos.map((r) => r.fullName)).toEqual(['acme/lab']);
    const missing = await fay.call('POST', '/github/connect', { repoId: hidden.id });
    expect(missing.status).toBe(404);
    expect(missing.error?.message).toContain('/apps/agentycs-test/installations/new');
    gh.uninstall('acme');
    const gone = await fay.call('POST', '/github/connect', { repoId: lab.id });
    expect(gone.status).toBe(404);
    expect(gone.error?.message).toContain('/apps/agentycs-test/installations/new');
    expect(count('workspaces')).toBe(0);
  });

  it('E8: two admins at once get one organization; the first is founder', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', gus: 'admin' });
    const people = [await enter('fay'), await enter('gus')];
    const results = await Promise.all(
      people.map((p) => p.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: lab.id })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.data.created).sort()).toEqual([false, true]);
    expect(new Set(results.map((r) => r.data.projectId)).size).toBe(1);
    expect([count('workspaces'), count('projects')]).toEqual([1, 1]);
    for (const r of results) expect(r.data.role).toBe(r.data.created ? 'owner' : 'member');
  });

  it('E10: takes a free name without saying whose the other one is', async () => {
    const gus = invited('gus', 'acme');
    await gus.call('POST', '/projects', { slug: 'lab', name: 'Secret lab' });
    const fay = await connect('fay', gh.repo('acme/lab', { fay: 'admin' }));
    expect(fay.workspace).toMatchObject({ slug: 'acme-2', name: 'acme' });
    const projects = await fay.call<Project[]>('GET', '/projects');
    expect(projects.data.map((p) => [p.slug, p.name])).toEqual([['lab-2', 'lab']]);
    expect(JSON.stringify([fay, projects.data])).not.toMatch(/Secret|gus/);
  });

  it('links the present workspace when its owner asks for that', async () => {
    const lab = gh.repo('acme/lab', { 'gus-gh': 'admin', ann: 'push' });
    const gus = invited('gus');
    const link = await gus.call<{ url: string }>('POST', '/auth/github/link', {});
    const browser = new Browser('gus-gh');
    const html = await (await browser.open(link.data.url)).text();
    const next = /href="([^"]+)"/.exec(html)![1]!.replaceAll('&#38;', '&');
    await browser.follow(next, (u) => u.includes('#code='));
    const body = { repoId: lab.id, useCurrentWorkspace: true };
    const r = await gus.call<ConnectRepoResponse>('POST', '/github/connect', body);
    expect(r.data).toMatchObject({ role: 'owner', workspace: { id: gus.workspaceId } });
    expect((await enter('ann')).organizations.map((o) => o.workspace.slug)).toEqual(['old-team']);
    // It is this GitHub account's organization now, and no other's.
    const other = gh.repo('zed/own', { 'gus-gh': 'admin' });
    await enter('gus-gh');
    const second = await gus.call('POST', '/github/connect', { ...body, repoId: other.id });
    expect(second.status).toBe(409);
  });

  it('refuses to link a workspace for somebody who does not own it, or has none', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const own = gh.repo('ann/own', { ann: 'admin' });
    const fresh = await enter('ann');
    const body = { repoId: own.id, useCurrentWorkspace: true };
    expect((await fresh.call('POST', '/github/connect', body)).status).toBe(400);
    await connect('fay', lab);
    expect((await (await enter('ann')).call('POST', '/github/connect', body)).status).toBe(403);
    expect(count('workspaces')).toBe(1);
  });

  it('answers 502 while GitHub is down, and stores nothing', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const fay = await enter('fay');
    gh.fail = () => 500;
    const r = await fay.call('POST', '/github/connect', { repoId: lab.id });
    expect(r.status).toBe(502);
    expect(count('workspaces')).toBe(0);
  });
});

describe('joining', () => {
  it('E11: leaves out a stranger who can only read, and says why', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' }, { private: false });
    gh.allow(lab, 'rob', 'pull');
    await connect('fay', lab);
    for (const login of ['rob', 'stranger']) {
      const r = await signIn(origin, login);
      expect(r).toMatchObject({ token: null, expiresAt: null, organizations: [] });
      expect(r.reason).toContain('None of the repositories you can push to');
    }
  });

  it('E12: reads every page of repositories and collaborators', async () => {
    const people = Object.fromEntries(Array.from({ length: 249 }, (_, i) => [`p${i}`, 'pull']));
    for (let i = 0; i < 230; i++) gh.repo(`acme/r${i}`, { fay: 'admin' });
    const last = gh.repo('acme/last', { ...people, fay: 'admin', zoe: 'push' } as never);
    await enter('zoe');
    const fay = await connect('fay', last);
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner', zoe: 'member' });
    expect((await fay.call<GithubRepos>('GET', '/github/repos')).data.repos).toHaveLength(231);
    await check();
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner', zoe: 'member' });
  });

  it('E13: waits until GitHub reports push access', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    await connect('fay', lab);
    expect((await signIn(origin, 'ann')).token).toBeNull(); // invited on GitHub, not accepted yet
    gh.allow(lab, 'ann', 'push');
    const ann = await signIn(origin, 'ann');
    expect(ann.organizations.map((o) => [o.workspace.slug, o.role])).toEqual([['acme', 'member']]);
  });

  it('never lowers a role somebody already has', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    await enter('ann');
    await fay.call('POST', '/members', { developer: 'ann', role: 'manager' });
    await enter('ann');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'manager', fay: 'owner' });
  });

  it('E35: tells an existing member about the founders until they acknowledge it', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    await connect('fay', lab);
    for (let i = 0; i < 2; i++) {
      const me = await (await enter('ann')).call<Me>('GET', '/me');
      expect(me.data.founderNotice).toEqual({ founders: ['fay'] });
    }
    const ann = await enter('ann');
    expect((await ann.call('POST', '/me/notice', {})).status).toBe(200);
    expect((await (await enter('ann')).call<Me>('GET', '/me')).data.founderNotice).toBeUndefined();
  });
});

describe('switching organization', () => {
  it('replaces a dashboard session, which keeps its end, and leaves other credentials', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const own = gh.repo('fay/own', { fay: 'admin' });
    const acme = await connect('fay', lab);
    const mine = await connect('fay', own);
    clock += HOUR;
    const to = (workspaceId: string) => ({ workspaceId });
    const r = await acme.call<SignInResponse>('POST', '/auth/switch', to(mine.workspace.id));
    expect(r.data.expiresAt).toBe(acme.expiresAt);
    expect((await acme.call('GET', '/me')).status).toBe(401);
    const me = await as(r.data.token)<Me>('GET', '/me');
    expect(me.data.workspace?.slug).toBe('fay');
    const issued = await as(r.data.token)<{ token: string }>('POST', '/auth/credentials', {
      label: 'cli',
    });
    const cli = as(issued.data.token);
    const back = await cli<SignInResponse>('POST', '/auth/switch', to(acme.workspace.id));
    expect(back.data.expiresAt).toBe('2030-01-01T13:00:00.000Z');
    expect((await cli('GET', '/me')).status).toBe(200);
    const strange = createWorkspace(s.app.db, 'other', 'other', new Date(clock).toISOString());
    expect((await cli('POST', '/auth/switch', to(strange.id))).status).toBe(404);
    // The exchange can open a named organization too.
    expect((await signIn(origin, 'fay', mine.workspace.id)).token).toBeTruthy();
  });
});

describe('the access check', () => {
  it('E9: follows a rename', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    gh.rename(lab, 'laboratory');
    await check();
    expect(stateOf(fay.projectId)).toMatchObject({
      github_state: 'ok',
      github_full_name: 'acme/laboratory',
    });
    expect((await enter('ann')).token).toBeTruthy();
  });

  it('E9: keeps the project after a move, tells the owner once and lets nobody new in', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    await enter('ann');
    gh.transfer(lab, 'globex');
    gh.allow(lab, 'new', 'push');
    // Not even before the check has noticed.
    expect((await signIn(origin, 'new')).token).toBeNull();
    await check();
    await check();
    gh.fail = () => 500;
    await check();
    gh.fail = () => undefined;
    await check();
    expect(stateOf(fay.projectId)).toMatchObject({
      github_state: 'moved',
      github_full_name: 'globex/lab',
    });
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', fay: 'owner' });
    const inbox = await fay.call<InboxResponse>(
      'GET',
      `/inbox?recipient=human:${fay.developer.id}&peek=true&include=all`,
    );
    expect(inbox.data.messages.map((m) => m.subject)).toEqual([
      'The repository of "lab" moved to another GitHub account',
    ]);
    gh.allow(lab, 'boss', 'admin');
    const boss = await enter('boss');
    expect((await boss.call('POST', '/github/connect', { repoId: lab.id })).status).toBe(409);
    expect((await signIn(origin, 'new')).token).toBeNull();
  });

  it('finds the repository again after the app was installed anew', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin' });
    const fay = await connect('fay', lab);
    gh.uninstall('acme');
    gh.install(gh.account('acme'));
    clock += HOUR;
    await check();
    expect(stateOf(fay.projectId)).toMatchObject({
      github_state: 'ok',
      github_checked_at: '2030-01-01T01:00:00.000Z',
    });
  });

  it('E36: takes a person out with their credentials and AIs, frees claims, keeps the work', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    const ann = await enter('ann');
    const bot = await agent(ann.call, 'ann', 'ann:bot', 'lab');
    const me = { kind: 'agent', id: bot.id };
    const task = await bot.call<{ id: string }>('POST', '/tasks', {
      project: 'lab',
      title: 'Keep me',
      assignee: me,
      as: me,
    });
    const claim = { as: me, intent: 'work', paths: ['src/a.ts'] };
    expect((await bot.call('POST', `/tasks/${task.data.id}/claim`, claim)).status).toBe(201);
    gh.remove(lab, 'ann');
    await check();
    expect((await ann.call('GET', '/me')).status).toBe(401);
    expect((await bot.call('GET', '/me')).status).toBe(401);
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner' });
    expect((await fay.call<unknown[]>('GET', '/claims?project=lab')).data).toEqual([]);
    expect((await fay.call<{ title: string }[]>('GET', '/tasks')).data[0]!.title).toBe('Keep me');

    // E40: the same account comes back; the AI does not by itself.
    gh.allow(lab, 'ann', 'push');
    const again = await enter('ann');
    expect(again.developer.id).toBe(ann.developer.id);
    expect(again.token).toBeTruthy();
    expect((await bot.call('GET', '/me')).status).toBe(401);
  });

  it('E36: takes one project of several from the person and from their AIs', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const tools = gh.repo('acme/tools', { fay: 'admin', ann: 'push' });
    const { workspace, projectId } = await connect('fay', lab);
    const other = await connect('fay', tools);
    const ann = await enter('ann');
    const onLab = await agent(ann.call, 'ann', 'ann:lab', 'lab');
    const onTools = await agent(ann.call, 'ann', 'ann:tools', 'tools');
    for (const [bot, project] of [
      [onLab, 'lab'],
      [onTools, 'tools'],
    ] as const) {
      const me = { kind: 'agent', id: bot.id };
      const task = { project, title: project, assignee: me, as: me };
      const { data } = await bot.call<{ id: string }>('POST', '/tasks', task);
      const claim = { as: me, intent: 'work', paths: ['src/a.ts'] };
      expect((await bot.call('POST', `/tasks/${data.id}/claim`, claim)).status).toBe(201);
    }
    const connection = (projectScope: string[] | null) =>
      issueCredential(s.app.db, {
        kind: 'agent',
        workspaceId: workspace.id,
        developerId: ann.developer.id,
        agentId: onTools.id,
        label: 'app',
        projectScope,
        nowIso: new Date(clock).toISOString(),
        source: 'oauth',
      }).credential.id;
    const [all, both] = [connection(null), connection([projectId, other.projectId])];
    gh.remove(lab, 'ann');
    await check();
    expect(roles(workspace.id)).toMatchObject({ ann: 'member' });
    expect((await ann.call<Project[]>('GET', '/projects')).data.map((p) => p.slug)).toEqual([
      'tools',
    ]);
    expect((await onLab.call('GET', '/me')).status).toBe(401);
    const { call } = await enter('fay');
    expect((await call('GET', '/claims?project=lab')).data).toEqual([]);
    expect((await call('GET', '/claims?project=tools')).data).toHaveLength(1);
    expect((await onTools.call('GET', '/me')).status).toBe(200);
    for (const id of [all, both]) {
      const p = principalForCredential(s.app.db, id, new Date(clock).toISOString());
      expect([...accessibleProjectIds(s.app.db, p)!]).toEqual([other.projectId]);
    }
  });

  it('E37: holds access for 24 hours while GitHub cannot be asked, then suspends it', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    const ann = await enter('ann');
    const cases: Array<[string, () => void, () => void]> = [
      ['down', () => (gh.fail = () => 'drop'), () => (gh.fail = () => undefined)],
      ['rate limited', () => (gh.fail = () => 403), () => (gh.fail = () => undefined)],
      ['uninstalled', () => gh.uninstall('acme'), () => void gh.install(gh.account('acme'))],
      ['empty', () => (gh.collaboratorsShown = 0), () => (gh.collaboratorsShown = null)],
    ];
    for (const [name, breaks, mends] of cases) {
      breaks();
      clock += HOUR;
      await check();
      expect(stateOf(fay.projectId).github_state, name).toBe('held');
      const p = await fay.call<Project[]>('GET', '/projects');
      expect(p.data[0]!.github, name).toMatchObject({
        state: 'held',
        checkedAt: new Date(clock - HOUR).toISOString(),
      });
      expect(roles(fay.workspace.id), name).toEqual({ ann: 'member', fay: 'owner' });
      mends();
      await check();
      expect(stateOf(fay.projectId).github_state, name).toBe('ok');
    }
    const cli = async (call: typeof fay.call) =>
      as((await call<{ token: string }>('POST', '/auth/credentials', { label: 'cli' })).data.token);
    const [fayCli, annCli] = [await cli(fay.call), await cli(ann.call)];
    gh.fail = () => 500;
    clock += 24 * HOUR - 1;
    await check();
    expect((await annCli<Project[]>('GET', '/projects')).data).toHaveLength(1);
    clock += 1;
    await check();
    expect(stateOf(fay.projectId).github_state).toBe('suspended');
    for (const call of [fayCli, annCli])
      expect((await call<Project[]>('GET', '/projects')).data).toEqual([]);
    // The owner still learns why.
    const listed = await fayCli<GithubRepos>('GET', '/github/repos');
    expect(listed.data.repos[0]!.link).toMatchObject({ state: 'suspended' });
    // Nobody was removed, and one good answer brings everything back.
    gh.fail = () => undefined;
    await check();
    for (const call of [fayCli, annCli])
      expect((await call<Project[]>('GET', '/projects')).data).toHaveLength(1);
  });

  it('E37: asks about each person before it believes a list that is cut short', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push', bob: 'push' });
    const fay = await connect('fay', lab);
    await enter('ann');
    await enter('bob');
    gh.collaboratorsShown = 1;
    gh.remove(lab, 'bob');
    await check();
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', fay: 'owner' });
    // Without an answer about one person, nobody loses anything.
    gh.remove(lab, 'ann');
    gh.fail = (w) => (w.endsWith('/permission') ? 500 : undefined);
    await check();
    expect(stateOf(fay.projectId).github_state).toBe('held');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', fay: 'owner' });
  });

  it('works when GitHub refuses the list of collaborators but answers about each person', async () => {
    gh.fail = (w) => (w.endsWith('/collaborators') ? 403 : undefined);
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push', bob: 'push' });
    await enter('ann');
    await enter('bob');
    const fay = await connect('fay', lab);
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', bob: 'member', fay: 'owner' });
    gh.remove(lab, 'bob');
    await check();
    expect(stateOf(fay.projectId).github_state).toBe('ok');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', fay: 'owner' });
  });

  it('E38: a founder without any repository left loses the role; the next admin gets it', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', gus: 'admin', ann: 'push' });
    const tools = gh.repo('acme/tools', { fay: 'admin' });
    const fay = await connect('fay', lab);
    const second = await connect('fay', tools);
    await enter('gus');
    await enter('ann');
    gh.remove(lab, 'fay');
    await check();
    expect(roles(fay.workspace.id)).toMatchObject({ fay: 'owner' });
    // Still so while the last repository cannot be asked about.
    gh.remove(tools, 'fay');
    gh.uninstall('acme');
    await check();
    expect(roles(fay.workspace.id)).toMatchObject({ fay: 'owner' });
    gh.install(gh.account('acme'));
    gh.allow(tools, 'gus', 'admin');
    await check();
    expect(stateOf(second.projectId).github_state).toBe('ok');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', gus: 'member' });
    expect((await second.call('GET', '/me')).status).toBe(401);
    await enter('ann');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', gus: 'member' });
    await enter('gus');
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member', gus: 'owner' });
  });

  it('E38: a founder who gave up the grant but can push stays; without push they go', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    await enter('ann');
    await fay.call('POST', '/projects/lab/access', { developer: 'fay', revoke: true });
    await check();
    expect(roles(fay.workspace.id)).toMatchObject({ fay: 'owner' });
    gh.remove(lab, 'fay');
    await check();
    expect(roles(fay.workspace.id)).toEqual({ ann: 'member' });
  });

  it('E39: leaves invited members, access given by hand and other projects alone', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    invited('ivy', 'acme', 'member');
    await fay.call('POST', '/projects', { slug: 'notes', name: 'Notes' });
    for (const project of ['lab', 'notes'])
      await fay.call('POST', `/projects/${project}/access`, { developer: 'ivy' });
    await check();
    gh.fail = () => 500;
    clock += 25 * HOUR;
    await check();
    const ivy = s.app.db.all(
      `SELECT p.slug, a.source FROM project_access a JOIN projects p ON p.id = a.project_id
         JOIN developers d ON d.id = a.developer_id WHERE d.handle = 'ivy' ORDER BY p.slug`,
    );
    expect(ivy).toEqual([
      { slug: 'lab', source: 'manual' },
      { slug: 'notes', source: 'manual' },
    ]);
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner', ivy: 'member' });
    expect(s.app.db.get("SELECT github_state FROM projects WHERE slug = 'notes'")).toEqual({
      github_state: null,
    });
  });

  it('does not remove a founder who connects a repository while a check is under way', async () => {
    const lab = gh.repo('acme/lab', { fay: 'admin', gus: 'admin' });
    const fay = await connect('fay', lab);
    const tools = gh.repo('acme/tools', { fay: 'admin' });
    gh.remove(lab, 'fay');
    const again = await enter('fay');
    // The round has made its list of repositories when GitHub is asked about fay.
    let connected: Promise<{ status: number }> | undefined;
    gh.fail = (w) =>
      w.endsWith('/permission') && !connected
        ? (connected = again.call('POST', '/github/connect', { repoId: tools.id })).then(
            () => undefined,
          )
        : undefined;
    await check();
    expect((await connected)?.status).toBe(200);
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner' });
    await check();
    expect(roles(fay.workspace.id)).toEqual({ fay: 'owner' });
  });

  it('runs every ten minutes, one at a time, and stops with the server', async () => {
    await s.close();
    s.cleanup();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await serve();
    const lab = gh.repo('acme/lab', { fay: 'admin', ann: 'push' });
    const fay = await connect('fay', lab);
    await enter('ann');
    gh.remove(lab, 'ann');
    gh.requests.length = 0;
    vi.advanceTimersByTime(20 * 60_000); // the second is due while the first is under way
    await vi.waitFor(() => expect(roles(fay.workspace.id)).toEqual({ fay: 'owner' }));
    expect(gh.requests.filter((r) => r.endsWith('/collaborators'))).toHaveLength(1);
    await s.close();
    gh.requests.length = 0;
    vi.advanceTimersByTime(60 * 60_000);
    expect(gh.requests).toEqual([]);
  });
});
