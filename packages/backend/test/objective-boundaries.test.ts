/**
 * What an objective may start, on whose AIs, and that it never waits in silence. Two people share the
 * project (see loop-world.ts); each case was reproduced over HTTP before it was fixed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatDetail, Run } from '@ycs/protocol';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(() => w?.close());
const HOUR = 3_600_000;
const subjects = async () => (await w.told()).map((m) => m.subject);

describe('whose AIs an objective uses', () => {
  it('a plan cannot give work to the AI of another person, whose policy came later', async () => {
    w = await loopWorld();
    const o = await w.planning();
    await w.policy(w.maya, w.mimpl, w.mrev);
    await w.plan(o.run, [w.planned('a', { assignee: w.mimpl.ref.id })]);
    // (1.26.0) Told why, the planner is asked once more. The same plan again ends it.
    expect((await o.detail()).objective.status).toBe('planning');
    const again = (await w.claim(w.rev))!;
    expect(again.instructions).toContain('Your previous plan was not accepted');
    await w.plan(again, [w.planned('a', { assignee: w.mimpl.ref.id })]);
    const { objective } = await o.detail();
    expect(objective.status).toBe('blocked');
    expect(objective.statusReason).toContain('no enabled autonomy policy of');
    expect(objective.tasks).toEqual([]);
    expect(await w.claim(w.mimpl)).toBeNull();
  });

  it('a plan gives no work under a policy that is off, or for another project', async () => {
    for (const change of [{ enabled: false }, { project: 'other', repository: 'web' }]) {
      w = await loopWorld();
      await w.alan.call('POST', '/projects', {
        ...{ slug: 'other', name: 'Other', repositories: [{ name: 'web' }] },
      });
      const o = await w.planning();
      await w.policy(w.alan, w.impl, w.rev, change);
      await w.plan(o.run, [w.planned('a')]);
      const { objective } = await o.detail();
      expect(objective.status).toBe('blocked');
      expect(objective.statusReason).toContain('no enabled autonomy policy of');
      expect(objective.tasks).toEqual([]);
      if (change.project === undefined) await w.close();
    }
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

describe('after an objective ended', () => {
  it('a worker’s late result leaves no run open and asks nobody for a review', async () => {
    for (const exitCode of [0, 1]) {
      w = await loopWorld();
      const o = await w.objective({ maxConcurrentRuns: 1 });
      const run = (await w.claim(w.impl))!;
      await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
      const done = await w.complete(w.impl, run, w.made('src/a.js', sha('a'), run.id, exitCode));
      expect(done.data.status).toBe('cancelled');
      expect(await w.open()).toEqual([]);
      expect((await w.task(o.a)).reviews).toEqual([]);
      if (!exitCode) await w.close();
    }
  });

  it('a reviewer’s late objection does not start work on what its owner completed', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 2 });
    let review = '';
    for (const c of ['a', 'b']) {
      const { taskId } = await w.implement(`src/${c}.js`, sha(c));
      review = await w.verdict('approve');
      await w.alan.call('POST', '/approvals', { as: w.alan.ref, taskId });
    }
    expect((await o.detail()).objective.status).toBe('completed');
    const state = (await w.task(o.b)).task.state;
    const late = await w.rev.call('POST', `/reviews/${review}/results`, {
      ...{ as: w.rev.ref, verdict: 'request_changes', summary: 'On second thought.' },
      findings: [{ severity: 'major', summary: 'Wrong after all.' }],
    });
    expect(late.status).toBe(201);
    expect(await w.open()).toEqual([]);
    const { task } = await w.task(o.b);
    expect(task.state).toBe(state);
    // It stays on record, and the owner hears of it.
    expect(task.verification.independentReview).toBe('request_changes');
    expect(await subjects()).toContain('Changes asked for afterwards: Task b');
  });
});

describe('runs of somebody else’s chat', () => {
  it('nobody but its person and their AIs can ask for one', async () => {
    w = await loopWorld();
    const { chat } = (
      await w.alan.call<ChatDetail>('POST', '/chats', {
        ...{ as: w.alan.ref, project: 'core', repository: REPO, text: 'Fix it' },
        agentId: w.impl.ref.id,
      })
    ).data;
    const ask = (who: LoopWorld['alan'] | LoopWorld['impl']) =>
      who.call<Run>('POST', '/runs', {
        ...{ as: who.ref, taskId: chat.taskId, agent: w.impl.ref, instructions: 'Something else' },
      });
    expect((await ask(w.maya)).status).toBe(403);
    expect((await ask(w.mimpl)).status).toBe(403);
    // Her message arrives, as a message.
    const delegation = await w.maya.call('POST', '/messages', {
      ...{ as: w.maya.ref, project: 'core', to: w.impl.ref, taskId: chat.taskId },
      ...{ kind: 'delegation', body: 'Something else' },
    });
    expect(delegation.status).toBe(201);
    expect(await w.open()).toEqual(['Fix it:implement:queued']);
    expect((await ask(w.rev)).data.status).toBe('awaiting_approval');
  });
});

describe('an objective never waits in silence', () => {
  it('stops, and says why, when the run of a task cannot be requested', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    w.db.run("UPDATE repositories SET name = 'renamed' WHERE name = ?", REPO);
    await w.alan.call('PATCH', `/tasks/${o.a}`, { as: w.alan.ref, state: 'cancelled' });
    const { objective } = await o.detail();
    expect(objective.status).toBe('blocked');
    expect(objective.statusReason).toContain('could not be requested');
    expect(await subjects()).toContain('Needs you: Helpers');
  });

  it('says why the fix that a reviewer asked for cannot be requested', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    await w.implement('src/a.js', sha('a'));
    w.db.run("UPDATE repositories SET name = 'renamed' WHERE name = ?", REPO);
    await w.verdict('request_changes');
    expect((await w.task(o.a)).task.state).toBe('blocked');
    const said = (await w.told()).find((m) => m.subject === 'Needs you: Task a');
    expect(said?.body).toContain('could not be requested: repository');
  });

  it('does not wait for a given-away task that its owner has approved or cancelled', async () => {
    for (const end of ['approved', 'cancelled']) {
      w = await loopWorld();
      const o = await w.objective({ maxConcurrentRuns: 1 });
      await w.claim(w.impl); // `a` is still being worked on
      const { alan } = w;
      await alan.call('POST', `/tasks/${o.b}/assign`, { as: alan.ref, assignee: alan.ref });
      await alan.call('PATCH', `/tasks/${o.b}`, { as: alan.ref, state: 'in_progress' });
      expect((await o.detail()).objective.awaitingOwner).toEqual([o.b]);
      if (end === 'approved') {
        await alan.call('POST', '/evidence', {
          ...{ as: alan.ref, project: 'core', taskId: o.b, kind: 'commit', ref: sha('b') },
          summary: 'by hand',
        });
        await alan.call('POST', '/approvals', { as: alan.ref, taskId: o.b });
      } else await alan.call('PATCH', `/tasks/${o.b}`, { as: alan.ref, state: 'cancelled' });
      const { objective } = await o.detail();
      expect(objective.awaitingOwner ?? []).toEqual([]);
      expect(objective.status).toBe('running');
      if (end === 'approved') await w.close();
    }
  });

  it('completes when the owner did that task by hand and approved it', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    await w.alan.call('POST', `/tasks/${o.b}/assign`, { as: w.alan.ref, assignee: w.alan.ref });
    await w.alan.call('PATCH', `/tasks/${o.b}`, { as: w.alan.ref, state: 'in_progress' });
    await w.implement('src/a.js', sha('a'));
    await w.verdict('approve');
    expect((await o.detail()).objective.status).toBe('running');
    await w.alan.call('POST', '/evidence', {
      ...{ as: w.alan.ref, project: 'core', taskId: o.b, kind: 'commit', ref: sha('b') },
      summary: 'by hand',
    });
    for (const taskId of [o.a, o.b])
      await w.alan.call('POST', '/approvals', { as: w.alan.ref, taskId });
    expect((await o.detail()).objective.status).toBe('completed');
  });
});
