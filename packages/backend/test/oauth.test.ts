/** (1.11.0) Connecting AI apps: registration, the approval page, tokens, and ending access. */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, Connection } from '@ycs/protocol';
import { removeMember } from '@ycs/storage';
import { MAX_CLIENTS } from '../src/oauth/adapter';
import { identifyApp } from '../src/oauth/apps';
import {
  CHATGPT_CALLBACK,
  LOOPBACK_CALLBACK,
  type World,
  formToken,
  startWorld,
} from './connect-world';

let w: World;
let skipped = 0;
const now = () => new Date(Date.now() + skipped);
const skip = (ms: number) => (skipped += ms);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  skipped = 0;
  await w?.close();
});

/** ann owns acme with one project; bob is a member it is shared with. */
async function acme(o: Parameters<typeof startWorld>[0] = {}) {
  w = await startWorld({ now, ...o });
  const ann = w.person('ann');
  const bob = w.person('bob');
  const ws = w.org('acme', ann);
  w.member(ws, bob);
  const site = await w.project(ws, ann, 'site', bob);
  return { ann, bob, ws, site };
}

describe('discovery', () => {
  it('names this server and nothing a request could have put there', async () => {
    w = await startWorld({ now });
    const get = async (path: string) =>
      (await fetch(w.local + path, { headers: { 'x-forwarded-host': 'evil.example' } })).json();
    for (const path of ['', '/mcp'])
      expect(await get(`/.well-known/oauth-protected-resource${path}`)).toMatchObject({
        resource: `${w.origin}/mcp`,
        authorization_servers: [w.origin],
      });
    const as = (await get('/.well-known/oauth-authorization-server')) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: w.origin,
      authorization_endpoint: `${w.origin}/oauth/authorize`,
      token_endpoint: `${w.origin}/oauth/token`,
      registration_endpoint: `${w.origin}/oauth/register`,
      revocation_endpoint: `${w.origin}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(JSON.stringify(as)).not.toContain('evil.example');
  });
});

describe('registration', () => {
  it('E15: takes loopback, https and cursor:// callbacks, also from an app labelled web', async () => {
    w = await startWorld({ now });
    const uris = [
      LOOPBACK_CALLBACK,
      'http://localhost/cb',
      CHATGPT_CALLBACK,
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ];
    for (const more of [{}, { application_type: 'web' }]) {
      const r = await w.register({ client_name: 'Cursor', redirect_uris: uris, ...more });
      expect(r.status).toBe(201);
      expect(r.data).toMatchObject({ redirect_uris: uris, token_endpoint_auth_method: 'none' });
    }
    for (const bad of [
      'myapp://callback',
      'javascript:alert(1)',
      'data:text/html,x',
      'http://example.com/cb',
      'http://127.0.0.1.example.com/cb',
      'https://user:pw@example.com/cb',
    ]) {
      const r = await w.register({ redirect_uris: [LOOPBACK_CALLBACK, bad] });
      expect([bad, r.status]).toEqual([bad, 400]);
    }
  });

  it('E16: accepts another port for a loopback callback only', async () => {
    const { ann } = await acme();
    const b = w.browserOf(ann);
    const id = (await w.register({ redirect_uris: [LOOPBACK_CALLBACK, 'https://app.example/cb'] }))
      .data.client_id as string;
    expect(await w.begin(b, id, 'http://127.0.0.1:50123/callback')).toMatch(/^\/connect\//);
    for (const other of ['https://app.example:8443/cb', 'http://127.0.0.1:50123/other']) {
      const r = await b.open(w.authorizeUrl(id, other));
      expect(r.status).toBe(400);
      expect(r.headers.get('location')).toBeNull();
    }
  });

  it('E17: refuses client documents that are private, redirected, too big or too slow', async () => {
    const { ann } = await acme();
    const b = w.browserOf(ann);
    let reached = 0;
    const asked: Record<string, number> = {};
    const inside = createServer((s) => {
      reached++;
      s.destroy();
    });
    await new Promise<void>((r) => inside.listen(0, '127.0.0.1', r));
    const port = (inside.address() as { port: number }).port;
    const real = globalThis.fetch;
    const outside = 'https://1.1.1.1';
    const doc = (id: string, more = {}) =>
      Response.json({
        client_id: id,
        client_name: 'App',
        redirect_uris: ['https://1.1.1.1/cb'],
        token_endpoint_auth_method: 'none',
        ...more,
      });
    // Only the documents: no test may reach the internet.
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith(outside)) return real(input, init);
      const path = new URL(url).pathname;
      asked[path] = (asked[path] ?? 0) + 1;
      if (url.endsWith('/good')) return Promise.resolve(doc(url));
      if (url.endsWith('/moved'))
        return Promise.resolve(Response.redirect('https://1.1.1.1/good', 302));
      if (url.endsWith('/big')) return Promise.resolve(doc(url, { client_uri: 'x'.repeat(6000) }));
      return new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)),
      );
    });
    const open = (id: string) => b.open(w.authorizeUrl(id, 'https://1.1.1.1/cb'));
    try {
      expect((await open(`${outside}/good`)).headers.get('location')).toMatch(/^\/connect\//);
      for (const id of [
        `https://127.0.0.1:${port}/doc`,
        `https://localhost:${port}/doc`,
        `https://[::ffff:127.0.0.1]:${port}/doc`,
        'https://10.0.0.1/doc',
        'https://169.254.169.254/doc',
        `${outside}/moved`,
        `${outside}/big`,
        `${outside}/silent`,
      ]) {
        const started = performance.now();
        const r = await open(id);
        expect(performance.now() - started).toBeLessThan(5000);
        expect([id, r.status]).toEqual([id, 400]);
      }
      expect(asked).toEqual({ '/good': 1, '/moved': 1, '/big': 1, '/silent': 1 });
      expect(reached).toBe(0);
    } finally {
      await new Promise((r) => inside.close(r));
    }
  });

  it('E18: limits new apps per address and removes unused ones', async () => {
    const { ann, ws } = await acme({ trustProxy: true });
    const used = await w.connect(ann, ws);
    const unused = await w.newApp();
    const from = (ip: string) =>
      fetch(`${w.local}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ redirect_uris: [CHATGPT_CALLBACK] }),
      }).then((r) => r.status);
    const many = [];
    for (let i = 0; i < 21; i++) many.push(await from('203.0.113.5'));
    expect(many).toEqual([...Array<number>(20).fill(201), 429]);
    expect(await from('203.0.113.6')).toBe(201);
    skip(HOUR + MINUTE);
    expect(await from('203.0.113.5')).toBe(201);

    const clients = () =>
      w.db
        .all<{ uid: string }>("SELECT uid FROM oauth_records WHERE kind = 'Client'")
        .map((r) => r.uid);
    expect(clients()).toContain(unused);
    skip(7 * DAY);
    const fresh = await w.newApp();
    expect(clients().sort()).toEqual([used.clientId, fresh].sort());

    // At the cap the oldest unused app makes room; connected apps stay.
    skip(1); // of two from the same millisecond neither is the oldest
    w.db.run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO oauth_records (kind, id_hash, uid, created_at, doc)
         SELECT 'Client', 'h' || i, 'filler' || i, ?, '{}' FROM n`,
      MAX_CLIENTS - 2,
      now().toISOString(),
    );
    const last = await w.newApp();
    expect(clients()).toHaveLength(MAX_CLIENTS);
    expect(clients()).toEqual(expect.arrayContaining([used.clientId, last]));
    expect(clients()).not.toContain(fresh);
  });
});

describe('approval page', () => {
  it('E19: sends a signed-out person to GitHub and back to the same approval', async () => {
    const { bob, ws } = await acme();
    const b = w.browserOf();
    const id = await w.newApp();
    const page = await w.begin(b, id);
    const r = await b.open(page);
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(
      `${w.origin}/auth/github/start?return=${encodeURIComponent(page)}`,
    );
    w.signIn(b, bob); // what the GitHub sign-in ends with
    const to = await w.approve(b, page, ws);
    expect(to.searchParams.get('state')).toBe('st4te');
    expect(to.searchParams.get('iss')).toBe(w.origin);
    expect((await w.redeem(id, to.searchParams.get('code')!)).status).toBe(200);
  });

  it('E20: explains what to do without an organization, and tells the app', async () => {
    w = await startWorld({ now });
    const b = w.browserOf(w.person('zoe'));
    const page = await w.begin(b, await w.newApp());
    const { text } = await b.open(page);
    expect(text).toContain('You are not in an organization yet');
    expect(text).toContain('ask for push access');
    expect(text).not.toContain('value="approve"');
    const r = await b.submit(page, [
      ['token', formToken(text)],
      ['decision', 'cancel'],
    ]);
    const to = await w.backToApp(b, r);
    expect(to.origin + to.pathname).toBe(CHATGPT_CALLBACK);
    expect(to.searchParams.get('error')).toBe('access_denied');
    expect(to.searchParams.get('code')).toBeNull();
  });

  it('E21: refuses forms from other sites, used or foreign form tokens, and framing', async () => {
    const { ann, bob, ws } = await acme();
    const b = w.browserOf(ann);
    const page = await w.begin(b, await w.newApp());
    const shown = await b.open(page);
    const csp = shown.headers.get('content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('form-action');
    expect(shown.headers.get('x-frame-options')).toBe('DENY');
    expect(shown.headers.get('cache-control')).toBe('no-store');

    const fields = (token: string): Array<[string, string]> => [
      ['token', token],
      ['org', ws],
      [`scope:${ws}`, 'all'],
      ['decision', 'approve'],
    ];
    const good = formToken(shown.text);
    for (const origin of ['https://evil.example', 'http://localhost:3317', 'null', null])
      expect((await b.submit(page, fields(good), origin)).status).toBe(403);
    expect((await b.submit(page, fields('guess'))).status).toBe(410);
    // The token of another request, and of another person in the same browser.
    const other = await w.begin(w.browserOf(ann), await w.newApp());
    expect((await b.submit(other, fields(good))).status).toBe(410);
    const session = b.cookies.get('ycs_session')!;
    w.signIn(b, bob);
    expect((await b.submit(page, fields(good))).status).toBe(410);
    b.cookies.set('ycs_session', session);
    // Someone who only got the link cannot answer the request.
    expect((await w.browserOf(bob).open(page)).status).toBe(410);
    expect(w.db.all('SELECT 1 AS x FROM connections')).toHaveLength(0);

    // A double click approves once and still ends at the app.
    const first = await b.submit(page, fields(good));
    const second = await b.submit(page, fields(good));
    expect([first.status, second.status]).toEqual([303, 303]);
    expect((await w.backToApp(b, second)).searchParams.get('code')).toBeTruthy();
    expect(w.db.all('SELECT 1 AS x FROM connections')).toHaveLength(1);
  });

  it('E22: escapes and shortens names, and always shows the callback host', async () => {
    const { ann } = await acme();
    const b = w.browserOf(ann);
    const long = `${'very-long-'.repeat(6)}host.example`;
    const open = async (name: string, callback: string) =>
      (await b.open(await w.begin(b, await w.newApp(name, callback), callback))).text;
    const html = await open(
      `<img src=x onerror=alert(1)>\u202e"'&${'A'.repeat(5000)}`,
      `https://${long}/cb?x=<script>`,
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &quot;&#39;&amp;A');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('\u202e');
    expect(html).not.toContain('A'.repeat(60));
    expect(html).toContain(`<strong>${long}</strong>`);
    expect(await open('Codex', LOOPBACK_CALLBACK)).toContain(
      '<strong>127.0.0.1:33418</strong> on this computer',
    );
  });

  it('E23: calls an app verified only on proof from its maker’s domain', async () => {
    const { ann } = await acme();
    const b = w.browserOf(ann);
    const open = async (name: string, callback: string) =>
      (await b.open(await w.begin(b, await w.newApp(name, callback), callback))).text;
    for (const callback of [
      'https://evil.example/cb',
      'https://chatgpt.com.evil.example/cb',
      'https://notchatgpt.com/cb',
      LOOPBACK_CALLBACK,
    ]) {
      const html = await open('ChatGPT', callback);
      expect(html).toContain('An app that calls itself “ChatGPT” wants to connect');
      expect(html).toContain('Not verified.');
      expect(html).not.toContain('>Verified.');
    }
    const proven = await open('ChatGPT', CHATGPT_CALLBACK);
    expect(proven).toContain('<h1>ChatGPT wants to connect</h1>');
    expect(proven).toContain('>Verified.');
    // The proof is about the maker, so the maker's name is shown and not the claimed one.
    expect(await open('Claude', CHATGPT_CALLBACK)).toContain('<h1>ChatGPT wants to connect</h1>');

    // Or the app's own client document is at its maker, wherever it runs.
    const documented = (clientId: string) =>
      identifyApp({ clientId, clientName: 'Claude Code', redirectUri: LOOPBACK_CALLBACK });
    expect(documented('https://claude.ai/oauth/claude-code.json')).toMatchObject({
      app: 'claude-code',
      verified: true,
    });
    expect(documented('https://claude.ai.evil.example/doc.json').verified).toBe(false);
  });

  it('offers only what the person has, and checks the choice again when it is sent', async () => {
    const { ann, bob, ws, site } = await acme();
    const secret = await w.project(ws, ann, 'secret');
    const globex = w.org('globex', ann);
    const foreign = await w.project(globex, ann, 'foreign');
    const b = w.browserOf(bob);
    const id = await w.newApp();
    const page = await w.begin(b, id);
    const { text } = await b.open(page);
    expect(text).toContain('site');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('globex');
    expect(text).toContain('The founder of acme (ann) can see everything your AI does here');
    const send = async (org: string, ...projects: string[]) =>
      b.submit(page, [
        ['token', formToken((await b.open(page)).text)],
        ['org', org],
        [`scope:${org}`, 'some'],
        ...projects.map((p): [string, string] => [`project:${org}`, p]),
        ['decision', 'approve'],
      ]);
    expect((await send(globex, foreign)).status).toBe(422);
    expect((await send(ws, secret)).status).toBe(422);
    const none = await send(ws);
    expect(none.status).toBe(422);
    expect(none.text).toContain('role="alert">Choose at least one project.');
    expect(w.db.all('SELECT 1 AS x FROM connections')).toHaveLength(0);
    expect((await send(ws, site)).status).toBe(303);
    const [c] = (await w.dashboard(ws, bob)<Connection[]>('GET', '/connections')).data;
    expect(c).toMatchObject({ projectScope: [site], app: 'chatgpt', verified: true });

    // With several organizations the person picks one.
    const a = w.browserOf(ann);
    const both = (await a.open(await w.begin(a, id))).text;
    expect(both).toContain('Which organization is it for?');
    expect(both).toContain(`value="${ws}"`);
    expect(both).toContain(`value="${globex}"`);
  });
});

describe('connections', () => {
  it('E24: the same app approved again keeps its agent and replaces the access', async () => {
    const { ann, bob, ws } = await acme();
    const first = await w.connect(ann, ws);
    const second = await w.connect(ann, ws);
    const mine = (await w.dashboard(ws, ann)<Connection[]>('GET', '/connections')).data;
    expect(mine).toHaveLength(2);
    expect(mine[0]!.agentId).toBe(mine[1]!.agentId);
    expect(mine.map((c) => c.revokedAt === null)).toEqual([true, false]);
    expect((await w.mcp(first.access_token)).status).toBe(401);
    expect((await w.refresh(first.clientId, first.refresh_token)).status).toBe(400);
    expect((await w.mcp(second.access_token)).status).toBe(200);

    const agent = JSON.parse(
      w.db.get<{ doc: string }>('SELECT doc FROM agents WHERE id = ?', mine[0]!.agentId)!.doc,
    ) as Agent;
    expect(agent).toMatchObject({ app: 'chatgpt', provider: 'other', developerId: ann });

    // Another person, and an app that only claims the name, are other agents.
    await w.connect(bob, ws);
    await w.connect(ann, ws, { name: 'ChatGPT', callback: 'https://evil.example/cb' });
    const all = (await w.dashboard(ws, ann)<Connection[]>('GET', '/connections')).data;
    expect(new Set(all.map((c) => c.agentId)).size).toBe(3);
    expect((await w.mcp(second.access_token)).status).toBe(200);
  });

  it('E25: disconnecting ends the access at once, whoever does it', async () => {
    const { ann, bob, ws } = await acme();
    const globexOwner = w.person('gus');
    const globex = w.org('globex', globexOwner);
    const cat = w.person('cat');
    w.member(ws, cat);
    const list = async (id: string, org = ws) =>
      (await w.dashboard(org, id)<Connection[]>('GET', '/connections')).data;
    const revoke = (as: string, id: string, org = ws) =>
      w.dashboard(org, as)<Connection>('POST', `/connections/${id}/revoke`);
    const dead = async (c: { clientId: string; access_token: string; refresh_token: string }) => {
      expect((await w.mcp(c.access_token)).status).toBe(401);
      const r = await w.refresh(c.clientId, c.refresh_token);
      expect([r.status, r.data.error]).toEqual([400, 'invalid_grant']);
    };

    const one = await w.connect(bob, ws);
    expect((await w.mcp(one.access_token)).status).toBe(200);
    const [c] = await list(bob);
    // Seen by the person and the owner, by nobody else; "not yours" looks like "not there".
    expect(await list(ann)).toHaveLength(1);
    expect(await list(cat)).toHaveLength(0);
    const foreign = await revoke(globexOwner, c!.id, globex);
    const colleague = await revoke(cat, c!.id);
    expect([foreign.status, colleague.status]).toEqual([404, 404]);
    expect(colleague.error).toEqual(foreign.error);
    const done = await revoke(bob, c!.id);
    expect(done.status).toBe(200);
    expect(done.data.revokedAt).not.toBeNull();
    await dead(one);

    const two = await w.connect(bob, ws);
    expect((await revoke(ann, (await list(bob))[0]!.id)).status).toBe(200);
    await dead(two);

    // The app signs out by itself, with either of its tokens.
    for (const kind of ['refresh_token', 'access_token'] as const) {
      const three = await w.connect(bob, ws);
      await fetch(`${w.local}/oauth/revoke`, {
        method: 'POST',
        body: new URLSearchParams({ token: three[kind], client_id: three.clientId }),
      });
      await dead(three);
      expect((await list(bob))[0]!.revokedAt).not.toBeNull();
    }

    // The person leaves the organization, also between approval and the first token.
    const four = await w.connect(bob, ws);
    const b = w.browserOf(bob);
    const id = await w.newApp('Grok', 'https://grok.com/cb');
    const page = await w.begin(b, id, 'https://grok.com/cb');
    const to = await w.approve(b, page, ws);
    removeMember(w.db, ws, bob, now().toISOString());
    await dead(four);
    const late = await w.redeem(id, to.searchParams.get('code')!, 'https://grok.com/cb');
    expect(late.status).toBe(400);
  });

  it('are not for agents', async () => {
    const { ann, ws } = await acme();
    await w.connect(ann, ws);
    const reg = await w.dashboard(ws, ann)<{ credential: { token: string } }>(
      'POST',
      '/agents/register',
      {
        agent: { agentKey: 'k:1', provider: 'codex', displayName: 'C', origin: 'test_client' },
        developer: { handle: 'ann' },
        session: { project: 'site' },
      },
    );
    const agent = w.api(reg.data.credential.token);
    expect((await agent('GET', '/connections')).status).toBe(403);
    const { id } = w.db.get<{ id: string }>('SELECT credential_id AS id FROM connections')!;
    expect((await agent('POST', `/connections/${id}/revoke`)).status).toBe(403);
  });
});

describe('tokens', () => {
  it('need PKCE with S256 and this server’s own address as resource', async () => {
    const { ann, ws } = await acme();
    const b = w.browserOf(ann);
    const id = await w.newApp();
    const errorOf = async (more: object) => {
      const r = await b.open(w.authorizeUrl(id, undefined, more));
      return new URL(r.headers.get('location')!, w.origin).searchParams.get('error');
    };
    expect(await errorOf({ code_challenge_method: 'plain' })).toBe('invalid_request');
    expect(await errorOf({ code_challenge: '' })).toBe('invalid_request');
    expect(await errorOf({ resource: 'https://other.example/mcp' })).toBe('invalid_target');
    expect(await errorOf({ resource: `${w.origin}/mcp/` })).toBe('invalid_target');

    const code = (await w.approve(b, await w.begin(b, id), ws)).searchParams.get('code')!;
    const both = await Promise.all([w.redeem(id, code), w.redeem(id, code)]);
    expect(both.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    const late = (await w.approve(b, await w.begin(b, id), ws)).searchParams.get('code')!;
    skip(MINUTE + 1000);
    expect((await w.redeem(id, late)).status).toBe(400);
  });

  it('E28: a refresh token works again for 60 s; later reuse ends the connection', async () => {
    const { ann, ws } = await acme();
    const { clientId, refresh_token } = await w.connect(ann, ws);
    const pair = await Promise.all([1, 2].map(() => w.refresh(clientId, refresh_token)));
    expect(pair.map((r) => r.status)).toEqual([200, 200]);
    expect(pair[0]!.data.refresh_token).not.toBe(refresh_token);
    skip(50_000);
    const retried = await w.refresh(clientId, refresh_token);
    expect(retried.status).toBe(200);
    for (const r of [...pair, retried]) expect((await w.mcp(r.data.access_token)).status).toBe(200);
    // 60 s count from the first use, not from the last.
    skip(11_000);
    expect((await w.refresh(clientId, refresh_token)).data.error).toBe('invalid_grant');
    for (const r of [...pair, retried]) {
      expect((await w.mcp(r.data.access_token)).status).toBe(401);
      expect((await w.refresh(clientId, r.data.refresh_token)).status).toBe(400);
    }
    const [c] = (await w.dashboard(ws, ann)<Connection[]>('GET', '/connections')).data;
    expect(c!.revokedAt).not.toBeNull();
  });

  it('last an hour, and 30 days from the last refresh', async () => {
    const { ann, ws } = await acme();
    let t = { ...(await w.connect(ann, ws)) };
    expect(t.expires_in).toBe(3600);
    skip(HOUR + 1000);
    expect((await w.mcp(t.access_token)).status).toBe(401);
    // Kept in use, a connection has no end. The library reads the real clock, so move that.
    const real = Date.now;
    let ahead = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
    for (let i = 0; i < 3; i++) {
      ahead += 29 * DAY;
      const r = await w.refresh(t.clientId, t.refresh_token);
      expect(r.status).toBe(200);
      t = { ...t, ...r.data };
    }
    ahead += 31 * DAY;
    expect((await w.refresh(t.clientId, t.refresh_token)).status).toBe(400);
  });

  it('are not kept: the database holds hashes only', async () => {
    const { ann, ws } = await acme();
    const b = w.browserOf(ann);
    const id = await w.newApp();
    const page = await w.begin(b, id);
    const form = formToken((await b.open(page)).text);
    const inFlight = [page.split('/').pop()!, form];
    const code = (await w.approve(b, page, ws)).searchParams.get('code')!;
    const beforeUse = JSON.stringify(w.db.all('SELECT * FROM oauth_records'));
    const { data } = await w.redeem(id, code);
    const stored = beforeUse + JSON.stringify(w.db.all('SELECT * FROM oauth_records'));
    for (const secret of [...inFlight, code, data.access_token, data.refresh_token])
      expect(stored).not.toContain(secret);
  });
});

describe('server', () => {
  it('E44: honours its address, port, database, origins, hosts and proxy settings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-connect-'));
    const publicUrl = 'https://hub.example';
    try {
      const { ann, ws } = await acme({
        dbPath: join(dir, 'other.sqlite'),
        allowedOrigins: ['https://dash.example'],
        publicHosts: ['hub.example'],
        publicUrl,
        trustProxy: true,
      });
      expect(statSync(join(dir, 'other.sqlite')).size).toBeGreaterThan(0);
      // What a TLS proxy passes on. The browser knows only the public address.
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
        real(String(input).replace(publicUrl, w.local), init),
      );
      const as = (await (
        await fetch(`${w.local}/.well-known/oauth-authorization-server`)
      ).json()) as { issuer: string; token_endpoint: string };
      expect([as.issuer, as.token_endpoint]).toEqual([publicUrl, `${publicUrl}/oauth/token`]);
      const b = w.browserOf(ann);
      const id = await w.newApp();
      const start = await b.open(w.authorizeUrl(id));
      expect(start.headers.getSetCookie().join()).toMatch(/_interaction=.*secure/i);
      const page = start.headers.get('location')!;
      const { text } = await b.open(page);
      // The dashboard's origin is not this page's origin.
      const refused = await b.submit(page, [['token', formToken(text)]], 'https://dash.example');
      expect(refused.status).toBe(403);
      const to = await w.approve(b, page, ws);
      expect(to.searchParams.get('iss')).toBe(publicUrl);
      const { data } = await w.redeem(id, to.searchParams.get('code')!);
      expect((await w.mcp(data.access_token)).status).toBe(200);
      const denied = await w.mcp(undefined);
      expect(denied.headers.get('www-authenticate')).toContain(
        `resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
    } finally {
      await w.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('E46: sign-ins, apps, open approvals and connections survive a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-connect-'));
    const oauthKeysFile = join(dir, 'keys', 'oauth.json');
    const dbPath = join(dir, 'db.sqlite');
    try {
      // A fixed public address: the port of the test server changes with the restart.
      const publicUrl = 'http://hub.example';
      const o = { dbPath, oauthKeysFile, publicUrl, publicHosts: ['hub.example'] };
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
        real(String(input).replace(publicUrl, w.local), init),
      );
      const { ann, ws } = await acme(o);
      const t = await w.connect(ann, ws);
      const b = w.browserOf(ann);
      const id = await w.newApp('Claude', 'https://claude.ai/cb');
      const page = await w.begin(b, id, 'https://claude.ai/cb');
      const jwks = await (await fetch(`${w.local}/oauth/jwks`)).text();
      const keys = readFileSync(oauthKeysFile, 'utf8');
      expect(statSync(oauthKeysFile).mode & 0o777).toBe(0o600);
      await w.close();

      w = await startWorld({ now, ...o });
      expect(readFileSync(oauthKeysFile, 'utf8')).toBe(keys);
      expect(await (await fetch(`${w.local}/oauth/jwks`)).text()).toBe(jwks);
      expect(jwks).not.toContain('"d"');
      expect((await w.mcp(t.access_token)).status).toBe(200);
      expect((await w.refresh(t.clientId, t.refresh_token)).status).toBe(200);
      expect((await w.approve(b, page, ws)).searchParams.get('code')).toBeTruthy();
    } finally {
      await w.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
