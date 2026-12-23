/**
 * The browser session on this server's own pages (GitHub sign-in, approving an AI app). The
 * dashboard does not use it: it holds a credential. The cookie value is stored only as a hash.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type Db, hashSecret } from '@ycs/storage';

export const WEB_SESSION_MS = 12 * 3_600_000;
const NAME = 'ycs_session';

export function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Lax: the cookie must come along when an AI app sends the browser here. */
export function setCookie(
  res: ServerResponse,
  o: { name: string; value: string; maxAgeSeconds: number; secure: boolean; path?: string },
): void {
  res.appendHeader(
    'Set-Cookie',
    `${o.name}=${o.value}; Path=${o.path ?? '/'}; HttpOnly; SameSite=Lax; Max-Age=${o.maxAgeSeconds}${o.secure ? '; Secure' : ''}`,
  );
}

export function startWebSession(
  db: Db,
  res: ServerResponse,
  developerId: string,
  now: Date,
  secure: boolean,
): void {
  const value = randomBytes(32).toString('base64url');
  db.run('DELETE FROM web_sessions WHERE expires_at <= ?', now.toISOString());
  db.run(
    'INSERT INTO web_sessions (id_hash, developer_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    hashSecret(value),
    developerId,
    now.toISOString(),
    new Date(now.getTime() + WEB_SESSION_MS).toISOString(),
  );
  setCookie(res, { name: NAME, value, maxAgeSeconds: WEB_SESSION_MS / 1000, secure });
}

export function webSessionOf(
  db: Db,
  req: IncomingMessage,
  now: Date,
): { developerId: string; idHash: string } | null {
  const value = cookieOf(req, NAME);
  if (!value) return null;
  const idHash = hashSecret(value);
  const r = db.get<{ developer_id: string }>(
    'SELECT developer_id FROM web_sessions WHERE id_hash = ? AND expires_at > ?',
    idHash,
    now.toISOString(),
  );
  return r ? { developerId: r.developer_id, idHash } : null;
}
