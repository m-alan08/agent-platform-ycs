/**
 * The OAuth server AI apps sign in to, configured from oidc-provider. People do not sign in here:
 * the approval page (consent.ts) decides, and every token leads back to one `connections` row.
 */
import { lookup } from 'node:dns/promises';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { Provider, errors } from 'oidc-provider';
import type { ModuleDeps } from '../module';
import { adapterFor, principalOfGrant } from './adapter';
import type { NewClientLimit } from './routes';
import type { OAuthKeys } from './keys';
import { errorPage, sendPageHeaders } from './consent';

/** The one permission there is: act as the person's AI. */
export const SCOPE = 'agent';
export const INTERACTION_SECONDS = 30 * 60;
const DAY = 86_400;
const MAX_CALLBACKS = 20;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** https anywhere, http on the person's own computer, and Cursor's own link. Nothing else. */
export function callbackAllowed(uri: unknown): boolean {
  if (typeof uri !== 'string' || uri.length > 1000 || !URL.canParse(uri)) return false;
  const { protocol, hostname, username, password } = new URL(uri);
  if (username || password) return false;
  return (
    protocol === 'https:' ||
    protocol === 'cursor:' ||
    (protocol === 'http:' && LOOPBACK.has(hostname))
  );
}

/**
 * What is kept of an app's own description, however it arrived. The rest is replaced: every app is
 * a public client that uses codes and refresh tokens, and `native`, because the label `web` would
 * forbid loopback and cursor:// callbacks. RFC 7591 lets a server decide this, and the app is told.
 */
function applyClientPolicy(m: Record<string, unknown>): void {
  const uris = m.redirect_uris;
  if (
    !Array.isArray(uris) ||
    !uris.length ||
    uris.length > MAX_CALLBACKS ||
    !uris.every(callbackAllowed)
  )
    throw new errors.InvalidClientMetadata(
      `redirect_uris must be 1 to ${MAX_CALLBACKS} https, http loopback or cursor:// addresses`,
    );
  const keep = new Set(['client_id', 'client_id_issued_at', 'client_name', 'redirect_uris']);
  for (const k of Object.keys(m)) if (!keep.has(k)) delete m[k];
  if (typeof m.client_name === 'string' && m.client_name)
    m.client_name = m.client_name.slice(0, 200);
  else delete m.client_name;
  Object.assign(m, {
    application_type: 'native',
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });
}

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['64:ff9b::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6');

/**
 * May the server fetch this client document? The library refuses private addresses too, but only
 * once it has connected, which would let anyone probe the server's own network.
 */
async function isPublicHost(url: string): Promise<boolean> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const found = await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 2000);
      }),
    ]);
    return found.every((a) => !PRIVATE.check(a.address, isIP(a.address) === 6 ? 'ipv6' : 'ipv4'));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createProvider(deps: ModuleDeps, keys: OAuthKeys, limit: NewClientLimit): Provider {
  const { ctx } = deps;
  const { db } = ctx;
  const issuer = deps.publicUrl();
  const resource = `${issuer}/mcp`;
  const tried = new WeakSet<IncomingMessage>();
  const cookie = {
    httpOnly: true,
    sameSite: 'lax' as const,
    signed: true,
    secure: issuer.startsWith('https:'),
  };
  const provider = new Provider(issuer, {
    adapter: adapterFor(ctx),
    jwks: keys.jwks,
    cookies: { keys: keys.cookies, long: cookie, short: cookie },
    scopes: ['openid', 'offline_access', SCOPE],
    responseTypes: ['code'],
    clientAuthMethods: ['none'],
    pkce: { required: () => true },
    extraClientMetadata: {
      // Called once per named property, before the library looks at the others.
      properties: ['agentycs'],
      validator: (_ctx, _key, _value, metadata) =>
        applyClientPolicy(metadata as Record<string, unknown>),
    },
    ttl: {
      AccessToken: 3600,
      AuthorizationCode: 60,
      IdToken: 3600,
      RefreshToken: 30 * DAY,
      Grant: 30 * DAY,
      Interaction: INTERACTION_SECONDS,
      Session: 3600,
    },
    rotateRefreshToken: true,
    issueRefreshToken: async () => true,
    expiresWithSession: async () => false,
    // Ending any token of a connection ends the connection: that is what "sign out" means here.
    revokeGrantPolicy: () => true,
    // Asked again for every code and refresh, so nothing outlives a revoked connection or the
    // person's membership.
    findAccount: async (_ctx, sub, token) => {
      const grantId = (token as { grantId?: string } | undefined)?.grantId;
      if (grantId) {
        const p = principalOfGrant(db, grantId, ctx.now().toISOString());
        if (p?.developerId !== sub) return undefined;
      }
      return { accountId: sub, claims: async () => ({ sub }) };
    },
    routes: {
      authorization: '/oauth/authorize',
      token: '/oauth/token',
      registration: '/oauth/register',
      revocation: '/oauth/revoke',
      jwks: '/oauth/jwks',
    },
    interactions: { url: (_ctx, interaction) => `/connect/${interaction.uid}` },
    renderError: (koa, out) => {
      sendPageHeaders(koa.res);
      koa.type = 'html';
      koa.body = errorPage(
        'This app cannot connect',
        `${out.error_description ?? out.error}. Go back to the app and try again.`,
      );
    },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      // /mcp takes plain bearer tokens, so a token bound to a key must not be handed out.
      dPoP: { enabled: false },
      registration: { enabled: true, issueRegistrationAccessToken: false },
      revocation: { enabled: true },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        allowFetch: async (koa, clientId) => {
          // To report a failed document the library asks for it again, which doubles the wait.
          if (tried.has(koa.req)) return false;
          tried.add(koa.req);
          // An app that is already connected must be able to refresh whatever others do.
          const known = db.get('SELECT 1 AS x FROM connections WHERE client_id = ?', clientId);
          return (!!known || limit.take(deps.clientIp(koa.req))) && isPublicHost(clientId);
        },
      },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, indicator) => {
          if (indicator !== resource) throw new errors.InvalidTarget();
          return {
            scope: `${SCOPE} offline_access`,
            audience: resource,
            accessTokenFormat: 'opaque',
            accessTokenTTL: 3600,
          };
        },
      },
    },
  });
  // Behind a TLS proxy the socket is plain http. The protocol comes from `fixHeaders` (routes.ts).
  provider.proxy = true;
  provider.silent = true;
  provider.on('server_error', (_ctx, err) => {
    console.error(`[ycs] oauth: ${err.name}: ${err.message}`);
  });
  return provider;
}
