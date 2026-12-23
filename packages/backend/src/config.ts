import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertIsolatedDb, assertKnownEnv, isIsolated } from './safety';

export function repoRoot(start = process.cwd()): string {
  let dir = resolve(start);
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

/** One of the allowed values, or undefined when unset. Anything else is refused, never guessed. */
function choice<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  allowed: readonly [T, T],
): T | undefined {
  const v = env[name];
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v))
    throw new Error(`${name} must be "${allowed[0]}" or "${allowed[1]}" (got "${v}")`);
  return v as T;
}

function portOf(v: string | undefined): number {
  if (v === undefined) return 4317;
  // 0 asks the system for a free port (tests).
  if (!/^\d{1,5}$/.test(v) || Number(v) > 65_535)
    throw new Error(`YCS_PORT must be a port number from 0 to 65535 (got "${v}")`);
  return Number(v);
}

export function loadConfig(input: NodeJS.ProcessEnv = process.env) {
  // `YCS_DB=` in an environment file means "not set". SQLite would take the empty name for a
  // temporary database that vanishes when the server stops.
  const env = Object.fromEntries(
    Object.entries(input).filter(([k, v]) => !(k.startsWith('YCS_') && v === '')),
  ) as NodeJS.ProcessEnv;
  assertKnownEnv(env);
  const dataMode = choice(env, 'YCS_DATA_MODE', ['live', 'demo']) ?? 'live';
  // Checked although read elsewhere: a scratch process that says "true" must not open live data.
  choice(env, 'YCS_ISOLATED', ['1', '0']);
  const root = repoRoot();
  const auth = choice(env, 'YCS_AUTH', ['required', 'off']) ?? 'off';
  // Managed runs execute agents on participants' machines. A shared server (pilot) has them off
  // unless its operator turns them on explicitly (1.7.0).
  const managedRuns =
    choice(env, 'YCS_MANAGED_RUNS', ['on', 'off']) ?? (auth === 'required' ? 'off' : 'on');
  const host = env.YCS_HOST ?? '127.0.0.1';
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  if (!loopback && auth !== 'required') {
    throw new Error(
      `YCS_HOST=${host} refused: binding beyond loopback requires YCS_AUTH=required. ` +
        'Prefer keeping loopback and putting a TLS proxy (e.g. tailscale serve, caddy) in front.',
    );
  }
  const dashPort = env.YCS_DASHBOARD_PORT ?? '3317';
  const dataDir = join(root, 'data');
  // Test and scratch processes never fall back to the default (live or demo) database.
  assertIsolatedDb(env.YCS_DB, dataDir, env);
  return {
    host,
    port: portOf(env.YCS_PORT),
    dataMode,
    // Demo data always lives in a separate file so it can never mix with real records.
    isolated: isIsolated(env),
    dbPath: env.YCS_DB ?? join(dataDir, dataMode === 'demo' ? 'demo.sqlite' : 'ycs.sqlite'),
    allowedOrigins: (
      env.YCS_ALLOWED_ORIGINS ?? `http://localhost:${dashPort},http://127.0.0.1:${dashPort}`
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    auth,
    trustProxy: choice(env, 'YCS_TRUST_PROXY', ['1', '0']) === '1',
    managedRuns,
    /** Host names the TLS proxy forwards (e.g. ycs.example.ts.net). Only used with auth required. */
    publicHosts: (env.YCS_PUBLIC_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}
