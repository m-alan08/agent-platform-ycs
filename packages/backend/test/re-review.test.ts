import { expect, it } from 'vitest';
import type { CoordinationSummary, ReviewRequest, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';
it('an approving re-review settles the fixes requested before it', async () => {
  const s = await startServer();
  const w = await bootstrap(s);
  const project = 'agent-platform-ycs';
  const post = async <T>(p: string, b: unknown) => {
    const r = await s.call<T>('POST', p, b);
    expect(r.error).toBeUndefined();
    return r.data;
  };
  const t = await post<Task>('/tasks', {
    project,
    as: ref(w.human),
    title: 'T',
    assignee: ref(w.claude),
  });
  const ask = (commit: string) =>
    post<ReviewRequest>('/reviews', {
      project,
      as: ref(w.claude),
      reviewer: ref(w.codex),
      taskId: t.id,
      requirements: 'r',
      commit,
    });
  const a = await ask('a'.repeat(40));
  await post(`/reviews/${a.id}/results`, {
    as: ref(w.codex),
    verdict: 'request_changes',
    summary: 's',
    findings: [{ severity: 'major', summary: 'f' }],
  });
  const fixes = async () =>
    (await s.call<CoordinationSummary>('GET', `/summary?project=${project}`)).data.items.filter(
      (i) => i.kind === 'changes_requested',
    );
  expect(await fixes()).toHaveLength(1);
  const b = await ask('b'.repeat(40));
  // Asked again, not answered yet: the fixes still count.
  expect(await fixes()).toHaveLength(1);
  await post(`/reviews/${b.id}/results`, {
    as: ref(w.codex),
    verdict: 'approve',
    summary: 's',
    findings: [],
  });
  expect(await fixes()).toEqual([]);
  await s.close();
  s.cleanup();
});
