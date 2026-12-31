/** (1.18.0) deploy/server/start.mjs: server and pages as one service at one address. */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { get } from 'node:http';
import { type AddressInfo, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { pageFor } from '../deploy/server/front.mjs';

let dir: string;
let running: ChildProcess[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-one-'));
  running = [];
  // Says what it was asked, and what it knows of the server's settings.
  writeFileSync(
    join(dir, 'pages.mjs'),
    `import { createServer } from 'node:http';
     createServer((q, r) => r.end(JSON.stringify({ page: q.url, from: q.headers['x-forwarded-for'],
       knows: Object.keys(process.env).filter((k) => k.startsWith('YCS_')) })))
       .listen(Number(process.argv[4]), '127.0.0.1');`,
  );
});
afterEach(async () => {
  await Promise.all(running.map(end));
  rmSync(dir, { recursive: true, force: true });
});
const end = (c: ChildProcess) =>
  new Promise<number | null>((done) => {
    if (c.exitCode !== null) return done(c.exitCode);
    c.once('exit', (code) => done(code));
    c.kill('SIGTERM');
  });
const free = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

async function start(env: Record<string, string> = {}) {
  const [port, api, pages] = await Promise.all([free(), free(), free()]);
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^YCS_/.test(k)));
  const child = spawn(process.execPath, [join(__dirname, '../deploy/server/start.mjs')], {
    env: {
      ...base,
      DATA_DIR: join(dir, 'data'),
      PAGES_SCRIPT: join(dir, 'pages.mjs'),
      PORT: String(port),
      API_PORT: String(api),
      PAGES_PORT: String(pages),
      YCS_ISOLATED: '1',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.push(child);
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += String(d)));
  return { child, url: `http://127.0.0.1:${port}`, out: () => out };
}
async function until<T>(what: () => Promise<T | false | undefined> | T | false | undefined) {
  for (let i = 0; i < 300; i++) {
    const r = await (async () => what())().catch(() => false as const);
    if (r) return r;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('waited too long');
}
const up = (url: string) => until(async () => (await fetch(`${url}/v1/health`)).ok);

it('answers for both at one address, streams at once, and keeps its data', async () => {
  const s = await start({ BACKUP_EVERY_MS: '1000' });
  await up(s.url);
  const page = async (path: string, headers = {}) =>
    (await (await fetch(s.url + path, { headers })).json()) as {
      page: string;
      from: string;
      knows: string[];
    };
  for (const path of ['/chats/x?y=1', '/connect', '/connect?setup_action=1', '/v1x', '/setups'])
    expect((await page(path)).page).toBe(path);
  // What somebody claims to be counts only behind a host's own proxy.
  expect((await page('/', { 'X-Forwarded-For': '1.2.3.4' })).from).toMatch(/127\.0\.0\.1$/);
  expect((await page('/')).knows).toEqual([]);

  // Those who hang up at once take nobody else down.
  const port = Number(new URL(s.url).port);
  const hangUp = () =>
    new Promise<void>((done) => {
      const c = connect(port, '127.0.0.1', () =>
        c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n', () => c.resetAndDestroy()),
      );
      c.on('error', () => {}).once('close', () => done());
    });
  for (let i = 0; i < 20; i++) await Promise.all(Array.from({ length: 50 }, hangUp));
  expect((await page('/')).page).toBe('/download');
  expect(s.child.exitCode).toBe(null);

  // The server's own: its first page, and nothing without a sign-in.
  expect((await fetch(`${s.url}/v1/me`)).status).toBe(401);
  expect((await fetch(`${s.url}/setup`)).headers.get('content-type')).toContain('text/html');
  // The address in the log is the public one.
  await until(() => s.out().includes(`${s.url}/setup`));

  // (F14) The nightly copy, here every second.
  await until(() =>
    readdirSync(join(dir, 'data', 'backups')).some((f) => f.startsWith('nightly-')),
  );
  expect(await end(s.child)).toBe(0);
  expect(readdirSync(join(dir, 'data'))).not.toContain('alive');

  // Killed, it leaves its locks. The next one starts all the same (E32).
  writeFileSync(join(dir, 'data', 'ycs.sqlite.lock'), JSON.stringify({ pid: process.pid }));
  writeFileSync(join(dir, 'data', 'alive'), 'gone');
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(dir, 'data', 'alive'), old, old);
  const again = await start();
  await up(again.url);
}, 60_000);

it('does not start beside another copy on the same data (E33)', async () => {
  mkdirSync(join(dir, 'data'));
  const alive = join(dir, 'data', 'alive');
  writeFileSync(alive, 'another');
  const beat = setInterval(() => writeFileSync(alive, 'another'), 500);
  try {
    const s = await start();
    await new Promise((r) => setTimeout(r, 3_000));
    expect(existsSync(join(dir, 'data', 'ycs.sqlite'))).toBe(false);
    expect(s.child.exitCode).toBe(null);
    // It waits for the one before it, and goes on once that is gone.
    clearInterval(beat);
    const old = new Date(Date.now() - 60_000);
    utimesSync(alive, old, old);
    await up(s.url);
    expect(statSync(alive).mtimeMs).toBeGreaterThan(Date.now() - 20_000);
  } finally {
    clearInterval(beat);
  }
}, 60_000);

it('stops as a whole when a part stops, so that the host starts it again', async () => {
  writeFileSync(join(dir, 'pages.mjs'), 'setTimeout(() => process.exit(3), 300);');
  const s = await start();
  await until(() => s.child.exitCode !== null);
  expect(s.child.exitCode).toBe(1);
  expect(s.out()).toContain('pages stopped (3)');
}, 60_000);

it('gives strangers and search engines the front page at the main address, and nobody else', () => {
  const page = (url: string, headers: Record<string, string> = {}, method = 'GET') =>
    pageFor({ method, url, headers });
  expect(page('/')).toBe('/download');
  expect(page('/', { 'user-agent': 'Googlebot/2.1' }, 'HEAD')).toBe('/download');
  expect(page('/?utm_source=a')).toBe('/download?utm_source=a');
  expect(page('/', { cookie: 'a=1; ycs_session=abc' })).toBe('/');
  expect(page('/', { cookie: 'not_ycs_session=abc' })).toBe('/download');
  expect(page('/', { 'user-agent': 'Chrome/140 Electron/40.0' })).toBe('/');
  expect(page('/', { rsc: '1' })).toBe('/');
  expect(page('/', {}, 'POST')).toBe('/');
  for (const other of ['/?in', '/?installation_id=1&setup_action=install', '/chats', '/sign-in'])
    expect(page(other)).toBe(other);
});

it('answers Railway when that asks whether it is up, and no other unknown name', async () => {
  const asked = (url: string, host: string) =>
    new Promise<number | undefined>((done, no) => {
      get(`${url}/v1/health`, { headers: { host } }, (r) => {
        r.resume();
        done(r.statusCode);
      }).on('error', no);
    });
  const s = await start({ RAILWAY_PUBLIC_DOMAIN: 'team.up.railway.app' });
  await up(s.url);
  expect(await asked(s.url, 'healthcheck.railway.app')).toBe(200);
  expect(await asked(s.url, 'team.up.railway.app')).toBe(200);
  expect(await asked(s.url, 'example.com')).toBe(403);
}, 60_000);
