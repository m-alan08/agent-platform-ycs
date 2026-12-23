/**
 * Node-only helpers shared by the CLI, collector and MCP server (not the browser dashboard).
 *
 * Trusted servers: a credential may be sent only to a loopback server, or to an https server a
 * human explicitly trusted on this machine (`ycs login --server`, or `ycs trust add`). The list
 * lives in a per-user file outside every repository, so project files (hook configs, .mcp.json,
 * environment set by a repository) cannot redirect credentials. It holds URLs only, no secrets.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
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

let trustFileOverride: string | null = null;

/**
 * In-process tests only. Deliberately not reachable through environment variables or files: any
 * variable a repository or provider launch config can set must not be able to move the trust list
 * (finding from Codex's audit, msg_01M9Q051JT3B077CJEBV32T6JR).
 */
export function setTrustFileForTests(path: string | null): void {
  trustFileOverride = path;
}

/**
 * The OS account's home directory from the user database (os.userInfo), not $HOME or
 * YCS_CREDENTIALS_FILE: both are environment variables a launch configuration could set.
 */
export function trustFile(): string {
  return trustFileOverride ?? join(userInfo().homedir, '.config', 'ycs', 'trusted-servers.json');
}

export function listTrustedServers(): string[] {
  const f = trustFile();
  if (!existsSync(f)) return [];
  const parsed = JSON.parse(readFileSync(f, 'utf8')) as { servers?: unknown };
  return Array.isArray(parsed.servers)
    ? parsed.servers.filter((s): s is string => typeof s === 'string')
    : [];
}

function writeTrust(servers: string[]) {
  const f = trustFile();
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify({ servers: [...new Set(servers)].sort() }, null, 2) + '\n', {
    mode: 0o600,
  });
  chmodSync(f, 0o600);
}

/** Refuses a server that could never be trusted, without recording anything. */
export function assertTrustable(url: string): string {
  const s = normalizeServer(url);
  if (!isLoopback(s) && !s.startsWith('https://'))
    throw new TrustError('only https servers can be trusted');
  return s;
}

/** Human action only (CLI login / trust add). Only https servers can be trusted. */
export function trustServer(url: string): string {
  const s = assertTrustable(url);
  if (isLoopback(s)) return s; // always trusted; nothing to record
  writeTrust([...listTrustedServers(), s]);
  return s;
}

export function untrustServer(url: string): void {
  const s = normalizeServer(url);
  const servers = listTrustedServers();
  // Nothing to remove (every loopback server): leave the person's file alone.
  if (servers.includes(s)) writeTrust(servers.filter((x) => x !== s));
}

export function isTrustedServer(url: string): boolean {
  const s = normalizeServer(url);
  if (isLoopback(s)) return true;
  return s.startsWith('https://') && listTrustedServers().includes(s);
}

export function assertTrustedServer(url: string): string {
  const s = normalizeServer(url);
  if (!isTrustedServer(s))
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
  const server = assertTrustedServer(opts.apiUrl);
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
