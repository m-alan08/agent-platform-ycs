/**
 * A server shared by two people (auth required, managed runs on): Alan with an implementer, a
 * reviewer and a policy, and Maya, an ordinary member of the same project with agents of her own.
 * Workers are played over HTTP; no provider is called.
 */
import { expect } from 'vitest';
import type { Message, ObjectiveDetail, Run, TaskDetail } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { startServer } from './helpers';

export const REPO = 'core';
export const sha = (c: string) => c.repeat(40);
export type Ref = { kind: 'human' | 'agent'; id: string };
type Outcome = 'succeeded' | 'failed' | 'cancelled';

export async function loopWorld() {
  let t = Date.parse('2026-12-24T09:00:00Z');
  let step = 1000;
  const s = await startServer(undefined, () => new Date((t += step)), {
    ...{ auth: 'required', managedRuns: 'on' },
  });
  const { db } = s.app;
  const now = new Date(t).toISOString();
  const as = (token: string) => ({
    call: <T = { id: string }>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
  });
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
  const person = (handle: string) => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      ...[id, handle],
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
    );
    addMember(db, ws.id, id, 'member', now);
    const { token } = issueCredential(db, {
      ...{ kind: 'human' as const, workspaceId: ws.id, developerId: id, label: 't', nowIso: now },
    });
    return { handle, ref: { kind: 'human', id } as Ref, ...as(token) };
  };
  const alan = person('alan');
  const maya = person('maya');
  await alan.call('POST', '/projects', {
    ...{ slug: 'core', name: 'Core', repositories: [{ name: REPO }] },
  });
  await alan.call('POST', '/projects/core/access', { developer: 'maya' });
  const agent = async (who: typeof alan, key: string) => {
    const r = await who.call<{
      agent: { id: string };
      session: { id: string };
      credential: { token: string };
    }>('POST', '/agents/register', {
      agent: {
        ...{ agentKey: key, provider: 'codex', displayName: key, origin: 'test_client' },
        capabilities: ['managed_runs'],
      },
      developer: { handle: who.handle },
      session: { project: 'core', repository: REPO },
    });
    expect(r.status).toBe(201);
    const ref = { kind: 'agent', id: r.data.agent.id } as Ref;
    return { ref, session: r.data.session.id, ...as(r.data.credential.token) };
  };
  const impl = await agent(alan, 'alan:impl');
  const rev = await agent(alan, 'alan:rev');
  const mimpl = await agent(maya, 'maya:impl');
  const mrev = await agent(maya, 'maya:rev');
  type Person = typeof alan;
  type Bot = typeof impl;

  const policy = async (who: Person, implementer: Bot, reviewer: Bot, change: object = {}) => {
    const res = await who.call('PUT', `/agents/${implementer.ref.id}/autonomy`, {
      ...{ as: who.ref, reviewer: reviewer.ref, project: 'core', repository: REPO },
      ...{ scope: ['src/'], test: 'unit', ...change },
    });
    expect(res.status).toBe(200);
  };
  await policy(alan, impl, rev);

  const claim = async (who: Bot, leaseSeconds = 600) =>
    (
      await who.call<{ run: Run | null }>('POST', '/runs/claim', {
        ...{ as: who.ref, workerId: `w-${who.ref.id}`, leaseSeconds },
      })
    ).data.run;
  const complete = (who: Bot, r: Run, result: object, outcome: Outcome = 'succeeded') =>
    who.call<Run>('POST', `/runs/${r.id}/complete`, {
      ...{ as: who.ref, leaseToken: r.lease!.token, outcome, result },
    });
  const runs = async () => (await alan.call<Run[]>('GET', '/runs?project=core')).data;
  const task = async (id: string) => (await alan.call<TaskDetail>('GET', `/tasks/${id}`)).data;
  /** What the platform told Alan, oldest first. */
  const told = async () =>
    (await alan.call<Message[]>('GET', '/messages?project=core')).data
      .filter((m) => m.to?.id === alan.ref.id && m.from.kind === 'system')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  /** Alan's objective, up to the plan run his reviewer holds as the planner. */
  const planning = async (limits: object = {}) => {
    const o = await alan.call('POST', '/objectives', {
      ...{ as: alan.ref, project: 'core', title: 'Helpers', description: 'Add helpers.' },
      ...{ planner: rev.ref, limits },
    });
    expect(o.status).toBe(201);
    const detail = async () =>
      (await alan.call<ObjectiveDetail>('GET', `/objectives/${o.data.id}`)).data;
    return { id: o.data.id, run: (await claim(rev))!, detail };
  };
  const planned = (key: string, change: object = {}) => ({
    ...{ key, title: `Task ${key}`, description: `Planned work ${key}.`, dependsOn: [] },
    ...{ acceptanceCriteria: ['unit passes'], assignee: impl.ref.id, scope: [`src/${key}.js`] },
    ...change,
  });
  const plan = (run: Run, tasks: object[]) =>
    complete(rev, run, {
      provider: 'simulated',
      output: {
        ...{ acknowledged: true, outcome: 'completed', summary: 'planned', plan: { tasks } },
      },
    });
  /** An objective whose plan was accepted: tasks `a` and `b`, `b` after `a` when `dependent`. */
  const objective = async (limits: object = {}, dependent = false) => {
    const o = await planning(limits);
    const b = planned('b', dependent ? { dependsOn: ['a'] } : {});
    expect((await plan(o.run, [planned('a'), b])).status).toBe(200);
    const [a, second] = (await o.detail()).objective.tasks.map((e) => e.taskId);
    return { ...o, a: a!, b: second! };
  };

  /** What a run reports that made `commit` and ran the policy's test on it. */
  const made = (file: string, commit: string, run: string, exitCode = 0) => ({
    provider: 'simulated',
    output: { acknowledged: true, outcome: 'completed', summary: 'done' },
    workspace: {
      ...{ baseCommit: sha('0'), commit, branch: `ycs/${run}`, diffStat: '', scopeViolations: [] },
      changedFiles: [file],
      protectedCheck: { checked: 1, hits: [], hitsTotal: 0 },
      test: { name: 'unit', command: 'x', exitCode, durationMs: 1, outputTail: '' },
    },
  });
  /** The implementer finishes the run it gets next. */
  const implement = async (file: string, commit: string, exitCode = 0) => {
    const r = (await claim(impl))!;
    expect(r.mode).toBe('implement');
    await impl.call('PATCH', `/tasks/${r.taskId}`, {
      ...{ as: impl.ref, state: 'in_progress', via: 'worker' },
    });
    expect((await complete(impl, r, made(file, commit, r.id, exitCode))).data.status).toBe(
      'succeeded',
    );
    return r;
  };
  /** The reviewer answers the review it gets next. */
  const verdict = async (v: 'approve' | 'request_changes') => {
    const r = (await claim(rev))!;
    expect(r.mode).toBe('review');
    const id = r.workspace!.reviewRequestId!;
    const res = await rev.call('POST', `/reviews/${id}/results`, {
      ...{ as: rev.ref, verdict: v, summary: v, via: 'worker' },
      findings: v === 'approve' ? [] : [{ severity: 'major', summary: 'Wrong.' }],
    });
    expect(res.status).toBe(201);
    await complete(rev, r, {
      ...{ provider: 'simulated' },
      output: { acknowledged: true, outcome: 'completed', summary: v },
    });
    return id;
  };
  /** Every run that is not over, as `<task title>:<mode>:<status>`. */
  const open = async () => {
    const out: string[] = [];
    for (const r of await runs())
      if (!['succeeded', 'failed', 'cancelled'].includes(r.status))
        out.push(`${(await task(r.taskId)).task.title}:${r.mode ?? 'task'}:${r.status}`);
    return out.sort();
  };
  return {
    ...{ s, db, alan, maya, impl, rev, mimpl, mrev, policy, claim, complete, runs, task, told },
    ...{ planning, planned, plan, objective, made, implement, verdict, open },
    /** Moves the server's clock. */
    later: (ms: number) => void (t += ms),
    /** From now on it stands still. */
    freeze: () => void (step = 0),
    close: async () => {
      await s.close().catch(() => {});
      s.cleanup();
    },
  };
}
export type LoopWorld = Awaited<ReturnType<typeof loopWorld>>;
