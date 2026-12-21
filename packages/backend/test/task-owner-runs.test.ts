import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

const project = 'agent-platform-ycs';

describe('task ownership fences managed runs', () => {
  it.each(['assign', 'unassign', 'transfer', 'handoff'] as const)(
    '%s revokes queued and running runs, but preserves terminal history',
    async (action) => {
      s = await startServer();
      const ids = await bootstrap(s);
      const old = ref(ids.claude);
      const next = ref(ids.codex);
      const human = ref(ids.human);
      const task = (
        await s.call<{ id: string }>('POST', '/tasks', {
          project,
          as: human,
          title: `Ownership ${action}`,
          assignee: old,
        })
      ).data.id;
      const run = async () =>
        (
          await s.call<{ id: string; status: string }>('POST', '/runs', {
            as: human,
            taskId: task,
            agent: old,
          })
        ).data;
      const terminal = await run();
      const first = (
        await s.call<{ run: { id: string; lease: { token: string } } }>('POST', '/runs/claim', {
          as: old,
          workerId: 'old-1',
          leaseSeconds: 60,
        })
      ).data.run;
      expect(first.id).toBe(terminal.id);
      expect(
        (
          await s.call('POST', `/runs/${terminal.id}/complete`, {
            as: old,
            leaseToken: first.lease.token,
            outcome: 'succeeded',
          })
        ).status,
      ).toBe(200);
      const running = await run();
      const held = (
        await s.call<{ run: { id: string; lease: { token: string } } }>('POST', '/runs/claim', {
          as: old,
          workerId: 'old-2',
          leaseSeconds: 60,
        })
      ).data.run;
      expect(held.id).toBe(running.id);
      const queued = await run();
      const change =
        action === 'assign'
          ? s.call('POST', `/tasks/${task}/assign`, { as: human, assignee: next })
          : action === 'unassign'
            ? s.call('POST', `/tasks/${task}/assign`, { as: human, assignee: null })
            : action === 'transfer'
              ? s.call('POST', `/tasks/${task}/transfer`, {
                  as: human,
                  to: next,
                  note: 'handover',
                })
              : s.call('POST', '/handoffs', {
                  as: human,
                  taskId: task,
                  to: next,
                  progress: 'handover',
                  nextAction: 'continue',
                });
      expect((await change).status).toBe(action === 'handoff' ? 201 : 200);
      for (const id of [running.id, queued.id]) {
        const r = (await s.call<{ status: string; history: unknown[] }>('GET', `/runs/${id}`)).data;
        expect(r.status).toBe('cancelled');
        expect(r.history.at(-1)).toMatchObject({ to: 'cancelled' });
      }
      expect((await s.call<{ status: string }>('GET', `/runs/${terminal.id}`)).data.status).toBe(
        'succeeded',
      );
      expect(
        (
          await s.call('POST', `/runs/${running.id}/heartbeat`, {
            as: old,
            leaseToken: held.lease.token,
            leaseSeconds: 60,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await s.call('POST', `/runs/${running.id}/complete`, {
            as: old,
            leaseToken: held.lease.token,
            outcome: 'succeeded',
          })
        ).status,
      ).toBe(409);
      expect((await s.call('POST', '/runs/claim', { as: old, workerId: 'late' })).data).toEqual({
        run: null,
      });
      expect(
        (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress', via: 'worker' }))
          .status,
      ).toBe(403);
    },
  );

  it('enforces the same ownership rule for assign, transfer and reassigning handoff', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const old = ref(ids.claude);
    const outsider = ref(ids.codex);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: old,
        title: 'Owned task',
        assignee: old,
      })
    ).data.id;
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: outsider, assignee: outsider })).status,
    ).toBe(403);
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: outsider, assignee: null })).status,
    ).toBe(403);
    expect(
      (
        await s.call('POST', `/tasks/${task}/transfer`, {
          as: outsider,
          to: outsider,
          note: 'take',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await s.call('POST', '/handoffs', {
          as: outsider,
          taskId: task,
          to: outsider,
          progress: 'take',
          nextAction: 'continue',
        })
      ).status,
    ).toBe(403);
    const detail = (
      await s.call<{ task: { assignee: { id: string } }; handoffs: unknown[] }>(
        'GET',
        `/tasks/${task}`,
      )
    ).data;
    expect(detail.task.assignee.id).toBe(old.id);
    expect(detail.handoffs).toHaveLength(0);
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: old, assignee: outsider })).status,
    ).toBe(200);
  });

  it('serializes a competing claim and state update with transfer', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const old = ref(ids.claude);
    const next = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: human,
        title: 'Competing transfer',
        assignee: old,
      })
    ).data.id;
    const run = (
      await s.call<{ id: string }>('POST', '/runs', { as: human, taskId: task, agent: old })
    ).data;
    const [transfer, claim, update] = await Promise.all([
      s.call('POST', `/tasks/${task}/transfer`, { as: human, to: next, note: 'move' }),
      s.call<{ run: { id: string } | null }>('POST', '/runs/claim', {
        as: old,
        workerId: 'racing-worker',
        leaseSeconds: 60,
      }),
      s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress', via: 'worker' }),
    ]);
    expect(transfer.status).toBe(200);
    expect([200, 403]).toContain(update.status);
    expect(claim.status).toBe(200);
    expect(claim.data.run === null || claim.data.run.id === run.id).toBe(true);
    const detail = (
      await s.call<{ task: { state: string; assignee: { id: string } } }>('GET', `/tasks/${task}`)
    ).data;
    expect(detail.task.assignee.id).toBe(next.id);
    expect(detail.task.state).toBe('assigned');
    expect((await s.call<{ status: string }>('GET', `/runs/${run.id}`)).data.status).toBe(
      'cancelled',
    );
    expect(
      (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress', via: 'worker' }))
        .status,
    ).toBe(403);
  });
});
