/**
 * (1.24.0) Who could be in a project and is not yet, over HTTP against a fake GitHub. The E numbers
 * are the edge cases of master-plans/2026-12-30-adding-to-teams.md.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelsView, ConnectRepoResponse, Joining, SignInResponse } from '@ycs/protocol';
import { startWorld } from './connect-world';
import { type FakeGithub, type FakeRepo, signIn, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

let gh: FakeGithub;
let s: Awaited<ReturnType<typeof startServer>>;
let logged: string[];

beforeEach(async () => {
  logged = [];
  for (const m of ['warn', 'error', 'log'] as const)
    vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')));
  gh = await startFakeGithub();
  s = await startServer(undefined, undefined, gh.options());
});
afterEach(async () => {
  await s.close();
  await gh.close();
  s.cleanup();
  vi.restoreAllMocks();
});

const as =
  (token: string | null | undefined) =>
  <T = unknown>(method: string, path: string, body?: unknown) =>
    s.call<T>(method, path, body, { Authorization: `Bearer ${token}` });
const enter = async (login: string, workspaceId?: string) => {
  const who = await signIn(s.url.replace(/\/v1$/, ''), login, workspaceId);
  return { ...who, call: as(who.token ?? who.setupToken) };
};
const connect = async (login: string, repo: FakeRepo) => {
  const who = await enter(login);
  const r = await who.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: repo.id });
  expect(r.error).toBeUndefined();
  return { ...r.data, developer: who.developer, call: as(r.data.token) };
};
const page = (name: string) => `https://github.com/${name}/settings/access`;
const shop = () => gh.repo('acme/shop', { fay: 'admin', ann: 'push', bob: 'maintain' });

describe('who has not joined', () => {
  it('names who can push and is not in yet, until they sign in', async () => {
    const fay = await connect('fay', shop());
    const ask = () => fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`);
    expect((await ask()).data).toEqual({
      repositories: [{ name: 'acme/shop', accessUrl: page('acme/shop'), waiting: ['ann', 'bob'] }],
    });
    await enter('ann');
    expect((await ask()).data.repositories[0]!.waiting).toEqual(['bob']);
  });

  it('knows people by their number: a login that passed to somebody else is not them', async () => {
    const repo = shop();
    const fay = await connect('fay', repo);
    await enter('ann');
    gh.account('ann').login = 'ann-old';
    gh.allow(repo, 'ann', 'push');
    const { data } = await fay.call<Joining>('GET', '/projects/shop/joining');
    expect(data.repositories[0]!.waiting).toEqual(['ann', 'bob']);
  });

  it('E4: no bots, nobody who may only read, nobody who was only invited', async () => {
    const repo = gh.repo('acme/shop', {
      ...{ fay: 'admin', 'renovate[bot]': 'push', rita: 'pull', tom: 'triage' },
    });
    const fay = await connect('fay', repo);
    // Invited on GitHub and not accepted: GitHub does not list them, and neither do we.
    gh.account('ivy');
    const { data } = await fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`);
    expect(data.repositories[0]!.waiting).toEqual([]);
  });

  it('reads every page of a long list', async () => {
    const repo = shop();
    for (let i = 0; i < 130; i++) gh.allow(repo, `dev-${i}`, 'push');
    const fay = await connect('fay', repo);
    const { data } = await fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`);
    expect(data.repositories[0]!.waiting).toHaveLength(132);
  });

  it.each([
    ['refuses', 403],
    ['is broken', 500],
    ['hangs up', 'drop'],
  ] as const)('E2: GitHub %s: the address without names, and no error', async (_, failure) => {
    const fay = await connect('fay', shop());
    gh.fail = (what) => (what.includes('/collaborators') ? failure : undefined);
    const r = await fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`);
    expect(r).toMatchObject({ status: 200 });
    expect(r.data).toEqual({
      repositories: [{ name: 'acme/shop', accessUrl: page('acme/shop') }],
    });
  });

  it('E2: GitHub is slow: nobody waits for it for long', async () => {
    const fay = await connect('fay', shop());
    let go = () => {};
    const slow = new Promise<undefined>((r) => (go = () => r(undefined)));
    gh.fail = (what) => (what.includes('/collaborators') ? slow : undefined);
    const began = Date.now();
    const r = await fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`);
    expect(Date.now() - began).toBeLessThan(6_000);
    expect(r.data).toEqual({
      repositories: [{ name: 'acme/shop', accessUrl: page('acme/shop') }],
    });
    go();
  });

  it('a renamed repository stands once, under its name of today; a moved one lets nobody in', async () => {
    const repo = shop();
    const fay = await connect('fay', repo);
    const ask = async () =>
      (await fay.call<Joining>('GET', `/projects/${fay.projectId}/joining`)).data.repositories;
    gh.rename(repo, 'store');
    expect(await ask()).toEqual([
      { name: 'acme/store', accessUrl: page('acme/store'), waiting: ['ann', 'bob'] },
    ]);
    gh.transfer(repo, 'elsewhere');
    expect(await ask()).toEqual([{ name: 'elsewhere/store', accessUrl: page('elsewhere/store') }]);
  });

  it('E3: no repository on GitHub, and several', async () => {
    const fay = await connect('fay', shop());
    const make = (slug: string, ...remotes: Array<string | undefined>) =>
      fay.call('POST', '/projects', {
        ...{ slug, name: slug },
        repositories: remotes.map((remoteUrl, i) => ({
          name: `r${i}`,
          ...(remoteUrl ? { remoteUrl } : {}),
        })),
      });
    await make('none', undefined, 'https://gitlab.com/acme/x', 'https://github.com.evil.dev/a/b');
    expect((await fay.call<Joining>('GET', '/projects/none/joining')).data).toEqual({
      repositories: [],
    });
    await make(
      'two',
      'https://github.com/acme/web.git',
      'ssh://git@github.com/acme/api',
      'https://github.com/Acme/Web',
    );
    const two = (await fay.call<Joining>('GET', '/projects/two/joining')).data.repositories;
    expect(two.map((r) => r.accessUrl)).toEqual([page('acme/web'), page('acme/api')]);
    expect(two.every((r) => !('waiting' in r))).toBe(true);
  });

  it('E5: a member is refused, and for another organization it is not there', async () => {
    const fay = await connect('fay', shop());
    const ann = await enter('ann');
    const zed = await connect('zed', gh.repo('zed/tools', { zed: 'admin' }));
    const path = `/projects/${fay.projectId}/joining`;
    gh.requests.length = 0;
    expect(await ann.call('GET', path)).toMatchObject({ status: 403 });
    expect(await zed.call('GET', path)).toMatchObject({
      status: 404,
      error: { code: 'project_not_allowed' },
    });
    expect(gh.requests).toEqual([]);
  });

  it('keeps no names, and tells them to no log', async () => {
    const fay = await connect('fay', shop());
    await fay.call('GET', `/projects/${fay.projectId}/joining`);
    const tables = s.app.db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((t) => JSON.stringify(s.app.db.all(`SELECT * FROM "${t.name}"`)));
    expect(tables.filter((t) => /\bbob\b/.test(t))).toEqual([]);
    expect(logged.filter((l) => /\bbob\b/.test(l))).toEqual([]);
  });

  it('works on a server without GitHub too', async () => {
    const free = await startServer();
    await free.call('POST', '/projects', {
      ...{ slug: 'home', name: 'home' },
      repositories: [{ name: 'home', remoteUrl: 'https://github.com/acme/home' }],
    });
    expect((await free.call<Joining>('GET', '/projects/home/joining')).data).toEqual({
      repositories: [{ name: 'acme/home', accessUrl: page('acme/home') }],
    });
    await free.close();
    free.cleanup();
  });
});

describe('E7: the organization of a channel', () => {
  it('is told to somebody who can open it there, and to nobody else', async () => {
    const w = await startWorld();
    try {
      const [maya, ann, bob] = [w.person('maya'), w.person('ann'), w.person('bob')];
      const acme = w.org('acme', maya);
      const own = w.org('own', ann);
      const bobs = w.org('bobs', bob);
      w.member(acme, ann);
      w.member(acme, bob);
      const project = await w.project(acme, maya, 'shop', ann);
      const { data } = await w.dashboard(acme, maya)<ChannelsView>(
        'GET',
        `/channels?as=human:${maya}`,
      );
      const id = data.projects.find((p) => p.id === project)!.channels[0]!.id;
      const path = `/channels/${id}/organization`;
      expect((await w.dashboard(own, ann)('GET', path)).data).toEqual({ workspaceId: acme });
      expect((await w.dashboard(acme, ann)('GET', path)).data).toEqual({ workspaceId: acme });
      // In the organization, but not in the project: the same answer as for no channel at all.
      const no = await w.dashboard(bobs, bob)('GET', path);
      const never = await w.dashboard(bobs, bob)('GET', path.replace(id, 'cnv_nothing'));
      expect([no.status, no.error?.code]).toEqual([404, 'not_found']);
      expect([never.status, never.error?.code]).toEqual([404, 'not_found']);
      expect(no.error!.message.replace(id, 'cnv_nothing')).toBe(never.error!.message);
    } finally {
      await w.close();
    }
  });

  it('signing in lets somebody in who can push, whatever organization they had before', async () => {
    const zed = await connect('zed', gh.repo('zed/tools', { zed: 'admin' }));
    const repo = shop();
    const fay = await connect('fay', repo);
    const { data } = await fay.call<ChannelsView>('GET', `/channels?as=human:${fay.developer.id}`);
    const path = `/channels/${data.projects[0]!.channels[0]!.id}/organization`;
    expect((await zed.call('GET', path)).status).toBe(404);
    gh.allow(repo, 'zed', 'push');
    const again = await enter('zed', zed.workspace.id);
    expect((await again.call('GET', path)).data).toEqual({ workspaceId: fay.workspace.id });
    const moved = await again.call<SignInResponse>('POST', '/auth/switch', {
      workspaceId: fay.workspace.id,
    });
    const there = as(moved.data.token);
    expect(
      (await there('GET', path.replace('/organization', `/posts?as=human:${zed.developer.id}`)))
        .status,
    ).toBe(200);
  });
});
