/**
 * What an implement run's test says is not only its exit status: a command can end with 0 although
 * tests failed (`npm test || true`), or although none ran. Neither is a pass, for the loop as for the
 * worker. Workers are played over HTTP. See loop-world.ts for the people and agents.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RunWorkspaceResult } from '@ycs/protocol';
import { workspaceProblem } from '../../client/src/runtime';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(() => w?.close());

const NO_PASS: Array<[string, object]> = [
  ['failures', { passed: 5, failed: 1 }],
  ['no test at all', { passed: 0, failed: 0 }],
];
const PASS: Array<[string, object]> = [
  ['only passes', { passed: 5, failed: 0 }],
  ['no counts, as of a command that has none', {}],
];

/** Alan's task, and the run of his implementer that ends with this test behind an exit status of 0. */
async function run(test: object) {
  w = await loopWorld();
  const task = await w.alan.call('POST', '/tasks', {
    ...{ as: w.alan.ref, project: 'core', title: 'Alone', assignee: w.impl.ref },
  });
  await w.alan.call('POST', '/runs', {
    ...{ as: w.alan.ref, taskId: task.data.id, agent: w.impl.ref, mode: 'implement' },
    workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
  });
  const r = (await w.claim(w.impl))!;
  const result = w.made('src/x.js', sha('a'), r.id);
  Object.assign(result.workspace.test, test);
  expect((await w.complete(w.impl, r, result)).status).toBe(200);
  return { ...(await w.task(task.data.id)), workspace: result.workspace as RunWorkspaceResult };
}

describe('a test that ended with exit status 0', () => {
  it.each(NO_PASS)('is no pass with %s: nobody is asked to review the commit', async (_, test) => {
    const { reviews, workspace } = await run(test);
    expect(reviews).toEqual([]);
    expect(workspaceProblem(workspace)).toMatch(/^tests "unit"/);
  });

  it.each(PASS)('is one with %s', async (_, test) => {
    const { reviews, workspace } = await run(test);
    expect(reviews).toHaveLength(1);
    expect(workspaceProblem(workspace)).toBeUndefined();
  });
});

describe('an observed test of a task', () => {
  const outcome = (passed: number, failed: number, exitCode: number, more: object = {}) => ({
    ...{ command: 'pnpm test', passed, failed, exitCode, ...more },
  });
  it('says nothing when the command ran none, and hides no failure', async () => {
    w = await loopWorld();
    const { alan, impl } = w;
    const { id } = (
      await alan.call('POST', '/tasks', {
        ...{ as: alan.ref, project: 'core', title: 'Alone', assignee: impl.ref },
      })
    ).data;
    const after = async (test: object) => {
      const r = await impl.call('POST', '/evidence', {
        ...{ as: impl.ref, project: 'core', taskId: id, kind: 'test_run', source: 'observed' },
        ...{ ref: 'unit', summary: 'tests', test },
      });
      expect(r.status).toBe(201);
      return (await w.task(id)).task.verification.latestObservedTest;
    };
    expect(await after(outcome(0, 0, 0))).toBeNull();
    expect(await after(outcome(0, 0, 0, { skipped: 5 }))).toBeNull();
    expect(await after(outcome(8, 1, 1))).toBe('failed');
    expect(await after(outcome(0, 0, 0))).toBe('failed');
    // A command without counts says so. One that ends badly fails, whatever it counted.
    expect(await after(outcome(0, 0, 0, { uncounted: true }))).toBe('passed');
    expect(await after(outcome(0, 0, 1))).toBe('failed');
  });
});
