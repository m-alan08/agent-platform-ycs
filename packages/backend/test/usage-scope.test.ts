/**
 * A usage report moves tasks only where the caller could have moved them itself. The limit belongs to
 * the agent, but a credential for one project is no authority over the agent's work in another.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReportUsageResponse, Run, Task } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { createWorkspace, addMember, issueCredential } from '@ycs/storage';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();

/** Alan's Bot and Spare both work in `core` and `lab`, with one credential per project each. */
async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const as = (token: string) => ({
    call: <T = { id: string }>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
  });
  const id = newId('developer');
  const alan = db.tx(() => {
    const ws = createWorkspace(db, 'acme', 'Acme', now());
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      'alan',
      JSON.stringify({ schemaVersion: 1, id, handle: 'alan', displayName: 'A', createdAt: now() }),
    );
    addMember(db, ws.id, id, 'owner', now());
    const human = { kind: 'human' as const, workspaceId: ws.id, developerId: id };
    const { token } = issueCredential(db, { ...human, label: 't', nowIso: now() });
    return { ref: { kind: 'human' as const, id }, ...as(token) };
  });
  for (const slug of ['core', 'lab'])
    expect((await alan.call('POST', '/projects', { slug, name: slug })).status).toBe(201);
  const register = async (agentKey: string, project: string) => {
    const r = await alan.call<{ agent: { id: string }; credential: { token: string } }>(
      'POST',
      '/agents/register',
      {
        agent: {
          ...{ agentKey, provider: 'codex', displayName: agentKey, origin: 'test_client' },
          capabilities: agentKey === 'alan:bot' ? ['managed_runs'] : [],
        },
        developer: { handle: 'alan' },
        session: { project },
      },
    );
    expect(r.status).toBe(201);
    return { ref: { kind: 'agent' as const, id: r.data.agent.id }, ...as(r.data.credential.token) };
  };
  const core = await register('alan:bot', 'core');
  const lab = await register('alan:bot', 'lab');
  const spare = await register('alan:spare', 'core');
  await register('alan:spare', 'lab');
  const task = async (project: string) =>
    (
      await alan.call('POST', '/tasks', {
        ...{ project, as: alan.ref, title: `Task in ${project}`, assignee: core.ref },
      })
    ).data.id;
  return {
    ...{ db, alan, core, lab, spare },
    inCore: await task('core'),
    inLab: await task('lab'),
    report: async (who: { call: typeof alan.call }, body: object) => {
      const r = await who.call<ReportUsageResponse>('POST', `/agents/${core.ref.id}/usage`, body);
      expect(r.status).toBe(200);
      return r.data;
    },
    assignee: async (taskId: string) =>
      (await alan.call<{ task: Task }>('GET', `/tasks/${taskId}`)).data.task.assignee?.id,
    /** Everything a usage report can leave on a task. */
    traces: (taskId: string) =>
      ['handoffs', 'messages', 'runs', 'task_history'].map(
        (t) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE task_id = ?`, taskId)!.n,
      ),
  };
}

describe('a usage report with a credential for one project', () => {
  it('hands over the tasks of that project and leaves the other project as it was', async () => {
    const w = await world();
    const before = w.traces(w.inLab);
    const r = await w.report(w.core, { limited: true });
    expect(r.handoffs.map((h) => h.taskId)).toEqual([w.inCore]);
    expect(await w.assignee(w.inCore)).toBe(w.spare.ref.id);
    expect(await w.assignee(w.inLab)).toBe(w.core.ref.id);
    expect(w.traces(w.inLab)).toEqual(before);
  });

  it('asks for a handoff in that project only', async () => {
    const w = await world();
    const before = w.traces(w.inLab);
    expect((await w.report(w.core, { usedPercent: 85 })).warnedTaskIds).toEqual([w.inCore]);
    expect(w.traces(w.inLab)).toEqual(before);
  });

  it('does no more when a worker reports the limit with a run', async () => {
    const w = await world();
    const before = w.traces(w.inLab);
    const { id } = (
      await w.alan.call('POST', '/runs', { as: w.alan.ref, taskId: w.inCore, agent: w.core.ref })
    ).data;
    const run = (
      await w.core.call<{ run: Run }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60 },
      })
    ).data.run;
    expect(run.id).toBe(id);
    const done = await w.core.call<Run>('POST', `/runs/${id}/complete`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'failed' },
      ...{ errorKind: 'usage_limit', message: 'usage limit reached' },
    });
    expect(done.status).toBe(200);
    expect(await w.assignee(w.inCore)).toBe(w.spare.ref.id);
    expect(await w.assignee(w.inLab)).toBe(w.core.ref.id);
    expect(w.traces(w.inLab)).toEqual(before);
  });

  it('is not the last word: a report from the other project, or from the person, moves the rest', async () => {
    for (const who of ['lab', 'alan'] as const) {
      const w = await world();
      await w.report(w.core, { limited: true });
      const r = await w.report(w[who], { limited: true });
      expect(r.handoffs.map((h) => h.taskId)).toEqual([w.inLab]);
      expect(await w.assignee(w.inLab)).toBe(w.spare.ref.id);
      await s.close();
      s.cleanup();
    }
  });
});

it('no report moves work in a project whose access from GitHub is suspended', async () => {
  const w = await world();
  w.db.run("UPDATE project_access SET source = 'github'");
  w.db.run("UPDATE projects SET github_state = 'suspended' WHERE slug = 'lab'");
  const before = w.traces(w.inLab);
  await w.report(w.alan, { limited: true });
  expect(await w.assignee(w.inCore)).toBe(w.spare.ref.id);
  expect(w.traces(w.inLab)).toEqual(before);
});
