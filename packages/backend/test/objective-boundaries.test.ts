/**
 * What an objective may start, on whose AIs, and that it never waits in silence. Two people share the
 * project (see loop-world.ts); each case was reproduced over HTTP before it was fixed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { type LoopWorld, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(() => w?.close());
const HOUR = 3_600_000;

describe('whose AIs an objective uses', () => {
  it('a plan cannot give work to the AI of another person, whose policy came later', async () => {
    w = await loopWorld();
    const o = await w.planning();
    await w.policy(w.maya, w.mimpl, w.mrev);
    await w.plan(o.run, [w.planned('a', { assignee: w.mimpl.ref.id })]);
    const { objective } = await o.detail();
    expect(objective.status).toBe('blocked');
    expect(objective.statusReason).toContain('no enabled autonomy policy of');
    expect(objective.tasks).toEqual([]);
    expect(await w.claim(w.mimpl)).toBeNull();
  });

  it('nor does one that an earlier version accepted start there', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    await w.policy(w.maya, w.mimpl, w.mrev);
    // As if the plan had named Maya's agent for `b`.
    w.db.run(
      "UPDATE objectives SET doc = json_set(doc, '$.tasks[1].assignee.id', ?) WHERE id = ?",
      ...[w.mimpl.ref.id, o.id],
    );
    await w.alan.call('POST', `/tasks/${o.b}/assign`, {
      ...{ as: w.alan.ref, assignee: w.mimpl.ref },
    });
    await w.implement('src/a.js', sha('a'));
    await w.verdict('approve');
    expect(await w.claim(w.mimpl)).toBeNull();
    expect((await o.detail()).objective.status).toBe('blocked');
  });

  it('a plan still gives work to every implementer of its owner', async () => {
    w = await loopWorld();
    await w.policy(w.alan, w.rev, w.impl);
    const o = await w.planning({ maxConcurrentRuns: 2 });
    await w.plan(o.run, [w.planned('a'), w.planned('b', { assignee: w.rev.ref.id })]);
    expect((await o.detail()).objective.status).toBe('running');
    expect(await w.open()).toEqual(['Task a:implement:queued', 'Task b:implement:queued']);
  });
});

describe('the run of a lost worker', () => {
  it('goes on when a cancelled task’s worker comes back after it was lost', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    await w.claim(w.impl, 60);
    await w.alan.call('PATCH', `/tasks/${o.a}`, { as: w.alan.ref, state: 'cancelled' });
    // The worker is still there, so it is asked to stop and `a` keeps the slot.
    expect(await w.open()).toEqual(['Task a:implement:running']);
    w.later(HOUR);
    await w.claim(w.impl);
    expect(await w.open()).toEqual([expect.stringMatching(/^Task b:implement:/)]);
  });

  it('goes on at once when that worker was lost before the task was cancelled', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    await w.claim(w.impl, 60);
    w.later(HOUR);
    await w.alan.call('PATCH', `/tasks/${o.a}`, { as: w.alan.ref, state: 'cancelled' });
    expect(await w.open()).toEqual(['Task b:implement:queued']);
  });

  it('ends that run together with the objective it belongs to', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    const run = (await w.claim(w.impl, 60))!;
    w.later(HOUR);
    await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
    expect(await w.open()).toEqual([]);
    // Like after any lost lease: what the worker brings afterwards is refused.
    const late = await w.complete(w.impl, run, w.made('src/a.js', sha('a'), run.id));
    expect(late.status).toBe(409);
  });
});
