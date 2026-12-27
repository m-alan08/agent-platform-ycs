/**
 * A browser that is signed in: on this server's own pages (approving an AI app) and in the dashboard.
 * The cookie value is stored only as a hash. What the browser may do is decided by a credential like
 * any other, whose token nobody holds: whatever ends that credential signs the browser out.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type Ctx,
  type Db,
  type Principal,
  AppError,
  hashSecret,
  iso,
  issueCredential,
  principalForCredential,
  unauthorized,
} from '@ycs/storage';

export const WEB_SESSION_MS = 12 * 3_600_000;
/** (1.18.0) In the app, on a computer of the person's own: from its last use. */
export const APP_SESSION_MS = 90 * 24 * 3_600_000;
/** The longest that browsers keep one. When the session ends is decided here. */
const APP_COOKIE_SECONDS = 400 * 24 * 3_600;
const NAME = 'ycs_session';

export function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Lax: the cookie must come along when an AI app or GitHub sends the browser here. */
export function setCookie(
  res: ServerResponse,
  o: { name: string; value: string; maxAgeSeconds: number; secure: boolean; path?: string },
): void {
  res.appendHeader(
    'Set-Cookie',
    `${o.name}=${o.value}; Path=${o.path ?? '/'}; HttpOnly; SameSite=Lax; Max-Age=${o.maxAgeSeconds}${o.secure ? '; Secure' : ''}`,
  );
}

export interface WebSession {
  idHash: string;
  developerId: string;
  /** Null until the person is in an organization and the dashboard asks for something. */
  credentialId: string | null;
  expiresAt: string;
  app: number;
}

export function webSessionOf(db: Db, req: IncomingMessage, now: Date): WebSession | null {
  const value = cookieOf(req, NAME);
  if (!value) return null;
  return (
    db.get<WebSession & Record<string, string | number | null>>(
      `SELECT s.id_hash AS idHash, s.developer_id AS developerId, s.credential_id AS credentialId,
              s.expires_at AS expiresAt, s.app
         FROM web_sessions s LEFT JOIN credentials c ON c.id = s.credential_id
        WHERE s.id_hash = ? AND s.expires_at > ? AND c.revoked_at IS NULL`,
      hashSecret(value),
      now.toISOString(),
    ) ?? null
  );
}

/** Signs a browser in, in place of whoever it was signed in as. */
export function startWebSession(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  o: {
    developerId: string;
    secure: boolean;
    credentialId?: string;
    expiresAt?: string;
    app?: boolean;
  },
): void {
  const { db } = ctx;
  const value = randomBytes(32).toString('base64url');
  const now = ctx.now();
  const expiresAt =
    o.expiresAt ??
    new Date(now.getTime() + (o.app ? APP_SESSION_MS : WEB_SESSION_MS)).toISOString();
  db.tx(() => {
    db.run('DELETE FROM web_sessions WHERE expires_at <= ?', iso(ctx));
    // Two tabs may trade the same key: the second must not end what the first one uses.
    end(ctx, webSessionOf(db, req, now), o.credentialId);
    db.run(
      `INSERT INTO web_sessions (id_hash, developer_id, created_at, expires_at, credential_id, app)
       VALUES (?, ?, ?, ?, ?, ?)`,
      hashSecret(value),
      o.developerId,
      iso(ctx),
      expiresAt,
      o.credentialId ?? null,
      o.app ? 1 : 0,
    );
  });
  const maxAgeSeconds = o.app
    ? APP_COOKIE_SECONDS
    : Math.ceil((Date.parse(expiresAt) - now.getTime()) / 1000);
  setCookie(res, { name: NAME, value, maxAgeSeconds, secure: o.secure });
}

function end(ctx: Ctx, session: WebSession | null, keep?: string): void {
  if (!session) return;
  ctx.db.run('DELETE FROM web_sessions WHERE id_hash = ?', session.idHash);
  if (session.credentialId !== keep) revoke(ctx, session.credentialId);
}
const revoke = (ctx: Ctx, credentialId: string | null) =>
  ctx.db.run(
    'UPDATE credentials SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
    iso(ctx),
    credentialId,
  );

export function endWebSession(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  secure: boolean,
): void {
  ctx.db.tx(() => end(ctx, webSessionOf(ctx.db, req, ctx.now())));
  setCookie(res, { name: NAME, value: '', maxAgeSeconds: 0, secure });
}

// --- the dashboard

/**
 * The session a /v1 request is made with. A credential in the header always goes first. Browsers send
 * the cookie along whoever caused the request, so it counts only when the dashboard did.
 */
export function dashboardSession(
  ctx: Ctx,
  req: IncomingMessage,
  allowedOrigins: string[],
): WebSession | null {
  if (req.headers.authorization !== undefined) return null;
  const session = webSessionOf(ctx.db, req, ctx.now());
  if (!session) return null;
  const { origin } = req.headers;
  // A page on the very same address sends no Origin when it only reads.
  const ours = origin
    ? allowedOrigins.includes(origin)
    : req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-origin';
  if (!ours) throw new AppError('forbidden_origin', 'this request did not come from Agentycs', 403);
  return session;
}

/** An app that is used stays signed in. Written once a day at most. */
function stayInApp(ctx: Ctx, session: WebSession): WebSession {
  const expiresAt = new Date(ctx.now().getTime() + APP_SESSION_MS).toISOString();
  if (!session.app || Date.parse(expiresAt) - Date.parse(session.expiresAt) < 24 * 3_600_000)
    return session;
  ctx.db.tx(() => {
    for (const [table, key, id] of [
      ['web_sessions', 'id_hash', session.idHash],
      ['credentials', 'id', session.credentialId],
    ] as const)
      ctx.db.run(`UPDATE ${table} SET expires_at = ? WHERE ${key} = ?`, expiresAt, id);
  });
  return { ...session, expiresAt };
}

/** Who the browser acts as, in the organization it used last. Throws for somebody who is in none. */
export function principalOfSession(ctx: Ctx, was: WebSession): Principal {
  const { db } = ctx;
  const session = stayInApp(ctx, was);
  const credentialId =
    session.credentialId ??
    db.tx(() => {
      const last = db.get<{ workspace_id: string }>(
        `SELECT m.workspace_id FROM workspace_members m WHERE m.developer_id = ?
          ORDER BY (SELECT MAX(c.rowid) FROM credentials c
                     WHERE c.developer_id = m.developer_id AND c.workspace_id = m.workspace_id
                       AND c.source = 'github') DESC, m.created_at, m.rowid LIMIT 1`,
        session.developerId,
      );
      if (!last) throw unauthorized('You are not in an organization yet.');
      const { credential } = issueCredential(db, {
        kind: 'human',
        workspaceId: last.workspace_id,
        developerId: session.developerId,
        label: DASHBOARD_LABEL,
        nowIso: iso(ctx),
        expiresAt: session.expiresAt,
        source: 'github',
      });
      db.run(
        'UPDATE web_sessions SET credential_id = ? WHERE id_hash = ?',
        credential.id,
        session.idHash,
      );
      return credential.id;
    });
  return principalForCredential(db, credentialId, iso(ctx));
}
export const DASHBOARD_LABEL = 'dashboard (GitHub sign-in)';

/**
 * A credential was just issued to the caller. When that is a browser with a cookie, its session goes
 * on with it until the session's own end, and the token stays here.
 */
export function keepInCookie<T extends { token: string | null; expiresAt: string | null }>(
  ctx: Ctx,
  session: WebSession | null,
  issued: T,
): T {
  if (!session || !issued.token) return issued;
  const { db } = ctx;
  return db.tx(() => {
    const { id } = db.get<{ id: string }>(
      'SELECT id FROM credentials WHERE token_hash = ?',
      hashSecret(issued.token!),
    )!;
    db.run('UPDATE credentials SET expires_at = ? WHERE id = ?', session.expiresAt, id);
    db.run('UPDATE web_sessions SET credential_id = ? WHERE id_hash = ?', id, session.idHash);
    revoke(ctx, session.credentialId);
    return { ...issued, token: null, expiresAt: session.expiresAt };
  });
}
