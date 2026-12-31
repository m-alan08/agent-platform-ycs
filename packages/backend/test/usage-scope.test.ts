/**
 * A usage report moves tasks only where the caller could have moved them itself. The limit belongs to
 * the agent, but a credential for one project is no authority over the agent's work in another.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, ReportUsageResponse, Run, Task } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { createWorkspace, addMember, issueCredential } from '@ycs/storage';
import { reportUsage, usageIn } from '../src/services/usage';
import { addRepository } from '../src/services/workspace';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

/** Alan's Bot and Spare both work in `core` and `lab`, with one credential per project each. */
async function world(clock?: () => Date) {
  s = await startServer(undefined, clock, { auth: 'required', managedRuns: 'on' });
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

/** An objective in `lab`, planned by the agent that also works in `core`. */
async function objectiveInLab(w: Awaited<ReturnType<typeof world>>) {
  const maker = await w.register('alan:maker', 'lab');
  const project = 'lab';
  const { id: projectId } = w.db.get<{ id: string }>(
    'SELECT id FROM projects WHERE slug = ?',
    project,
  )!;
  addRepository(s.app.ctx, projectId, { name: 'web', defaultBranch: 'main' });
  const policy = { repository: 'web', reviewer: w.core.ref, scope: ['src/'], test: 'unit' };
  expect(
    (
      await w.alan.call('PUT', `/agents/${maker.ref.id}/autonomy`, {
        ...{ as: w.alan.ref, project, ...policy },
      })
    ).status,
  ).toBe(200);
  const made = await w.alan.call('POST', '/objectives', {
    ...{ as: w.alan.ref, project, title: 'Tidy', description: 'Tidy up.', planner: w.core.ref },
  });
  expect(made.status).toBe(201);
  const claim = async (workerId = 'w1') =>
    (
      await w.lab.call<{ run: Run | null }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId, leaseSeconds: 60 },
      })
    ).data.run;
  return { objectiveId: made.data.id, claim };
}

it('a report with a credential for another project ends no work of an objective', async () => {
  const w = await world();
  const { claim } = await objectiveInLab(w);
  const run = (await claim())!;
  expect(run.mode).toBe('plan');
  const stops = async () =>
    (
      await w.lab.call<{ limitReached?: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
        ...{ as: w.core.ref, leaseToken: run.lease!.token, leaseSeconds: 60 },
      })
    ).data.limitReached;
  await w.report(w.core, { limited: true });
  expect(await stops()).toBeUndefined();
  await w.report(w.lab, { limited: true });
  expect(await stops()).toBe(true);
  // The person hears of it, though it is the worker's credential that says so.
  const ended = await w.lab.call<Run>('POST', `/runs/${run.id}/complete`, {
    ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'failed' },
    ...{ errorKind: 'usage_limit', message: 'stopped at its limit' },
  });
  expect(ended.data.status).toBe('paused');
  const { data } = await w.alan.call<Message[]>(
    'GET',
    `/messages?participant=human:${w.alan.ref.id}`,
  );
  expect(data.map((m) => m.subject)).toContain('Waits for a limit: Tidy');
});

/** One without a sign-in is for every project, one with a credential for its own. No clock tells the order. */
describe.each([
  ['in the same millisecond', 0],
  ['after the clock was set back', -60_000],
])('of a report for all projects and one for this, %s', (_, step) => {
  it.each([
    ['this', 'limited'],
    ['this', 'over'],
    ['all', 'limited'],
    ['all', 'over'],
  ])('the later counts: the one for %s, that the limit is %s', async (later, says) => {
    let t = Date.now();
    const w = await world(() => new Date(t));
    const { claim } = await objectiveInLab(w);
    const reports = async (which: string, limited: boolean) => {
      const body = { limited, usedPercent: limited ? 100 : 5 };
      if (which === 'this') await w.report(w.lab, body);
      else reportUsage(s.app.ctx, w.core.ref.id, body);
    };
    await reports(later === 'this' ? 'all' : 'this', says === 'over');
    t += step;
    await reports(later, says === 'limited');
    t += 120_000;
    expect((await claim())?.status ?? null).toBe(says === 'over' ? 'running' : null);
  });
});

/** (1.27.0) What was hit may be a limit that a reading of the windows does not list. */
describe('a refusal, for an objective', () => {
  const room = { windows: [{ kind: 'week', usedPercent: 5, resetsAt: inHours(100) }] };
  it.each([
    ['this project', 'this project'],
    ['this project', 'all'],
    ['all', 'this project'],
    ['all', 'all'],
  ])('reported for %s stands after a reading for %s that shows room', async (first, second) => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    const report = async (where: string, body: object) => {
      if (where === 'all') reportUsage(s.app.ctx, w.core.ref.id, body);
      else await w.report(w.lab, body);
    };
    await report(first, { limited: true, resetsAt: inHours(3) });
    await report(second, room);
    expect(await claim()).toBeNull();
    // The service says outright that it works again.
    await report(second, { ...room, allowed: true });
    const { id } = w.db.get<{ id: string }>("SELECT id FROM projects WHERE slug = 'lab'")!;
    expect(usageIn(s.app.ctx, w.core.ref.id, id)).toMatchObject({ state: 'ok' });
  });

  it('that only another project reported does not hold it up', async () => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    await w.report(w.core, { limited: true, resetsAt: inHours(3) });
    await w.report(w.lab, room);
    expect(await claim()).toMatchObject({ status: 'running' });
  });
});

describe('a limit that only another project reported', () => {
  const lapse = (w: Awaited<ReturnType<typeof world>>, id: string) => {
    const past = new Date(Date.now() - 1000).toISOString();
    w.db.run(
      "UPDATE runs SET lease_expires_at = ?1, doc = json_set(doc, '$.lease.expiresAt', ?1) WHERE id = ?2",
      ...[past, id],
    );
  };

  it('keeps no run of an objective from starting, nor from going on after its worker was lost', async () => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    await w.report(w.core, { limited: true, resetsAt: inHours(3) });
    const run = (await claim())!;
    expect(run.status).toBe('running');
    await w.report(w.core, { limited: true, resetsAt: inHours(4) });
    lapse(w, run.id);
    expect(await claim('w2')).toMatchObject({ id: run.id, status: 'running', attempts: 2 });
  });

  it('does not make a wait longer, nor end it', async () => {
    for (const other of [{ limited: true, resetsAt: inHours(100) }, { usedPercent: 5 }]) {
      const w = await world();
      const { claim } = await objectiveInLab(w);
      const reset = inHours(1);
      await w.report(w.lab, { limited: true, resetsAt: reset });
      await w.report(w.core, other);
      expect(await claim()).toBeNull();
      const { data } = await w.lab.call<Run[]>('GET', '/runs?project=lab');
      expect(data.find((r) => r.mode === 'plan')).toMatchObject({
        ...{ status: 'paused', pause: { kind: 'usage_limit', until: reset } },
      });
      await s.close();
      s.cleanup();
    }
  });

  it('is not added to what this project reports itself', async () => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    const windows = (kind: string, usedPercent: number) => ({
      windows: [{ kind, usedPercent, resetsAt: inHours(3) }],
    });
    await w.report(w.core, windows('week', 100));
    const run = (await claim())!;
    await w.report(w.lab, windows('five_hour', 10));
    const beat = await w.lab.call<{ limitReached?: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, leaseSeconds: 60 },
    });
    expect(beat.data.limitReached).toBeUndefined();
  });

  it('is over here only once an answer in this project shows it', async () => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    // Nobody knows until when, in both.
    for (const who of [w.core, w.lab]) await w.report(who, { limited: true });
    expect(await claim()).toBeNull();
    const plan = async () =>
      (await w.lab.call<Run[]>('GET', '/runs?project=lab')).data.find((r) => r.mode === 'plan')!;
    expect(await plan()).toMatchObject({ status: 'paused', pause: { kind: 'usage_limit' } });
    /** Something else that its person asks for goes through. */
    const answers = async (who: typeof w.core, project: string) => {
      const task = await w.alan.call('POST', '/tasks', {
        ...{ project, as: w.alan.ref, title: 'By hand', assignee: w.core.ref },
      });
      const asked = await w.alan.call<Run>('POST', '/runs', {
        ...{ as: w.alan.ref, taskId: task.data.id, agent: w.core.ref, instructions: 'Try it.' },
      });
      await new Promise((r) => setTimeout(r, 5));
      const { data } = await who.call<{ run: Run | null }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60 },
      });
      expect(data.run?.id).toBe(asked.data.id);
      const done = await who.call<Run>('POST', `/runs/${asked.data.id}/complete`, {
        ...{ as: w.core.ref, leaseToken: data.run!.lease!.token, outcome: 'succeeded' },
      });
      expect(done).toMatchObject({ status: 200, data: { status: 'succeeded' } });
    };
    await answers(w.core, 'core');
    expect((await plan()).pause?.until).toBeUndefined();
    expect(await claim()).toBeNull();
    await answers(w.lab, 'lab');
    expect(await claim()).toMatchObject({ id: (await plan()).id, status: 'running' });
  });

  it('counts once the person reports it, whose credential covers both', async () => {
    const w = await world();
    const { claim } = await objectiveInLab(w);
    await w.report(w.alan, { limited: true, resetsAt: inHours(3) });
    expect(await claim()).toBeNull();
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
