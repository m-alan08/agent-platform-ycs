import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function repoRoot(start = process.cwd()): string {
  let dir = resolve(start);
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

export function loadConfig(env = process.env) {
  const dataMode = env.YCS_DATA_MODE === 'demo' ? 'demo' : 'live';
  const root = repoRoot();
  const host = env.YCS_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error(
      `YCS_HOST=${host} refused: v0.1 has no authentication and must bind to loopback only.`,
    );
  }
  const dashPort = env.YCS_DASHBOARD_PORT ?? '3317';
  return {
    host,
    port: Number(env.YCS_PORT ?? 4317),
    dataMode: dataMode as 'live' | 'demo',
    // Demo data always lives in a separate file so it can never mix with real records.
    dbPath: env.YCS_DB ?? join(root, 'data', dataMode === 'demo' ? 'demo.sqlite' : 'ycs.sqlite'),
    allowedOrigins: (
      env.YCS_ALLOWED_ORIGINS ?? `http://localhost:${dashPort},http://127.0.0.1:${dashPort}`
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
