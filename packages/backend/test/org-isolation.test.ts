/**
 * (1.11.0) One person in several organizations, and what an owner sees. Checked over HTTP with
 * each person's own credential. fay owns acme, gus owns globex; ann is a member of both.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me, Message, TeamOverview } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import {
  Db,
  MIGRATIONS,
  addMember,
  authenticate,
  createWorkspace,
  issueCredential,
  membershipsOf,
  removeMember,
} from '@ycs/storage';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();

interface Registered {
  agent: { id: string };
  session: { id: string };
  credential: { token: string };
}

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const as =
    (token: string) =>
    <T = unknown>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` });
  const org = (slug: string) => db.tx(() => createWorkspace(db, slug, slug, now()));
  const acme = org('acme');
  const globex = org('globex');
  const person = (handle: string) => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
    );
    return id;
  };
  const join_ = (id: string, ws: { id: string }, role: 'owner' | 'member') => {
    addMember(db, ws.id, id, role, now());
    const o = { kind: 'human' as const, workspaceId: ws.id, developerId: id, label: 't' };
    return as(issueCredential(db, { ...o, nowIso: now() }).token);
  };
  const [fayId, gusId, annId] = [person('fay'), person('gus'), person('ann')];
  const fay = join_(fayId, acme, 'owner');
  const gus = join_(gusId, globex, 'owner');
  const annA = join_(annId, acme, 'member');
  const annG = join_(annId, globex, 'member');
  await annA('POST', '/projects', { slug: 'a-lab', name: 'Acme lab' });
  await annG('POST', '/projects', { slug: 'g-lab', name: 'Globex lab' });
  const agent = async (who: typeof fay, handle: string, key: string, project: string) => {
    const r = await who<Registered>('POST', '/agents/register', {
      agent: { agentKey: key, provider: 'other', displayName: key, origin: 'test_client' },
      developer: { handle },
      session: { project },
    });
    expect(r.status).toBe(201);
    return { id: r.data.agent.id, call: as(r.data.credential.token), session: r.data.session.id };
  };
  const botA = await agent(annA, 'ann', 'ann:acme', 'a-lab');
  const botG = await agent(annG, 'ann', 'ann:globex', 'g-lab');
  return { db, as, acme, globex, fayId, gusId, annId, fay, gus, annA, annG, botA, botG, agent };
}
const text = (v: unknown) => JSON.stringify(v);

describe('one person in two organizations', () => {
  it('keeps projects, agents and records of each to itself', async () => {
    const w = await world();
    const task = await w.annG<{ id: string }>('POST', '/tasks', {
      project: 'g-lab',
      title: 'Globex secret task',
      as: { kind: 'human', id: w.annId },
    });
    expect(task.status).toBe(201);
    for (const path of ['/projects', '/agents', '/team', '/overview', '/tasks', '/members', '/me'])
      for (const who of [w.fay, w.annA, w.botA.call]) {
        const r = await who('GET', path);
        expect(text(r.data) ?? '', path).not.toMatch(/Globex lab|ann:globex|Globex secret/);
        expect(text(r.data) ?? '', path).not.toContain(w.botG.id);
      }
    for (const [who, path] of [
      [w.fay, `/agents/${w.botG.id}`],
      [w.annA, `/agents/${w.botG.id}`],
      [w.annA, `/agents/${w.botG.id}/usage`],
      [w.fay, `/tasks/${task.data.id}`],
      [w.annA, `/tasks/${task.data.id}`],
      [w.fay, '/projects/g-lab/context'],
      [w.annA, '/projects/g-lab/context'],
    ] as const)
      expect((await who('GET', path)).status, path).toBe(404);
    // Peeking at one's own agent stays inside the organization too.
    const peek = await w.annA('GET', `/inbox?recipient=agent:${w.botG.id}&peek=true`);
    expect(peek.status).toBe(403);
  });

  it('has a memory of its own in each, for that one’s owner', async () => {
    const w = await world();
    const as = { kind: 'human', id: w.annId };
    const path = `/people/${w.annId}/memory`;
    await w.annA('POST', path, { as, text: 'Likes tea' });
    await w.annG('PATCH', path, { as, instructions: 'Be formal' });
    expect(text((await w.fay('GET', path)).data)).toContain('Likes tea');
    expect(text((await w.fay('GET', path)).data)).not.toContain('Be formal');
    expect(text((await w.gus('GET', path)).data)).toContain('Be formal');
    expect(text((await w.gus('GET', path)).data)).not.toContain('Likes tea');
  });

  it('does not let an agent, a message or a key cross over', async () => {
    const w = await world();
    const send = await w.botA.call('POST', '/messages', {
      project: 'a-lab',
      as: { kind: 'agent', id: w.botA.id },
      to: { kind: 'agent', id: w.botG.id },
      kind: 'question',
      body: 'hello?',
    });
    expect(send.status).toBe(404);
    const reuse = await w.annG('POST', '/agents/register', {
      agent: { agentKey: 'ann:acme', provider: 'other', displayName: 'x', origin: 'test_client' },
      developer: { handle: 'ann' },
      session: { project: 'g-lab' },
    });
    expect(reuse.status).toBe(409);
    expect(reuse.error?.message).toContain('another organization');
    const list = await w.annA<Array<{ agentId: string | null }>>('GET', '/auth/credentials');
    expect(list.data.map((c) => c.agentId)).not.toContain(w.botG.id);
  });

  it('shows the programs that run AIs to their own organization only', async () => {
    const { db, fay, gus, annA, agent } = await world();
    const a = await agent(fay, 'fay', 'fay:ai', 'a-lab');
    const as = { kind: 'agent', id: a.id };
    const seen = await a.call('POST', '/runs/claim', { as, workerId: 'fays-mac' });
    expect(seen.status).toBe(200);
    const workers = async (who: typeof fay, q = '') =>
      (await who<Array<{ workerId: string }>>('GET', `/workers${q}`)).data.map((w) => w.workerId);
    expect(await workers(fay)).toEqual(['fays-mac']);
    expect(await workers(gus)).toEqual([]);
    expect(await workers(gus, `?agent=${a.id}`)).toEqual([]);
    // What went wrong there is for its own person: it can name what a colleague may not see.
    db.run(
      "UPDATE worker_health SET last_error = 'a-lab/secret.txt', last_error_at = last_seen_at",
    );
    expect(text((await fay('GET', '/workers')).data)).toContain('secret.txt');
    expect(await workers(annA)).toEqual(['fays-mac']);
    expect(text((await annA('GET', '/workers')).data)).not.toContain('secret.txt');
  });

  it('changes a role in one organization only', async () => {
    const w = await world();
    const r = await w.fay('POST', '/members', { developer: 'ann', role: 'manager' });
    expect(r.status).toBe(200);
    expect(membershipsOf(w.db, w.annId).map((m) => [m.workspace.slug, m.role])).toEqual([
      ['acme', 'manager'],
      ['globex', 'member'],
    ]);
    const me = await w.annG<Me>('GET', '/me');
    expect(me.data.role).toBe('member');
    expect(me.data.organizations?.map((o) => o.workspace.slug)).toEqual(['acme', 'globex']);
  });

  it('removes a person from one organization, with all their credentials there', async () => {
    const w = await world();
    removeMember(w.db, w.acme.id, w.annId, now());
    expect((await w.annA('GET', '/me')).status).toBe(401);
    expect((await w.botA.call('GET', '/me')).status).toBe(401);
    expect((await w.annG('GET', '/me')).status).toBe(200);
    expect((await w.botG.call('GET', '/me')).status).toBe(200);
    // What they made stays with the organization.
    expect(text((await w.fay('GET', '/projects')).data)).toContain('Acme lab');
  });
});

describe('what an owner sees', () => {
  it('has every project of the organization, shared or not, and nothing private', async () => {
    const w = await world();
    await w.annA('POST', '/tasks', {
      project: 'a-lab',
      title: 'Lab task',
      assignee: { kind: 'agent', id: w.botA.id },
      as: { kind: 'human', id: w.annId },
    });
    expect(text((await w.fay('GET', '/projects')).data)).toContain('Acme lab');
    const team = await w.fay<TeamOverview>('GET', '/team');
    const bot = team.data.people.flatMap((p) => p.agents).find((a) => a.id === w.botA.id);
    expect(bot?.currentTask).toMatchObject({ private: false, title: 'Lab task' });
  });

  it('reads a conversation without marking it delivered', async () => {
    const w = await world();
    const other = await w.agent(w.annA, 'ann', 'ann:second', 'a-lab');
    const sent = await w.botA.call<Message>('POST', '/messages', {
      project: 'a-lab',
      as: { kind: 'agent', id: w.botA.id },
      to: { kind: 'agent', id: other.id },
      kind: 'question',
      body: 'between agents',
    });
    expect(sent.status).toBe(201);
    const seen = await w.fay<Message[]>('GET', '/messages?project=a-lab');
    expect(seen.data.map((m) => m.body)).toContain('between agents');
    const inbox = await w.fay('GET', `/inbox?recipient=agent:${other.id}`);
    expect(inbox.status).toBe(403);
    const mine = await other.call('GET', `/inbox?recipient=agent:${other.id}&as=agent:${other.id}`);
    expect(text(mine.data)).toContain('between agents');
  });

  it('does not extend to the agents of an owner', async () => {
    const w = await world();
    await w.fay('POST', '/projects', { slug: 'own', name: 'Own' });
    const bot = await w.agent(w.fay, 'fay', 'fay:bot', 'own');
    expect((await bot.call('GET', '/projects/a-lab/context')).status).toBe(404);
    expect(text((await bot.call('GET', '/projects')).data)).not.toContain('Acme lab');
    // Even a credential without a project list has only what is shared with its person.
    const { token } = issueCredential(w.db, {
      kind: 'agent',
      workspaceId: w.acme.id,
      developerId: w.fayId,
      agentId: bot.id,
      label: 'unscoped',
      nowIso: now(),
    });
    expect(text((await w.as(token)('GET', '/projects')).data)).not.toContain('Acme lab');
  });

  it('is told to members once', async () => {
    const w = await world();
    expect((await w.annA<Me>('GET', '/me')).data.founderNotice).toEqual({ founders: ['fay'] });
    expect((await w.fay<Me>('GET', '/me')).data.founderNotice).toBeUndefined();
    expect((await w.botA.call('POST', '/me/notice', {})).status).toBe(403);
    expect((await w.annA('POST', '/me/notice', {})).status).toBe(200);
    expect((await w.annA<Me>('GET', '/me')).data.founderNotice).toBeUndefined();
    // The other organization has another owner.
    expect((await w.annG<Me>('GET', '/me')).data.founderNotice).toEqual({ founders: ['gus'] });
  });
});

describe('credentials that end', () => {
  it('refuses one after its last moment', async () => {
    const w = await world();
    const c = { kind: 'human' as const, workspaceId: w.acme.id, developerId: w.annId, label: 't' };
    const at = '2030-01-01T00:00:00.000Z';
    const { token } = issueCredential(w.db, { ...c, nowIso: now(), expiresAt: at });
    expect(authenticate(w.db, token, '2029-12-31T23:59:59.000Z').developerId).toBe(w.annId);
    expect(() => authenticate(w.db, token, at)).toThrow();
  });
});

describe('access that comes from GitHub', () => {
  it('ends while it cannot be confirmed, for the owner too, but not what was shared by hand', async () => {
    const w = await world();
    w.db.run("UPDATE projects SET github_state = 'suspended' WHERE slug = 'a-lab'");
    expect((await w.annA('GET', '/projects/a-lab/context')).status).toBe(200);
    w.db.run("UPDATE project_access SET source = 'github' WHERE developer_id = ?", w.annId);
    expect((await w.annA('GET', '/projects/a-lab/context')).status).toBe(404);
    expect((await w.fay('GET', '/projects/a-lab/context')).status).toBe(200);
    w.db.run("UPDATE workspace_members SET source = 'github' WHERE developer_id = ?", w.fayId);
    expect((await w.fay('GET', '/projects/a-lab/context')).status).toBe(404);
  });

  it('stays bound to GitHub when an owner brings an agent into a project', async () => {
    const w = await world();
    const sourceOf = () =>
      w.db.get('SELECT source FROM project_access WHERE developer_id = ?', w.fayId);
    w.db.run("UPDATE workspace_members SET source = 'github' WHERE developer_id = ?", w.fayId);
    await w.agent(w.fay, 'fay', 'fay:bot', 'a-lab');
    expect(sourceOf()).toEqual({ source: 'github' });
  });
});

describe('upgrading a database from 1.10.0', () => {
  it('keeps members, roles and managers, and gives each agent its workspace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-org-'));
    try {
      const path = join(dir, 'old.sqlite');
      const old = new DatabaseSync(path);
      const before = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE identities'));
      for (const m of MIGRATIONS.slice(0, before)) old.exec(m);
      old.exec(`PRAGMA user_version = ${before};
        INSERT INTO workspaces VALUES ('w1','acme','Acme','t0');
        INSERT INTO developers (id, handle, doc) VALUES ('d1','fay','{}'),('d2','mia','{}'),('d3','loner','{}');
        INSERT INTO workspace_members (workspace_id, developer_id, role, created_at, manager_id)
          VALUES ('w1','d1','manager','t1',NULL),('w1','d2','member','t2','d1');
        INSERT INTO agents (id, agent_key, developer_id, provider, doc)
          VALUES ('a1','k1','d2','codex','{}'),('a2','k2','d3','codex','{}');`);
      old.close();
      const db = new Db(path);
      expect(
        db.all('SELECT developer_id, role, manager_id, source FROM workspace_members ORDER BY 1'),
      ).toEqual([
        { developer_id: 'd1', role: 'manager', manager_id: null, source: 'invite' },
        { developer_id: 'd2', role: 'member', manager_id: 'd1', source: 'invite' },
      ]);
      expect(db.all('SELECT id, workspace_id FROM agents ORDER BY id')).toEqual([
        { id: 'a1', workspace_id: 'w1' },
        { id: 'a2', workspace_id: null },
      ]);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
