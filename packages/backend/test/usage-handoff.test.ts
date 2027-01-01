/** Automatic handoff (1.10.0): when it starts, what it says and who receives it. */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentUsage, Handoff, Message, ReportUsageResponse, Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const P = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});

async function setup() {
  let t = Date.parse('2026-12-23T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
  const ids = await bootstrap(s);
  const claude = ref(ids.claude);
  const codex = ref(ids.codex);
  const human = ref(ids.human);
  const get = async <T>(path: string) => (await s.call<T>('GET', path)).data;
  return {
    claude,
    codex,
    human,
    advance: (ms: number) => (t += ms),
    in: (ms: number) => new Date(t + ms).toISOString(),
    task: async (title = 'Build the thing', more: object = {}) =>
      (
        await s.call<Task>('POST', '/tasks', {
          project: P,
          as: human,
          title,
          assignee: claude,
          ...more,
        })
      ).data,
    report: async (body: object, agent = claude) => {
      const r = await s.call<ReportUsageResponse>('POST', `/agents/${agent.id}/usage`, body);
      expect(r.status).toBe(200);
      return r.data;
    },
    assignee: async (id: string) => (await get<{ task: Task }>(`/tasks/${id}`)).task.assignee,
    handoffs: (id: string) => get<Handoff[]>(`/handoffs?taskId=${id}`),
    messages: async (to: { kind: string; id: string }) =>
      (await get<Message[]>(`/messages?participant=${to.kind}:${to.id}`)).filter(
        (m) => m.from.kind === 'system' && m.to?.id === to.id,
      ),
    register: async (key: string, handle: string, origin = 'test_client') =>
      (
        await s.call<{ agent: { id: string }; session: { id: string } }>(
          'POST',
          '/agents/register',
          {
            agent: { agentKey: key, provider: 'other', displayName: key, origin },
            developer: { handle },
            session: { project: P },
          },
        )
      ).data,
  };
}

describe('automatic handoff', () => {
  it('does nothing below 80%, and asks once for a handoff from 80% on', async () => {
    const x = await setup();
    const t = await x.task();
    expect(await x.report({ usedPercent: 79.9 })).toMatchObject({
      usage: { state: 'ok' },
      warnedTaskIds: [],
      handoffs: [],
    });
    expect(await x.messages(x.claude)).toHaveLength(0);
    expect(await x.report({ usedPercent: 80 })).toMatchObject({
      usage: { state: 'near' },
      warnedTaskIds: [t.id],
      handoffs: [],
    });
    expect((await x.report({ usedPercent: 91 })).warnedTaskIds).toEqual([]);
    const asked = await x.messages(x.claude);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.subject).toContain('Write a handoff now');
    expect(await x.assignee(t.id)).toEqual(x.claude);
  });

  it('hands over at 98% with a document assembled from records, marked as such', async () => {
    const x = await setup();
    const t = await x.task('Add the export', { acceptanceCriteria: ['CSV opens in Excel'] });
    await s.call('PATCH', `/tasks/${t.id}`, {
      as: x.claude,
      state: 'in_progress',
      note: 'writer done, headers next',
    });
    await s.call('POST', '/evidence', {
      project: P,
      as: x.claude,
      taskId: t.id,
      kind: 'commit',
      ref: 'abcdef1234567',
      summary: 'Write rows as CSV',
    });
    await s.call('POST', '/messages', {
      project: P,
      as: x.claude,
      to: x.human,
      kind: 'question',
      subject: 'Comma or semicolon?',
      body: 'Which one?',
      taskId: t.id,
    });
    const r = await x.report({ usedPercent: 98 });
    expect(r.usage.state).toBe('limited');
    expect(r.handoffs).toHaveLength(1);
    expect(r.handoffs[0]).toMatchObject({
      taskId: t.id,
      from: x.claude,
      to: x.codex,
      trigger: 'usage_limit',
      branch: 'feat/x',
      commit: 'abcdef1234567',
      provenance: { source: 'system_derived', reportedBy: { kind: 'system' } },
      remainingWork: ['Check: CSV opens in Excel'],
      openDecisions: ['Unanswered question: Comma or semicolon?'],
    });
    expect(r.handoffs[0]!.progress).toContain('Written by the platform from its records');
    expect(r.handoffs[0]!.completedSteps.join()).toMatch(/writer done.*Write rows as CSV/);
    expect(await x.assignee(t.id)).toEqual(x.codex);
    const got = await x.messages(x.codex);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'handoff', taskId: t.id, delivery: { state: 'queued' } });
    // The receiver is online: the person has nothing to do.
    expect(await x.messages(x.human)).toHaveLength(0);
  });

  it('hands over on a limit error and passes on what the agent wrote itself', async () => {
    const x = await setup();
    const t = await x.task();
    await x.report({ usedPercent: 85 });
    x.advance(60_000);
    const own = await s.call<Handoff>('POST', '/handoffs', {
      as: x.claude,
      taskId: t.id,
      progress: 'Half done.',
      nextAction: 'Finish the second half.',
      openDecisions: ['Name of the flag'],
    });
    expect(own.status).toBe(201);
    const r = await x.report({ limited: true });
    expect(r.handoffs).toHaveLength(1);
    expect(r.handoffs[0]).toMatchObject({
      id: own.data.id,
      progress: 'Half done.',
      openDecisions: ['Name of the flag'],
      to: x.codex,
      provenance: { source: 'agent_reported' },
    });
    expect(await x.handoffs(t.id)).toHaveLength(1);
  });

  it('does not take an old handoff for a current one', async () => {
    const x = await setup();
    const t = await x.task();
    await s.call('POST', '/handoffs', {
      as: x.claude,
      taskId: t.id,
      progress: 'Yesterday.',
      nextAction: 'Start.',
    });
    x.advance(60_000);
    const [h] = (await x.report({ limited: true })).handoffs;
    expect(h!.provenance.source).toBe('system_derived');
  });

  it('hands a task over once per limit, and again after the limit has reset', async () => {
    const x = await setup();
    const t = await x.task();
    await x.report({ limited: true }, x.codex); // nobody to receive it
    const resetsAt = x.in(3_600_000);
    expect((await x.report({ usedPercent: 98, resetsAt })).handoffs).toHaveLength(1);
    expect((await x.report({ usedPercent: 99, resetsAt })).handoffs).toHaveLength(0);
    expect((await x.report({ limited: true, resetsAt })).handoffs).toHaveLength(0);
    expect(await x.handoffs(t.id)).toHaveLength(1);
    x.advance(3_600_001);
    expect((await x.report({ usedPercent: 98 })).handoffs).toHaveLength(1);
  });

  it('keeps the task and tells the person when no other agent is available', async () => {
    const x = await setup();
    const t = await x.task();
    await x.report({ limited: true }, x.codex);
    const [h] = (await x.report({ limited: true })).handoffs;
    expect(h!.to).toBeUndefined();
    expect(await x.assignee(t.id)).toEqual(x.claude);
    const told = await x.messages(x.human);
    expect(told).toHaveLength(1);
    expect(told[0]!.subject).toContain('Nobody to hand over to');
    // Once the other one has room again, the next report passes it on.
    await x.report({ usedPercent: 85 }, x.codex);
    const [again] = (await x.report({ limited: true })).handoffs;
    expect(again).toMatchObject({ id: h!.id, to: x.codex });
    expect(await x.assignee(t.id)).toEqual(x.codex);
  });

  it("never picks another person's agent, nor a real agent's work for a test one", async () => {
    const x = await setup();
    const t = await x.task();
    await x.register('sam:agent', 'sam');
    await x.register('alan:live', 'alan', 'live');
    await x.report({ limited: true }, x.codex);
    expect((await x.report({ limited: true })).handoffs[0]!.to).toBeUndefined();
    expect(await x.assignee(t.id)).toEqual(x.claude);
  });

  it('prefers a connected agent over one seen earlier, and says when none is online', async () => {
    const x = await setup();
    x.advance(3_600_000); // claude and codex are offline by now
    const fresh = await x.register('alan:fresh', 'alan');
    const t = await x.task();
    expect((await x.report({ limited: true })).handoffs[0]!.to!.id).toBe(fresh.agent.id);
    expect(await x.messages(x.human)).toHaveLength(0);
    // Now the only one left with room is offline.
    const [h] = (await x.report({ limited: true }, { kind: 'agent', id: fresh.agent.id })).handoffs;
    expect(h).toMatchObject({ taskId: t.id, to: x.codex });
    expect((await x.messages(x.human))[0]!.subject).toContain('receiver not online');
  });

  it('moves every task in hand, but not one that waits for a reviewer', async () => {
    const x = await setup();
    const a = await x.task('A');
    const b = await x.task('B');
    const reviewed = await x.task('C');
    for (const state of ['in_progress', 'review_requested'])
      await s.call('PATCH', `/tasks/${reviewed.id}`, { as: x.claude, state });
    await s.call('PATCH', `/tasks/${b.id}`, {
      as: x.claude,
      state: 'blocked',
      blockedReason: 'no API key',
    });
    const r = await x.report({ limited: true });
    expect(r.handoffs.map((h) => h.taskId).sort()).toEqual([a.id, b.id].sort());
    expect(r.handoffs.find((h) => h.taskId === b.id)!.knownIssues).toEqual(['Blocked: no API key']);
    expect(await x.assignee(reviewed.id)).toEqual(x.claude);
  });

  it('treats a limit in a managed run as the agent’s, ends that run and leaves short waits', async () => {
    const x = await setup();
    const t = await x.task();
    const attempt = async (retryAfterSeconds: number) => {
      const { run } = (
        await s.call<{ run: Run }>('POST', '/runs/claim', {
          as: x.claude,
          workerId: 'w',
          leaseSeconds: 60,
        })
      ).data;
      return (
        await s.call<Run>('POST', `/runs/${run.id}/complete`, {
          as: x.claude,
          leaseToken: run.lease!.token,
          outcome: 'failed',
          errorKind: 'usage_limit',
          retryAfterSeconds,
        })
      ).data;
    };
    await s.call('POST', '/runs', { as: x.human, taskId: t.id, agent: x.claude });
    expect((await attempt(60)).status).toBe('paused');
    expect(await x.assignee(t.id)).toEqual(x.claude);
    x.advance(61_000);
    const run = await attempt(7200);
    expect(await x.assignee(t.id)).toEqual(x.codex);
    expect((await s.call<Run>('GET', `/runs/${run.id}`)).data.status).toBe('cancelled');
  });

  it('requests a run, for the owner to approve, when the receiver is a managed agent', async () => {
    const x = await setup();
    const t = await x.task();
    await x.report({ limited: true }, x.codex);
    const managed = (
      await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
        agent: {
          agentKey: 'alan:worker',
          provider: 'codex',
          displayName: 'Worker',
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'alan' },
        session: { project: P },
      })
    ).data.agent.id;
    await x.report({ limited: true });
    const runs = (await s.call<Run[]>('GET', `/runs?project=${P}`)).data;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      taskId: t.id,
      agent: { id: managed },
      status: 'awaiting_approval',
    });
  });

  it('knows each window: a full 5 hours ends, a week goes on, and one report may know only one', async () => {
    const x = await setup();
    const w = (kind: string, usedPercent: number, ms: number) => ({
      kind,
      usedPercent,
      resetsAt: x.in(ms),
    });
    const H = 3_600_000;
    const week = w('week', 98, 50 * H);
    expect((await x.report({ windows: [w('five_hour', 0, 5 * H), week] })).usage).toMatchObject({
      state: 'near',
      usedPercent: 98,
    });
    const full = (await x.report({ windows: [w('five_hour', 98, 2 * H)] })).usage;
    expect(full).toMatchObject({ state: 'limited', resetsAt: x.in(2 * H) });
    expect(full.windows).toHaveLength(2);
    // After the reset only the week is left, and it still has room.
    x.advance(2 * H + 1);
    const { data } = await s.call<{ usage: AgentUsage }>('POST', `/agents/${x.claude.id}/usage`, {
      windows: [w('five_hour', 1, 5 * H)],
    });
    expect(data.usage).toMatchObject({ state: 'near', usedPercent: 98 });
    expect((await x.report({ windows: [], allowed: false })).usage.state).toBe('limited');
  });

  it('a new reading replaces a limit that was not one', async () => {
    const x = await setup();
    await x.report({ limited: true, resetsAt: x.in(90 * 3_600_000) });
    const windows = [{ kind: 'week', usedPercent: 98, resetsAt: x.in(90 * 3_600_000) }];
    expect((await x.report({ windows, allowed: true })).usage.state).toBe('near');
  });

  it('keeps the limits of single models, and lets them decide nothing (1.29.0)', async () => {
    const x = await setup();
    const windows = [{ kind: 'week', usedPercent: 10, resetsAt: x.in(100 * 3_600_000) }];
    const model = (name: string, usedPercent: number, ms: number) => ({
      ...{ kind: 'week', usedPercent, resetsAt: x.in(ms) },
      model: name,
    });
    const task = await x.task();
    const first = await x.report({
      windows,
      models: [model('opus', 100, 3_600_000), model('fable', 40, 100 * 3_600_000)],
    });
    // A model at its limit hands nothing over: the plan has room.
    expect(first.usage).toMatchObject({ state: 'ok', usedPercent: 10 });
    expect(first.handoffs).toEqual([]);
    expect((await x.assignee(task.id))?.id).toBe(x.claude.id);
    // A later reading knows one of them: the other stays until it resets.
    const later = (await x.report({ windows, models: [model('fable', 55, 100 * 3_600_000)] }))
      .usage;
    expect(later.models?.map((m) => [m.model, m.usedPercent])).toEqual([
      ['fable', 55],
      ['opus', 100],
    ]);
    x.advance(2 * 3_600_000);
    expect((await x.report({ windows })).usage.models?.map((m) => m.model)).toEqual(['fable']);
  });

  it('keeps a refusal though a reading shows room, until its time is over (1.27.0)', async () => {
    const x = await setup();
    const H = 3_600_000;
    // Its service refused and did not say until when: five hours are assumed.
    expect((await x.report({ limited: true })).usage).toMatchObject({ state: 'limited' });
    const windows = [{ kind: 'week', usedPercent: 0, resetsAt: x.in(100 * H) }];
    // The week has room. What was hit is not in the reading, so it does not end the limit.
    for (const after of [H, H]) {
      x.advance(after);
      const { usage } = await x.report({ windows });
      expect(usage).toMatchObject({ state: 'limited', refused: true, resetsAt: null });
      expect(usage.windows).toHaveLength(1);
    }
    // Readings did not move its end either.
    x.advance(3 * H + 1);
    expect((await x.report({ windows })).usage).toMatchObject({ state: 'ok', usedPercent: 0 });
    // A reading that says outright that work is allowed ends it at once.
    await x.report({ limited: true });
    expect((await x.report({ windows, allowed: true })).usage.state).toBe('ok');
  });

  it('ignores a reading whose reset time has passed: it is about the previous window', async () => {
    const x = await setup();
    const t = await x.task();
    const old = { usedPercent: 97, resetsAt: x.in(-1000), source: 'observed' };
    for (const agent of [x.claude, x.codex, x.claude]) {
      expect(await x.report(old, agent)).toMatchObject({ usage: { state: 'ok' }, handoffs: [] });
      x.advance(1000);
    }
    expect(await x.assignee(t.id)).toEqual(x.claude);
    expect(await x.messages(x.human)).toHaveLength(0);
    // Nor does it end a limit that is still running.
    await x.report({ limited: true, resetsAt: x.in(3_600_000) }, x.codex);
    expect((await x.report(old, x.codex)).usage.state).toBe('limited');
  });

  it('counts each window for itself: one that has reset says nothing, the others still do', async () => {
    const x = await setup();
    const t = await x.task();
    const H = 3_600_000;
    const w = (kind: string, usedPercent: number, ms: number) => ({
      ...{ kind, usedPercent, resetsAt: x.in(ms) },
    });
    // The full five hours are over. A status line repeats them, with their reset time on top.
    const week = w('week', 85, 50 * H);
    const old = {
      windows: [w('five_hour', 99, -1000), week],
      usedPercent: 99,
      resetsAt: x.in(-1000),
    };
    const r = await x.report(old);
    expect(r).toMatchObject({ usage: { state: 'near', usedPercent: 85 }, handoffs: [] });
    expect(r.usage.windows).toEqual([week]);
    // A refusal belonged to the window that is over, not to the week.
    const refused = await x.report({ ...old, allowed: false });
    expect(refused).toMatchObject({ usage: { state: 'near' }, handoffs: [] });
    // Nothing but old windows says nothing, and does not end a limit that is still running.
    const only = { windows: [w('five_hour', 99, -1000)], allowed: false };
    expect((await x.report(only, x.codex)).usage.state).toBe('ok');
    await x.report({ windows: [w('five_hour', 99, H)] }, x.codex);
    expect((await x.report({ windows: [w('five_hour', 3, -1000)] }, x.codex)).usage.state).toBe(
      'limited',
    );
    expect(await x.assignee(t.id)).toEqual(x.claude);
  });

  it('keeps a window that has reset as it was read, for whoever shows it, and counts it no more', async () => {
    const x = await setup();
    const H = 3_600_000;
    const w = (kind: string, usedPercent: number, ms: number) => ({
      ...{ kind, usedPercent, resetsAt: x.in(ms) },
    });
    const [now, week] = [w('five_hour', 99, 2 * H), w('week', 10, 50 * H)];
    expect((await x.report({ windows: [now, week] })).usage.state).toBe('limited');
    // As the pop-over beside the name reads it.
    type Options = { ais: { id: string; usage: AgentUsage | null }[] };
    const read = async () =>
      (await s.call<Options>('GET', `/chats/options?as=human:${x.human.id}`)).data.ais.find(
        (a) => a.id === x.claude.id,
      )?.usage;
    x.advance(2 * H + 1);
    // The limit is over. The five hours are still a limit of this plan, with the time they ended.
    expect(await read()).toMatchObject({ state: 'ok', usedPercent: 10, windows: [now, week] });
    // A report that knows only the week, as Claude Code's while it works.
    const more = { ...week, usedPercent: 12 };
    const r = await x.report({ windows: [more] });
    expect(r.usage).toMatchObject({ state: 'ok', usedPercent: 12, windows: [more, now] });
    // A new reading of it takes its place.
    const next = w('five_hour', 3, 5 * H);
    expect((await x.report({ windows: [next] })).usage.windows).toEqual([next, more]);
  });

  it('does not make the first agent an independent reviewer of what it began', async () => {
    const x = await setup();
    const t = await x.task();
    const commit = (as: object, sha: string) =>
      s.call('POST', '/evidence', {
        ...{ project: P, as, taskId: t.id, kind: 'commit', ref: sha.repeat(40), summary: 'c' },
      });
    const review = (as: object, reviewer: object, sha: string) =>
      s.call('POST', '/reviews', {
        ...{ project: P, as, taskId: t.id, reviewer, commit: sha.repeat(40), requirements: 'r' },
      });
    await commit(x.claude, 'a');
    x.advance(1000);
    await x.report({ limited: true });
    await commit(x.codex, 'b');
    const own = await review(x.codex, x.claude, 'b');
    expect(own.status).toBe(400);
    expect(own.error!.message).toContain('independent');
    // Somebody who did not work on it still can.
    const other = await x.register('alan:third', 'alan');
    expect((await review(x.codex, { kind: 'agent', id: other.agent.id }, 'b')).status).toBe(201);
  });

  it('keeps a history of changes, not of every report, and refuses an empty one', async () => {
    const x = await setup();
    for (const usedPercent of [10.1, 10.4, 10.9, 11, 82])
      await x.report({ usedPercent, source: 'observed' });
    const log = (await s.call<AgentUsage[]>('GET', `/agents/${x.claude.id}/usage`)).data;
    expect(log.map((u) => u.usedPercent)).toEqual([82, 11, 10.9]);
    expect((await s.call('POST', `/agents/${x.claude.id}/usage`, {})).status).toBe(400);
    expect(
      (await s.call('POST', `/agents/${x.claude.id}/usage`, { usedPercent: 101 })).status,
    ).toBe(400);
  });
});

describe('work in a repository by managed agents', () => {
  const REPO = 'agent-platform-ycs';
  const HOURS = 7200;
  /** claude implements under the owner's policy; a managed agent reviews. codex is at its limit. */
  async function loop() {
    const x = await setup();
    const managed = async (key: string) => {
      const r = await s.call<{ agent: { id: string } }>('POST', '/agents/register', {
        agent: {
          ...{ agentKey: key, provider: 'codex', displayName: key, origin: 'test_client' },
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'alan' },
        session: { project: P },
      });
      return { kind: 'agent' as const, id: r.data.agent.id };
    };
    const policy = async (of: { id: string }, reviewer: object) => {
      const r = await s.call('PUT', `/agents/${of.id}/autonomy`, {
        ...{ as: x.human, project: P, repository: REPO, reviewer, scope: ['src/'], test: 'unit' },
      });
      expect(r.status).toBe(200);
    };
    const reviewer = await managed('alan:reviewer');
    await policy(x.claude, reviewer);
    await x.report({ limited: true }, x.codex);
    const t = await x.task();
    const begin = async () => {
      const r = await s.call('POST', '/runs', {
        ...{ as: x.human, taskId: t.id, agent: x.claude, mode: 'implement' },
        workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
      });
      expect(r.status).toBe(201);
      const { run } = (
        await s.call<{ run: Run }>('POST', '/runs/claim', {
          ...{ as: x.claude, workerId: 'w', leaseSeconds: 60 },
        })
      ).data;
      return run;
    };
    const fail = (run: Run, more: object) =>
      s.call<Run>('POST', `/runs/${run.id}/complete`, {
        ...{ as: x.claude, leaseToken: run.lease!.token, outcome: 'failed', ...more },
      });
    const runs = async () => (await s.call<Run[]>('GET', `/runs?project=${P}`)).data;
    return { ...x, t, reviewer, managed, policy, begin, fail, runs };
  }

  it.each(['usage_limit', 'rate_limit'])(
    'keeps the task and the run that resumes after a %s',
    async (errorKind) => {
      const x = await loop();
      const run = await x.begin();
      await x.fail(run, { errorKind, retryAfterSeconds: HOURS });
      expect(await x.assignee(x.t.id)).toEqual(x.claude);
      expect(await x.handoffs(x.t.id)).toEqual([]);
      expect(await x.runs()).toHaveLength(1);
      expect(await x.messages(x.human)).toHaveLength(0);
      x.advance(HOURS * 1000 + 1000);
      const again = await s.call<{ run: Run | null }>('POST', '/runs/claim', {
        ...{ as: x.claude, workerId: 'w', leaseSeconds: 60 },
      });
      expect(again.data.run?.id).toBe(run.id);
    },
  );

  it('keeps a run in progress when the agent itself reports the limit', async () => {
    const x = await loop();
    const run = await x.begin();
    expect((await x.report({ limited: true })).handoffs).toEqual([]);
    expect((await x.runs()).map((r) => [r.id, r.status])).toEqual([[run.id, 'running']]);
  });

  it('tells the owner, once, when nobody knows when the run can go on', async () => {
    const x = await loop();
    const run = await x.begin();
    await x.fail(run, { errorKind: 'usage_limit' });
    expect(await x.assignee(x.t.id)).toEqual(x.claude);
    const subjects = async () => (await x.messages(x.human)).map((m) => m.subject);
    const once = [`Paused at a usage limit: ${x.t.title}`];
    expect(await subjects()).toEqual(once);
    // It is tried again every hour (1.17.0). That it is still over is no news.
    x.advance(3_600_000 + 1000);
    const again = await s.call<{ run: Run | null }>('POST', '/runs/claim', {
      ...{ as: x.claude, workerId: 'w', leaseSeconds: 60 },
    });
    expect(again.data.run?.id).toBe(run.id);
    await x.fail(again.data.run!, { errorKind: 'usage_limit' });
    expect(await x.assignee(x.t.id)).toEqual(x.claude);
    expect(await subjects()).toEqual(once);
  });

  it('leaves a loop that stopped for the owner to the owner', async () => {
    const x = await loop();
    await x.fail(await x.begin(), { errorKind: 'forbidden' });
    const state = async () =>
      (await s.call<{ task: Task }>('GET', `/tasks/${x.t.id}`)).data.task.state;
    expect(await state()).toBe('blocked');
    expect((await x.report({ limited: true })).handoffs).toEqual([]);
    expect(await state()).toBe('blocked');
  });

  it('never picks the reviewer, nor a managed agent that has no repository', async () => {
    const x = await loop();
    await x.managed('alan:text-only');
    const [h] = (await x.report({ limited: true })).handoffs;
    expect(h!.to).toBeUndefined();
    expect((await x.messages(x.human))[0]!.subject).toContain('Nobody to hand over to');
    expect(await x.runs()).toEqual([]);
  });

  it('never picks the reviewer, also when it has a policy and a repository of its own', async () => {
    const x = await loop();
    await x.policy(x.reviewer, await x.managed('alan:another'));
    expect((await x.report({ limited: true })).handoffs[0]!.to).toBeUndefined();
  });

  it('never picks an agent whose own reviewer would be the one that ran out', async () => {
    const x = await loop();
    await x.policy(await x.managed('alan:second'), x.claude);
    expect((await x.report({ limited: true })).handoffs[0]!.to).toBeUndefined();
  });

  it('remembers both rules when the work was passed on before', async () => {
    const x = await loop();
    await x.report({ usedPercent: 1 }, x.codex);
    expect((await x.report({ limited: true })).handoffs[0]!.to).toEqual(x.codex);
    // Left are the reviewer of the first agent, which could work here itself under its own policy,
    // and an agent that the first one would review.
    await x.policy(x.reviewer, await x.managed('alan:another'));
    await x.policy(await x.managed('alan:second'), x.claude);
    x.advance(1000);
    expect((await x.report({ limited: true }, x.codex)).handoffs[0]!.to).toBeUndefined();
    expect(await x.assignee(x.t.id)).toEqual(x.codex);
    expect(await x.runs()).toEqual([]);
  });

  it('remembers them too when a person passed the work on by hand', async () => {
    const x = await loop();
    const begin = await s.call('PATCH', `/tasks/${x.t.id}`, { as: x.claude, state: 'in_progress' });
    expect(begin.status).toBe(200);
    await x.report({ usedPercent: 1 }, x.codex);
    const given = { as: x.human, assignee: x.codex };
    expect((await s.call('POST', `/tasks/${x.t.id}/assign`, given)).status).toBe(200);
    await x.report({ limited: true });
    await x.policy(x.reviewer, await x.managed('alan:another'));
    await x.policy(await x.managed('alan:second'), x.claude);
    x.advance(1000);
    expect((await x.report({ limited: true }, x.codex)).handoffs[0]!.to).toBeUndefined();
    expect(await x.assignee(x.t.id)).toEqual(x.codex);
  });

  it('asks the owner for a repository run when the receiver has a policy of its own', async () => {
    const x = await loop();
    const second = await x.managed('alan:second');
    await x.policy(second, x.reviewer);
    expect((await x.report({ limited: true })).handoffs[0]!.to).toEqual(second);
    expect(await x.runs()).toMatchObject([
      {
        ...{ agent: second, mode: 'implement', status: 'awaiting_approval' },
        workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
      },
    ]);
  });
});
