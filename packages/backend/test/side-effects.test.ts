import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentSummary, ReviewDetail, Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const PROJECT = 'agent-platform-ycs';
const COMMIT = 'c'.repeat(40);

describe('what a request also starts', () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  let who: Awaited<ReturnType<typeof bootstrap>>;
  beforeEach(async () => {
    s = await startServer();
    who = await bootstrap(s);
  });
  afterEach(async () => {
    await s.close();
    s.cleanup();
  });

  it('requests a review run even when the review is too long to repeat in full', async () => {
    const context = await s.call<{ repositories: Array<{ name: string }> }>(
      'GET',
      `/projects/${PROJECT}/context`,
    );
    const repository = context.data.repositories[0]!.name;
    const managed = await s.call<{ agent: AgentSummary['agent'] }>('POST', '/agents/register', {
      agent: {
        agentKey: 'test:managed-reviewer',
        provider: 'other',
        displayName: 'Managed reviewer',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'reviewer-owner' },
      session: { project: PROJECT },
    });
    const task = (
      await s.call<Task>('POST', '/tasks', {
        project: PROJECT,
        as: ref(who.claude),
        title: 'Rename a large module',
        assignee: ref(who.claude),
      })
    ).data;
    const changedFiles = Array.from(
      { length: 200 },
      (_, i) => `packages/${'deeply/nested/'.repeat(9)}file-${i}.ts`,
    );
    const r = await s.call<ReviewDetail>('POST', '/reviews', {
      project: PROJECT,
      as: ref(who.claude),
      reviewer: { kind: 'agent', id: managed.data.agent.id },
      taskId: task.id,
      repository,
      commit: COMMIT,
      changedFiles,
      requirements: `Check every import. ${'x'.repeat(5000)} The end.`,
    });
    expect(r.status).toBe(201);
    const runs = (await s.call<Run[]>('GET', `/runs?project=${PROJECT}`)).data;
    expect(runs).toHaveLength(1);
    const { instructions } = runs[0]!;
    expect(instructions.length).toBeLessThanOrEqual(20_000);
    // The requirements are kept whole; the file list says that it is not complete.
    expect(instructions).toContain('The end.');
    expect(instructions).toContain('file-0.ts');
    expect(instructions).toMatch(/and \d+ more/);
  });

  it('refuses a project that lists a repository twice, and creates nothing', async () => {
    const r = await s.call('POST', '/projects', {
      slug: 'twice',
      name: 'Twice',
      repositories: [{ name: 'web' }, { name: 'web' }],
    });
    expect(r.status).toBe(400);
    const projects = (await s.call<Array<{ slug: string }>>('GET', '/projects')).data;
    expect(projects.map((p) => p.slug)).not.toContain('twice');
  });
});
