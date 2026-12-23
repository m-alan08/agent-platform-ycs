import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

const project = 'agent-platform-ycs';

describe('task ownership fences managed runs', () => {
  it.each(['queued', 'awaiting_approval'] as const)(
    'fences an unclaimed %s run after transfer',
    async (status) => {
      s = await startServer();
      const ids = await bootstrap(s);
      const old = ref(ids.claude);
      const next = ref(ids.codex);
      const human = ref(ids.human);
      const task = (
        await s.call<{ id: string }>('POST', '/tasks', {
          project,
          as: human,
          title: `Unclaimed ${status}`,
          assignee: old,
        })
      ).data.id;
      const run = await s.call<{ id: string; status: string }>('POST', '/runs', {
        as: status === 'queued' ? human : next,
        taskId: task,
        agent: old,
      });
      expect(run.data.status).toBe(status);
      expect(
        (await s.call('POST', `/tasks/${task}/transfer`, { as: human, to: next, note: 'move' }))
          .status,
      ).toBe(200);
      expect((await s.call<{ status: string }>('GET', `/runs/${run.data.id}`)).data.status).toBe(
        'cancelled',
      );
      expect(
        (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress' })).status,
      ).toBe(403);
    },
  );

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
      for (const via of [undefined, 'api', 'cli', 'worker']) {
        expect(
          (
            await s.call('PATCH', `/tasks/${task}`, {
              as: old,
              state: 'in_progress',
              ...(via ? { via } : {}),
            })
          ).status,
        ).toBe(403);
      }
      if (action !== 'unassign') {
        // The new owner and the human coordinator still have their ordinary API path.
        expect(
          (await s.call('PATCH', `/tasks/${task}`, { as: next, state: 'in_progress' })).status,
        ).toBe(200);
        expect(
          (await s.call('PATCH', `/tasks/${task}`, { as: human, state: 'blocked' })).status,
        ).toBe(200);
      }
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
    // An interactive creator with no managed execution retains the existing API assertion path.
    expect(
      (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress', via: 'api' }))
        .status,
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
      s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress' }),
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
      (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress' })).status,
    ).toBe(403);
  });

  it('leaves a former assignee review run usable after transfer', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const old = ref(ids.claude);
    const next = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: human,
        title: 'Independent review continues',
        assignee: old,
      })
    ).data.id;
    const review = await s.call<{ id: string }>('POST', '/reviews', {
      project,
      as: human,
      taskId: task,
      implementer: next,
      reviewer: old,
      repository: project,
      commit: 'a'.repeat(40),
      requirements: 'Read the pinned implementation',
    });
    expect(review.status).toBe(201);
    const requested = await s.call<{ id: string }>('POST', '/runs', {
      as: human,
      taskId: task,
      agent: old,
      mode: 'review',
      workspace: { repository: project, commit: 'a'.repeat(40), reviewRequestId: review.data.id },
    });
    expect(requested.status).toBe(201);
    const runs = (
      await s.call<Array<{ id: string; mode: string; status: string }>>(
        'GET',
        `/runs?project=${project}`,
      )
    ).data;
    const reviewRun = runs.find((r) => r.mode === 'review');
    expect(reviewRun?.status).toBe('queued');
    const claimed = (
      await s.call<{ run: { id: string; lease: { token: string } } }>('POST', '/runs/claim', {
        as: old,
        workerId: 'reviewer',
        leaseSeconds: 60,
      })
    ).data.run;
    expect(claimed.id).toBe(reviewRun?.id);
    expect(
      (await s.call('POST', `/tasks/${task}/transfer`, { as: human, to: next, note: 'handover' }))
        .status,
    ).toBe(200);
    expect((await s.call<{ status: string }>('GET', `/runs/${claimed.id}`)).data.status).toBe(
      'running',
    );
    expect(
      (
        await s.call('POST', `/runs/${claimed.id}/heartbeat`, {
          as: old,
          leaseToken: claimed.lease.token,
          leaseSeconds: 60,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await s.call('POST', `/reviews/${review.data.id}/results`, {
          as: old,
          verdict: 'approve',
          summary: 'Reviewed the pinned commit',
        })
      ).status,
    ).toBe(201);
    // Review-only participation does not turn a normal agent API assertion into worker authority.
    expect(
      (await s.call('PATCH', `/tasks/${task}`, { as: old, state: 'in_progress', via: 'worker' }))
        .status,
    ).toBe(403);
  });

  it('a reviewer-only agent keeps its ordinary interactive state path; worker-labelled is fenced', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const owner = ref(ids.codex);
    const reviewer = ref(ids.claude);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: human,
        title: 'Reviewed by a non-assignee',
        assignee: owner,
      })
    ).data.id;
    const review = await s.call<{ id: string }>('POST', '/reviews', {
      project,
      as: human,
      taskId: task,
      implementer: owner,
      reviewer,
      repository: project,
      commit: 'b'.repeat(40),
      requirements: 'Read the pinned implementation',
    });
    expect(review.status).toBe(201);
    expect(
      (
        await s.call('POST', '/runs', {
          as: human,
          taskId: task,
          agent: reviewer,
          mode: 'review',
          workspace: {
            repository: project,
            commit: 'b'.repeat(40),
            reviewRequestId: review.data.id,
          },
        })
      ).status,
    ).toBe(201);
    // Only a review run exists for the reviewer: it was never a managed task agent here.
    expect(
      (await s.call('PATCH', `/tasks/${task}`, { as: reviewer, state: 'in_progress' })).status,
    ).toBe(200);
    // A request labelled as coming from a worker is still refused for a non-assignee.
    expect(
      (await s.call('PATCH', `/tasks/${task}`, { as: reviewer, state: 'blocked', via: 'worker' }))
        .status,
    ).toBe(403);
    const detail = (await s.call<{ task: { state: string } }>('GET', `/tasks/${task}`)).data;
    expect(detail.task.state).toBe('in_progress');
  });

  it('the creating agent may assign and reassign its task; reassignment revokes the previous agent', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const creator = ref(ids.claude);
    const other = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', { project, as: creator, title: 'Agent-made' })
    ).data.id;
    // A non-creator, non-owner agent may not assign an unassigned task (compatibility change).
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: other, assignee: other })).status,
    ).toBe(403);
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: creator, assignee: other })).status,
    ).toBe(200);
    const run = (
      await s.call<{ id: string; status: string }>('POST', '/runs', {
        as: human,
        taskId: task,
        agent: other,
      })
    ).data;
    expect(run.status).toBe('queued');
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: creator, assignee: creator })).status,
    ).toBe(200);
    expect((await s.call<{ status: string }>('GET', `/runs/${run.id}`)).data.status).toBe(
      'cancelled',
    );
    const detail = (await s.call<{ task: { assignee: { id: string } } }>('GET', `/tasks/${task}`))
      .data;
    expect(detail.task.assignee.id).toBe(creator.id);
  });

  it('revokes a paused run on transfer; it can be neither resumed nor claimed', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const old = ref(ids.claude);
    const next = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: human,
        title: 'Paused for a usage limit',
        assignee: old,
      })
    ).data.id;
    const run = (
      await s.call<{ id: string }>('POST', '/runs', { as: human, taskId: task, agent: old })
    ).data;
    const claimed = (
      await s.call<{ run: { id: string; lease: { token: string } } }>('POST', '/runs/claim', {
        as: old,
        workerId: 'limited',
        leaseSeconds: 60,
      })
    ).data.run;
    expect(claimed.id).toBe(run.id);
    const paused = await s.call<{ status: string }>('POST', `/runs/${run.id}/complete`, {
      as: old,
      leaseToken: claimed.lease.token,
      outcome: 'failed',
      errorKind: 'usage_limit',
      message: 'usage limit reached',
      retryAfterSeconds: 1,
    });
    expect(paused.data.status).toBe('paused');
    expect(
      (await s.call('POST', `/tasks/${task}/transfer`, { as: human, to: next, note: 'move' }))
        .status,
    ).toBe(200);
    const after = (await s.call<{ status: string; history: unknown[] }>('GET', `/runs/${run.id}`))
      .data;
    expect(after.status).toBe('cancelled');
    expect(after.history.at(-1)).toMatchObject({ to: 'cancelled' });
    expect((await s.call('POST', `/runs/${run.id}/resume`, { as: human })).status).toBe(400);
    await new Promise((r) => setTimeout(r, 1100)); // past the usage-limit reset time
    expect((await s.call('POST', '/runs/claim', { as: old, workerId: 'late' })).data).toEqual({
      run: null,
    });
  });

  it('documents current behaviour: evidence from a former assignee is still accepted', async () => {
    // Not an endorsement. The ownership fence covers runs and task state only; evidence, messages
    // and other task edits are unchanged from before. A revoked worker stops at its next lease
    // check, but a write already in flight, or a direct API call, is accepted and an "observed"
    // test run counts in the task's verification summary. Tighten this here when it is fenced.
    s = await startServer();
    const ids = await bootstrap(s);
    const old = ref(ids.claude);
    const next = ref(ids.codex);
    const human = ref(ids.human);
    const task = (
      await s.call<{ id: string }>('POST', '/tasks', {
        project,
        as: human,
        title: 'Evidence after revocation',
        assignee: old,
      })
    ).data.id;
    const run = (
      await s.call<{ id: string }>('POST', '/runs', { as: human, taskId: task, agent: old })
    ).data;
    await s.call('POST', '/runs/claim', { as: old, workerId: 'old', leaseSeconds: 60 });
    expect(
      (await s.call('POST', `/tasks/${task}/transfer`, { as: human, to: next, note: 'move' }))
        .status,
    ).toBe(200);
    expect((await s.call<{ status: string }>('GET', `/runs/${run.id}`)).data.status).toBe(
      'cancelled',
    );
    const ev = await s.call<{ provenance: { source: string; reportedBy: { id: string } } }>(
      'POST',
      '/evidence',
      {
        project,
        as: old,
        taskId: task,
        kind: 'test_run',
        ref: `run:${run.id}`,
        summary: 'tests passed after revocation',
        test: {
          command: 'node --test',
          passed: 1,
          failed: 0,
          skipped: 0,
          exitCode: 0,
          durationMs: 1,
        },
        source: 'observed',
        via: 'worker',
      },
    );
    expect(ev.status).toBe(201);
    expect(ev.data.provenance).toMatchObject({ source: 'observed', reportedBy: { id: old.id } });
    const detail = (
      await s.call<{ task: { verification: { latestObservedTest: string | null } } }>(
        'GET',
        `/tasks/${task}`,
      )
    ).data;
    expect(detail.task.verification.latestObservedTest).toBe('passed');
  });
});
