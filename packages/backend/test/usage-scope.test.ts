/**
 * A usage report moves tasks only where the caller could have moved them itself. The limit belongs to
 * the agent, but a credential for one project is no authority over the agent's work in another.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, ReportUsageResponse, Run, Task } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { createWorkspace, addMember, issueCredential } from '@ycs/storage';
import { currentUsage, handOverWaiting, reportUsage, usageIn } from '../src/services/usage';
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
  return { ref: core.ref, core, lab, fromCore: () => claim(core), fromLab: () => claim(lab) };
};
const chat = async (w: Awaited<ReturnType<typeof world>>, project: string) =>
  (
    await w.alan.call<{ chat: { id: string; taskId: string } }>('POST', '/chats', {
      ...{ as: w.alan.ref, project, text: `Work in ${project}` },
    })
  ).data.chat;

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
  return { objectiveId: made.data.id, claim, maker };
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

/** What is done with the work of a project goes by what was reported for that project. */
describe('a limit that only the other project reported, for', () => {
  const room = { windows: [{ kind: 'week', usedPercent: 5, resetsAt: inHours(100) }] };
  const limited = { limited: true, resetsAt: inHours(3) };
  type World = Awaited<ReturnType<typeof world>>;
  const of = (who: { ref: { id: string }; call: World['alan']['call'] }) => async (body: object) =>
    expect((await who.call('POST', `/agents/${who.ref.id}/usage`, body)).status).toBe(200);

  it.each([
    ['nothing is known here', false],
    ['this one reported room', true],
  ])('the agent that a task moves to, where %s', async (_, known) => {
    const w = await world();
    const spareInLab = await w.register('alan:spare', 'lab');
    if (known) await of(spareInLab)(room);
    await of(w.spare)(limited);
    for (const who of [w.core, w.lab]) await w.report(who, { limited: true });
    // In its own project it counts.
    expect(await w.assignee(w.inCore)).toBe(w.core.ref.id);
    expect(await w.assignee(w.inLab)).toBe(w.spare.ref.id);
  });

  it.each([
    ['nothing is known here', false],
    ['this one reported room', true],
  ])('the worker that takes over a waiting chat, where %s', async (_, known) => {
    const w = await world();
    const waits: Record<string, { id: string; taskId: string }> = {};
    for (const project of ['core', 'lab']) waits[project] = await chat(w, project);
    for (const who of [w.core, w.lab]) await w.report(who, limited);
    // Both answers hit the limit, and nobody else can answer.
    w.db.run(
      `UPDATE runs SET status = 'paused', doc = json_set(doc, '$.status', 'paused',
         '$.pause', json('{"kind":"usage_limit","reason":"limit"}')) WHERE agent_id = ?`,
      w.core.ref.id,
    );
    const t = await third(w);
    if (known) await of({ ref: t.ref, call: t.lab.call })(room);
    await of({ ref: t.ref, call: t.core.call })(limited);
    expect(await t.fromCore()).toBeNull();
    expect((await t.fromLab())?.chatId).toBe(waits.lab!.id);
    expect(await w.assignee(waits.core!.taskId)).toBe(w.core.ref.id);
  });

  it('a chat that waits for a computer that is off', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    w.db.run(
      "UPDATE runs SET doc = json_set(doc, '$.createdAt', ?) WHERE task_id = ?",
      new Date(Date.now() - 600_000).toISOString(),
      c.taskId,
    );
    const t = await third(w);
    await of({ ref: t.ref, call: t.core.call })(limited);
    expect((await t.fromLab())?.chatId).toBe(c.id);
  });

  it('chats that are tried again: only those where the limit was reported move', async () => {
    const w = await world();
    const [inCore, inLab] = [await chat(w, 'core'), await chat(w, 'lab')];
    await w.report(w.lab, limited);
    const t = await third(w);
    const moved = handOverWaiting(s.app.ctx, w.core.ref.id, undefined);
    expect(moved.map((h) => h.taskId)).toEqual([inLab.taskId]);
    expect(await w.assignee(inLab.taskId)).toBe(t.ref.id);
    expect(await w.assignee(inCore.taskId)).toBe(w.core.ref.id);
  });

  it('the AI that goes on with a chat', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    const t = await third(w);
    const run = (
      await w.lab.call<{ run: Run }>('POST', '/runs/claim', {
        ...{ as: w.core.ref, workerId: 'w1', leaseSeconds: 60 },
      })
    ).data.run;
    expect(run.chatId).toBe(c.id);
    await w.lab.call<Run>('POST', `/runs/${run.id}/complete`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'succeeded' },
      result: { output: { acknowledged: true, outcome: 'completed', summary: 'a', reply: 'a' } },
    });
    const write = async (text: string) => {
      const r = await w.alan.call('POST', `/chats/${c.id}/messages`, { as: w.alan.ref, text });
      expect(r.status).toBeLessThan(300);
      const { id } = w.db.get<{ id: string }>(
        'SELECT agent_id AS id FROM runs WHERE task_id = ? ORDER BY rowid DESC LIMIT 1',
        c.taskId,
      )!;
      return id;
    };
    await w.report(w.core, limited);
    expect(await write('And now?')).toBe(w.core.ref.id);
    // Reported here it moves the chat at once.
    await w.report(w.lab, limited);
    expect(await w.assignee(c.taskId)).toBe(t.ref.id);
  });

  it('the AI that a chat comes back to', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    const t = await third(w);
    const ends = async (who: typeof w.lab, how: object) => {
      const { run } = (
        await who.call<{ run: Run }>('POST', '/runs/claim', {
          ...{ as: who.ref, workerId: 'w1', leaseSeconds: 60 },
        })
      ).data;
      expect(run.chatId).toBe(c.id);
      const done = await who.call<Run>('POST', `/runs/${run.id}/complete`, {
        ...{ as: who.ref, leaseToken: run.lease!.token, ...how },
      });
      expect(done.status).toBe(200);
    };
    // The limit takes it from the first one here, and the other one answers.
    await ends(w.lab, { outcome: 'failed', errorKind: 'usage_limit', message: 'limit reached' });
    await ends(t.lab, {
      outcome: 'succeeded',
      result: { output: { acknowledged: true, outcome: 'completed', summary: 'a', reply: 'a' } },
    });
    expect(await w.assignee(c.taskId)).toBe(t.ref.id);
    // It has room here again, and then none in the other project.
    await w.report(w.lab, { ...room, allowed: true });
    await w.report(w.core, limited);
    const text = 'And now?';
    await w.alan.call('POST', `/chats/${c.id}/messages`, { as: w.alan.ref, text });
    expect(await w.assignee(c.taskId)).toBe(w.core.ref.id);
  });

  it('when a chat that waits goes on, and with whom', async () => {
    const w = await world();
    const c = await chat(w, 'lab');
    w.db.run(
      `UPDATE runs SET status = 'paused', doc = json_set(doc, '$.status', 'paused',
         '$.pause', json('{"kind":"usage_limit","reason":"limit"}')) WHERE task_id = ?`,
      c.taskId,
    );
    const goesOn = async () =>
      (
        await w.alan.call<{
          chat: { status: { continues?: { agentId: string; at: string | null } } };
        }>('GET', `/chats/${c.id}`)
      ).data.chat.status.continues;
    await w.report(w.core, limited);
    expect(await goesOn()).toMatchObject({ agentId: w.core.ref.id, at: null });
    await w.report(w.lab, limited);
    expect(await goesOn()).toMatchObject({ agentId: w.core.ref.id, at: limited.resetsAt });
    // One with room here takes it: that is no wait, whatever is known of it elsewhere.
    const t = await third(w);
    await of({ ref: t.ref, call: t.core.call })({ ...limited, resetsAt: inHours(1) });
    expect(await goesOn()).toBeUndefined();
  });

  it('the AIs that can read the changes of a chat', async () => {
    const w = await world();
    const { id } = w.db.get<{ id: string }>("SELECT id FROM projects WHERE slug = 'lab'")!;
    addRepository(s.app.ctx, id, { name: 'web', defaultBranch: 'main' });
    const made = await w.alan.call<{ chat: { id: string; taskId: string } }>('POST', '/chats', {
      ...{ as: w.alan.ref, project: 'lab', repository: 'web', text: 'Work' },
    });
    const c = made.data.chat;
    const changes = { branch: 'b', commit: 'a'.repeat(40), baseCommit: 'b'.repeat(40) };
    w.db.run(
      `UPDATE runs SET status = 'succeeded', doc = json_set(doc, '$.status', 'succeeded',
         '$.result', json(?)) WHERE task_id = ?`,
      JSON.stringify({ workspace: changes }),
      c.taskId,
    );
    const t = await third(w);
    const reader = async () =>
      (
        await w.alan.call<{ ais: Array<{ id: string; limited: boolean }> }>(
          'GET',
          `/chats/${c.id}/reviewers?as=human:${w.alan.ref.id}`,
        )
      ).data.ais.find((a) => a.id === t.ref.id);
    await of({ ref: t.ref, call: t.core.call })(limited);
    expect(await reader()).toMatchObject({ limited: false });
    await of({ ref: t.ref, call: t.lab.call })(limited);
    expect(await reader()).toMatchObject({ limited: true });
  });

  it('the warning before the limit, and the move at it', async () => {
    const w = await world();
    await w.report(w.core, { usedPercent: 85 });
    // Alan's own reading is for both. One of them has heard of it already.
    expect((await w.report(w.alan, { usedPercent: 86 })).warnedTaskIds).toEqual([w.inLab]);
    await w.report(w.core, limited);
    const near = { windows: [{ kind: 'week', usedPercent: 99, resetsAt: inHours(100) }] };
    const again = await w.report(w.alan, near);
    expect(again).toMatchObject({ warnedTaskIds: [], handoffs: [], usage: { state: 'limited' } });
    expect((await w.report(w.alan, limited)).handoffs.map((h) => h.taskId)).toEqual([w.inLab]);
  });

  it('a refusal there does not hide a warning here', async () => {
    const w = await world();
    // Nobody can take over, so the task in `core` stays in hand.
    await of(w.spare)(limited);
    await w.report(w.core, limited);
    const near = { windows: [{ kind: 'week', usedPercent: 99, resetsAt: inHours(100) }] };
    expect((await w.report(w.alan, near)).warnedTaskIds).toEqual([w.inLab]);
  });

  it('a reading moves nothing while the refusal stands, also once somebody could take it', async () => {
    const w = await world();
    await of(w.spare)(limited);
    await w.report(w.core, limited);
    const t = await third(w);
    expect((await w.report(w.core, room)).handoffs).toEqual([]);
    expect(await w.assignee(w.inCore)).toBe(w.core.ref.id);
    await w.report(w.core, limited);
    expect(await w.assignee(w.inCore)).toBe(t.ref.id);
  });
});

/** It stays as it was read, with the time it ended, so that it can be shown as reset. */
describe('a window that has reset', () => {
  const H = 3_600_000;
  const setup = async () => {
    const start = Date.now();
    let t = start;
    const w = await world(() => new Date(t));
    const window = (kind: string, usedPercent: number, h: number) => ({
      ...{ kind, usedPercent, resetsAt: new Date(start + h * H).toISOString() },
    });
    const { id } = w.db.get<{ id: string }>("SELECT id FROM projects WHERE slug = 'lab'")!;
    return {
      ...{ w, window },
      five: window('five_hour', 99, 2),
      week: window('week', 10, 50),
      pass: (h: number) => (t += h * H + 1),
      inLab: () => usageIn(s.app.ctx, w.core.ref.id, id),
    };
  };

  it('is still shown in the project, and holds up no work of an objective there', async () => {
    const { w, five, week, pass, inLab } = await setup();
    const { claim } = await objectiveInLab(w);
    await w.report(w.lab, { windows: [five, week] });
    expect(await claim()).toBeNull();
    pass(2);
    expect(inLab()).toMatchObject({ state: 'ok', usedPercent: 10, windows: [five, week] });
    // A report that knows only the week, as Claude Code's while it works.
    const more = { ...week, usedPercent: 12 };
    await w.report(w.lab, { windows: [more] });
    expect(inLab()).toMatchObject({
      ...{ state: 'ok', usedPercent: 12, resetsAt: week.resetsAt, windows: [more, five] },
    });
    const run = (await claim())!;
    expect(run).toMatchObject({ mode: 'plan', status: 'running' });
    // Nor does one that comes while it works stop it.
    await w.report(w.lab, { windows: [{ ...week, usedPercent: 13 }] });
    const beat = await w.lab.call<{ limitReached?: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
      ...{ as: w.core.ref, leaseToken: run.lease!.token, leaseSeconds: 60 },
    });
    expect(beat).toMatchObject({ status: 200 });
    expect(beat.data.limitReached).toBeUndefined();
  });

  it('moves no task, and does not hide the next warning', async () => {
    const { w, window, five, week, pass } = await setup();
    // Nobody can take the task over at the limit.
    reportUsage(s.app.ctx, w.spare.ref.id, { windows: [window('week', 100, 100)] });
    await w.report(w.lab, { windows: [five, week] });
    expect(await w.assignee(w.inLab)).toBe(w.core.ref.id);
    pass(2);
    await third(w);
    const quiet = await w.report(w.lab, { windows: [{ ...week, usedPercent: 12 }] });
    expect(quiet).toMatchObject({ handoffs: [], warnedTaskIds: [] });
    expect(await w.assignee(w.inLab)).toBe(w.core.ref.id);
    const near = await w.report(w.lab, { windows: [window('five_hour', 85, 7)] });
    expect(near).toMatchObject({ handoffs: [], warnedTaskIds: [w.inLab] });
  });
});

/** A limit without an end is over once an answer that began after it is given: by order, not by time. */
describe.each([
  ['in the same millisecond', 0],
  ['after the clock was set back', -60_000],
  ['later', 5],
])('a limit whose end nobody knows, and an answer %s', (_, step) => {
  /** Alan asks for something else by hand in `lab`, which goes through to the provider. */
  const setup = async () => {
    let t = Date.now();
    const w = await world(() => new Date(t));
    const { claim, maker } = await objectiveInLab(w);
    // Nobody can take the task over.
    for (const { ref } of [w.spare, maker])
      reportUsage(s.app.ctx, ref.id, { limited: true, resetsAt: inHours(3) });
    const plan = async () =>
      (await w.lab.call<Run[]>('GET', '/runs?project=lab')).data.find((r) => r.mode === 'plan')!;
    const begin = async () => {
      // A new task: the times within one never go back, whatever the clock does.
      const task = await w.alan.call('POST', '/tasks', {
        ...{ project: 'lab', as: w.alan.ref, title: 'By hand', assignee: w.core.ref },
      });
      const asked = await w.alan.call<Run>('POST', '/runs', {
        ...{ as: w.alan.ref, taskId: task.data.id, agent: w.core.ref, instructions: 'Try it.' },
      });
      // The objective has its own run in the queue, which was there before.
      w.db.run("UPDATE runs SET run_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", asked.data.id);
      const run = (await claim())!;
      expect(run.id).toBe(asked.data.id);
      return run;
    };
    const succeed = async (run: Run) => {
      const done = await w.lab.call<Run>('POST', `/runs/${run.id}/complete`, {
        ...{ as: w.core.ref, leaseToken: run.lease!.token, outcome: 'succeeded' },
      });
      expect(done).toMatchObject({ status: 200, data: { status: 'succeeded' } });
    };
    const say = {
      here: (body: object = { limited: true }) => w.report(w.lab, body),
      'for all': async (body: object = { limited: true }) => {
        reportUsage(s.app.ctx, w.core.ref.id, body);
      },
    };
    return {
      ...{ w, claim, plan, begin, succeed, say },
      passes: () => void (t += step),
      later: (ms: number) => void (t += ms),
      shown: () => currentUsage(s.app.ctx, w.core.ref.id)?.state,
    };
  };

  it.each(['here', 'for all'] as const)('that began after it was reported %s', async (where) => {
    const x = await setup();
    await x.say[where]();
    expect(await x.claim()).toBeNull();
    expect(await x.plan()).toMatchObject({ status: 'paused', pause: { kind: 'usage_limit' } });
    x.passes();
    await x.succeed(await x.begin());
    expect(x.shown()).toBe('ok');
    expect(await x.claim()).toMatchObject({ id: (await x.plan()).id, status: 'running' });
  });

  it.each(['here', 'for all'] as const)('that began before it was reported %s', async (where) => {
    const x = await setup();
    const run = await x.begin();
    x.passes();
    await x.say[where]();
    await x.succeed(run);
    expect(x.shown()).toBe('limited');
    // Past the clock that was set back, and within the hour after which it is tried anyway.
    x.later(120_000);
    expect(await x.claim()).toBeNull();
    expect(await x.plan()).toMatchObject({ status: 'paused', pause: { kind: 'usage_limit' } });
  });

  it('that began before it, and that another worker gave after the first was lost', async () => {
    const x = await setup();
    const run = await x.begin();
    x.passes();
    await x.say.here();
    x.later(121_000);
    const again = (await x.claim('w2'))!;
    expect(again).toMatchObject({ id: run.id, attempts: 2 });
    // It may have been lying on that computer since before the limit.
    await x.succeed(again);
    expect(await x.claim()).toBeNull();
  });

  it('that was saved before it, and only had to be handed in', async () => {
    const x = await setup();
    const run = await x.begin();
    const output = { acknowledged: true, outcome: 'completed', summary: 'Done.' };
    const held = { as: x.w.core.ref, leaseToken: run.lease!.token };
    const saved = await x.w.lab.call('POST', `/runs/${run.id}/heartbeat`, {
      ...{ ...held, leaseSeconds: 60, checkpoint: { step: 1, output } },
    });
    expect(saved.status).toBe(200);
    const failed = await x.w.lab.call<Run>('POST', `/runs/${run.id}/complete`, {
      ...{ ...held, outcome: 'failed', error: { kind: 'transient', message: 'the disk was full' } },
    });
    expect(failed.data.status).toBe('queued');
    x.passes();
    await x.say.here();
    x.later(121_000);
    const again = (await x.claim('w2'))!;
    expect(again).toMatchObject({ id: run.id, attempts: 2, checkpoint: { output } });
    // Nothing was asked of the provider since the limit.
    await x.succeed(again);
    expect(x.shown()).toBe('limited');
    expect(await x.claim()).toBeNull();
  });

  it('that began after it, whatever is read in between that says nothing of a limit', async () => {
    const x = await setup();
    await x.say.here();
    expect(await x.claim()).toBeNull();
    x.passes();
    const run = await x.begin();
    const room = { windows: [{ kind: 'week', usedPercent: 5, resetsAt: inHours(100) }] };
    await x.say.here(room);
    await x.w.report(x.w.core, room);
    expect(x.shown()).toBe('limited');
    await x.succeed(run);
    expect(x.shown()).toBe('ok');
    expect(await x.claim()).toMatchObject({ id: (await x.plan()).id, status: 'running' });
  });

  it('that began after it, but before it was hit again', async () => {
    const x = await setup();
    await x.say.here();
    expect(await x.claim()).toBeNull();
    const run = await x.begin();
    x.passes();
    await x.say.here();
    await x.succeed(run);
    expect(x.shown()).toBe('limited');
    expect(await x.claim()).toBeNull();
  });
});

it('how many reports a run knew of stays on the server', async () => {
  const w = await world();
  await w.report(w.lab, { usedPercent: 5 });
  const { claim } = await objectiveInLab(w);
  const run = (await claim())!;
  expect(run.lease!.token).toBeTruthy();
  const stored = w.db.get<{ doc: string }>('SELECT doc FROM runs WHERE id = ?', run.id)!;
  expect(JSON.parse(stored.doc)).toMatchObject({ knew: 1 });
  const seen = [
    run,
    (await w.alan.call('GET', `/runs/${run.id}`)).data,
    (await w.alan.call<Run[]>('GET', '/runs?project=lab')).data.find((r) => r.id === run.id)!,
    (await w.alan.call('POST', `/runs/${run.id}/pause`, { as: w.alan.ref })).data,
  ];
  for (const r of seen) {
    expect(r.id).toBe(run.id);
    expect(r).not.toHaveProperty('knew');
  }
});

describe('a worker that asks for work with a credential for one project', () => {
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
