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
          capabilities: agentKey === 'alan:spare' ? [] : ['managed_runs'],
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
    ...{ db, alan, core, lab, spare, register },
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

describe('a worker that asks for work with a credential for one project', () => {
  /** A second AI that can answer chats, connected after the first one was already stuck. */
  const third = async (w: Awaited<ReturnType<typeof world>>) => {
    const [core, lab] = [
      await w.register('alan:third', 'core'),
      await w.register('alan:third', 'lab'),
    ];
    const claim = async (who: typeof core) =>
      (
        await who.call<{ run: Run | null }>('POST', '/runs/claim', {
          ...{ as: core.ref, workerId: 'w3', leaseSeconds: 60 },
        })
      ).data.run;
    return { ref: core.ref, fromCore: () => claim(core), fromLab: () => claim(lab) };
  };
  const chat = async (w: Awaited<ReturnType<typeof world>>, project: string) =>
    (
      await w.alan.call<{ chat: { id: string; taskId: string } }>('POST', '/chats', {
        ...{ as: w.alan.ref, project, text: `Work in ${project}` },
      })
    ).data.chat;

  it('takes over a chat that waits at a limit there, and moves nothing in the other project', async () => {
    const w = await world();
    const c = await chat(w, 'core');
    const run = (
      await w.core.call<{ run: Run }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60 },
      })
    ).data.run;
    expect(run.chatId).toBe(c.id);
    await w.core.call<Run>('POST', `/runs/${run.id}/complete`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'failed' },
      ...{ errorKind: 'usage_limit', message: 'usage limit reached' },
    });
    expect(await w.assignee(c.taskId)).toBe(w.core.ref.id); // nobody else could answer it
    // The same AI has a task and a chat in the other project, where the third one works too.
    const other = [w.inLab, (await chat(w, 'lab')).taskId];
    const before = other.map(w.traces);
    const t = await third(w);
    expect((await t.fromCore())?.chatId).toBe(c.id);
    expect(await w.assignee(c.taskId)).toBe(t.ref.id);
    for (const id of other) expect(await w.assignee(id)).toBe(w.core.ref.id);
    expect(other.map(w.traces)).toEqual(before);
  });

  it('takes over chats only: other work waits for a report', async () => {
    const w = await world();
    const c = await chat(w, 'core');
    const run = (
      await w.core.call<{ run: Run }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60 },
      })
    ).data.run;
    await w.core.call<Run>('POST', `/runs/${run.id}/complete`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'failed' },
      ...{ errorKind: 'usage_limit', message: 'usage limit reached' },
    });
    // Alan gives it another task by hand, although it is at its limit.
    const { id } = (
      await w.alan.call('POST', '/tasks', {
        ...{ project: 'core', as: w.alan.ref, title: 'By hand', assignee: w.core.ref },
      })
    ).data;
    const before = w.traces(id);
    const t = await third(w);
    expect((await t.fromCore())?.chatId).toBe(c.id);
    expect(await w.assignee(id)).toBe(w.core.ref.id);
    expect(w.traces(id)).toEqual(before);
  });

  it('leaves a chat of the other project to a worker with access there', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    // It has waited for a computer that is off.
    w.db.run(
      "UPDATE runs SET doc = json_set(doc, '$.createdAt', ?) WHERE task_id = ?",
      new Date(Date.now() - 600_000).toISOString(),
      c.taskId,
    );
    const before = w.traces(c.taskId);
    const t = await third(w);
    expect(await t.fromCore()).toBeNull();
    expect(await w.assignee(c.taskId)).toBe(w.core.ref.id);
    expect(w.traces(c.taskId)).toEqual(before);
    expect((await t.fromLab())?.chatId).toBe(c.id);
  });

  it('is not given a push of the other project, and does not use up its tries', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    const { id } = w.db.get<{ id: string }>('SELECT id FROM runs WHERE task_id = ?', c.taskId)!;
    // An answer there ended with changes; the run itself is not what this is about.
    w.db.run("UPDATE runs SET status = 'succeeded' WHERE id = ?", id);
    w.db.run(
      `INSERT INTO run_pushes (run_id, chat_id, agent_id, repository, local, commit_id, branch, state)
       VALUES (?, ?, ?, 'lab', 'ycs/run', ?, 'agentycs/x', 'waiting')`,
      ...[id, c.id, w.core.ref.id, 'a'.repeat(40)],
    );
    const claim = async (who: { call: typeof w.alan.call }) =>
      (
        await who.call<{ run: Run | null; push?: { runId: string } }>('POST', '/runs/claim', {
          ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60, can: ['push'] },
        })
      ).data;
    const row = () =>
      w.db.get('SELECT state, tries, handed_at FROM run_pushes WHERE run_id = ?', id);
    const before = row();
    for (let i = 0; i < 6; i++) expect((await claim(w.core)).push).toBeUndefined();
    expect(row()).toEqual(before);
    expect((await claim(w.lab)).push?.runId).toBe(id);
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
