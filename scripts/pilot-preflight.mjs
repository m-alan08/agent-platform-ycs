#!/usr/bin/env node
// Preflight for the messaging-only founder pilot (docs/pilot-messaging-only.md). Read-only: it
// sends only GETs and requests the server must refuse, prints no secret, and changes nothing.
//
//   node scripts/pilot-preflight.mjs --server https://<approved-host>/v1 [--min-protocol 1.7.1]
//   ... --owner-token-stdin      also run the owner's authenticated checks (token read from stdin)
//   ... --db <path>              on the pilot host: check the database file and its directory
//   ... --allow-loopback-http    local rehearsal only: accept http://127.0.0.1
//
// Exit status 0 only when every check passes. Stop the pilot on any failure.
/* global AbortSignal */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({
  options: {
    server: { type: 'string' },
    'min-protocol': { type: 'string', default: '1.7.1' },
    'owner-token-stdin': { type: 'boolean', default: false },
    db: { type: 'string' },
    'allow-loopback-http': { type: 'boolean', default: false },
  },
});
let failed = 0;
const ok = (m) => console.log(`PASS  ${m}`);
const no = (m, why) => {
  failed++;
  console.log(`FAIL  ${m}${why ? `  (${why})` : ''}`);
};
const check = (cond, m, why) => (cond ? ok(m) : no(m, why));
const ver = (v) =>
  String(v ?? '0')
    .split('.')
    .map(Number);
const atLeast = (a, b) => {
  const [x, y] = [ver(a), ver(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
};

async function http(server, method, path, headers = {}) {
  const res = await fetch(server + path, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, location: res.headers.get('location') };
}

async function serverChecks() {
  const server = (o.server ?? '').replace(/\/$/, '');
  let url;
  try {
    url = new URL(server);
  } catch {
    return no('--server is a URL', server || 'missing');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:') ok(`https (${url.hostname})`);
  else if (loopback && o['allow-loopback-http']) ok('http on loopback (local rehearsal only)');
  else return no('the server URL is https', `${url.protocol}//${url.hostname}`);
  check(url.pathname === '/v1', 'the URL ends in /v1', url.pathname);
  check(!url.port || loopback, 'no explicit port on the private name', url.port);

  let h;
  try {
    h = await http(server, 'GET', '/health');
  } catch (e) {
    const why = e?.cause?.code ?? e?.name ?? String(e);
    return no('health reachable with a valid certificate and no redirect', why);
  }
  check(
    h.status === 200,
    'health 200 without redirect',
    `${h.status}${h.location ? ` → ${h.location}` : ''}`,
  );
  const d = h.body?.data ?? {};
  check(d.auth === 'required', 'auth required', d.auth);
  check(d.managedRuns === 'off', 'managed runs off', d.managedRuns);
  check(d.dataMode === 'live', 'live data mode (not demo)', d.dataMode);
  check(
    atLeast(d.protocolVersion, o['min-protocol']),
    `protocol ≥ ${o['min-protocol']}`,
    d.protocolVersion,
  );
  check(!('dbPath' in d), 'health reveals no database path', d.dbPath);

  for (const [m, p] of [
    ['GET', '/me'],
    ['POST', '/runs'],
    ['POST', '/runs/claim'],
    ['GET', '/inbox'],
  ]) {
    const r = await http(server, m, p);
    check(r.status === 401, `anonymous ${m} ${p} → 401`, r.status);
  }

  if (o['owner-token-stdin']) {
    const token = readFileSync(0, 'utf8').trim();
    if (!token) return no('owner token on stdin');
    const auth = { Authorization: `Bearer ${token}` };
    const me = await http(server, 'GET', '/me', auth);
    check(
      me.status === 200 && me.body?.data?.role === 'owner',
      'owner credential → owner',
      me.status,
    );
    for (const p of ['/runs', '/runs/claim']) {
      const r = await http(server, 'POST', p, auth);
      check(
        r.status === 403 && /managed runs are disabled/.test(r.body?.error?.message ?? ''),
        `owner POST ${p} → 403 managed runs disabled`,
        r.status,
      );
    }
  }
}

function dbChecks(path) {
  const p = resolve(path);
  if (!existsSync(p)) return no('database file exists', p);
  const mode = (f) => statSync(f).mode & 0o777;
  check((mode(p) & 0o077) === 0, 'database file is private (0600)', mode(p).toString(8));
  for (const ext of ['-wal', '-shm'])
    if (existsSync(p + ext))
      check(
        (mode(p + ext) & 0o077) === 0,
        `database ${ext} file is private`,
        mode(p + ext).toString(8),
      );
  check(
    (mode(dirname(p)) & 0o077) === 0,
    'database directory is private (0700)',
    mode(dirname(p)).toString(8),
  );
  check(
    !p.split(sep).includes('data') || !p.endsWith(`${sep}ycs.sqlite`),
    'not the development database',
    p,
  );
  let inRepo = false;
  try {
    execFileSync('git', ['-C', dirname(p), 'rev-parse', '--show-toplevel'], { stdio: 'pipe' });
    inRepo = true;
  } catch {
    /* not in a checkout */
  }
  check(!inRepo, 'database is outside any git checkout', dirname(p));
}

if (!o.server && !o.db) {
  console.error(
    'usage: pilot-preflight.mjs --server https://<host>/v1 [--owner-token-stdin] [--db <path>]',
  );
  process.exit(2);
}
if (o.server) await serverChecks();
if (o.db) dbChecks(o.db);
console.log(
  failed ? `\n${failed} check(s) failed: do not start the pilot.` : '\nAll checks passed.',
);
process.exit(failed ? 1 : 0);
