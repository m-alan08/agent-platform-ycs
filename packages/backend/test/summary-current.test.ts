import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoordinationSummary, Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const PROJECT = 'agent-platform-ycs';

describe('the summary lists only what still needs someone', () => {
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

  const task = async (title: string, extra: Record<string, unknown> = {}) => {
    clock += 1000;
    const r = await s.call<Task>('POST', '/tasks', {
      project: PROJECT,
      as: ref(who.human),
      title,
      ...extra,
    });
    expect(r.status).toBe(201);
    return r.data;
  };
  const kinds = async () => {
    const r = await s.call<CoordinationSummary>('GET', `/summary?project=${PROJECT}`);
    expect(r.status).toBe(200);
    return r.data.items;
  };
  /** One run of the task, claimed and finished by its worker. */
  const run = async (taskId: string, outcome: 'succeeded' | 'failed') => {
    clock += 1000;
    const created = await s.call<Run>('POST', '/runs', {
      as: ref(who.human),
      taskId,
      agent: ref(who.claude),
      maxAttempts: 1,
    });
    expect(created.status).toBe(201);
    const claimed = await s.call<{ run: Run }>('POST', '/runs/claim', {
      as: ref(who.claude),
      workerId: 'w',
    });
    clock += 1000;
    const done = await s.call<Run>('POST', `/runs/${claimed.data.run.id}/complete`, {
      as: ref(who.claude),
      leaseToken: claimed.data.run.lease!.token,
      outcome,
      message: outcome,
    });
    expect(done.data.status).toBe(outcome);
    return done.data;
  };

  it('drops a failed run once a later run of the task succeeded', async () => {
    const t = await task('Flaky work', { assignee: ref(who.claude) });
    const failed = await run(t.id, 'failed');
    expect((await kinds()).map((i) => i.id)).toContain(`run_failed:${failed.id}`);
    await run(t.id, 'succeeded');
    expect((await kinds()).filter((i) => i.kind === 'run_failed')).toEqual([]);
  });

  it('keeps only the latest failure when a retry failed too', async () => {
    const t = await task('Still broken', { assignee: ref(who.claude) });
    await run(t.id, 'failed');
    const second = await run(t.id, 'failed');
    const failures = (await kinds()).filter((i) => i.kind === 'run_failed');
    expect(failures.map((i) => i.id)).toEqual([`run_failed:${second.id}`]);
  });

  it('drops a failed run when its task was cancelled', async () => {
    const t = await task('Not wanted', { assignee: ref(who.claude) });
    await run(t.id, 'failed');
    await s.call('PATCH', `/tasks/${t.id}`, { as: ref(who.human), state: 'cancelled' });
    expect((await kinds()).filter((i) => i.kind === 'run_failed')).toEqual([]);
  });

  it('still names an old task that others wait for in a large project', async () => {
    const base = await task('The old foundation', { assignee: ref(who.claude) });
    const waiting = await task('Built on it', { dependsOn: [base.id] });
    for (let i = 0; i < 505; i++) await task(`Later task ${i}`);
    expect((await kinds()).map((i) => i.id)).toContain(`blocked:${waiting.id}:${base.id}`);
  });

  describe("a reviewer's comment after its decision", () => {
    const review = async (taskId: string) => {
      clock += 1000;
      const r = await s.call<{ id: string }>('POST', '/reviews', {
        project: PROJECT,
        taskId,
        reviewer: ref(who.codex),
        implementer: ref(who.claude),
        as: ref(who.claude),
        scope: ['src/'],
        requirements: 'Works.',
      });
      expect(r.status).toBe(201);
      return r.data.id;
    };
    const say = async (id: string, verdict: string, severity?: string) => {
      clock += 1000;
      const r = await s.call('POST', `/reviews/${id}/results`, {
        as: ref(who.codex),
        verdict,
        summary: verdict,
        findings: severity ? [{ severity, summary: 'Handle NaN.' }] : [],
      });
      expect(r.status).toBe(201);
    };
    const ids = async () => (await kinds()).map((i) => i.id);

    it('does not hide the changes it asked for', async () => {
      const t = await task('Divide', { assignee: ref(who.claude) });
      const id = await review(t.id);
      await say(id, 'request_changes', 'major');
      expect(await ids()).toContain(`fixes:${id}`);
      await say(id, 'comment');
      expect(await ids()).toContain(`fixes:${id}`);
    });

    it('does not bring back what it approved later', async () => {
      const t = await task('Divide', { assignee: ref(who.claude) });
      const first = await review(t.id);
      await say(first, 'request_changes', 'major');
      const second = await review(t.id);
      await say(second, 'approve');
      await say(second, 'comment');
      expect(await ids()).not.toContain(`fixes:${first}`);
    });
  });
});
