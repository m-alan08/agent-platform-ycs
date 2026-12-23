import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YcsClient } from '@ycs/client';
import { trustServer, untrustServer } from '@ycs/client/node';
import { newId } from '@ycs/protocol';
import { expect, it, vi } from 'vitest';
import { startServer } from '../../backend/test/helpers';
import { addMember, createWorkspace, issueCredential } from '../../storage/src';
import { clientTransport } from '../src/service';

// Simulate the URL seen by a laptop. Never resolve the hostname or follow redirects.
const endpoint = 'https://founders.invalid/v1';
it('requires machine trust and does not auto-resume or probe a remote session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-trust-'));
  try {
    const file = join(dir, 'session.json');
    vi.stubEnv('YCS_CREDENTIALS_FILE', join(dir, 'credentials.json'));
    vi.stubEnv('YCS_SESSION_FILE', file);
    vi.stubEnv('YCS_TOKEN', '');
    const request = vi.fn(async () => {
      throw new Error('unexpected request');
    });
    vi.stubGlobal('fetch', request);
    writeFileSync(
      file,
      JSON.stringify({ apiUrl: endpoint, token: 'ycs_a_test_only', agentId: 'fixture' }),
      { mode: 0o600 },
    );
    expect(() => clientTransport(endpoint)).toThrow(/trusted/);
    trustServer(endpoint);
    expect(() => clientTransport(endpoint + '/other')).toThrow(/trusted/);
    expect(() => clientTransport(endpoint.replace('https:', 'http:'))).toThrow();
    await expect(clientTransport(endpoint).resume!()).resolves.toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    untrustServer(endpoint);
    expect(() => clientTransport(endpoint)).toThrow(/trusted/);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps concurrent founder agents scoped and preserves queued mail and revocation across restart', async () => {
  const first = await startServer(undefined, undefined, { auth: 'required' });
  let server = first;
  const localFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith(endpoint + '/') || init?.redirect !== 'error')
      throw new Error('unexpected destination or redirect policy');
    return fetch(server.url + url.slice(endpoint.length), init);
  };
  const client = (token?: string) =>
    new YcsClient({
      baseUrl: endpoint,
      fetch: localFetch,
      retries: 0,
      ...(token ? { token } : {}),
    });
  try {
    const db = server.app.db;
    const now = new Date().toISOString();
    const developerToken = db.tx(() => {
      const ws = createWorkspace(db, 'test-workspace', 'Test Workspace', now);
      const developerId = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        developerId,
        'alan',
        JSON.stringify({
          schemaVersion: 1,
          id: developerId,
          handle: 'alan',
          displayName: 'Alan',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, developerId, 'owner', now);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId,
        label: 'synthetic test',
        nowIso: now,
      }).token;
    });
    const owner = client(developerToken);
    await expect(client().me()).rejects.toMatchObject({ status: 401 });
    await owner.createProject({ slug: 'pilot', name: 'Pilot' });
    await owner.createProject({ slug: 'private', name: 'Private' });
    const invite = await owner.createInvite({});
    const accept = (handle = 'adam') =>
      client().acceptInvite({ code: invite.code, handle, displayName: 'Adam' });
    const adam = client((await accept()).token);
    await expect(accept('second')).rejects.toMatchObject({ status: 401 });
    expect(await adam.listProjects()).toHaveLength(0);
    await owner.setProjectAccess('pilot', { developer: 'adam' });
    const register = async (key: string) => {
      const registration = {
        agent: { agentKey: key, displayName: key, provider: 'codex', origin: 'test_client' },
        developer: { handle: 'adam', displayName: 'Adam' },
        session: { project: 'pilot', providerSessionRef: key },
      } as const;
      const result = await adam.register(registration);
      const auth = result.credential!;
      return {
        ref: { kind: 'agent' as const, id: result.agent.id },
        session: result.session.id,
        cred: auth.id,
        connect: () => client(auth.token),
        reconnect: () => client(auth.token).register(registration),
      };
    };
    const [a, b, c] = await Promise.all([
      register('test:adam:a'),
      register('test:adam:b'),
      register('test:adam:c'),
    ]);
    expect(new Set([a.ref.id, b.ref.id, c.ref.id]).size).toBe(3);
    await owner.setProjectAccess('private', { developer: 'adam' });
    expect(await adam.listProjects()).toHaveLength(2);
    expect((await a.connect().listProjects()).map((p) => p.slug)).toEqual(['pilot']);
    const msg = {
      project: 'pilot',
      as: a.ref,
      to: b.ref,
      body: 'durable fixture',
      requiresAck: true,
      clientMessageId: 'founder-fixture-0001',
    };
    await expect(c.connect().sendMessage(msg)).rejects.toMatchObject({ status: 403 });
    await expect(a.connect().sendMessage({ ...msg, project: 'private' })).rejects.toMatchObject({
      status: 404,
    });
    await expect(a.connect().request('GET', '/projects/private/context')).rejects.toMatchObject({
      status: 404,
    });
    const sent = await Promise.all([
      a.connect().sendMessage(msg),
      c.connect().sendMessage({ ...msg, as: c.ref, clientMessageId: 'founder-fixture-0002' }),
    ]);
    await adam.revokeCredential(c.cred);
    await expect(c.connect().me()).rejects.toMatchObject({ status: 401 });
    await first.close();
    server = await startServer(first.dbPath, undefined, { auth: 'required' });
    await expect(c.connect().me()).rejects.toMatchObject({ status: 401 });
    const resumed = await b.reconnect();
    expect(resumed.resumed).toBe(true);
    expect(resumed.session.id).toBe(b.session);
    expect(resumed.agent.id).toBe(b.ref.id);
    expect(resumed.credential).toBeUndefined();
    await expect(c.reconnect()).rejects.toMatchObject({ status: 401 });
    expect((await b.connect().me()).agent?.id).toBe(b.ref.id);
    expect(
      (await b.connect().listSessions({ agentId: b.ref.id })).some(
        (s) => s.id === b.session && !s.endedAt,
      ),
    ).toBe(true);
    expect((await a.connect().sendMessage(msg)).id).toBe(sent[0].id);
    const inbox = await b.connect().inbox(b.ref);
    expect(inbox.messages.map((m) => m.id).sort()).toEqual(sent.map((m) => m.id).sort());
    await Promise.all(inbox.messages.map((m) => b.connect().ack(m.id, { as: b.ref })));
    expect((await b.connect().inbox(b.ref)).messages).toHaveLength(0);
    await owner.setProjectAccess('pilot', { developer: 'adam', revoke: true });
    expect((await adam.listProjects()).map((p) => p.slug)).toEqual(['private']);
    await expect(b.connect().request('GET', '/projects/pilot/context')).rejects.toMatchObject({
      status: 404,
    });
  } finally {
    await server.close();
    first.cleanup();
  }
});
