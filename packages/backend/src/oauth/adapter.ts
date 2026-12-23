/**
 * Where oidc-provider keeps clients, approvals in progress, codes, grants and tokens. Every id is
 * stored as a hash and taken out of the stored document, because for most kinds the id is the
 * secret itself (a token, a code, a cookie value).
 */
import type { Adapter, AdapterPayload } from 'oidc-provider';
import { errors } from 'oidc-provider';
import {
  type Ctx,
  type Db,
  type Principal,
  hashSecret,
  principalForCredential,
} from '@ycs/storage';

/** Parallel windows, or an answer lost on the way, present the same refresh token again (E28). */
export const REFRESH_REUSE_MS = 60_000;
export const MAX_CLIENTS = 10_000;
export const UNUSED_CLIENT_MS = 7 * 86_400_000;

interface Row {
  expires_at: string | null;
  consumed_at: string | null;
  doc: string;
}

/** End a grant: its tokens and codes are gone and the connection's credential is revoked. */
export function dropGrant(db: Db, grantId: string, nowIso: string): void {
  db.tx(() => {
    db.run('DELETE FROM oauth_records WHERE grant_id = ?', grantId);
    db.run("DELETE FROM oauth_records WHERE kind = 'Grant' AND id_hash = ?", hashSecret(grantId));
    db.run(
      `UPDATE credentials SET revoked_at = ? WHERE revoked_at IS NULL
         AND id = (SELECT credential_id FROM connections WHERE grant_id = ?)`,
      nowIso,
      grantId,
    );
  });
}

/** The caller a grant stands for, while the connection, its person and their membership exist. */
export function principalOfGrant(db: Db, grantId: string, nowIso: string): Principal | null {
  const c = db.get<{ credential_id: string }>(
    'SELECT credential_id FROM connections WHERE grant_id = ?',
    grantId,
  );
  if (!c) return null;
  try {
    return principalForCredential(db, c.credential_id, nowIso);
  } catch {
    return null;
  }
}

/** The caller behind an access token made for this very address, or null. */
export function principalOfToken(
  db: Db,
  token: string,
  resource: string,
  nowIso: string,
): Principal | null {
  const r = db.get<{ grant_id: string }>(
    `SELECT grant_id FROM oauth_records
      WHERE kind = 'AccessToken' AND id_hash = ? AND expires_at > ? AND json_extract(doc, '$.aud') = ?`,
    hashSecret(token),
    nowIso,
    resource,
  );
  return r ? principalOfGrant(db, r.grant_id, nowIso) : null;
}

/** The library's own browser session is not kept: who is signed in is decided by ours alone. */
const NOT_STORED = new Set(['Session']);

export function adapterFor({ db, now }: Ctx): (kind: string) => Adapter {
  const at = (ms = 0) => new Date(now().getTime() + ms).toISOString();

  /** Registration is open to anyone, so clients nobody approved must not pile up (E18). */
  const makeRoomForClient = () => {
    const unused = "kind = 'Client' AND uid NOT IN (SELECT client_id FROM connections)";
    db.run(`DELETE FROM oauth_records WHERE ${unused} AND created_at <= ?`, at(-UNUSED_CLIENT_MS));
    const { n } = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Client'",
    )!;
    // The oldest unused one goes: refusing instead would let a flood lock everyone out for days.
    if (n >= MAX_CLIENTS)
      db.run(
        `DELETE FROM oauth_records WHERE rowid IN
           (SELECT rowid FROM oauth_records WHERE ${unused} ORDER BY created_at LIMIT ?)`,
        n - MAX_CLIENTS + 1,
      );
  };

  return (kind) => ({
    async upsert(id, payload, expiresIn) {
      if (NOT_STORED.has(kind)) return;
      const { jti: _jti, returnTo, ...rest } = payload;
      // An interaction's return address ends in its id, which is also the browser's cookie.
      const doc = returnTo ? { ...rest, returnTo: returnTo.replace(id, '') } : rest;
      const expiresAt = expiresIn === undefined ? null : at(expiresIn * 1000);
      const grantId = payload.grantId ?? null;
      db.tx(() => {
        db.run('DELETE FROM oauth_records WHERE expires_at <= ?', at());
        if (kind === 'Client') makeRoomForClient();
        db.run(
          `INSERT INTO oauth_records (kind, id_hash, uid, grant_id, created_at, expires_at, doc)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (kind, id_hash) DO UPDATE SET expires_at = excluded.expires_at, doc = excluded.doc`,
          kind,
          hashSecret(id),
          // Client ids are public; the clean-up above compares them with the connections.
          kind === 'Client' ? id : null,
          grantId,
          at(),
          expiresAt,
          JSON.stringify(doc),
        );
        // A grant lives as long as its newest refresh token.
        if (kind === 'RefreshToken' && grantId)
          db.run(
            `UPDATE oauth_records SET expires_at = ?, doc = json_set(doc, '$.exp', ?)
              WHERE kind = 'Grant' AND id_hash = ?`,
            expiresAt,
            payload.exp ?? null,
            hashSecret(grantId),
          );
      });
    },
    async find(id) {
      const r = db.get<Row>(
        'SELECT expires_at, consumed_at, doc FROM oauth_records WHERE kind = ? AND id_hash = ?',
        kind,
        hashSecret(id),
      );
      if (!r || (r.expires_at && r.expires_at <= at())) return undefined;
      const doc = JSON.parse(r.doc) as AdapterPayload;
      const grace = kind === 'RefreshToken' ? REFRESH_REUSE_MS : 0;
      const consumed = r.consumed_at !== null && r.consumed_at <= at(-grace);
      return {
        ...doc,
        ...(kind === 'Client' ? {} : { jti: id }),
        ...(doc.returnTo ? { returnTo: doc.returnTo + id } : {}),
        ...(consumed ? { consumed: true } : {}),
      };
    },
    async consume(id) {
      const { changes } = db.run(
        `UPDATE oauth_records SET consumed_at = ? WHERE kind = ? AND id_hash = ? AND consumed_at IS NULL`,
        at(),
        kind,
        hashSecret(id),
      );
      // Two requests can both have read the code as unused; only one of them may use it.
      if (!changes && kind === 'AuthorizationCode')
        throw new errors.InvalidGrant('authorization code already consumed');
    },
    async destroy(id) {
      if (kind === 'Grant') dropGrant(db, id, at());
      else db.run('DELETE FROM oauth_records WHERE kind = ? AND id_hash = ?', kind, hashSecret(id));
    },
    async revokeByGrantId(grantId) {
      db.run('DELETE FROM oauth_records WHERE kind = ? AND grant_id = ?', kind, grantId);
    },
    // Device codes and session-bound tokens are not offered, so nothing looks these up.
    findByUserCode: async () => undefined,
    findByUid: async () => undefined,
  });
}
