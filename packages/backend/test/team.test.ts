/**
 * Who may see whom on a shared server (1.10.0), checked over HTTP with each person's own
 * credential. fay owns the workspace; mia manages max (also a manager, of ned) and ann; bob
 * reports to nobody. Everyone has one agent. "core" is shared with all, "lab" with ann alone.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentSession,
  AgentSummary,
  Handoff,
  Overview,
  ProjectContext,
  ReportUsageResponse,
  Task,
  TeamMember,
  TeamOverview,
} from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { Db, MIGRATIONS, addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();
const NAMES = ['fay', 'mia', 'max', 'ned', 'ann', 'bob'] as const;
type Name = (typeof NAMES)[number];

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required' });
  const db = s.app.db;
  const as = (token: string) => ({
    token,
    call: <T = unknown>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
  });
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
  const person = (handle: string, role: 'owner' | 'member') => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
    );
    addMember(db, ws.id, id, role, now());
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: id,
      label: 't',
      nowIso: now(),
    });
    return { id, ref: { kind: 'human' as const, id }, ...as(token) };
  };
  const people = Object.fromEntries(
    NAMES.map((n) => [n, person(n, n === 'fay' ? 'owner' : 'member')]),
  ) as Record<Name, ReturnType<typeof person>>;
  const { fay, ann } = people;
  await fay.call('POST', '/projects', { slug: 'core', name: 'Core' });
  await ann.call('POST', '/projects', { slug: 'lab', name: 'Secret lab' });
  for (const n of NAMES.slice(1)) await fay.call('POST', '/projects/core/access', { developer: n });
  const agentOf = async (n: Name, project = 'core', key = `${n}:bot`) => {
    const r = await people[n].call<{
      agent: { id: string };
      session: { id: string };
      credential: { token: string };
    }>('POST', '/agents/register', {
      agent: { agentKey: key, provider: 'codex', displayName: key, origin: 'test_client' },
      developer: { handle: n },
      session: { project, status: 'working', note: `${n} secret note` },
    });
    expect(r.status).toBe(201);
    return {
      id: r.data.agent.id,
      ref: { kind: 'agent' as const, id: r.data.agent.id },
      session: r.data.session.id,
      ...as(r.data.credential.token),
    };
  };
  const bots = {} as Record<Name, Awaited<ReturnType<typeof agentOf>>>;
  for (const n of NAMES) bots[n] = await agentOf(n);
  const set = (body: object) => fay.call<TeamMember>('POST', '/members', body);
  await set({ developer: 'mia', role: 'manager' });
  await set({ developer: 'max', role: 'manager', manager: 'mia' });
  await set({ developer: 'ned', manager: 'max' });
  await set({ developer: 'ann', manager: 'mia' });
  return { db, people, bots, agentOf, set };
}

const SEES: Record<Name, Name[]> = {
  fay: ['ann', 'bob', 'fay', 'max', 'mia', 'ned'],
  mia: ['ann', 'max', 'mia', 'ned'],
  max: ['max', 'ned'],
  ned: ['ned'],
  ann: ['ann'],
  bob: ['bob'],
};

describe('team visibility', () => {
  it('shows each role exactly the people it may see, on every endpoint', async () => {
    const { people, bots } = await world();
    const handle = new Map(NAMES.map((n) => [bots[n].id, n]));
    for (const n of NAMES) {
      const sees = SEES[n];
      const { call } = people[n];
      const team = (await call<TeamOverview>('GET', '/team')).data;
      expect(
        team.people.map((p) => p.handle),
        `${n} /team`,
      ).toEqual(sees);
      expect((await call<TeamMember[]>('GET', '/members')).data.map((m) => m.handle)).toEqual(sees);

      const sessions = (await call<AgentSession[]>('GET', '/sessions')).data;
      expect([...new Set(sessions.map((x) => handle.get(x.agentId)!))].sort()).toEqual(sees);

      const lists: Array<[string, AgentSummary[]]> = [
        ['/agents', (await call<AgentSummary[]>('GET', '/agents')).data],
        ['/overview', (await call<Overview>('GET', '/overview')).data.agents],
        [
          '/context',
          (await call<ProjectContext>('GET', '/projects/core/context')).data.activeAgents,
        ],
      ];
      for (const [where, list] of lists) {
        // Everyone stays addressable, but only those in view show their work.
        expect(list, `${n} ${where}`).toHaveLength(NAMES.length);
        expect(
          list
            .filter((a) => !a.restricted)
            .map((a) => a.developer.handle)
            .sort(),
          `${n} ${where}`,
        ).toEqual(sees);
        for (const a of list.filter((x) => x.restricted)) {
          expect(a).toMatchObject({ connection: 'online', sessions: [], currentSession: null });
          expect(JSON.stringify(a)).not.toContain('secret note');
        }
      }

      for (const other of NAMES) {
        const may = sees.includes(other);
        const one = (await call<AgentSummary>('GET', `/agents/${bots[other].id}`)).data;
        expect(!one.restricted, `${n} sees ${other}`).toBe(may);
        const usage = await call('GET', `/agents/${bots[other].id}/usage`);
        expect(usage.status, `${n} usage of ${other}`).toBe(may ? 200 : 403);
      }
    }
  });

  it("gives an agent credential its own person's view only, whatever that person's role", async () => {
    const { bots } = await world();
    for (const n of ['fay', 'mia'] as const) {
      const team = (await bots[n].call<TeamOverview>('GET', '/team')).data;
      expect(team.people.map((p) => p.handle)).toEqual([n]);
      const agents = (await bots[n].call<AgentSummary[]>('GET', '/agents')).data;
      expect(agents.filter((a) => !a.restricted).map((a) => a.developer.handle)).toEqual([n]);
      expect((await bots[n].call('GET', `/agents/${bots.ned.id}/usage`)).status).toBe(403);
    }
  });

  it('lets only an owner, in person, change roles and managers', async () => {
    const { people, bots, set } = await world();
    const up = { developer: 'bob', role: 'owner' };
    for (const who of [people.mia, people.ann, bots.fay])
      expect((await who.call('POST', '/members', up)).status).toBe(403);
    // Invites stay with owners too: a manager cannot mint a role.
    expect((await people.mia.call('POST', '/auth/invites', { role: 'manager' })).status).toBe(403);
    expect((await people.fay.call('POST', '/auth/invites', { role: 'manager' })).status).toBe(201);
    expect((await set({ developer: 'fay', role: 'member' })).status).toBe(409); // last owner
    expect((await set({ developer: 'mia', manager: 'max' })).status).toBe(409); // a cycle
    expect((await set({ developer: 'mia', manager: 'mia' })).status).toBe(409);
    expect((await set({ developer: 'bob', manager: 'ann' })).status).toBe(400); // not a manager
    expect((await set({ developer: 'fay', manager: 'mia' })).status).toBe(400); // an owner
    expect((await set({ developer: 'nobody', role: 'member' })).status).toBe(404);
    expect((await set({ developer: 'bob' })).status).toBe(400);
  });

  it('applies a demotion at once and does not bring the reports back later', async () => {
    const { people, set } = await world();
    const seen = async () =>
      (await people.mia.call<TeamOverview>('GET', '/team')).data.people.map((p) => p.handle);
    await set({ developer: 'mia', role: 'member' });
    expect(await seen()).toEqual(['mia']);
    await set({ developer: 'mia', role: 'manager' });
    expect(await seen()).toEqual(['mia']);
  });

  it('shows status, task and handoffs, and hides what is in a project not shared', async () => {
    const { people, bots, agentOf } = await world();
    const ann2 = await agentOf('ann', 'lab', 'ann:lab');
    const task = async (project: string, title: string, to: object) =>
      (
        await people.ann.call<Task>('POST', '/tasks', {
          project,
          as: people.ann.ref,
          title,
          assignee: to,
        })
      ).data;
    await task('core', 'Public work', bots.ann.ref);
    const secret = await task('lab', 'Secret work', ann2.ref);
    await people.ann.call('POST', '/handoffs', {
      as: people.ann.ref,
      taskId: secret.id,
      to: ann2.ref,
      progress: 'Secret progress',
      nextAction: 'Secret next step',
    });
    await bots.ann.call('POST', `/agents/${bots.ann.id}/usage`, { usedPercent: 85 });

    const view = async (n: Name) =>
      (await people[n].call<TeamOverview>('GET', '/team')).data.people.find(
        (p) => p.handle === 'ann',
      )!;
    for (const n of ['mia', 'fay'] as const) {
      const ann = await view(n);
      expect(ann.agents[0]).toMatchObject({
        status: 'near_limit',
        connection: 'online',
        usage: { usedPercent: 85 },
        currentTask: { private: false, title: 'Public work', projectName: 'Core' },
      });
      // An owner has every project (1.11.0); a manager has those shared with them.
      if (n === 'fay') {
        expect(ann.agents[1]!.currentTask).toMatchObject({ private: false, title: 'Secret work' });
        expect(ann.recentHandoffs[0]).toMatchObject({ private: false, taskTitle: 'Secret work' });
        continue;
      }
      expect(ann.agents[1]).toMatchObject({ status: 'working', currentTask: { private: true } });
      expect(ann.recentHandoffs).toEqual([
        { private: true, id: expect.any(String), createdAt: expect.any(String) },
      ]);
      expect(JSON.stringify(ann)).not.toMatch(/secret/i);
    }
    const own = await view('ann');
    expect(own.agents[1]!.currentTask).toMatchObject({ title: 'Secret work' });
    expect(own.recentHandoffs[0]).toMatchObject({ private: false, taskTitle: 'Secret work' });
  });

  it('refuses the team page without sign-in', async () => {
    s = await startServer();
    expect((await s.call('GET', '/team')).status).toBe(403);
    expect((await s.call('GET', '/members')).status).toBe(403);
  });
});

describe('usage on a shared server', () => {
  it('is reported by the agent or its developer only, not by a manager', async () => {
    const { people, bots } = await world();
    const path = `/agents/${bots.ann.id}/usage`;
    for (const who of [people.mia, people.fay, people.bob, bots.mia, bots.bob])
      expect((await who.call('POST', path, { limited: true })).status).toBe(403);
    expect((await bots.ann.call('POST', path, { usedPercent: 5 })).status).toBe(200);
    expect((await people.ann.call('POST', path, { usedPercent: 6 })).status).toBe(200);
  });

  it('hands work over where the caller has access, to agents that can still sign in there', async () => {
    const { db, people, bots, agentOf } = await world();
    const inLab = await agentOf('ann', 'lab', 'ann:bot'); // the same agent, a second project
    const second = await agentOf('ann', 'lab', 'ann:two');
    const create = async (project: string) =>
      (
        await people.ann.call<Task>('POST', '/tasks', {
          project,
          as: people.ann.ref,
          title: `In ${project}`,
          assignee: inLab.ref,
        })
      ).data;
    const core = await create('core');
    const lab = await create('lab');
    // The credential for core moves core's task only; ann in person moves the one in lab too.
    const r = await bots.ann.call<ReportUsageResponse>('POST', `/agents/${inLab.id}/usage`, {
      limited: true,
    });
    expect(r.data.handoffs.map((h) => h.taskId)).toEqual([core.id]);
    expect(r.data.handoffs[0]!.to).toBeUndefined(); // ann:two does not work in core
    const inLabNow = async () =>
      (await people.ann.call<Handoff[]>('GET', `/handoffs?taskId=${lab.id}`)).data;
    expect(await inLabNow()).toEqual([]);
    await people.ann.call('POST', `/agents/${inLab.id}/usage`, { limited: true });
    expect((await inLabNow())[0]!.to).toEqual(second.ref);

    // Once its credential is revoked, it is no longer a receiver.
    db.run('UPDATE credentials SET revoked_at = ? WHERE agent_id = ?', now(), inLab.id);
    await people.ann.call('POST', `/agents/${inLab.id}/usage`, { usedPercent: 1 });
    await second.call('POST', `/agents/${second.id}/usage`, { limited: true });
    const [last] = await inLabNow();
    expect(last).toMatchObject({ from: second.ref, trigger: 'usage_limit' });
    expect(last!.to).toBeUndefined();
  });
});

describe('upgrading an existing database', () => {
  it('keeps members and roles when the manager role is added', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-migrate-'));
    try {
      const file = join(dir, 'old.sqlite');
      const before = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE agent_usage'));
      expect(before).toBeGreaterThan(0);
      const old = new DatabaseSync(file);
      for (const m of MIGRATIONS.slice(0, before)) old.exec(m);
      old.exec(`PRAGMA user_version = ${before};
        INSERT INTO workspaces (id, slug, name, created_at) VALUES ('w', 'w', 'W', 't');
        INSERT INTO developers (id, handle, doc) VALUES ('a', 'a', '{}'), ('b', 'b', '{}');
        INSERT INTO workspace_members (workspace_id, developer_id, role, created_at)
          VALUES ('w', 'a', 'owner', 't1'), ('w', 'b', 'member', 't2');`);
      old.close();
      const db = new Db(file);
      expect(
        db.all(
          'SELECT workspace_id, developer_id, role, created_at, manager_id FROM workspace_members ORDER BY created_at',
        ),
      ).toEqual([
        { workspace_id: 'w', developer_id: 'a', role: 'owner', created_at: 't1', manager_id: null },
        {
          workspace_id: 'w',
          developer_id: 'b',
          role: 'member',
          created_at: 't2',
          manager_id: null,
        },
      ]);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
