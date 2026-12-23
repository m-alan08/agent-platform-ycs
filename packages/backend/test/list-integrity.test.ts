import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ActivityEvent,
  type AgentSummary,
  type CoordinationSignal,
  type InboxResponse,
  type Message,
  type Overview,
  type ProjectContext,
  type Task,
  type TaskDetail,
  newId,
} from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const PROJECT = 'agent-platform-ycs';

describe('lists, ordering and expiry', () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  let who: Awaited<ReturnType<typeof bootstrap>>;
  let clock: number;

  beforeEach(async () => {
    clock = Date.parse('2026-12-01T12:00:00.000Z');
    s = await startServer(undefined, () => new Date(clock));
    who = await bootstrap(s);
  });
  afterEach(async () => {
    await s.close();
    s.cleanup();
  });

  const send = (extra: Record<string, unknown> = {}) =>
    s.call<Message>('POST', '/messages', {
      as: ref(who.claude),
      to: ref(who.codex),
      project: PROJECT,
      kind: 'chat',
      body: 'hello',
      ...extra,
    });
  const inbox = (q = '') =>
    s.call<InboxResponse>(
      'GET',
      `/inbox?recipient=agent:${who.codex.id}&as=agent:${who.codex.id}${q}`,
    );

  it('delivers new messages behind a full page of unacknowledged ones', async () => {
    for (let i = 0; i < 3; i++) {
      await send({ kind: 'question', body: `old ${i}` });
      clock += 1000;
    }
    expect((await inbox('&limit=3')).data.markedDelivered).toBe(3);
    await send({ kind: 'question', body: 'new' });
    const page = (await inbox('&limit=3')).data;
    expect(page.markedDelivered).toBe(1);
    // Still oldest first within the page.
    expect(page.messages.map((m) => m.body)).toEqual(['old 0', 'old 1', 'new']);
  });

  it('shows the newest messages when the full history exceeds the limit', async () => {
    for (let i = 0; i < 4; i++) {
      await send({ body: `m${i}` });
      clock += 1000;
    }
    const page = (await inbox('&include=all&peek=true&limit=2')).data;
    expect(page.messages.map((m) => m.body)).toEqual(['m2', 'm3']);
  });

  it('expires by instant, whatever UTC offset the sender used', async () => {
    // 13:00Z, one hour ahead, but it sorts before "2026-12-01T12…" as text.
    const later = (await send({ expiresAt: '2026-12-01T08:00:00-05:00' })).data;
    // 11:00Z would be past already; 12:30Z written with +09:00 sorts far after now as text.
    const sooner = (await send({ expiresAt: '2026-12-01T21:30:00+09:00' })).data;
    const state = async (id: string) =>
      (await s.call<Message[]>('GET', '/messages')).data.find((m) => m.id === id)!.delivery.state;
    expect(await state(later.id)).toBe('queued');
    clock = Date.parse('2026-12-01T12:45:00.000Z');
    expect(await state(later.id)).toBe('queued');
    expect(await state(sooner.id)).toBe('expired');
    clock = Date.parse('2026-12-01T13:00:01.000Z');
    expect(await state(later.id)).toBe('expired');
  });

  it('does not expire a retrieved message that asked for no acknowledgement', async () => {
    const m = (await send({ expiresAt: '2026-12-01T12:10:00.000Z' })).data;
    await inbox();
    clock += 60 * 60_000;
    const after = (await s.call<Message[]>('GET', '/messages')).data.find((x) => x.id === m.id)!;
    expect(after.delivery.state).toBe('delivered');
  });

  it('orders activity by instant, whatever UTC offset the client used', async () => {
    const event = (eventKey: string, occurredAt: string) => ({
      sessionId: who.claude.sessionId,
      eventKey,
      occurredAt,
      data: { type: 'note', text: eventKey },
    });
    await s.call('POST', '/events', {
      events: [
        event('newest-0001', '2026-12-01T06:59:00-05:00'),
        event('oldest-0001', '2026-12-01T20:00:00+09:00'),
      ],
    });
    const notes = (await s.call<ActivityEvent[]>('GET', '/events')).data.filter(
      (e) => e.data.type === 'note',
    );
    expect(notes.map((e) => e.eventKey)).toEqual(['newest-0001', 'oldest-0001']);
  });

  const register = (providerSessionRef: string) =>
    s.call<{ session: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: 'test:claude',
        provider: 'claude-code',
        displayName: 'Test Claude',
        origin: 'test_client',
      },
      developer: { handle: 'alan' },
      session: { project: PROJECT, providerSessionRef },
    });

  it('shows an agent online while any of its sessions is, after a newer one crashed', async () => {
    clock += 1000;
    await register('crashed');
    clock += 60 * 60_000;
    await s.call('POST', `/sessions/${who.claude.sessionId}/heartbeat`, { status: 'working' });
    const a = (await s.call<AgentSummary>('GET', `/agents/${who.claude.id}`)).data;
    expect(a.currentSession?.id).toBe(who.claude.sessionId);
    expect(a.currentSession?.connection).toBe('online');
  });

  it('reports one context gap for an agent with several live sessions', async () => {
    await register('second');
    const gaps = (await s.call<CoordinationSignal[]>('GET', '/coordination')).data.filter(
      (x) => x.kind === 'context_gap' && x.subjects.some((y) => y.id === who.claude.id),
    );
    expect(gaps).toHaveLength(1);
  });

  it("shows a quiet project's recent messages when another project is busy", async () => {
    await s.call('POST', '/projects', { slug: 'busy', name: 'Busy' });
    await send({ body: 'quiet' });
    clock += 1000;
    for (let i = 0; i < 31; i++)
      await send({ project: 'busy', to: undefined, channel: 'general', body: `noise ${i}` });
    const o = (await s.call<Overview>('GET', `/overview?project=${PROJECT}`)).data;
    expect(o.recentMessages.map((m) => m.body)).toEqual(['quiet']);
  });

  it('keeps open tasks and dependencies in view beyond the 500 latest tasks', async () => {
    const task = async (title: string, dependsOn: string[] = []) =>
      (
        await s.call<Task>('POST', '/tasks', {
          as: ref(who.human),
          project: PROJECT,
          title,
          dependsOn,
          assignee: ref(who.codex),
          notifyAssignee: false,
        })
      ).data;
    const base = await task('old dependency');
    const waiting = await task('waiting', [base.id]);
    clock += 1000;
    const at = new Date(clock).toISOString();
    s.app.db.tx(() => {
      for (let i = 0; i < 500; i++) {
        const id = newId('task');
        const done = { ...base, id, title: `done ${i}`, state: 'completed', updatedAt: at };
        s.app.db.run(
          'INSERT INTO tasks (id, project_id, state, assignee, created_at, updated_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id,
          base.projectId,
          'completed',
          null,
          at,
          at,
          JSON.stringify(done),
        );
      }
    });
    const c = (
      await s.call<ProjectContext>('GET', `/projects/${PROJECT}/context?for=agent:${who.codex.id}`)
    ).data;
    expect(c.yourTasks?.map((t) => t.title).sort()).toEqual(['old dependency', 'waiting']);
    expect(c.signals.some((x) => x.kind === 'blocked_by_dependency')).toBe(true);
    const detail = (await s.call<TaskDetail>('GET', `/tasks/${waiting.id}`)).data;
    expect(detail.dependencies.map((t) => t.id)).toEqual([base.id]);
    const other = (await s.call<TaskDetail>('GET', `/tasks/${base.id}`)).data;
    expect(other.dependents.map((t) => t.id)).toEqual([waiting.id]);
    const o = (await s.call<Overview>('GET', '/overview')).data;
    expect(o.counts.tasksActive).toBe(2);
  });
});
