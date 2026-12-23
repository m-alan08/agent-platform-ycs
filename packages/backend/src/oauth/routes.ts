/** OAuth server for AI apps: discovery, registration, tokens and the approval page. */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type Agent,
  type AgentProvider,
  type ConnectedApp,
  type Connection,
  type Developer,
  newId,
} from '@ycs/protocol';
import {
  type Db,
  AppError,
  accessibleProjectIds,
  doc,
  forbidden,
  foundersOf,
  hashSecret,
  issueCredential,
  membershipsOf,
  notFound,
  revokeCredential,
} from '@ycs/storage';
import type { Provider } from 'oidc-provider';
import { errors } from 'oidc-provider';
import { FailureLimiter } from '../auth-http';
import { webSessionOf } from '../identity/session';
import type { AppModule, ModuleDeps } from '../module';
import { dropGrant } from './adapter';
import { type AppIdentity, identifyApp } from './apps';
import {
  type Organization,
  approvalPage,
  errorPage,
  noOrganizationPage,
  sendPage,
} from './consent';
import { loadKeys } from './keys';
import { INTERACTION_SECONDS, SCOPE, createProvider } from './provider';

const HOUR = 3_600_000;
const MAX_FORM = 64_000;

/** New apps one address may introduce per hour, by registering or by a client document (E18). */
export class NewClientLimit {
  private readonly seen = new FailureLimiter(20, HOUR);
  constructor(private readonly now: () => Date) {}
  take(ip: string): boolean {
    const t = this.now().getTime();
    if (this.seen.blocked(ip, t)) return false;
    this.seen.fail(ip, t);
    return true;
  }
}

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_FORM) chunks.push(c);
      else reject(new AppError('payload_too_large', 'form too large', 413));
    });
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

export function oauthModule(deps: ModuleDeps): AppModule {
  const { ctx } = deps;
  const { db } = ctx;
  const nowIso = () => ctx.now().toISOString();
  const limit = new NewClientLimit(ctx.now);
  const keys = loadKeys(deps.opts.oauthKeysFile);
  // The address, and with it every URL in the metadata, is known only once the server listens.
  let built: Provider | undefined;
  const provider = () => (built ??= createProvider(deps, keys, limit));

  /**
   * What the library sees of the request: our own address, whatever the Host or the forwarding
   * headers say, so nothing a client sends can end up in a link or a redirect.
   */
  function fixHeaders(req: IncomingMessage) {
    const own = new URL(deps.publicUrl());
    delete req.headers['x-forwarded-host'];
    req.headers.host = own.host;
    req.headers['x-forwarded-proto'] = own.protocol.slice(0, -1);
  }

  /** Each approval page gets its own form token. It works once, for this person and request. */
  function newFormToken(session: string, uid: string): string {
    const token = randomBytes(32).toString('base64url');
    db.run(
      `INSERT INTO oauth_records (kind, id_hash, created_at, expires_at, doc)
       VALUES ('FormToken', ?, ?, ?, ?)`,
      hashSecret(token),
      nowIso(),
      new Date(ctx.now().getTime() + INTERACTION_SECONDS * 1000).toISOString(),
      JSON.stringify({ session, uid: hashSecret(uid) }),
    );
    return token;
  }
  const useFormToken = (token: string, session: string, uid: string) =>
    db.run(
      `DELETE FROM oauth_records WHERE kind = 'FormToken' AND id_hash = ? AND expires_at > ?
         AND json_extract(doc, '$.session') = ? AND json_extract(doc, '$.uid') = ?`,
      hashSecret(token),
      nowIso(),
      session,
      hashSecret(uid),
    ).changes === 1;

  /** The projects an AI of this person can work in there: an owner's too, only shared ones. */
  const projectsOf = (developerId: string, workspaceId: string) => {
    const ids = accessibleProjectIds(db, {
      kind: 'agent',
      credentialId: '',
      workspaceId,
      developerId,
      role: 'member',
      agentId: null,
      projectScope: null,
    })!;
    return db
      .all<{ id: string; name: string }>(
        `SELECT id, json_extract(doc, '$.name') AS name FROM projects
          WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at`,
        JSON.stringify([...ids]),
      )
      .map(({ id, name }) => ({ id, name }));
  };
  const organizationsOf = (developerId: string): Organization[] =>
    membershipsOf(db, developerId).map(({ workspace }) => ({
      id: workspace.id,
      name: workspace.name,
      founders: foundersOf(db, workspace.id),
      projects: projectsOf(developerId, workspace.id),
    }));

  async function connectPage(req: IncomingMessage, res: ServerResponse, uid: string) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return sendPage(res, 405, errorPage('Not possible', 'Open this page from the app.'));
    }
    // Browsers name the page a form was sent from; only this server's own counts (E21).
    if (req.method === 'POST' && req.headers.origin !== deps.publicUrl())
      return sendPage(
        res,
        403,
        errorPage('Not accepted', 'This form was sent from another site. Nothing was approved.'),
      );
    const gone = () =>
      sendPage(
        res,
        410,
        errorPage(
          'This request has ended',
          'It was already answered, or it is too old. Go back to the app and connect again.',
        ),
      );
    fixHeaders(req);
    // The cookie ties the request to the browser the app opened, so a link sent to someone else
    // does not let them approve it.
    const details = await provider()
      .interactionDetails(req, res)
      .catch((e: unknown) => {
        if (e instanceof errors.SessionNotFound) return null;
        throw e;
      });
    if (!details || details.uid !== uid) return gone();
    const session = webSessionOf(db, req, ctx.now());
    if (!session) {
      const back = encodeURIComponent(`/connect/${uid}`);
      res.writeHead(303, {
        Location: `${deps.publicUrl()}/auth/github/start?return=${back}`,
        'Cache-Control': 'no-store',
      });
      return res.end();
    }
    const clientId = String(details.params.client_id);
    const client = await provider().Client.find(clientId);
    if (!client) return gone();
    const person = doc<Developer>(
      db.get('SELECT doc FROM developers WHERE id = ?', session.developerId),
    )!;
    const app = identifyApp({
      clientId,
      clientName: client.clientName,
      redirectUri: String(details.params.redirect_uri),
    });
    const organizations = organizationsOf(person.id);
    const show = (status: number, chosen?: URLSearchParams, problem?: string) => {
      const r = {
        app,
        person: person.displayName,
        formToken: newFormToken(session.idHash, uid),
      };
      sendPage(
        res,
        status,
        organizations.length
          ? approvalPage({
              ...r,
              organizations,
              ...(chosen ? { chosen } : {}),
              ...(problem ? { problem } : {}),
            })
          : noOrganizationPage(r),
      );
    };
    if (req.method === 'GET') return show(200);

    const form = await readForm(req);
    if (!useFormToken(form.get('token') ?? '', session.idHash, uid)) {
      // A double click sends the form twice, and the browser follows the second answer: the
      // decision already made is passed on again. Nothing new is approved.
      if (details.result) {
        res.writeHead(303, { Location: details.returnTo, 'Cache-Control': 'no-store' });
        return res.end();
      }
      return gone();
    }
    if (form.get('decision') !== 'approve')
      return provider().interactionFinished(
        req,
        res,
        { error: 'access_denied', error_description: 'The person did not approve the connection.' },
        { mergeWithLastSubmission: false },
      );
    // Looked up again just now: the choice counts only for what the person has at this moment.
    const org = organizations.find((o) => o.id === form.get('org'));
    if (!org) return show(422, form, 'Choose one of your organizations.');
    let projectScope: string[] | null = null;
    if (form.get(`scope:${org.id}`) !== 'all') {
      projectScope = [...new Set(form.getAll(`project:${org.id}`))];
      if (!projectScope.length) return show(422, form, 'Choose at least one project.');
      if (!projectScope.every((id) => org.projects.some((p) => p.id === id)))
        return show(422, form, 'A project you chose is no longer shared with you.');
    }
    const grant = new (provider().Grant)({ accountId: person.id, clientId });
    grant.addOIDCScope(`openid offline_access ${SCOPE}`);
    grant.addResourceScope(`${deps.publicUrl()}/mcp`, `${SCOPE} offline_access`);
    const grantId = await grant.save();
    connect(db, { grantId, clientId, app, person, workspaceId: org.id, projectScope }, nowIso());
    await provider().interactionFinished(
      req,
      res,
      { login: { accountId: person.id, remember: false }, consent: { grantId } },
      { mergeWithLastSubmission: false },
    );
  }

  /** The library's own endpoints, after the few things it cannot be told by configuration. */
  async function library(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (url.pathname === '/oauth/register' && req.method === 'POST') {
      if (!limit.take(deps.clientIp(req))) {
        res.setHeader('Retry-After', '3600');
        return sendJson(res, 429, {
          error: 'temporarily_unavailable',
          error_description: 'too many new apps from this address; try again in an hour',
        });
      }
    }
    if (url.pathname === '/oauth/authorize' && req.method === 'GET') {
      const q = url.searchParams;
      // There is one permission and it always needs approval. Apps differ in what they ask for:
      // nothing, scopes of other servers, or no consent prompt, which would cost them the
      // refresh token's scope.
      q.set(
        'scope',
        [...new Set([...(q.get('scope') ?? '').split(' '), SCOPE, 'offline_access'])]
          .filter(Boolean)
          .join(' '),
      );
      if (q.get('prompt') !== 'none') q.set('prompt', 'consent');
      req.url = `${url.pathname}?${q}`;
    }
    fixHeaders(req);
    await provider().callback()(req, res);
  }

  const mine = (id: string) => {
    const p = deps.me();
    if (p.kind !== 'human') throw forbidden('only a person can see or end connections');
    const c = db.get<{ developer_id: string; grant_id: string }>(
      'SELECT developer_id, grant_id FROM connections WHERE credential_id = ? AND workspace_id = ?',
      id,
      p.workspaceId,
    );
    // The same answer for "unknown", "another organization" and "someone else's".
    if (!c || (c.developer_id !== p.developerId && p.role !== 'owner'))
      throw notFound('connection', id);
    return { p, grantId: c.grant_id };
  };
  deps.route('GET', '/connections', () => {
    const p = deps.me();
    if (p.kind !== 'human') throw forbidden('only a person can see or end connections');
    return connectionsWhere(
      db,
      p.role === 'owner' ? 'c.workspace_id = ?' : 'c.workspace_id = ? AND c.developer_id = ?',
      p.role === 'owner' ? [p.workspaceId] : [p.workspaceId, p.developerId],
    );
  });
  deps.route('POST', '/connections/:connectionId/revoke', ({ params }) => {
    const id = params.connectionId!;
    const { p, grantId } = mine(id);
    db.tx(() => {
      revokeCredential(db, p, id, nowIso());
      dropGrant(db, grantId, nowIso());
    });
    return connectionsWhere(db, 'c.credential_id = ?', [id])[0];
  });

  return {
    async http(req, res, url) {
      const { pathname } = url;
      if (/^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(pathname)) {
        sendJson(res, 200, {
          resource: `${deps.publicUrl()}/mcp`,
          authorization_servers: [deps.publicUrl()],
          scopes_supported: [SCOPE],
          bearer_methods_supported: ['header'],
          resource_name: 'Agentycs',
        });
        return true;
      }
      const page = /^\/connect\/([A-Za-z0-9_-]{20,100})$/.exec(pathname);
      if (page) {
        await connectPage(req, res, page[1]!);
        return true;
      }
      if (
        pathname === '/.well-known/oauth-authorization-server' ||
        pathname.startsWith('/oauth/')
      ) {
        await library(req, res, url);
        return true;
      }
      return false;
    },
  };
}

const providerOf = (app: ConnectedApp): AgentProvider =>
  app === 'claude-code' || app === 'codex' ? app : 'other';

/** Turn an approval into an agent with its own access, replacing what the same app had (E24). */
function connect(
  db: Db,
  o: {
    grantId: string;
    clientId: string;
    app: AppIdentity;
    person: Developer;
    workspaceId: string;
    projectScope: string[] | null;
  },
  nowIso: string,
): void {
  const { app, person, workspaceId } = o;
  db.tx(() => {
    // An app that is only called ChatGPT is another app than the verified ChatGPT: it must not
    // take over that agent and its inbox. Unknown apps are told apart by name and callback.
    const same = db.all<{ agent_id: string; grant_id: string }>(
      `SELECT agent_id, grant_id FROM connections
        WHERE workspace_id = ? AND developer_id = ? AND app = ? AND verified = ?
          AND (app <> 'other' OR (client_name = ? AND redirect_host = ?))
        ORDER BY created_at DESC, rowid DESC`,
      workspaceId,
      person.id,
      app.app,
      app.verified ? 1 : 0,
      app.name,
      callbackKey(app),
    );
    for (const c of same) dropGrant(db, c.grant_id, nowIso);
    const agentId = same[0]?.agent_id ?? createAgent(db, app, person, workspaceId, nowIso);
    const { credential } = issueCredential(db, {
      kind: 'agent',
      workspaceId,
      developerId: person.id,
      agentId,
      label: `${app.name} (connected app)`,
      projectScope: o.projectScope,
      nowIso,
      source: 'oauth',
    });
    db.run(
      `INSERT INTO connections (credential_id, grant_id, workspace_id, developer_id, agent_id,
         client_id, client_name, app, verified, redirect_host, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      credential.id,
      o.grantId,
      workspaceId,
      person.id,
      agentId,
      o.clientId,
      app.name,
      app.app,
      app.verified ? 1 : 0,
      callbackKey(app),
      nowIso,
    );
  });
}

/** Programs on the person's computer pick a new port each time. */
const callbackKey = ({ callback }: AppIdentity) =>
  callback.local ? callback.host.replace(/:\d+$/, '') : callback.host;

function createAgent(
  db: Db,
  app: AppIdentity,
  person: Developer,
  workspaceId: string,
  nowIso: string,
): string {
  const id = newId('agent');
  const agent: Agent = {
    schemaVersion: 1,
    id,
    agentKey: `oauth:${app.app}:${id}`,
    provider: providerOf(app.app),
    app: app.app,
    developerId: person.id,
    displayName: `${app.name} (${person.displayName})`.slice(0, 200),
    origin: 'live',
    capabilities: ['inbox', 'tasks', 'reviews'],
    createdAt: nowIso,
  };
  db.run(
    'INSERT INTO agents (id, agent_key, developer_id, provider, doc, workspace_id) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    agent.agentKey,
    person.id,
    agent.provider,
    JSON.stringify(agent),
    workspaceId,
  );
  return id;
}

function connectionsWhere(db: Db, where: string, params: string[]): Connection[] {
  return db
    .all<{
      credential_id: string;
      agent_id: string;
      developer_id: string;
      app: ConnectedApp | null;
      client_name: string;
      verified: number;
      created_at: string;
      project_scope: string | null;
      last_used_at: string | null;
      revoked_at: string | null;
    }>(
      `SELECT c.*, k.project_scope, k.last_used_at, k.revoked_at
         FROM connections c JOIN credentials k ON k.id = c.credential_id
        WHERE ${where} ORDER BY c.created_at DESC, c.rowid DESC`,
      ...params,
    )
    .map((r) => ({
      id: r.credential_id,
      agentId: r.agent_id,
      developerId: r.developer_id,
      app: r.app ?? 'other',
      clientName: r.client_name,
      verified: r.verified === 1,
      projectScope: r.project_scope ? (JSON.parse(r.project_scope) as string[]) : null,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      revokedAt: r.revoked_at,
    }));
}
