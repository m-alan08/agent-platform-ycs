/**
 * (1.18.0) Server and pages of a team as one service at one address, with everything it keeps in one
 * folder. Started by the Dockerfile beside this file; see docs/hosting.md.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bucketOf, prune, upload } from './bucket.mjs';
import { frontOf } from './front.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = process.env;
const DATA = env.DATA_DIR ?? '/data';
const PORT = Number(env.PORT ?? 8080);
const API = Number(env.API_PORT ?? 4317);
const PAGES = Number(env.PAGES_PORT ?? 3317);
const address =
  env.PUBLIC_URL ??
  (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://127.0.0.1:${PORT}`);
const log = (l) => console.log(`[start] ${l}`);
let bucket = null;
try {
  bucket = bucketOf(env);
} catch (e) {
  log(`no copies go to the bucket: ${e.message}`);
}
// Nobody else needs its key: not the server, not the pages.
for (const k of Object.keys(env)) if (k.startsWith('BUCKET_')) delete env[k];

// --- one at a time: two servers on one database would damage it

mkdirSync(DATA, { recursive: true, mode: 0o700 });
const db = join(DATA, 'ycs.sqlite');
const alive = join(DATA, 'alive');
const me = randomBytes(8).toString('hex');
const other = () => {
  try {
    return Date.now() - statSync(alive).mtimeMs < 15_000 && readFileSync(alive, 'utf8') !== me;
  } catch {
    return false;
  }
};
// The version before this one may still be handing in its last answers.
for (let i = 0; other(); i++) {
  if (i === 60) {
    log('another copy of this service uses the same data. Run one only.');
    process.exit(1);
  }
  await sleep(1_000);
}
const beat = () => writeFileSync(alive, me, { mode: 0o600 });
beat();
const beats = setInterval(() => {
  if (other()) {
    log('another copy of this service took over');
    return stop(1);
  }
  beat();
}, 5_000);
// Left by one that was killed. Its process number may belong to something else by now.
rmSync(`${db}.lock`, { force: true });

// --- what runs

const tsx = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const dashboard = join(root, 'apps', 'dashboard');
const backend = join(root, 'packages', 'backend');
const settings = {
  YCS_AUTH: 'required',
  YCS_MANAGED_RUNS: 'on',
  YCS_TRUST_PROXY: '1',
  YCS_PUBLIC_URL: address,
  YCS_DASHBOARD_URL: address,
  YCS_ALLOWED_ORIGINS: address,
  // Whoever sets one of these by hand wins, but not over where the data is and who answers here.
  ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('YCS_'))),
  // Railway asks under this name whether the service is up.
  ...(env.RAILWAY_PUBLIC_DOMAIN
    ? {
        YCS_PUBLIC_HOSTS: [env.YCS_PUBLIC_HOSTS, 'healthcheck.railway.app']
          .filter(Boolean)
          .join(','),
      }
    : {}),
  YCS_HOST: '127.0.0.1',
  YCS_PORT: String(API),
  YCS_DB: db,
};
const children = new Set();
let stopping = false;
function part(name, args, cwd, more) {
  // The pages get none of the server's settings.
  const plain = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('YCS_')));
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...plain, ...more },
    stdio: 'inherit',
  });
  children.add(child);
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (stopping) return;
    // The host starts the service again, both parts fresh.
    log(`${name} stopped (${signal ?? code})`);
    void stop(1);
  });
}
async function stop(code) {
  if (stopping) return;
  stopping = true;
  clearInterval(beats);
  front.close();
  for (const c of children) c.kill('SIGTERM');
  for (let i = 0; children.size && i < 100; i++) await sleep(100);
  for (const c of children) c.kill('SIGKILL');
  try {
    if (readFileSync(alive, 'utf8') === me) rmSync(alive);
  } catch {
    // Somebody else's.
  }
  process.exit(code);
}
for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => void stop(0));

// --- one address

const front = frontOf({
  api: API,
  pages: PAGES,
  // Only a host that puts its own proxy in front says who asks.
  edge: env.TRUST_EDGE === '1' || !!env.RAILWAY_PUBLIC_DOMAIN,
});
front.listen(PORT, () => log(`${address} (port ${PORT})`));

part('server', [tsx, 'src/main.ts'], backend, settings);
part(
  'pages',
  [
    // The first is for tests: a stand-in for the built pages.
    env.PAGES_SCRIPT ?? join(dashboard, 'node_modules', 'next', 'dist', 'bin', 'next'),
    ...['start', '-p', String(PAGES), '-H', '127.0.0.1'],
  ],
  dashboard,
  { NEXT_TELEMETRY_DISABLED: '1' },
);

// --- a copy every night, seven kept

const DAY = 24 * 3_600_000;
const EVERY = Number(env.BACKUP_EVERY_MS ?? DAY);
const backups = join(DATA, 'backups');
const saved = () =>
  existsSync(backups)
    ? readdirSync(backups)
        .filter((f) => /^nightly-.*\.sqlite$/.test(f))
        .sort()
    : [];
// Left by one that was killed in the middle.
for (const f of existsSync(backups) ? readdirSync(backups) : [])
  if (/^nightly-.*\.(part|gz)$/.test(f)) rmSync(join(backups, f));
let saving = false;
const save = () => {
  const last = saved().at(-1);
  if (saving || stopping || !existsSync(db)) return;
  if (last && Date.now() - statSync(join(backups, last)).mtimeMs < EVERY) return void send();
  saving = true;
  const file = join(backups, `nightly-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  const child = spawn(process.execPath, [tsx, 'src/backup.ts', 'create', '--out', `${file}.part`], {
    cwd: backend,
    env: { ...env, ...settings },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  child.once('exit', (code) => {
    saving = false;
    if (code !== 0) {
      rmSync(`${file}.part`, { force: true });
      return log('the nightly copy failed');
    }
    renameSync(`${file}.part`, file);
    for (const old of saved().slice(0, -7))
      for (const f of [old, `${old}.sent`]) rmSync(join(backups, f), { force: true });
    log(`copy made: ${file}`);
    void send();
  });
};

// --- and in a bucket, thirty kept. What did not get there is tried again with the next look.

let sending = false;
async function send() {
  if (!bucket || sending || stopping) return;
  sending = true;
  try {
    // The newest first: it is worth the most.
    for (const name of saved().reverse()) {
      const file = join(backups, name);
      if (existsSync(`${file}.sent`)) continue;
      await upload(bucket, file, `${name}.gz`);
      writeFileSync(`${file}.sent`, '', { mode: 0o600 });
      log(`copy in the bucket: ${name}.gz`);
      await prune(bucket);
    }
  } catch (e) {
    log(`the bucket: ${e.message || e.code}. The copies here stay, and it is tried again`);
  } finally {
    sending = false;
  }
}
setInterval(save, Math.min(EVERY, 600_000)).unref();
setTimeout(save, Math.min(EVERY, 60_000)).unref();
