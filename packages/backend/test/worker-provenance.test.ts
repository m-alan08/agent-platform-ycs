/**
 * Task history provenance (1.6.1): a state change counts as the worker's observation only when the
 * backend can see a running managed run for that agent and task. A self-declared via is not enough.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
type History = { to: string; by: { kind: string }; workerRunId?: string };

describe('worker provenance on task history', () => {
  it('is recorded only for the agent whose run is running on that task', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const claude = ref(ids.claude);
    const codex = ref(ids.codex);
    const human = ref(ids.human);
    const mk = async (title: string) =>
      (
        await s.call<{ id: string }>('POST', '/tasks', {
          project: P,
          as: human,
          title,
          assignee: claude,
        })
      ).data.id;
    const task = await mk('Run-backed task');
    const other = await mk('Unrelated task');
    const history = async (id: string) =>
      (await s.call<{ history: History[] }>('GET', `/tasks/${id}`)).data.history;
    const patch = (id: string, body: Record<string, unknown>) =>
      s.call('PATCH', `/tasks/${id}`, body);

    // Before any run: "via worker" is only the agent's claim.
    expect((await patch(task, { as: claude, state: 'in_progress', via: 'worker' })).status).toBe(
      200,
    );
    expect((await history(task)).at(-1)).toMatchObject({
      to: 'in_progress',
      by: { kind: 'agent' },
    });
    expect((await history(task)).at(-1)!.workerRunId).toBeUndefined();

    // The owner requests a run in person; the worker claims it (running, with a lease).
    const run = (
      await s.call<{ id: string; status: string }>('POST', '/runs', {
        as: human,
        taskId: task,
        agent: claude,
      })
    ).data;
    const claimed = (
      await s.call<{ run: { id: string; status: string } | null }>('POST', '/runs/claim', {
        as: claude,
        workerId: 'w1',
        leaseSeconds: 60,
      })
    ).data.run;
    expect(claimed?.id).toBe(run.id);

    // The worker's own change on that task is recorded as the worker's.
    await patch(task, { as: claude, state: 'blocked', note: 'tests failed', via: 'worker' });
    expect((await history(task)).at(-1)).toMatchObject({ to: 'blocked', workerRunId: run.id });
    // Without via=worker it stays the agent's assertion, even while the run is running.
    await patch(task, { as: claude, state: 'in_progress' });
    expect((await history(task)).at(-1)!.workerRunId).toBeUndefined();
    // Another task: no run there, so no worker provenance.
    await patch(other, { as: claude, state: 'in_progress', via: 'worker' });
    expect((await history(other)).at(-1)!.workerRunId).toBeUndefined();
    // Another agent cannot borrow the run.
    expect(
      (await s.call('POST', `/tasks/${task}/assign`, { as: human, assignee: codex })).status,
    ).toBe(200);
    await patch(task, { as: claude, state: 'blocked', note: 'reassigning' });
    expect((await patch(task, { as: codex, state: 'in_progress', via: 'worker' })).status).toBe(
      200,
    );
    expect((await history(task)).at(-1)).toMatchObject({
      to: 'in_progress',
      by: { kind: 'agent' },
    });
    expect((await history(task)).at(-1)!.workerRunId).toBeUndefined();
    // A caller cannot set the field itself.
    const forged = await patch(other, {
      as: claude,
      state: 'blocked',
      note: 'x',
      workerRunId: run.id,
    });
    if (forged.status === 200) expect((await history(other)).at(-1)!.workerRunId).toBeUndefined();
  });
});
