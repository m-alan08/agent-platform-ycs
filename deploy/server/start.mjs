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
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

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

const SERVER = /^\/(v1|auth|oauth|mcp|setup|\.well-known|connect\/[^/?]{20,100})(?=[/?]|$)/;
/** Only a host that puts its own proxy in front says who asks. */
const EDGE = env.TRUST_EDGE === '1' || !!env.RAILWAY_PUBLIC_DOMAIN;
const front = createServer((req, res) => {
  const port = SERVER.test(req.url ?? '/') ? API : PAGES;
  const headers = { ...req.headers };
  if (!EDGE || !headers['x-forwarded-for']) headers['x-forwarded-for'] = req.socket.remoteAddress;
  const onward = request(
    { host: '127.0.0.1', port, method: req.method, path: req.url, headers },
    (back) => {
      res.writeHead(back.statusCode ?? 502, back.rawHeaders);
      // At once: chats arrive in small pieces.
      res.flushHeaders();
      back.pipe(res);
      back.on('error', () => res.destroy());
    },
  );
  onward.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' });
    res.end('Agentycs is starting. Try again in a few seconds.');
  });
  res.on('close', () => onward.destroy());
  req.pipe(onward);
});
// A chat's stream stays open for hours.
front.requestTimeout = 0;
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
let saving = false;
const save = () => {
  const last = saved().at(-1);
  if (saving || stopping || !existsSync(db)) return;
  if (last && Date.now() - statSync(join(backups, last)).mtimeMs < EVERY) return;
  saving = true;
  const file = join(backups, `nightly-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  const child = spawn(process.execPath, [tsx, 'src/backup.ts', 'create', '--out', file], {
    cwd: backend,
    env: { ...env, ...settings },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  child.once('exit', (code) => {
    saving = false;
    if (code !== 0) return log('the nightly copy failed');
    for (const old of saved().slice(0, -7)) rmSync(join(backups, old));
    log(`copy made: ${file}`);
  });
};
setInterval(save, Math.min(EVERY, 600_000)).unref();
setTimeout(save, Math.min(EVERY, 60_000)).unref();
