/**
 * Project isolation on a shared server must hold before a handler writes, not only in what the
 * response shows (Codex's findings on PRs 2 and 3). One developer's agent works in two projects
 * with one credential per project; another member shares only the first project.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { newId } from '@ycs/protocol';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
  const member = (handle: string, role: 'owner' | 'member') =>
    db.tx(() => {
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
    });
  const as = (token: string) => ({
    call: <T = { id: string }>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
  });
  const alan = member('alan', 'owner');
  const adam = member('adam', 'member');
  for (const slug of ['core', 'lab'])
    expect((await alan.call('POST', '/projects', { slug, name: slug })).status).toBe(201);
  expect((await alan.call('POST', '/projects/core/access', { developer: 'adam' })).status).toBe(
    200,
  );
  const register = async (project: string) => {
    const r = await alan.call<{
      agent: { id: string };
      session: { id: string };
      credential: { token: string };
    }>('POST', '/agents/register', {
      agent: {
        agentKey: 'alan:bot',
        provider: 'codex',
        displayName: 'Bot',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'alan' },
      session: { project },
    });
    expect(r.status).toBe(201);
    return {
      ref: { kind: 'agent' as const, id: r.data.agent.id },
      session: r.data.session.id,
      ...as(r.data.credential.token),
    };
  };
  const core = await register('core');
  const lab = await register('lab');
  expect(core.ref).toEqual(lab.ref); // one agent, one credential per project
  const task = async (project: string) =>
    (
      await alan.call('POST', '/tasks', {
        project,
        as: alan.ref,
        title: `Task in ${project}`,
        assignee: core.ref,
      })
    ).data.id;
  return { db, alan, adam, core, lab, task };
}
const count = (table: string) =>
  s.app.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

describe('writes that name another project’s records in the body', () => {
  it('a member without access cannot approve or hand off its tasks', async () => {
    const w = await world();
    const secret = await w.task('lab');
    const review = await w.lab.call('POST', '/reviews', {
      project: 'lab',
      as: w.lab.ref,
      taskId: secret,
      reviewer: w.alan.ref,
      requirements: 'r',
    });
    for (const target of [{ taskId: secret }, { reviewRequestId: review.data.id }])
      expect((await w.adam.call('POST', '/approvals', { as: w.adam.ref, ...target })).status).toBe(
        404,
      );
    expect(count('approvals')).toBe(0);
    const h = await w.adam.call('POST', '/handoffs', {
      as: w.adam.ref,
      taskId: secret,
      progress: 'p',
      nextAction: 'n',
    });
    expect(h.status).toBe(404);
    expect(count('handoffs')).toBe(0);
    // The owner still can.
    expect(
      (await w.alan.call('POST', '/approvals', { as: w.alan.ref, taskId: secret })).status,
    ).toBe(201);
  });
});

describe('an agent credential scoped to one of its projects', () => {
  it('cannot touch its session in the other project', async () => {
    const w = await world();
    const before = count('events');
    const ev = await w.core.call('POST', '/events', {
      events: [
        {
          eventKey: 'cross-project-1',
          sessionId: w.lab.session,
          occurredAt: now(),
          source: 'observed',
          data: { type: 'files_changed', files: ['a.ts'] },
        },
      ],
    });
    expect(ev.status).toBe(404);
    expect(count('events')).toBe(before);
    for (const path of ['heartbeat', 'end'])
      expect(
        (await w.core.call('POST', `/sessions/${w.lab.session}/${path}`, { status: 'working' }))
          .status,
      ).toBe(404);
    expect(
      (await w.lab.call('POST', `/sessions/${w.lab.session}/heartbeat`, { status: 'working' }))
        .status,
    ).toBe(200);
  });

  it('does not mark the other project’s messages delivered, nor count them', async () => {
    const w = await world();
    const send = (project: string) =>
      w.alan.call('POST', '/messages', {
        project,
        as: w.alan.ref,
        to: w.core.ref,
        kind: 'chat',
        body: `hello ${project}`,
      });
    await send('lab');
    await send('core');
    const inbox = (who: typeof w.core) =>
      who.call<{ messages: Array<{ body: string }>; markedDelivered: number }>(
        'GET',
        `/inbox?recipient=agent:${who.ref.id}&as=agent:${who.ref.id}&via=t&limit=1`,
      );
    const a = (await inbox(w.core)).data;
    expect(a.messages.map((m) => m.body)).toEqual(['hello core']);
    expect(a.markedDelivered).toBe(1);
    expect((await inbox(w.lab)).data.messages.map((m) => m.body)).toEqual(['hello lab']);
  });

  it('does not claim the other project’s runs', async () => {
    const w = await world();
    const run = await w.alan.call('POST', '/runs', {
      as: w.alan.ref,
      taskId: await w.task('lab'),
      agent: w.lab.ref,
    });
    expect(run.status).toBe(201);
    const claim = (who: typeof w.core) =>
      who.call<{ run: { id: string } | null }>('POST', '/runs/claim', {
        as: who.ref,
        workerId: 'w1',
        leaseSeconds: 60,
      });
    expect((await claim(w.core)).data.run).toBeNull();
    expect((await claim(w.lab)).data.run).toMatchObject({ id: run.data.id, attempts: 1 });
  });
});

describe('reads', () => {
  it('agent summaries show only activity in projects the caller can access', async () => {
    const w = await world();
    await w.task('lab');
    await w.lab.call('POST', '/events', {
      events: [
        {
          eventKey: 'private-edit-1',
          sessionId: w.lab.session,
          occurredAt: now(),
          source: 'observed',
          data: { type: 'files_changed', files: ['secret-plan.ts'] },
        },
        {
          eventKey: 'private-test-1',
          sessionId: w.lab.session,
          occurredAt: now(),
          source: 'observed',
          data: {
            type: 'test_run',
            test: { command: 'run secret-suite', passed: 1, failed: 0, exitCode: 0 },
          },
        },
      ],
    });
    for (const path of ['/agents', '/overview', `/agents/${w.core.ref.id}`]) {
      const seen = JSON.stringify((await w.adam.call('GET', path)).data);
      expect(seen).not.toMatch(/secret-/);
    }
    const [own] = (await w.alan.call<Array<{ openTasks: number }>>('GET', '/agents')).data;
    const [adams] = (
      await w.adam.call<Array<{ openTasks: number; pendingInbox: number; latestTest: unknown }>>(
        'GET',
        '/agents',
      )
    ).data;
    expect(own!.openTasks).toBe(1);
    expect(adams).toMatchObject({ openTasks: 0, pendingInbox: 0, latestTest: null });
    expect(JSON.stringify((await w.alan.call('GET', '/agents')).data)).toMatch(/secret-plan/);
  });

  it('inaccessible records do not crowd accessible ones out of a bounded list', async () => {
    const w = await world();
    const post = (project: string, body: string) =>
      w.alan.call('POST', '/messages', {
        project,
        as: w.alan.ref,
        to: w.core.ref,
        kind: 'chat',
        body,
      });
    await post('core', 'visible');
    for (let i = 0; i < 3; i++) await post('lab', `hidden ${i}`);
    const list = await w.adam.call<Array<{ body: string }>>('GET', '/messages?limit=2');
    expect(list.data.map((m) => m.body)).toEqual(['visible']);
  });
});

describe('claiming with many paused runs', () => {
  it('a runnable run is not starved by 50 older ones that wait for a person', async () => {
    const w = await world();
    const taskId = await w.task('lab');
    const mk = async (taskId: string) =>
      (await w.alan.call('POST', '/runs', { as: w.alan.ref, taskId, agent: w.lab.ref })).data.id;
    const first = await mk(taskId);
    const row = s.app.db.get<{ doc: string; run_at: string }>(
      'SELECT doc, run_at FROM runs WHERE id = ?',
      first,
    )!;
    for (let i = 0; i < 55; i++) {
      const id = newId('run');
      const at = '2020-01-01T00:00:00.000Z';
      const pause =
        i % 2
          ? { kind: 'auth', reason: 'x' }
          : { kind: 'usage_limit', reason: 'x', until: '2099-01-01T00:00:00.000Z' };
      const d = { ...JSON.parse(row.doc), id, status: 'paused', pause, runAt: at, createdAt: at };
      s.app.db.run(
        'INSERT INTO runs (id, project_id, task_id, agent_id, status, run_at, lease_expires_at, idempotency_key, created_at, doc) SELECT ?, project_id, task_id, agent_id, ?, ?, NULL, NULL, ?, ? FROM runs WHERE id = ?',
        id,
        'paused',
        at,
        at,
        JSON.stringify(d),
        first,
      );
    }
    const r = await w.lab.call<{ run: { id: string } | null }>('POST', '/runs/claim', {
      as: w.lab.ref,
      workerId: 'w1',
      leaseSeconds: 60,
    });
    expect(r.data.run?.id).toBe(first);
  });
});

describe('objectives', () => {
  it('a creator without access to the project any more cannot cancel its objective', async () => {
    const w = await world();
    const put = async (project: string) => {
      const planningTaskId = await w.task(project);
      const id = newId('objective');
      const projectId = w.db.get<{ project_id: string }>(
        'SELECT project_id FROM tasks WHERE id = ?',
        planningTaskId,
      )!.project_id;
      const at = now();
      const limits = {
        maxTasks: 1,
        maxConcurrentRuns: 1,
        maxReviewRounds: 1,
        maxDurationMinutes: 60,
      };
      w.db.run(
        'INSERT INTO objectives (id, project_id, status, created_at, doc) VALUES (?, ?, ?, ?, ?)',
        id,
        projectId,
        'planning',
        at,
        JSON.stringify({
          schemaVersion: 1,
          id,
          projectId,
          title: 'O',
          description: 'd',
          createdBy: w.adam.ref,
          planner: w.core.ref,
          limits,
          status: 'planning',
          planningTaskId,
          tasks: [],
          deadline: new Date(Date.now() + 3_600_000).toISOString(),
          createdAt: at,
          updatedAt: at,
        }),
      );
      return id;
    };
    const status = (id: string) =>
      w.db.get<{ status: string }>('SELECT status FROM objectives WHERE id = ?', id)!.status;
    const [secret, shared] = [await put('lab'), await put('core')];
    const cancel = (id: string) =>
      w.adam.call('POST', `/objectives/${id}/cancel`, { as: w.adam.ref });
    expect((await cancel(secret)).status).toBe(404);
    expect(status(secret)).toBe('planning');
    expect((await cancel(shared)).status).toBe(200);
    expect(status(shared)).toBe('cancelled');
  });
});
