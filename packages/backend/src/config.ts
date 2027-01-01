import { createPrivateKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertIsolatedDb, assertKnownEnv, isIsolated } from './safety';
import { type VapidKeys, validVapid } from './services/web-push';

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

/** The GitHub App people sign in with (1.11.0). Its secrets come from the operator, never git. */
export interface GithubAppConfig {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  /** PEM. Signs the app's own requests, so nobody's GitHub token has to be kept. */
  privateKey: string;
}

const GITHUB_VARS = [
  'YCS_GITHUB_APP_ID',
  'YCS_GITHUB_APP_SLUG',
  'YCS_GITHUB_CLIENT_ID',
  'YCS_GITHUB_CLIENT_SECRET',
  'YCS_GITHUB_PRIVATE_KEY_FILE',
] as const;

/** All of the settings or none: half of them would fail at the first sign-in instead of here. */
function githubOf(env: NodeJS.ProcessEnv, auth: 'off' | 'required'): GithubAppConfig | undefined {
  const missing = GITHUB_VARS.filter((k) => !env[k]);
  if (missing.length === GITHUB_VARS.length) return undefined;
  if (missing.length) throw new Error(`sign-in with GitHub also needs ${missing.join(', ')}`);
  if (auth !== 'required') throw new Error('sign-in with GitHub needs YCS_AUTH=required');
  const file = env.YCS_GITHUB_PRIVATE_KEY_FILE!;
  let privateKey: string;
  try {
    privateKey = readFileSync(file, 'utf8');
    createPrivateKey(privateKey);
  } catch {
    throw new Error(`YCS_GITHUB_PRIVATE_KEY_FILE: ${file} is not a readable PEM private key`);
  }
  return {
    appId: env.YCS_GITHUB_APP_ID!,
    slug: env.YCS_GITHUB_APP_SLUG!,
    clientId: env.YCS_GITHUB_CLIENT_ID!,
    clientSecret: env.YCS_GITHUB_CLIENT_SECRET!,
    privateKey,
  };
}

/**
 * (1.16.0) People's cloud computers: containers of this image. Without it there are none, and
 * nothing here looks for Docker.
 */
function computersOf(
  env: NodeJS.ProcessEnv,
  o: { auth: 'off' | 'required'; managedRuns: 'on' | 'off'; dbPath: string },
) {
  const image = env.YCS_COMPUTER_IMAGE;
  const signIn = choice(env, 'YCS_CLOUD_SIGN_IN', ['on', 'off']);
  if (!image) {
    if (signIn === 'on') throw new Error('YCS_CLOUD_SIGN_IN=on also needs YCS_COMPUTER_IMAGE');
    return undefined;
  }
  if (!/^[a-z0-9][a-z0-9._/:@-]{0,254}$/i.test(image))
    throw new Error(`YCS_COMPUTER_IMAGE must be the name of an image (got "${image}")`);
  if (o.auth !== 'required' || o.managedRuns !== 'on')
    throw new Error('YCS_COMPUTER_IMAGE needs YCS_AUTH=required and YCS_MANAGED_RUNS=on');
  return {
    image,
    signInForAll: signIn === 'on',
    folder: `${resolve(o.dbPath)}.computers`,
  };
}

const PUSH_VARS = ['YCS_PUSH_PUBLIC_KEY', 'YCS_PUSH_PRIVATE_KEY', 'YCS_PUSH_SUBJECT'] as const;

/**
 * Push messages to people's browsers: a key pair (`node scripts/push-keys.mjs` makes one) and whom
 * a push service may write to about this server. All three or none; without them there are none.
 */
function pushOf(env: NodeJS.ProcessEnv): VapidKeys | undefined {
  const missing = PUSH_VARS.filter((k) => !env[k]);
  if (missing.length === PUSH_VARS.length) return undefined;
  if (missing.length) throw new Error(`push messages also need ${missing.join(', ')}`);
  const keys = {
    publicKey: env.YCS_PUSH_PUBLIC_KEY!,
    privateKey: env.YCS_PUSH_PRIVATE_KEY!,
    subject: env.YCS_PUSH_SUBJECT!,
  };
  // Never the keys themselves in the message: it goes to a log.
  if (!validVapid(keys))
    throw new Error(
      'YCS_PUSH_PUBLIC_KEY and YCS_PUSH_PRIVATE_KEY are not a pair made by scripts/push-keys.mjs',
    );
  if (!/^(mailto:[^@\s]+@[^@\s]+|https:\/\/\S+)$/.test(keys.subject))
    throw new Error('YCS_PUSH_SUBJECT must be mailto:<address> or an https address');
  return keys;
}

/** The address people and AI apps use. OAuth compares it letter by letter, hence one form only. */
function publicUrlOf(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const url = URL.canParse(v) ? new URL(v) : null;
  const local = url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    !url ||
    url.origin !== v ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local))
  )
    throw new Error(
      `YCS_PUBLIC_URL must be an https address without a path or trailing slash, e.g. https://ycs.example.com (got "${v}")`,
    );
  return v;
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
  const channels = choice(env, 'YCS_CHANNELS', ['on', 'off']) ?? 'on';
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
  const github = githubOf(env, auth);
  const publicUrl = publicUrlOf(env.YCS_PUBLIC_URL);
  const dbPath = env.YCS_DB ?? join(dataDir, dataMode === 'demo' ? 'demo.sqlite' : 'ycs.sqlite');
  const computers = computersOf(env, { auth, managedRuns, dbPath });
  const push = pushOf(env);
  const allowedOrigins = (
    env.YCS_ALLOWED_ORIGINS ?? `http://localhost:${dashPort},http://127.0.0.1:${dashPort}`
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    host,
    port: portOf(env.YCS_PORT),
    dataMode,
    // Demo data always lives in a separate file so it can never mix with real records.
    isolated: isIsolated(env),
    dbPath,
    allowedOrigins,
    auth,
    trustProxy: choice(env, 'YCS_TRUST_PROXY', ['1', '0']) === '1',
    managedRuns,
    channels,
    /** Host names the TLS proxy forwards (e.g. ycs.example.ts.net). Only used with auth required. */
    publicHosts: [
      ...(env.YCS_PUBLIC_HOSTS ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
      ...(publicUrl ? [new URL(publicUrl).hostname] : []),
    ],
    /** (1.11.0) Sign-in with GitHub and connected AI apps; both off without a GitHub App. */
    ...(github ? { github } : {}),
    ...(publicUrl ? { publicUrl } : {}),
    ...(computers ? { computers } : {}),
    ...(push ? { push } : {}),
    dashboardUrl: env.YCS_DASHBOARD_URL ?? allowedOrigins[0] ?? `http://localhost:${dashPort}`,
    /** Signing keys, created on first start next to the database. */
    oauthKeysFile: env.YCS_OAUTH_KEYS_FILE ?? `${dbPath}.oauth-keys.json`,
    /** (1.16.0) Secrets of a GitHub App made on the setup page. Not used with the settings above. */
    githubSetup: { keysFile: `${dbPath}.github-app.json` },
  };
}
