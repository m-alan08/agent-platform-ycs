/**
 * Node-only helpers shared by the CLI, collector and MCP server (not the browser dashboard).
 *
 * Trusted servers: a credential may be sent only to a loopback server, or to an https server a
 * human explicitly trusted on this machine (`ycs login --server`, or `ycs trust add`). The list
 * lives in a per-user file outside every repository, so project files (hook configs, .mcp.json,
 * environment set by a repository) cannot redirect credentials. It holds URLs only, no secrets.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LocalSession } from './session';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export class TrustError extends Error {
  override name = 'TrustError';
}

/** Canonical form of an API base URL; rejects URLs that embed credentials, queries or fragments. */
export function normalizeServer(url: string): string {
  const u = new URL(url);
  if (u.username || u.password || u.search || u.hash)
    throw new TrustError('server URL must not contain credentials, a query or a fragment');
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new TrustError(`unsupported protocol ${u.protocol}`);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

export const isLoopback = (url: string) => LOOPBACK.has(new URL(url).hostname);

export function trustFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.YCS_CREDENTIALS_FILE)
    return join(dirname(env.YCS_CREDENTIALS_FILE), 'trusted-servers.json');
  return join(homedir(), '.config', 'ycs', 'trusted-servers.json');
}

export function listTrustedServers(env: NodeJS.ProcessEnv = process.env): string[] {
  const f = trustFile(env);
  if (!existsSync(f)) return [];
  const parsed = JSON.parse(readFileSync(f, 'utf8')) as { servers?: unknown };
  return Array.isArray(parsed.servers)
    ? parsed.servers.filter((s): s is string => typeof s === 'string')
    : [];
}

function writeTrust(servers: string[], env: NodeJS.ProcessEnv) {
  const f = trustFile(env);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify({ servers: [...new Set(servers)].sort() }, null, 2) + '\n', {
    mode: 0o600,
  });
  chmodSync(f, 0o600);
}

/** Human action only (CLI login / trust add). Only https servers can be trusted. */
export function trustServer(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const s = normalizeServer(url);
  if (isLoopback(s)) return s; // always trusted; nothing to record
  if (!s.startsWith('https://')) throw new TrustError('only https servers can be trusted');
  writeTrust([...listTrustedServers(env), s], env);
  return s;
}

export function untrustServer(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const s = normalizeServer(url);
  writeTrust(
    listTrustedServers(env).filter((x) => x !== s),
    env,
  );
}

export function isTrustedServer(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const s = normalizeServer(url);
  if (isLoopback(s)) return true;
  return s.startsWith('https://') && listTrustedServers(env).includes(s);
}

export function assertTrustedServer(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const s = normalizeServer(url);
  if (!isTrustedServer(s, env))
    throw new TrustError(
      `${s} is not a trusted YCS server on this machine. A human must run ` +
        '`pnpm ycs login --server <url> …` or `pnpm ycs trust add <url>` first.',
    );
  return s;
}

/**
 * The agent credential a provider-side process (collector, MCP) may use for `apiUrl`:
 * YCS_TOKEN if set, else the worktree session file's token when that file was written for the
 * same server. Only agent credentials (`ycs_a_`) are accepted: a provider process must never act
 * as the human. Refuses any credential for an untrusted server.
 */
export function agentCredential(opts: {
  apiUrl: string;
  sessionFile?: string;
  env?: NodeJS.ProcessEnv;
}): { token?: string; session?: LocalSession } {
  const env = opts.env ?? process.env;
  const server = assertTrustedServer(opts.apiUrl, env);
  let session: LocalSession | undefined;
  if (opts.sessionFile && existsSync(opts.sessionFile)) {
    const parsed = JSON.parse(readFileSync(opts.sessionFile, 'utf8')) as LocalSession;
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.apiUrl &&
      normalizeServer(parsed.apiUrl) === server
    ) {
      if (parsed.token && statSync(opts.sessionFile).mode & 0o077)
        throw new TrustError('agent session file holding a credential must be mode 0600');
      session = parsed;
    }
  }
  const token = env.YCS_TOKEN || session?.token;
  if (token && !token.startsWith('ycs_a_'))
    throw new TrustError(
      'provider integrations require an agent credential (ycs_a_…); run `ycs register`',
    );
  return { ...(token ? { token } : {}), ...(session ? { session } : {}) };
}
