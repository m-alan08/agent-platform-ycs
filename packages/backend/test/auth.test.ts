/**
 * Shared-server security. Every client here is an isolated HTTP client holding only its own
 * credential, exercising the same paths a remote founder's CLI, agent or dashboard would use.
 * (This is not a geographically distributed test; see docs/pilot.md.)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, grantProject, issueCredential } from '@ycs/storage';
import { newId } from '@ycs/protocol';
import { startServer } from './helpers';

type S = Awaited<ReturnType<typeof startServer>>;
let s: S;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});

const now = () => new Date().toISOString();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Workspace "acme" with owner alan; separate workspace "other" with owner eve. */
async function world(managedRuns: 'on' | 'off' = 'off') {
  s = await startServer(undefined, undefined, {
    auth: 'required',
    publicHosts: ['ycs.example.ts.net'],
    managedRuns,
  });
  const db = s.app.db;
  const mk = (slug: string, handle: string) =>
    db.tx(() => {
      const ws = createWorkspace(db, slug, slug, now());
      const id = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        id,
        handle,
        JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
      );
      addMember(db, ws.id, id, 'owner', now());
      return {
        ws,
        devId: id,
        token: issueCredential(db, {
          kind: 'human',
          workspaceId: ws.id,
          developerId: id,
          label: 't',
          nowIso: now(),
        }).token,
      };
    });
  const alan = mk('acme', 'alan');
  const eve = mk('other', 'eve');
  const as = (t: string) => ({
    call: <T = unknown>(m: string, p: string, b?: unknown) => s.call<T>(m, p, b, bearer(t)),
  });
  return { db, alan: { ...alan, ...as(alan.token) }, eve: { ...eve, ...as(eve.token) }, as };
}

const register = (key: string, handle: string, project = 'core') => ({
  agent: { agentKey: key, provider: 'claude-code', displayName: key, origin: 'test_client' },
  developer: { handle },
  session: { project },
});

describe('shared server authentication', () => {
  it('binds stale task-runner updates to the agent credential regardless of via', async () => {
    const w = await world('on');
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    const old = (
      await w.alan.call<{ agent: { id: string }; credential: { token: string } }>(
        'POST',
        '/agents/register',
        register('alan:former', 'alan'),
      )
    ).data;
    const next = (
      await w.alan.call<{ agent: { id: string }; credential: { token: string } }>(
        'POST',
        '/agents/register',
        register('alan:next', 'alan'),
      )
    ).data;
    const A = { kind: 'agent', id: old.agent.id };
    const B = { kind: 'agent', id: next.agent.id };
    const human = { kind: 'human', id: w.alan.devId };
    const task = (
      await w.alan.call<{ id: string }>('POST', '/tasks', {
        project: 'core',
        as: human,
        title: 'Credited task',
        assignee: A,
      })
    ).data.id;
    expect(
      (
        await w.alan.call('POST', '/runs', {
          as: human,
          taskId: task,
          agent: A,
        })
      ).status,
    ).toBe(201);
    expect(
      (await w.alan.call('POST', `/tasks/${task}/assign`, { as: human, assignee: B })).status,
    ).toBe(200);
    const former = w.as(old.credential.token);
    for (const via of [undefined, 'api', 'cli', 'worker']) {
      expect(
        (
          await former.call('PATCH', `/tasks/${task}`, {
            as: A,
            state: 'in_progress',
            ...(via ? { via } : {}),
          })
        ).status,
      ).toBe(403);
    }
    expect(
      (await former.call('PATCH', `/tasks/${task}`, { as: B, state: 'in_progress' })).status,
    ).toBe(403);
    expect(
      (await w.alan.call('PATCH', `/tasks/${task}`, { as: human, state: 'in_progress' })).status,
    ).toBe(200);
    expect(
      (
        await w
          .as(next.credential.token)
          .call('PATCH', `/tasks/${task}`, { as: B, state: 'blocked' })
      ).status,
    ).toBe(200);
  });

  it('fails closed: no or bad credentials get 401; health stays public without dbPath', async () => {
    await world();
    expect((await s.call('GET', '/agents')).status).toBe(401);
    expect(
      (await s.call('GET', '/agents', undefined, bearer('ycs_h_' + 'x'.repeat(43)))).status,
    ).toBe(401);
    expect((await s.call('GET', '/agents', undefined, { Authorization: 'Basic abc' })).status).toBe(
      401,
    );
    const h = await s.call<{ auth: string; dbPath?: string }>('GET', '/health');
    expect(h.status).toBe(200);
    expect(h.data.auth).toBe('required');
    expect(h.data.dbPath).toBeUndefined();
  });

  it('accepts the configured public Host and rejects others', async () => {
    const w = await world();
    // fetch() cannot override Host, so use node:http directly.
    const { request } = await import('node:http');
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const u = new URL(`${s.url}/me`);
        const req = request(
          {
            host: u.hostname,
            port: u.port,
            path: u.pathname,
            headers: { Host: host, ...bearer(w.alan.token) },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
    expect(await status('ycs.example.ts.net')).toBe(200);
    expect(await status('evil.example')).toBe(403);
  });

  it('rate-limits repeated failed authentication', async () => {
    await world();
    for (let i = 0; i < 20; i++)
      await s.call('GET', '/me', undefined, bearer('ycs_h_' + 'y'.repeat(43)));
    expect((await s.call('GET', '/health')).status).toBe(429);
  });

  it('does not count a missing or an ended credential as a guess', async () => {
    const w = await world();
    const { data } = await w.alan.call<{ token: string; credential: { id: string } }>(
      'POST',
      '/auth/credentials',
      { label: 'old' },
    );
    await w.alan.call('POST', `/auth/credentials/${data.credential.id}/revoke`, {});
    for (let i = 0; i < 25; i++) {
      expect((await s.call('GET', '/me')).status).toBe(401);
      expect((await s.call('GET', '/me', undefined, bearer(data.token))).status).toBe(401);
    }
    expect((await s.call('GET', '/health')).status).toBe(200);
  });

  it('behind a trusted loopback proxy, limits failed auth per forwarded client', async () => {
    s = await startServer(undefined, undefined, { auth: 'required', trustProxy: true });
    const bad = bearer('ycs_h_' + 'y'.repeat(43));
    const from = (ip: string) => ({ ...bad, 'X-Forwarded-For': `203.0.113.9, ${ip}` });
    for (let i = 0; i < 20; i++) await s.call('GET', '/me', undefined, from('100.64.0.1'));
    expect((await s.call('GET', '/health', undefined, from('100.64.0.1'))).status).toBe(429);
    // Another founder's device behind the same proxy is unaffected.
    expect((await s.call('GET', '/health', undefined, from('100.64.0.2'))).status).toBe(200);
  });

  it("a valid credential is never locked out by others' failures at the same address (1.7.3)", async () => {
    // The pilot runs behind a local TLS proxy without forwarded-address trust: every client
    // shares 127.0.0.1. A revoked client retrying must not lock the founders out.
    const w = await world();
    const revoked = bearer('ycs_a_' + 'z'.repeat(43));
    for (let i = 0; i < 25; i++) await s.call('GET', '/inbox', undefined, revoked);
    // Failing and anonymous requests stay limited, invite acceptance included.
    expect((await s.call('GET', '/me', undefined, revoked)).status).toBe(429);
    expect((await s.call('GET', '/me')).status).toBe(429);
    expect(
      (await s.call('POST', '/auth/accept', { code: 'ycs_inv_' + 'q'.repeat(32), handle: 'x' }))
        .status,
    ).toBe(429);
    // Valid credentials keep working, so the owner can still revoke and administer.
    expect((await w.alan.call('GET', '/me')).status).toBe(200);
    expect((await w.eve.call('GET', '/me')).status).toBe(200);
    // And their success does not reset the limit for the failing client.
    expect((await s.call('GET', '/me', undefined, revoked)).status).toBe(429);
  });

  it('ignores X-Forwarded-For unless the proxy is explicitly trusted', async () => {
    s = await startServer(undefined, undefined, { auth: 'required' });
    const bad = bearer('ycs_h_' + 'y'.repeat(43));
    for (let i = 0; i < 20; i++)
      await s.call('GET', '/me', undefined, { ...bad, 'X-Forwarded-For': `100.64.0.${i}` });
    // Spoofed forwarding headers do not spread failures across fake clients.
    expect(
      (await s.call('GET', '/health', undefined, { 'X-Forwarded-For': '100.64.0.99' })).status,
    ).toBe(429);
  });

  it('invite → accept → explicit project sharing', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    const inv = await w.alan.call<{ code: string }>('POST', '/auth/invites', { role: 'member' });
    expect(inv.status).toBe(201);
    const acc = await s.call<{ token: string; role: string }>('POST', '/auth/accept', {
      code: inv.data.code,
      handle: 'bob',
      displayName: 'Bob',
    });
    expect(acc.status).toBe(201);
    expect(acc.data.role).toBe('member');
    // Single use.
    expect(
      (
        await s.call('POST', '/auth/accept', {
          code: inv.data.code,
          handle: 'mallory',
          displayName: 'M',
        })
      ).status,
    ).toBe(401);
    const bob = w.as(acc.data.token);
    // Bob is in the workspace but has no access to "core" until it is shared.
    expect((await bob.call<unknown[]>('GET', '/projects')).data).toHaveLength(0);
    expect((await bob.call('POST', '/agents/register', register('bob:claude', 'bob'))).status).toBe(
      404,
    );
    // Members cannot invite.
    expect((await bob.call('POST', '/auth/invites', {})).status).toBe(403);
    await w.alan.call('POST', '/projects/core/access', { developer: 'bob' });
    expect((await bob.call<unknown[]>('GET', '/projects')).data).toHaveLength(1);
    // Developers see workspace members only.
    const devs = await bob.call<Array<{ handle: string }>>('GET', '/developers');
    expect(devs.data.map((d) => d.handle).sort()).toEqual(['alan', 'bob']);
  });

  it('agents get their own revocable credential and can only act as themselves', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    const r1 = await w.alan.call<{
      agent: { id: string };
      session: { id: string };
      credential: { token: string; id: string };
    }>('POST', '/agents/register', register('alan:claude', 'alan'));
    expect(r1.status).toBe(201);
    expect(r1.data.credential.token).toMatch(/^ycs_a_/);
    const r2 = await w.alan.call<{ agent: { id: string }; credential: { token: string } }>(
      'POST',
      '/agents/register',
      {
        ...register('alan:codex', 'alan'),
        agent: {
          agentKey: 'alan:codex',
          provider: 'codex',
          displayName: 'Codex',
          origin: 'test_client',
        },
      },
    );
    const claude = w.as(r1.data.credential.token);
    const codex = w.as(r2.data.credential.token);
    const A = { kind: 'agent', id: r1.data.agent.id };
    const B = { kind: 'agent', id: r2.data.agent.id };

    // Registering as another developer, or as another agent, is refused.
    expect((await w.alan.call('POST', '/agents/register', register('x:y', 'eve'))).status).toBe(
      403,
    );
    expect(
      (await claude.call('POST', '/agents/register', register('alan:codex', 'alan'))).status,
    ).toBe(403);
    // An agent credential cannot create projects.
    expect((await claude.call('POST', '/projects', { slug: 'p2', name: 'P2' })).status).toBe(403);

    // Spoofing "as" is refused; acting as self works.
    expect(
      (await claude.call('POST', '/messages', { project: 'core', as: B, to: A, body: 'spoof' }))
        .status,
    ).toBe(403);
    const sent = await claude.call<{ id: string }>('POST', '/messages', {
      project: 'core',
      as: A,
      to: B,
      body: 'hello codex',
    });
    expect(sent.status).toBe(201);
    // Only the recipient reads (and thereby marks delivered) its inbox.
    expect(
      (await claude.call('GET', `/inbox?recipient=agent:${B.id}&as=agent:${B.id}`)).status,
    ).toBe(403);
    const inbox = await codex.call<{ messages: Array<{ id: string }> }>(
      'GET',
      `/inbox?recipient=agent:${B.id}&as=agent:${B.id}`,
    );
    expect(inbox.data.messages.map((m) => m.id)).toEqual([sent.data.id]);
    // The human owner may peek at their own agent's inbox, without marking delivery.
    expect((await w.alan.call('GET', `/inbox?recipient=agent:${B.id}&peek=true`)).status).toBe(200);
    // Heartbeats only for one's own session.
    expect(
      (
        await codex.call(
          'POST',
          `/sessions/${(r1.data as { session: { id: string } }).session.id}/heartbeat`,
          { status: 'working' },
        )
      ).status,
    ).toBe(404);
    // Credentials never travel in messages.
    const leak = await claude.call('POST', '/messages', {
      project: 'core',
      as: A,
      to: B,
      body: `token ${r2.data.credential.token}`,
    });
    expect(leak.error?.code).toBe('secret_detected');

    // Revocation takes effect immediately.
    await w.alan.call('POST', `/auth/credentials/${r1.data.credential.id}/revoke`, {});
    expect((await claude.call('GET', '/me')).status).toBe(401);
    expect((await codex.call('GET', '/me')).status).toBe(200);
  });

  it('isolates workspaces: nothing from another workspace is visible or addressable', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    const a = await w.alan.call<{ agent: { id: string }; credential: { token: string } }>(
      'POST',
      '/agents/register',
      register('alan:claude', 'alan'),
    );
    const A = { kind: 'agent', id: a.data.agent.id };
    const human = { kind: 'human', id: w.alan.devId };
    const task = await w.alan.call<{ id: string }>('POST', '/tasks', {
      project: 'core',
      as: human,
      title: 'Secret task',
      assignee: A,
    });
    expect(task.status, JSON.stringify(task.error)).toBe(201);
    const msg = await w.alan.call<{ id: string }>('POST', '/messages', {
      project: 'core',
      as: human,
      to: A,
      body: 'private',
    });
    await w.alan.call('POST', '/decisions', {
      project: 'core',
      as: human,
      kind: 'architecture',
      title: 'Private decision',
      body: 'x',
    });

    const e = w.eve;
    expect((await e.call<unknown[]>('GET', '/projects')).data).toHaveLength(0);
    expect((await e.call<unknown[]>('GET', '/agents')).data).toHaveLength(0);
    expect((await e.call<unknown[]>('GET', '/developers')).data.length).toBe(1);
    expect((await e.call<unknown[]>('GET', '/messages')).data).toHaveLength(0);
    expect((await e.call<unknown[]>('GET', '/tasks')).data).toHaveLength(0);
    expect((await e.call<unknown[]>('GET', '/events')).data).toHaveLength(0);
    expect((await e.call('GET', '/decisions?project=core')).status).toBe(404);
    expect((await e.call<unknown[]>('GET', '/coordination')).data).toHaveLength(0);
    const ov = await e.call<{
      agents: unknown[];
      recentEvents: unknown[];
      recentMessages: unknown[];
    }>('GET', '/overview');
    expect(ov.data.agents).toHaveLength(0);
    expect(ov.data.recentEvents).toHaveLength(0);
    expect(ov.data.recentMessages).toHaveLength(0);
    expect((await e.call('GET', `/tasks/${task.data.id}`)).status).toBe(404);
    expect((await e.call('GET', `/agents/${A.id}`)).status).toBe(404);
    expect((await e.call('GET', '/projects/core/context')).status).toBe(404);
    expect(
      (
        await e.call('PATCH', `/tasks/${task.data.id}`, {
          as: { kind: 'human', id: w.eve.devId },
          state: 'cancelled',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await e.call('POST', `/messages/${msg.data.id}/ack`, {
          as: { kind: 'human', id: w.eve.devId },
        })
      ).status,
    ).toBe(404);
    // Cannot address another workspace's agent or reuse its project slug.
    expect(
      (
        await e.call('POST', '/messages', {
          project: 'core',
          as: { kind: 'human', id: w.eve.devId },
          to: A,
          body: 'hi',
        })
      ).status,
    ).toBe(404);
  });

  it('authorizes the event stream with single-use tickets and filters by project', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    await w.eve.call('POST', '/projects', { slug: 'eves', name: 'Eve' });
    const noTicket = await fetch(`${s.url}/stream`);
    expect(noTicket.status).toBe(401);
    const t = await w.eve.call<{ ticket: string }>('POST', '/stream/ticket', {});
    const ctrl = new AbortController();
    const res = await fetch(`${s.url}/stream?ticket=${t.data.ticket}`, { signal: ctrl.signal });
    expect(res.status).toBe(200);
    // Ticket is single use.
    expect((await fetch(`${s.url}/stream?ticket=${t.data.ticket}`)).status).toBe(401);
    const reader = res.body!.getReader();
    const chunks: string[] = [];
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        chunks.push(new TextDecoder().decode(value));
      }
    })();
    await w.alan.call('POST', '/decisions', {
      project: 'core',
      as: { kind: 'human', id: w.alan.devId },
      kind: 'architecture',
      title: 'acme only',
      body: 'x',
    });
    await w.eve.call('POST', '/decisions', {
      project: 'eves',
      as: { kind: 'human', id: w.eve.devId },
      kind: 'architecture',
      title: 'eve visible',
      body: 'x',
    });
    await new Promise((r) => setTimeout(r, 150));
    ctrl.abort();
    await pump;
    const text = chunks.join('');
    const projectIds = [...text.matchAll(/"projectId":"(prj_[A-Z0-9]+)"/g)].map((m) => m[1]);
    const eveProject = (await w.eve.call<Array<{ id: string }>>('GET', '/projects')).data[0]!.id;
    expect(projectIds.length).toBeGreaterThan(0);
    expect(new Set(projectIds)).toEqual(new Set([eveProject]));
  });

  it('keeps project scope on agent credentials', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    await w.alan.call('POST', '/projects', { slug: 'side', name: 'Side' });
    const r = await w.alan.call<{ credential: { token: string } }>(
      'POST',
      '/agents/register',
      register('alan:claude', 'alan', 'core'),
    );
    const agent = w.as(r.data.credential.token);
    const me = await agent.call<{ projects: string[]; agent: { agentKey: string } }>('GET', '/me');
    expect(me.data.projects).toHaveLength(1);
    expect(me.data.agent.agentKey).toBe('alan:claude');
    expect((await agent.call('GET', '/projects/side/context')).status).toBe(404);
    expect((await agent.call<unknown[]>('GET', '/projects')).data).toHaveLength(1);
  });
});

void grantProject;

describe('leaving a shared project', () => {
  it('a person can give up their own access', async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core' });
    const inv = (await w.alan.call<{ code: string }>('POST', '/auth/invites', {})).data;
    const adam = w.as(
      (
        await s.call<{ token: string }>('POST', '/auth/accept', {
          code: inv.code,
          handle: 'adam',
          displayName: 'Adam',
        })
      ).data.token,
    );
    const access = (who: typeof adam, developer: string, revoke = false) =>
      who.call<Array<{ handle: string }>>('POST', '/projects/core/access', { developer, revoke });
    expect((await access(w.alan, 'adam')).data.map((x) => x.handle)).toEqual(['alan', 'adam']);

    const left = await access(adam, 'adam', true);
    expect(left.status).toBe(200);
    expect((await w.alan.call('GET', '/projects/core/access')).data).toHaveLength(1);
    expect((await adam.call('GET', '/projects/core/access')).status).toBe(404);
    // The last one still cannot.
    expect((await access(w.alan, 'alan', true)).status).toBe(409);
  });
});

it('conversations of other workspaces are never listed, with or without a project', async () => {
  const w = await world();
  const secret = (
    await w.alan.call<{ project: { id: string } }>('POST', '/projects', {
      slug: 'core',
      name: 'Core',
    })
  ).data.project;
  const posted = await w.alan.call('POST', '/messages', {
    project: 'core',
    as: { kind: 'human', id: w.alan.devId },
    channel: 'general',
    kind: 'chat',
    body: 'private to acme',
  });
  expect(posted.status).toBe(201);
  expect((await w.alan.call('GET', '/conversations')).data).toHaveLength(1);
  const eve = await w.eve.call('GET', '/conversations');
  expect(JSON.stringify(eve.data)).not.toContain('private to acme');
  const named = await w.eve.call('GET', `/conversations?projectId=${secret.id}`);
  expect(JSON.stringify(named)).not.toContain('private to acme');
});

describe('what a member can do to other people', () => {
  /** alan owns the workspace and made "core"; adam and bea are members he shared it with. */
  const team = async () => {
    const w = await world();
    await w.alan.call('POST', '/projects', { slug: 'core', name: 'Core', repositories: [] });
    const join = async (handle: string) => {
      const inv = await w.alan.call<{ code: string }>('POST', '/auth/invites', {});
      const a = await s.call<{ token: string }>('POST', '/auth/accept', {
        ...{ code: inv.data.code, handle, displayName: handle },
      });
      await w.alan.call('POST', '/projects/core/access', { developer: handle });
      return w.as(a.data.token);
    };
    return { ...w, adam: await join('adam'), bea: await join('bea') };
  };
  const revoke = (developer: string) => ({ developer, revoke: true });

  it('cannot take a project from its creator, or from people somebody else let in', async () => {
    const { alan, adam } = await team();
    for (const other of ['alan', 'bea']) {
      const r = await adam.call('POST', '/projects/core/access', revoke(other));
      expect(r.status, other).toBe(403);
    }
    expect((await alan.call<unknown[]>('GET', '/projects/core/access')).data).toHaveLength(3);
  });

  it('can still leave, and withdraw what they shared; the creator and owners can remove anyone', async () => {
    const { alan, adam, bea } = await team();
    await adam.call('POST', '/projects', { slug: 'his', name: 'His', repositories: [] });
    await adam.call('POST', '/projects/his/access', { developer: 'alan' });
    await alan.call('POST', '/projects/his/access', { developer: 'bea' });
    expect((await adam.call('POST', '/projects/his/access', revoke('bea'))).status).toBe(200);
    expect((await adam.call('POST', '/projects/his/access', revoke('alan'))).status).toBe(200);
    expect((await bea.call('POST', '/projects/core/access', revoke('bea'))).status).toBe(200);
    expect((await alan.call('POST', '/projects/core/access', revoke('adam'))).status).toBe(200);
  });

  it('an agent credential cannot rename its developer', async () => {
    const { alan } = await team();
    const reg = register('k:alan', 'alan');
    const { data } = await alan.call<{ credential: { token: string } }>(
      ...(['POST', '/agents/register', reg] as const),
    );
    const agent = { Authorization: `Bearer ${data.credential.token}` };
    const developer = { handle: 'alan', displayName: 'Somebody Else' };
    await s.call('POST', '/developers', developer, agent);
    // Registering again sends the developer too: it keeps working, and changes no name.
    expect((await s.call('POST', '/agents/register', { ...reg, developer }, agent)).status).toBe(
      201,
    );
    const names = (await alan.call<Array<{ displayName: string }>>('GET', '/developers')).data;
    expect(names.map((d) => d.displayName)).not.toContain('Somebody Else');
    expect((await alan.call('POST', '/developers', developer)).data).toMatchObject(developer);
  });
});
