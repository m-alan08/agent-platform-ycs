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

export function loadConfig(env = process.env) {
  assertKnownEnv(env);
  const dataMode = env.YCS_DATA_MODE === 'demo' ? 'demo' : 'live';
  const root = repoRoot();
  const auth = env.YCS_AUTH === 'required' ? 'required' : 'off';
  if (env.YCS_AUTH && !['required', 'off'].includes(env.YCS_AUTH)) {
    throw new Error(`YCS_AUTH must be "required" or "off" (got "${env.YCS_AUTH}")`);
  }
  if (env.YCS_MANAGED_RUNS && !['on', 'off'].includes(env.YCS_MANAGED_RUNS))
    throw new Error(`YCS_MANAGED_RUNS must be "on" or "off" (got "${env.YCS_MANAGED_RUNS}")`);
  // Managed runs execute agents on participants' machines. A shared server (pilot) has them off
  // unless its operator turns them on explicitly (1.7.0).
  const managedRuns: 'on' | 'off' =
    (env.YCS_MANAGED_RUNS as 'on' | 'off' | undefined) ?? (auth === 'required' ? 'off' : 'on');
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
    port: Number(env.YCS_PORT ?? 4317),
    dataMode: dataMode as 'live' | 'demo',
    // Demo data always lives in a separate file so it can never mix with real records.
    isolated: isIsolated(env),
    dbPath: env.YCS_DB ?? join(dataDir, dataMode === 'demo' ? 'demo.sqlite' : 'ycs.sqlite'),
    allowedOrigins: (
      env.YCS_ALLOWED_ORIGINS ?? `http://localhost:${dashPort},http://127.0.0.1:${dashPort}`
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    auth: auth as 'off' | 'required',
    trustProxy: env.YCS_TRUST_PROXY === '1',
    managedRuns,
    /** Host names the TLS proxy forwards (e.g. ycs.example.ts.net). Only used with auth required. */
    publicHosts: (env.YCS_PUBLIC_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}
