/**
 * (1.16.0) Making the GitHub App on the server's setup page, against a fake GitHub. The E numbers are
 * the edge cases of master-plans/2026-12-24-works-like-a-normal-ai.md.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Health } from '@ycs/protocol';
import { type AppOptions, createApp } from '../src/app';
import { Browser, type FakeGithub, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

const HOUR = 3_600_000;
let gh: FakeGithub;
let dir: string;
let origin: string;
let clock: number;
let logged: string[];
let app: ReturnType<typeof createApp> | undefined;

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
const keysFile = () => join(dir, 'db.sqlite.github-app.json');
async function serve(extra: Partial<AppOptions> = {}) {
  await app?.close();
  // A new one each time: kept connections to a server that was closed would fail.
  origin = `http://127.0.0.1:${await freePort()}`;
  app = createApp({
    dbPath: join(dir, 'db.sqlite'),
    dataMode: 'live',
    allowedOrigins: ['http://localhost:3317'],
    auth: 'required',
    publicUrl: origin,
    githubSetup: gh.setup(keysFile()),
    now: () => new Date(clock),
    ...extra,
  });
  await new Promise<void>((r) => app!.server.listen(Number(new URL(origin).port), '127.0.0.1', r));
  return app;
}
const setupUrl = () => app!.setupUrl!;
/** What the button on the page does. */
const press = (b: Admin, fields: Record<string, string> = {}, from = origin) =>
  b.open(`${origin}/setup`, {
    method: 'POST',
    headers: { Origin: from },
    body: new URLSearchParams({ manifest: b.manifest, ...fields }),
  });
class Admin extends Browser {
  manifest = '';
  async start(url = setupUrl()) {
    const { res } = await this.follow(url);
    const html = await res!.text();
    const value = /name="manifest" value="([^"]+)"/.exec(html)?.[1] ?? '';
    this.manifest = value.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
    return { status: res!.status, html };
  }
  /** Presses the button, lets GitHub make the app, and stops where GitHub sends the browser back. */
  async toCallback(fields?: Record<string, string>) {
    const res = await press(this, fields);
    expect(res.status).toBe(307);
    const made = await fetch(res.headers.get('location')!, {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams({ manifest: this.manifest, ...fields }),
    });
    return /href="([^"]+)"/.exec(await made.text())![1]!.replaceAll('&amp;', '&');
  }
}
const connected = async () =>
  !!((await (await fetch(`${origin}/v1/health`)).json()) as { data: Health }).data.connect;
const refused = async (res: Response) => {
  expect(res.status).toBe(403);
  expect(await res.text()).toContain('Please start again');
};

beforeEach(async () => {
  clock = Date.parse('2030-01-01T00:00:00.000Z');
  logged = [];
  for (const m of ['warn', 'error', 'log'] as const)
    vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')));
  dir = mkdtempSync(join(tmpdir(), 'ycs-setup-'));
  gh = await startFakeGithub();
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it('F9: makes the app with one button, and sign-in works at once and after a restart', async () => {
  await serve();
  expect(await connected()).toBe(false);
  expect((await fetch(`${origin}/auth/github/start`)).status).toBe(404);
  const admin = new Admin('fay');
  expect((await admin.start()).status).toBe(200);
  const back = await admin.toCallback({ organization: 'acme' });
  expect(gh.requests).toContain('POST /organizations/acme/settings/apps/new');
  expect(gh.manifest).toMatchObject({
    callback_urls: [`${origin}/auth/github/callback`],
    setup_url: 'http://localhost:3317/connect',
    public: false,
    hook_attributes: { active: false },
    default_permissions: {
      ...{ metadata: 'read', contents: 'write', pull_requests: 'write' },
      checks: 'read',
      issues: 'read',
    },
  });
  const done = await admin.open(back);
  expect(done.status).toBe(303);
  expect(done.headers.get('location')).toBe(`${gh.url}/apps/agentycs-test/installations/new`);

  const signsIn = async () => {
    const end = await new Browser('fay').follow(`${origin}/auth/github/start?return=/`, (u) =>
      u.startsWith('http://localhost:3317'),
    );
    expect(end.url).toBe('http://localhost:3317/#signed-in');
  };
  expect(await connected()).toBe(true);
  await signsIn();
  // E24: the page is gone, for the browser that used it too.
  for (const path of ['/setup', new URL(setupUrl()).pathname + new URL(setupUrl()).search, back])
    expect((await admin.open(new URL(path, origin).href)).status).toBe(404);

  // N2: secrets are in the private file and nowhere else.
  expect(statSync(keysFile()).mode & 0o777).toBe(0o600);
  expect(readFileSync(keysFile(), 'utf8')).toContain(gh.app.clientSecret);
  const stored =
    readFileSync(join(dir, 'db.sqlite'), 'latin1') +
    readFileSync(join(dir, 'db.sqlite-wal'), 'latin1');
  expect(stored).toContain(gh.app.clientId);
  const pem = gh.app.privateKey.split('\n')[1]!;
  for (const secret of [gh.app.clientSecret, pem, ...gh.secrets]) {
    expect(stored.includes(secret)).toBe(false);
    expect(logged.join('\n').includes(secret)).toBe(false);
  }

  await serve();
  expect(app!.setupUrl).toBeNull();
  expect(await connected()).toBe(true);
  await signsIn();
});

it('E24: refuses a stranger, a second browser, a wrong code and one older than an hour', async () => {
  await serve();
  await refused(await fetch(`${origin}/setup`));
  await refused(await fetch(`${origin}/setup?code=guess`));
  await refused(await fetch(`${origin}/setup/created?code=x&state=y`));
  const admin = new Admin('fay');
  expect((await admin.start()).html).toContain('Create GitHub App');
  await refused(await new Browser('eve').open(setupUrl()));
  // The browser that opened it can load the page again, for an hour.
  expect((await admin.open(`${origin}/setup`)).status).toBe(200);
  clock += HOUR;
  await refused(await admin.open(`${origin}/setup`));
  // A new code at each start; it ends after an hour too.
  const before = setupUrl();
  await serve();
  expect(setupUrl()).not.toBe(before);
  await refused(await fetch(origin + new URL(before).pathname + new URL(before).search));
  clock += HOUR;
  await refused(await fetch(setupUrl()));
  expect(await connected()).toBe(false);
});

it('E24: refuses a form from another site and an answer that was not asked for', async () => {
  await serve();
  const admin = new Admin('fay');
  await admin.start();
  await refused(await press(admin, {}, 'https://evil.example'));
  expect((await press(admin, { organization: '../x' })).status).toBe(422);
  const back = new URL(await admin.toCallback());
  expect(gh.requests).toContain('POST /settings/apps/new');
  await refused(await fetch(back)); // another browser
  back.searchParams.set('state', 'guess');
  await refused(await admin.open(back.href));
  // The guess ended the attempt: the right state is of no use any more.
  expect(gh.requests.join()).not.toContain('conversions');
  const second = await admin.toCallback();
  gh.fail = (what) => (what.includes('conversions') ? 500 : undefined);
  const down = await admin.open(second);
  expect(down.status).toBe(502);
  expect(await down.text()).toContain('GitHub did not answer');
  expect(logged.join()).not.toContain(new URL(second).searchParams.get('code'));
  await refused(await admin.open(second));
  gh.fail = () => undefined;
  expect((await admin.open(await admin.toCallback())).status).toBe(303);
  expect(await connected()).toBe(true);
});

it('U5: asks for the client secret when GitHub does not tell it', async () => {
  gh.tellsSecret = false;
  await serve();
  const admin = new Admin('fay');
  await admin.start();
  const { res } = await admin.follow(await admin.toCallback());
  expect(await res!.text()).toContain('Client secret');
  expect(await connected()).toBe(false);
  expect((await press(admin, { secret: 'no' })).status).toBe(422);
  const both = await Promise.all([1, 2].map(() => press(admin, { secret: gh.app.clientSecret })));
  expect(both.map((r) => r.status)).toContain(303);
  expect(await connected()).toBe(true);
  gh.repo('acme/lab', { fay: 'admin' });
  const end = await new Browser('fay').follow(`${origin}/auth/github/start?return=/`, (u) =>
    u.includes('#'),
  );
  expect(end.url).toContain('#signed-in');
});

it('E25: settings by variables win; without them a lost key file leads to a new setup', async () => {
  await serve();
  const admin = new Admin('fay');
  await admin.start();
  await admin.open(await admin.toCallback());
  const github = { ...gh.options().github, clientId: 'Iv1.variables' };
  await serve({ github });
  expect(app!.setupUrl).toBeNull();
  const start = await fetch(`${origin}/auth/github/start`, { redirect: 'manual' });
  expect(start.headers.get('location')).toContain('client_id=Iv1.variables');
  writeFileSync(keysFile(), '{"appId":"4711"}');
  await serve();
  expect(await connected()).toBe(false);
  expect(app!.setupUrl).toContain('/setup?code=');
  expect(logged.join()).toContain('is missing or not the one of this database');
});

it('offers no setup page without a public address or in local mode', async () => {
  const setup = { githubSetup: gh.setup(keysFile()) };
  const publicUrl = 'http://127.0.0.1:1';
  for (const o of [{ auth: 'required' }, { auth: 'off', publicUrl }] as const) {
    const s = await startServer(undefined, undefined, { ...setup, ...o });
    expect(s.app.setupUrl).toBeNull();
    expect((await fetch(s.url.replace('/v1', '/setup'))).status).toBe(404);
    await s.close();
    s.cleanup();
  }
});
