/**
 * The nightly copies, also in a bucket (S3) away from this server. Only when BUCKET_ENDPOINT, BUCKET_NAME,
 * BUCKET_ACCESS_KEY_ID and BUCKET_SECRET_ACCESS_KEY are set; see docs/hosting.md.
 *
 *   node deploy/server/bucket.mjs list
 *   node deploy/server/bucket.mjs get <name> <file>    unpacks it into a new file and checks it
 */
import { spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';

const KEPT = 30;
const NAME = /^nightly-[\w-]+\.sqlite\.gz$/;
const NOTHING = createHash('sha256').digest('hex');
/** Without a sign of life for so long, it is given up. */
const SILENCE = 120_000;

/** What the settings say. Null without any; an error, without a value in it, when they cannot work. */
export function bucketOf(env) {
  const needed = ['ENDPOINT', 'NAME', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map(
    (k) => `BUCKET_${k}`,
  );
  const missing = needed.filter((k) => !env[k]);
  if (missing.length === needed.length) return null;
  if (missing.length) throw new Error(`the bucket also needs ${missing.join(', ')}`);
  const url = URL.parse(env.BUCKET_ENDPOINT);
  // A copy holds everybody's chats.
  if (url?.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url?.hostname))
    throw new Error('BUCKET_ENDPOINT must be an https address');
  const name = env.BUCKET_NAME;
  if (!/^[a-z0-9][a-z0-9.-]+$/.test(name)) throw new Error('BUCKET_NAME is not a name of a bucket');
  const base = url.pathname.replace(/\/+$/, '');
  const inPath = env.BUCKET_PATH_STYLE === '1';
  return {
    secure: url.protocol === 'https:',
    port: url.port,
    hostname: inPath ? url.hostname : `${name}.${url.hostname}`,
    host: inPath ? url.host : `${name}.${url.host}`,
    base: inPath ? `${base}/${name}` : base,
    region: env.BUCKET_REGION || 'auto',
    id: env.BUCKET_ACCESS_KEY_ID,
    secret: env.BUCKET_SECRET_ACCESS_KEY,
  };
}

const hmac = (key, text) => createHmac('sha256', key).update(text).digest();

/** Signature V4. Everything in `path` and `query` is plain already, but for what `query` encodes. */
function signed(b, method, path, query, headers, sha256) {
  const time = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const all = { ...headers, host: b.host, 'x-amz-content-sha256': sha256, 'x-amz-date': time };
  const names = Object.keys(all).sort();
  const what = [
    ...[method, path, query],
    ...names.map((n) => `${n}:${all[n]}`),
    ...['', names.join(';'), sha256],
  ].join('\n');
  const scope = `${time.slice(0, 8)}/${b.region}/s3/aws4_request`;
  const text = [
    ...['AWS4-HMAC-SHA256', time, scope],
    createHash('sha256').update(what).digest('hex'),
  ].join('\n');
  const key = scope.split('/').reduce(hmac, `AWS4${b.secret}`);
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${b.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(key, text).toString('hex')}`,
  };
}

/** One request. `file` is { path, size, sha256 }. Gives the answer when it is a good one. */
function ask(b, method, name = '', { query = {}, headers = {}, file } = {}) {
  const path = `${b.base}/${name}`;
  const q = Object.keys(query)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`)
    .join('&');
  return new Promise((done, no) => {
    const body = file && createReadStream(file.path);
    const req = (b.secure ? https : http).request({
      method,
      hostname: b.hostname,
      port: b.port,
      path: q ? `${path}?${q}` : path,
      headers: {
        ...signed(b, method, path, q, headers, file?.sha256 ?? NOTHING),
        ...(file && { 'content-length': file.size }),
      },
    });
    const fail = (e) => {
      body?.destroy();
      req.destroy();
      no(e);
    };
    req.setTimeout(SILENCE, () => fail(new Error('no answer')));
    req.on('error', fail);
    req.on('response', async (res) => {
      if (res.statusCode < 300) return done(res);
      // Only the code: the rest of the answer may repeat the key's name.
      const said = await textOf(res).catch(() => '');
      const code = /<Code>(\w+)<\/Code>/.exec(said)?.[1];
      fail(new Error([res.statusCode, code].filter(Boolean).join(' ')));
    });
    if (body) body.on('error', fail).pipe(req);
    else req.end();
  });
}
async function textOf(res) {
  let text = '';
  for await (const part of res.setEncoding('utf8')) {
    text += part;
    if (text.length > 5_000_000) throw new Error('too long an answer');
  }
  return text;
}

/** The copies in the bucket, oldest first. */
export async function list(b) {
  const res = await ask(b, 'GET', '', { query: { 'list-type': '2', prefix: 'nightly-' } });
  return [...(await textOf(res)).matchAll(/<Contents>(.*?)<\/Contents>/gs)]
    .map(([, c]) => ({
      name: /<Key>(.*?)<\/Key>/.exec(c)?.[1] ?? '',
      size: Number(/<Size>(\d+)<\/Size>/.exec(c)?.[1]),
    }))
    .filter((c) => NAME.test(c.name))
    .sort((x, y) => (x.name < y.name ? -1 : 1));
}

/** Puts `copy` there as `name`, looks whether it arrived whole, and only then deletes the oldest. */
export async function upload(b, copy, name) {
  // Packed first: the bucket wants to know size and checksum before it gets anything.
  const packed = `${copy}.gz`;
  try {
    const sha256 = createHash('sha256');
    const md5 = createHash('md5');
    let size = 0;
    const count = new Transform({
      transform(part, _, next) {
        size += part.length;
        sha256.update(part);
        md5.update(part);
        next(null, part);
      },
    });
    await pipeline(
      createReadStream(copy),
      createGzip(),
      count,
      createWriteStream(packed, { mode: 0o600 }),
    );
    const sum = sha256.digest();
    const whole = sum.toString('base64');
    const put = await ask(b, 'PUT', name, {
      headers: { 'x-amz-checksum-sha256': whole },
      file: { path: packed, size, sha256: sum.toString('hex') },
    });
    await textOf(put);
    const { headers } = await ask(b, 'HEAD', name, {
      headers: { 'x-amz-checksum-mode': 'ENABLED' },
    });
    // Not every maker's bucket keeps that checksum. For one PUT the ETag is the MD5.
    const same = headers['x-amz-checksum-sha256']
      ? headers['x-amz-checksum-sha256'] === whole
      : headers.etag?.replaceAll('"', '') === md5.digest('hex');
    if (Number(headers['content-length']) !== size || !same)
      throw new Error('what arrived is not what was sent');
  } finally {
    rmSync(packed, { force: true });
  }
}

export async function prune(b) {
  for (const { name } of (await list(b)).slice(0, -KEPT)) (await ask(b, 'DELETE', name)).resume();
}

export async function download(b, name, file) {
  if (!NAME.test(name)) throw new Error(`${name} is not a name from the list`);
  if (existsSync(file)) throw new Error(`refusing to overwrite ${file}`);
  const res = await ask(b, 'GET', name);
  const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
  let ours = false;
  out.once('open', () => (ours = true));
  try {
    await pipeline(res, createGunzip(), out);
  } catch (e) {
    if (ours) rmSync(file, { force: true });
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, name, file] = process.argv.slice(2);
  try {
    const b = bucketOf(process.env);
    if (!b) throw new Error('no bucket is set (BUCKET_ENDPOINT and the others)');
    if (cmd === 'list') {
      for (const c of await list(b)) console.log(`${c.name}  ${(c.size / 1e6).toFixed(1)} MB`);
    } else if (cmd === 'get' && name && file) {
      await download(b, name, resolve(file));
      const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
      const { status } = spawnSync(
        process.execPath,
        [join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/backup.ts', 'verify', resolve(file)],
        {
          cwd: join(root, 'packages', 'backend'),
          // About this file, whatever the server is set to.
          env: { PATH: process.env.PATH, YCS_DB: resolve(file) },
          stdio: 'inherit',
        },
      );
      process.exitCode = status ?? 1;
    } else {
      console.error('usage: bucket.mjs list | get <name> <file>');
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(`bucket: ${e.message || e.code}`);
    process.exitCode = 1;
  }
}
