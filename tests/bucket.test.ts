/** The nightly copies in a bucket: deploy/server/{bucket,start}.mjs against a stand-in for S3. */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { type IncomingMessage, type Server, createServer, globalAgent } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bucketOf, download, list, prune, upload } from '../deploy/server/bucket.mjs';
import { restoreBackup } from '../packages/backend/src/backup';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src';

const ID = 'GKtestid';
const SECRET = 'a-secret/that+nobody=sees';
const sha = (x: string | Buffer) => createHash('sha256').update(x).digest('hex');

let dir: string;
let s3: Server;
let port: number;
let things: Map<string, Buffer>;
let asked: string[];
/** What goes wrong. `cut`: hangs up in the middle. `damage`: keeps something else than it got. */
let wrong: '' | 'cut' | 'damage' | 'down';
let sums: boolean;
let running: ChildProcess[];

/** By the text of AWS's own description, from what came over the wire. */
function signatureOf(q: IncomingMessage) {
  const auth = String(q.headers.authorization);
  const m =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    );
  if (!m) return 'none';
  const [, id, day, region, names, signature] = m as unknown as string[];
  const url = new URL(q.url!, 'http://x');
  const must = ['host', ...Object.keys(q.headers).filter((h) => h.startsWith('x-amz-'))];
  if (id !== ID || must.some((h) => !names!.split(';').includes(h))) return 'bad';
  const canonical = `${q.method}\n${url.pathname}\n${[...url.searchParams]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .sort()
    .join('&')}\n${names!
    .split(';')
    .map((n) => `${n}:${String(q.headers[n]).trim()}\n`)
    .join('')}\n${names}\n${String(q.headers['x-amz-content-sha256'])}`;
  const date = String(q.headers['x-amz-date']);
  if (
    Math.abs(Date.now() - Date.parse(date.replace(/(....)(..)(..T..)(..)/, '$1-$2-$3:$4:'))) > 9e5
  )
    return 'late';
  let key: Buffer = createHmac('sha256', `AWS4${SECRET}`).update(day!).digest();
  for (const part of [region!, 's3', 'aws4_request'])
    key = createHmac('sha256', key).update(part).digest();
  const text = `AWS4-HMAC-SHA256\n${date}\n${day}/${region}/s3/aws4_request\n${sha(canonical)}`;
  return createHmac('sha256', key).update(text).digest('hex') === signature ? 'good' : 'bad';
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-bucket-'));
  things = new Map();
  asked = [];
  wrong = '';
  sums = true;
  running = [];
  s3 = createServer((q, r) => {
    const url = new URL(q.url!, 'http://x');
    // copies.localhost, or /copies on localhost.
    const inPath = !q.headers.host!.startsWith('copies.');
    const name = url.pathname.slice(inPath ? '/copies/'.length : 1);
    asked.push(`${q.method} ${name}`);
    const no = (status: number, code: string) =>
      r.writeHead(status).end(`<Error><Code>${code}</Code><Key>${ID}</Key></Error>`);
    if (wrong === 'down') return no(503, 'SlowDown');
    if (inPath && !url.pathname.startsWith('/copies/')) return no(404, 'NoSuchBucket');
    if (signatureOf(q) !== 'good') return no(403, 'SignatureDoesNotMatch');
    if (wrong === 'cut' && q.method === 'PUT') return void q.once('data', () => q.destroy());
    const parts: Buffer[] = [];
    q.on('data', (d: Buffer) => parts.push(d)).on('end', () => {
      const body = Buffer.concat(parts);
      if (sha(body) !== q.headers['x-amz-content-sha256'])
        return no(400, 'XAmzContentSHA256Mismatch');
      const there = things.get(name);
      if (q.method === 'PUT') {
        things.set(name, wrong === 'damage' ? Buffer.from(body).fill(0, 20, 30) : body);
        return r.end();
      }
      if (q.method === 'DELETE') {
        things.delete(name);
        return r.writeHead(204).end();
      }
      if (!name)
        return r.end(
          `<ListBucketResult>${[...things]
            .filter(([k]) => k.startsWith(url.searchParams.get('prefix')!))
            .map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.length}</Size></Contents>`)
            .join('\n')}</ListBucketResult>`,
        );
      if (!there) return no(404, 'NoSuchKey');
      r.writeHead(200, {
        'content-length': there.length,
        etag: `"${createHash('md5').update(there).digest('hex')}"`,
        ...(sums &&
          q.headers['x-amz-checksum-mode'] === 'ENABLED' && {
            'x-amz-checksum-sha256': createHash('sha256').update(there).digest('base64'),
          }),
      });
      r.end(q.method === 'HEAD' ? undefined : there);
    });
  });
  await new Promise<void>((done) => s3.listen(0, '127.0.0.1', done));
  port = (s3.address() as AddressInfo).port;
});
afterEach(async () => {
  await Promise.all(running.map(end));
  s3.closeAllConnections();
  await new Promise((done) => s3.close(done));
  rmSync(dir, { recursive: true, force: true });
});
const end = (c: ChildProcess) =>
  new Promise<void>((done) => {
    if (c.exitCode !== null) return done();
    c.once('exit', () => done());
    c.kill('SIGTERM');
  });

const settings = (more: Record<string, string> = {}) => ({
  BUCKET_ENDPOINT: `http://127.0.0.1:${port}`,
  BUCKET_NAME: 'copies',
  BUCKET_ACCESS_KEY_ID: ID,
  BUCKET_SECRET_ACCESS_KEY: SECRET,
  BUCKET_PATH_STYLE: '1',
  ...more,
});
const night = (n: number) => `nightly-2026-11-${String(n).padStart(2, '0')}T00-00-00-000Z.sqlite`;
const copy = () => {
  const file = join(dir, night(1));
  writeFileSync(file, Buffer.alloc(3_000_000, 'words of a chat '));
  return file;
};

describe('the bucket', () => {
  it('gets a copy whole, in both styles of address, and gives it back', async () => {
    const file = copy();
    // Nobody's DNS has to know copies.localhost.
    const agent = globalAgent as unknown as { options: Record<string, unknown> };
    agent.options.lookup = (_: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
    try {
      for (const [i, style] of [
        settings(),
        settings({
          BUCKET_ENDPOINT: `http://localhost:${port}`,
          BUCKET_PATH_STYLE: '',
          BUCKET_REGION: 'eu-central-1',
        }),
      ].entries()) {
        const b = bucketOf(style)!;
        const name = `${night(i + 1)}.gz`;
        await upload(b, file, name);
        expect(gunzipSync(things.get(name)!).equals(readFileSync(file))).toBe(true);
        expect((await list(b)).map((c) => c.name)).toContain(name);
        const back = join(dir, `back-${i}`);
        await download(b, name, back);
        expect(readFileSync(back).equals(readFileSync(file))).toBe(true);
        expect(statSync(back).mode & 0o777).toBe(0o600);
        await expect(download(b, name, back)).rejects.toThrow('refusing to overwrite');
      }
    } finally {
      delete agent.options.lookup;
    }
    expect(things.size).toBe(2);
    expect(existsSync(`${file}.gz`)).toBe(false);
  });

  it('E31: a copy that did not arrive as it was sent does not count', async () => {
    const b = bucketOf(settings())!;
    for (const kept of [true, false]) {
      sums = kept;
      wrong = 'damage';
      await expect(upload(b, copy(), `${night(1)}.gz`)).rejects.toThrow('not what was sent');
      wrong = '';
      await upload(b, copy(), `${night(1)}.gz`);
    }
    things.set(`${night(2)}.gz`, things.get(`${night(1)}.gz`)!.subarray(0, 2_000));
    await expect(download(b, `${night(2)}.gz`, join(dir, 'half'))).rejects.toThrow();
    expect(existsSync(join(dir, 'half'))).toBe(false);
  });

  it('keeps thirty, and nothing of others is touched', async () => {
    const b = bucketOf(settings())!;
    for (let i = 1; i <= 30; i++) things.set(`${night(i)}.gz`, Buffer.from('x'));
    things.set('nightly-notes.txt', Buffer.from('x'));
    things.set('nightly-2026-12-01T00-00-00-000Z.sqlite.gz', Buffer.from('x'));
    await prune(b);
    expect(things.size).toBe(31);
    expect(things.has(`${night(1)}.gz`)).toBe(false);
    expect(things.has(`${night(2)}.gz`)).toBe(true);
  });

  it('says what is missing, and never a value', () => {
    expect(bucketOf({})).toBeNull();
    const without = (k: string) => () => bucketOf({ ...settings(), [k]: '' });
    expect(without('BUCKET_NAME')).toThrow(/also needs BUCKET_NAME$/);
    expect(without('BUCKET_SECRET_ACCESS_KEY')).toThrow(/also needs BUCKET_SECRET_ACCESS_KEY$/);
    expect(() => bucketOf(settings({ BUCKET_ENDPOINT: 'http://s3.example' }))).toThrow('https');
  });
});

describe('the server with a bucket', () => {
  const data = () => join(dir, 'data');
  const local = () => {
    const at = join(data(), 'backups');
    return existsSync(at) ? readdirSync(at) : [];
  };
  async function start(env: Record<string, string>) {
    writeFileSync(
      join(dir, 'pages.mjs'),
      `import { createServer } from 'node:http';
       createServer((q, r) => r.end(Object.keys(process.env).filter((k) => k.startsWith('BUCKET_')).join()))
         .listen(Number(process.argv[4]), '127.0.0.1');`,
    );
    const free = () =>
      new Promise<number>((done) => {
        const s = createServer().listen(0, '127.0.0.1', () => {
          const { port: p } = s.address() as AddressInfo;
          s.close(() => done(p));
        });
      });
    const [at, api, pages] = await Promise.all([free(), free(), free()]);
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^YCS_/.test(k)));
    const child = spawn(process.execPath, [join(__dirname, '../deploy/server/start.mjs')], {
      env: {
        ...base,
        DATA_DIR: data(),
        PAGES_SCRIPT: join(dir, 'pages.mjs'),
        PORT: String(at),
        API_PORT: String(api),
        PAGES_PORT: String(pages),
        YCS_ISOLATED: '1',
        BACKUP_EVERY_MS: '1000',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.push(child);
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += String(d)));
    return { child, url: `http://127.0.0.1:${at}`, out: () => out };
  }
  const until = async (what: () => unknown) => {
    for (let i = 0; i < 300; i++) {
      if (await (async () => what())().catch(() => false)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('waited too long');
  };
  const command = (...args: string[]) =>
    // Not spawnSync: the bucket answers in this process.
    new Promise<{ code: number | null; out: string }>((done) => {
      const c = spawn(process.execPath, [join(__dirname, '../deploy/server/bucket.mjs'), ...args], {
        env: { ...process.env, ...settings() },
      });
      let out = '';
      for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (out += String(d)));
      c.once('close', (code) => done({ code, out }));
    });

  it('E31: goes on when the bucket is down, hangs up or refuses, and sends it later', async () => {
    const s = await start(settings({ BUCKET_SECRET_ACCESS_KEY: 'another-secret' }));
    await until(() => s.out().includes('the bucket: 403 SignatureDoesNotMatch'));
    expect(await (await fetch(`${s.url}/`)).text()).toBe('');
    await end(s.child);
    expect(s.out()).not.toContain('another-secret');
    expect(s.out()).not.toContain(ID);

    wrong = 'cut';
    const cut = await start(settings());
    await until(() => cut.out().includes('the bucket: '));
    expect(things.size).toBe(0);
    wrong = 'down';
    await until(() => cut.out().includes('the bucket: 503 SlowDown'));
    expect((await fetch(`${cut.url}/v1/health`)).ok).toBe(true);
    await end(cut.child);
    const kept = local().filter((f) => f.endsWith('.sqlite'));
    expect(kept.length).toBeGreaterThan(0);
    expect(local().filter((f) => f.endsWith('.sent'))).toEqual([]);

    // Started again with no new copy due: the one from before goes there.
    wrong = '';
    writeFileSync(join(data(), 'backups', 'nightly-9.sqlite.part'), 'half a copy');
    const last = kept.sort().at(-1)!;
    const later = new Date(Date.now() + 3_600_000);
    utimesSync(join(data(), 'backups', last), later, later);
    const again = await start(settings());
    await until(() => things.has(`${last}.gz`));
    await until(() => local().includes(`${last}.sent`));
    expect(local().some((f) => f.startsWith('nightly-9'))).toBe(false);
    // Once is enough.
    await new Promise((r) => setTimeout(r, 2_500));
    expect(asked.filter((a) => a === `HEAD ${last}.gz`).length).toBe(1);
    await end(again.child);
  }, 90_000);

  it('E32: without one, all is as before', async () => {
    const s = await start({});
    await until(() => local().some((f) => f.endsWith('.sqlite')));
    await end(s.child);
    expect(s.out()).not.toMatch(/the bucket|to the bucket|in the bucket/);
    expect(local().every((f) => f.endsWith('.sqlite'))).toBe(true);
    expect(asked).toEqual([]);
  }, 60_000);

  it('gives back a database with all its chats', async () => {
    mkdirSync(data());
    const before = await startServer(join(data(), 'ycs.sqlite'));
    const client = new YcsClient({ baseUrl: before.url });
    await client.createProject({ slug: 'shop', name: 'Shop', repositories: [{ name: 'web' }] });
    const { agent } = await client.register({
      agent: {
        agentKey: 'Claude',
        provider: 'other',
        displayName: 'Claude',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'adam', displayName: 'adam' },
      session: { project: 'shop', repository: 'web', providerSessionRef: 'Claude' },
    });
    const as = { kind: 'human' as const, id: agent.developerId };
    for (const text of ['Why is the till slow?', 'Grüße an 店 🎉'])
      await client.startChat({ as, project: 'shop', text });
    const chats = async (c: YcsClient) =>
      Promise.all((await c.listChats()).map(async (x) => (await c.getChat(x.id)).entries));
    const had = await chats(client);
    expect(had).toHaveLength(2);
    await before.close();

    const s = await start(settings());
    await until(() => things.size);
    await end(s.child);
    const [name] = [...things.keys()].sort();
    expect((await command('list')).out).toContain(name);
    const file = join(dir, 'back.sqlite');
    const got = await command('get', name!, file);
    expect(got.out).toContain('"ok": true');
    expect(got.code).toBe(0);
    const twice = await command('get', name!, file);
    expect(twice.out).toContain('refusing to overwrite');
    expect(twice.code).toBe(1);

    restoreBackup(join(dir, 'new', 'ycs.sqlite'), file);
    const after = await startServer(join(dir, 'new', 'ycs.sqlite'));
    try {
      expect(await chats(new YcsClient({ baseUrl: after.url }))).toEqual(had);
    } finally {
      await after.close();
    }
  }, 90_000);
});
