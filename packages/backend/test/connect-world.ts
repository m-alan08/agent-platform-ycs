/** Shared by the OAuth and MCP tests: a server with sign-in configured, people, and a browser. */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '@ycs/protocol';
import {
  addMember,
  createWorkspace,
  grantProject,
  hashSecret,
  issueCredential,
} from '@ycs/storage';
import { type AppOptions, createApp } from '../src/app';

export const LOOPBACK_CALLBACK = 'http://127.0.0.1:33418/callback';
export const CHATGPT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  error?: string;
}

/** A browser as far as these pages need one: cookies, and redirects it does not follow by itself. */
export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(private readonly origin: string) {}
  async open(url: string, init: { method?: string; body?: string; headers?: object } = {}) {
    const res = await fetch(new URL(url, this.origin), {
      ...init,
      redirect: 'manual',
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...init.headers,
      },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attributes] = c.split(';');
      const i = pair!.indexOf('=');
      const gone = attributes.some((a) => /^\s*expires=thu, 01 jan 1970/i.test(a));
      if (gone) this.cookies.delete(pair!.slice(0, i));
      else this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  submit(url: string, fields: Array<[string, string]>, origin: string | null = this.origin) {
    return this.open(url, {
      method: 'POST',
      body: new URLSearchParams(fields).toString(),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(origin === null ? {} : { origin }),
      },
    });
  }
}

export const formToken = (html: string) => /name="token" value="([^"]+)"/.exec(html)![1]!;

export async function startWorld(
  o: { dbPath?: string; now?: () => Date } & Partial<AppOptions> = {},
) {
  const dir = o.dbPath ? null : mkdtempSync(join(tmpdir(), 'ycs-connect-'));
  const now = o.now ?? (() => new Date());
  const app = createApp({
    dataMode: 'live',
    allowedOrigins: ['http://localhost:3317'],
    auth: 'required',
    github: {
      appId: '1',
      slug: 'agentycs-test',
      clientId: 'Iv1.test',
      clientSecret: 'not-a-secret',
      privateKey: 'unused',
    },
    ...o,
    dbPath: o.dbPath ?? join(dir!, 'test.sqlite'),
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const origin = o.publicUrl ?? local;
  const { db } = app;
  const iso = () => now().toISOString();

  const person = (handle: string) => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: iso() }),
    );
    return id;
  };
  const org = (name: string, ownerId: string) => {
    const ws = db.tx(() => createWorkspace(db, name, name, iso()));
    addMember(db, ws.id, ownerId, 'owner', iso());
    return ws.id;
  };
  const member = (workspaceId: string, id: string) =>
    addMember(db, workspaceId, id, 'member', iso());
  /** A person's dashboard access: what /v1 is called with. */
  const dashboard = (workspaceId: string, developerId: string) => {
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId,
      developerId,
      label: 'test',
      nowIso: iso(),
    });
    return api(token);
  };
  const api =
    (token: string) =>
    async <T = unknown>(method: string, path: string, body?: unknown) => {
      const res = await fetch(`${local}/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = (await res.json()) as { data: T; error?: { code: string; message: string } };
      return { status: res.status, ...json };
    };
  const project = async (
    workspaceId: string,
    ownerId: string,
    slug: string,
    ...people: string[]
  ) => {
    const r = await dashboard(workspaceId, ownerId)<{ project: { id: string } }>(
      'POST',
      '/projects',
      {
        slug,
        name: slug,
        repositories: [{ name: slug }],
      },
    );
    if (r.error) throw new Error(r.error.message);
    for (const p of [ownerId, ...people]) grantProject(db, r.data.project.id, p, ownerId, iso());
    return r.data.project.id;
  };

  /** A browser in which this person is signed in here already. */
  const browserOf = (developerId?: string) => {
    const b = new Browser(origin);
    if (developerId) signIn(b, developerId);
    return b;
  };
  const signIn = (b: Browser, developerId: string) => {
    const value = randomBytes(32).toString('base64url');
    db.run(
      'INSERT INTO web_sessions (id_hash, developer_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      hashSecret(value),
      developerId,
      iso(),
      new Date(now().getTime() + 12 * 3_600_000).toISOString(),
    );
    b.cookies.set('ycs_session', value);
  };

  const register = async (metadata: object) => {
    const res = await fetch(`${local}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };
  const newApp = async (name = 'ChatGPT', callback = CHATGPT_CALLBACK) =>
    (await register({ client_name: name, redirect_uris: [callback] })).data.client_id as string;

  const verifier = randomBytes(32).toString('base64url');
  const authorizeUrl = (clientId: string, redirectUri = CHATGPT_CALLBACK, more: object = {}) =>
    `/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'st4te',
      resource: `${origin}/mcp`,
      ...more,
    })}`;
  /** The app sends the browser here; the answer is the address of the approval page. */
  const begin = async (b: Browser, clientId: string, redirectUri?: string) => {
    const r = await b.open(authorizeUrl(clientId, redirectUri));
    const to = r.headers.get('location');
    if (!to?.startsWith('/connect/')) throw new Error(`no approval page: ${r.status} ${r.text}`);
    return to;
  };
  /** Follow the browser from the approval back to the app, and return what the app is told. */
  const backToApp = async (b: Browser, from: { status: number; headers: Headers }) => {
    let to = from.headers.get('location')!;
    while (to.startsWith(origin) || to.startsWith('/'))
      to = (await b.open(to)).headers.get('location')!;
    return new URL(to);
  };
  const approve = async (
    b: Browser,
    page: string,
    workspaceId: string,
    projects?: string[],
  ): Promise<URL> => {
    const { text } = await b.open(page);
    const r = await b.submit(page, [
      ['token', formToken(text)],
      ['org', workspaceId],
      [`scope:${workspaceId}`, projects ? 'some' : 'all'],
      ...(projects ?? []).map((p): [string, string] => [`project:${workspaceId}`, p]),
      ['decision', 'approve'],
    ]);
    if (r.status !== 303) throw new Error(`not approved: ${r.status} ${r.text}`);
    return backToApp(b, r);
  };
  const token = async (fields: Record<string, string>) => {
    const res = await fetch(`${local}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams(fields),
    });
    return { status: res.status, data: (await res.json()) as Tokens };
  };
  const redeem = (clientId: string, code: string, redirectUri = CHATGPT_CALLBACK) =>
    token({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    });
  const refresh = (clientId: string, refreshToken: string) =>
    token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
  /** The whole way: a signed-in person approves the app, which gets its tokens. */
  const connect = async (
    developerId: string,
    workspaceId: string,
    c: { clientId?: string; projects?: string[]; callback?: string; name?: string } = {},
  ) => {
    const clientId = c.clientId ?? (await newApp(c.name, c.callback));
    const b = browserOf(developerId);
    const page = await begin(b, clientId, c.callback);
    const to = await approve(b, page, workspaceId, c.projects);
    const { data } = await redeem(clientId, to.searchParams.get('code')!, c.callback);
    return { clientId, ...data };
  };
  /** Any MCP request: enough to see whether a token is accepted. */
  const mcp = (
    accessToken: string | undefined,
    o2: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ) =>
    fetch(`${local}/mcp`, {
      method: o2.method ?? 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...o2.headers,
      },
      ...((o2.method ?? 'POST') === 'POST'
        ? { body: o2.body ?? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' }
        : {}),
    });

  return {
    app,
    db,
    local,
    origin,
    person,
    org,
    member,
    project,
    dashboard,
    api,
    browserOf,
    signIn,
    register,
    newApp,
    authorizeUrl,
    begin,
    backToApp,
    approve,
    redeem,
    refresh,
    connect,
    mcp,
    close: async () => {
      await app.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type World = Awaited<ReturnType<typeof startWorld>>;
