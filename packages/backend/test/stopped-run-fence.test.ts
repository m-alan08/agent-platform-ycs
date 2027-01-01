/**
 * A cancellation holds whatever the stopped side says about itself (Codex's finding on 44ccfac: the
 * worker of a cancelled run that left `leaseToken` out completed the task and recorded its commit).
 * What an agent sends about its label, its version or its lease is its own word, so each case here is
 * tried with every label, and the server has to decide from its own records.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, TaskDetail } from '@ycs/protocol';
import { reapExpiredRuns, suspendLeasedRuns } from '../src/services/runs';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(async () => {
  await w?.close();
});

const LABELS = ['worker', undefined, 'api', 'cli', 'mcp'] as const;
const DONE = {
  provider: 'simulated',
  output: { acknowledged: true, outcome: 'completed', summary: 'done' },
};
const newTask = async () =>
  (
    await w.alan.call('POST', '/tasks', {
      ...{ as: w.alan.ref, project: 'core', title: 'Pay page', assignee: w.impl.ref },
    })
  ).data.id;
const ask = async (taskId: string) => {
  const asked = await w.alan.call<Run>('POST', '/runs', {
    ...{ as: w.alan.ref, taskId, agent: w.impl.ref, mode: 'implement' },
    workspace: { repository: REPO, scope: ['src/'], test: 'unit' },
  });
  expect(asked.status).toBe(201);
  return asked.data;
};
const start = async (taskId: string, leaseSeconds?: number) => {
  const { id } = await ask(taskId);
  const run = (await w.claim(w.impl, leaseSeconds))!;
  expect(run.id).toBe(id);
  return run;
};
const stop = (run: Run) => w.alan.call<Run>('POST', `/runs/${run.id}/cancel`, { as: w.alan.ref });
const token = (run: Run) => ({ leaseToken: run.lease!.token });
const say = (taskId: string, state: string, how: object = {}) =>
  w.impl.call('PATCH', `/tasks/${taskId}`, { as: w.impl.ref, state, ...how });
const commit = (taskId: string, c: string, how: object = {}) =>
  w.impl.call('POST', '/evidence', {
    ...{ as: w.impl.ref, project: 'core', taskId, kind: 'commit', ref: sha(c), summary: 'c' },
    ...how,
  });
const passed = (taskId: string, c: string, how: object = {}) =>
  w.impl.call('POST', '/evidence', {
    ...{ as: w.impl.ref, project: 'core', taskId, kind: 'test_run', ref: `unit:${c}` },
    ...{ summary: 'ok', source: 'observed' },
    test: { command: 'x', passed: 3, failed: 0, exitCode: 0, commit: sha(c) },
    ...how,
  });
let n = 0;
/** As the hooks of the agent's own program report it. */
const hook = (taskId: string, data: object) =>
  w.impl.call<{ results: Array<{ status: string }> }>('POST', '/events', {
    events: [
      {
        ...{ eventKey: `hook-event-${++n}`, sessionId: w.impl.session, taskId, source: 'observed' },
        ...{ occurredAt: '2026-12-24T09:00:00Z', data },
      },
    ],
  });
const hookCommit = (taskId: string, c: string) =>
  hook(taskId, { type: 'commit_created', sha: sha(c) });
const signOfLife = (run: Run) =>
  w.impl.call('POST', `/runs/${run.id}/heartbeat`, {
    ...{ as: w.impl.ref, ...token(run), leaseSeconds: 60 },
  });
const giveBack = (taskId: string) =>
  w.alan.call('POST', `/tasks/${taskId}/assign`, { as: w.alan.ref, assignee: w.impl.ref });
const facts = async (taskId: string) => {
  const { task, evidence } = await w.task(taskId);
  const { latestCommit, latestObservedTest } = task.verification;
  return { state: task.state, latestCommit, latestObservedTest, evidence: evidence.length };
};
/** As if it had been asked for with so much time. */
const pastItsTime = (run: Run) =>
  w.db.run(
    "UPDATE runs SET doc = json_set(doc, '$.deadlineAt', ?) WHERE id = ?",
    ...['2026-01-01T00:00:00.000Z', run.id],
  );
/** The ways in which a run is over, or about to be, although its worker may still be at it. */
const STOPS = {
  'whose lease had run out before': async (run: Run) => {
    w.later(3_600_000);
    expect((await stop(run)).data.status).toBe('cancelled');
  },
  'that is still to stop': async (run: Run) => {
    expect((await stop(run)).data).toMatchObject({ status: 'running', cancelRequested: true });
  },
  'whose worker had reported the end': async (run: Run) => {
    await stop(run);
    expect((await w.complete(w.impl, run, {}, 'cancelled')).data.status).toBe('cancelled');
  },
  'that failed instead, for its evidence': async (run: Run) => {
    await stop(run);
    const end = await w.complete(w.impl, run, w.made('elsewhere/x.ts', sha('a'), run.id));
    expect(end.data.status).toBe('failed');
  },
  'that is past its time': async (run: Run) => {
    pastItsTime(run);
    expect((await signOfLife(run)).data).toMatchObject({ timeoutExceeded: true });
  },
  'that is past its time, though nobody has noticed': async (run: Run) => pastItsTime(run),
  'that was past its time when its worker reported a success': async (run: Run) => {
    pastItsTime(run);
    expect((await w.complete(w.impl, run, {})).data.status).toBe('failed');
  },
  'whose worker was lost, and its time ran out': async (run: Run) => {
    pastItsTime(run);
    w.later(3_600_000);
    expect(reapExpiredRuns(w.s.app.ctx)).toEqual([run.id]);
  },
};

describe('without its lease, an agent whose run was cancelled', () => {
  it.each(Object.entries(STOPS))('neither goes on nor records work: a run %s', async (_, end) => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId, 60);
    expect((await say(taskId, 'in_progress', { via: 'worker', ...token(run) })).status).toBe(200);
    await end(run);
    const before = await facts(taskId);
    for (const via of LABELS) {
      const how = via ? { via } : {};
      for (const state of ['completed', 'review_requested', 'in_progress'])
        expect((await say(taskId, state, how)).status, `${via} ${state}`).toBe(409);
      expect((await commit(taskId, 'b', how)).status, `${via} commit`).toBe(409);
      expect((await passed(taskId, 'b', how)).status, `${via} test`).toBe(409);
    }
    expect(await facts(taskId)).toEqual(before);
    expect(before).toMatchObject({ latestCommit: null, latestObservedTest: null });
  });

  it('says so in words that a worker and a person can act on', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await stop(run);
    expect((await say(taskId, 'completed', { via: 'worker' })).error!.message).toContain(
      'lease_lost',
    );
    const { message } = (await say(taskId, 'completed')).error!;
    expect(message).toContain(run.id);
    expect(message).toContain(`ycs task assign ${taskId} --to agent:${w.impl.ref.id}`);
  });

  it('does not ask for a review of it either', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await say(taskId, 'in_progress', token(run));
    await stop(run);
    const asked = await w.impl.call('POST', '/reviews', {
      ...{ as: w.impl.ref, project: 'core', taskId, reviewer: w.rev.ref, repository: REPO },
      ...{ commit: sha('a'), requirements: 'Look at it.' },
    });
    expect(asked.status).toBe(409);
    expect((await w.task(taskId)).reviews).toEqual([]);
  });

  it.each([
    ['is still at it', null],
    ['reported a success', 'src/a.js'],
    ['reported one that contradicts itself', 'elsewhere/a.js'],
  ])('is held back as well when its objective ended and its worker %s', async (_, file) => {
    w = await loopWorld();
    const o = await w.objective();
    const run = (await w.claim(w.impl))!;
    await say(run.taskId, 'in_progress', token(run));
    await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
    if (file) await w.complete(w.impl, run, w.made(file, sha('a'), run.id));
    for (const via of LABELS) {
      const how = via ? { via } : {};
      expect((await say(run.taskId, 'completed', how)).status).toBe(409);
      expect((await commit(run.taskId, 'b', how)).status).toBe(409);
    }
    expect((await facts(run.taskId)).latestCommit).toBeNull();
  });

  it.each(['was cancelled', 'ran out of time'])(
    'goes on when it got the task back before its worker had stopped: the objective %s',
    async (how) => {
      w = await loopWorld();
      const o = await w.objective();
      const run = (await w.claim(w.impl))!;
      await say(run.taskId, 'in_progress', token(run));
      if (how === 'was cancelled')
        await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
      else {
        w.later(30 * 24 * 3_600_000);
        expect((await signOfLife(run)).data).toMatchObject({ cancelRequested: true });
      }
      const asked = (await w.runs()).find((r) => r.id === run.id)!;
      expect(asked).toMatchObject({ status: 'running', cancelRequested: true });
      expect(asked.history.at(-1)).toMatchObject({ to: 'running', by: 'system:system' });
      expect((await commit(run.taskId, 'b')).status).toBe(409);
      expect((await giveBack(run.taskId)).status).toBe(200);
      await w.complete(w.impl, run, {}, 'cancelled');
      expect((await commit(run.taskId, 'b')).status).toBe(201);
      expect((await commit(run.taskId, 'c', { via: 'worker' })).status).toBe(409);
    },
  );

  it('keeps the request of a person on record that came after the one of the server', async () => {
    w = await loopWorld();
    const o = await w.objective();
    const run = (await w.claim(w.impl))!;
    await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
    const by = async () => (await w.runs()).find((r) => r.id === run.id)!.history.at(-1)!.by;
    expect(await by()).toBe('system:system');
    for (let i = 0; i < 2; i++) {
      await stop(run);
      expect(await by()).toBe(`human:${w.alan.ref.id}`);
    }
    const { history } = (await w.runs()).find((r) => r.id === run.id)!;
    expect(history.filter((h) => h.note?.startsWith('cancel requested'))).toHaveLength(2);
  });

  it.each(['the server', 'a person'])(
    'is held back again when a person stops it once more after giving the task back: %s had first',
    async (who) => {
      w = await loopWorld();
      const o = await w.objective();
      const run = (await w.claim(w.impl))!;
      if (who === 'a person') await stop(run);
      else await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
      expect((await giveBack(run.taskId)).status).toBe(200);
      expect((await say(run.taskId, 'in_progress')).status).toBe(200);
      await stop(run);
      const refused = async () => {
        expect((await say(run.taskId, 'completed')).status).toBe(409);
        expect((await commit(run.taskId, 'b')).status).toBe(409);
      };
      await refused();
      // Pressed again without a reason: no new entry.
      const steps = async () => (await w.runs()).find((r) => r.id === run.id)!.history.length;
      const before = await steps();
      await stop(run);
      expect(await steps()).toBe(before);
      await w.complete(w.impl, run, {}, 'cancelled');
      await refused();
      expect((await giveBack(run.taskId)).status).toBe(200);
      expect((await commit(run.taskId, 'b')).status).toBe(201);
    },
  );

  it('is held back too when an earlier version had asked it to stop, which left no entry', async () => {
    w = await loopWorld();
    const o = await w.objective();
    const run = (await w.claim(w.impl))!;
    await say(run.taskId, 'in_progress', token(run));
    await w.alan.call('POST', `/objectives/${o.id}/cancel`, { as: w.alan.ref });
    w.db.run("UPDATE runs SET doc = json_remove(doc, '$.history[#-1]') WHERE id = ?", run.id);
    expect((await commit(run.taskId, 'b')).status).toBe(409);
    const end = await w.complete(w.impl, run, w.made('elsewhere/x.ts', sha('a'), run.id));
    expect(end.data.status).toBe('failed');
    expect(end.data.history.filter((h) => h.to === 'running')).toHaveLength(1);
    expect((await commit(run.taskId, 'b')).status).toBe(409);
    expect((await giveBack(run.taskId)).status).toBe(200);
    expect((await commit(run.taskId, 'b')).status).toBe(201);
  });

  it('records nothing for a task that went to another agent, until it has it again', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    await start(taskId);
    const to = (assignee: object, by = w.alan) =>
      by.call('POST', `/tasks/${taskId}/assign`, { as: by.ref, assignee });
    expect((await to(w.rev.ref)).status).toBe(200);
    for (const via of LABELS)
      expect((await commit(taskId, 'b', via ? { via } : {})).status).toBe(409);
    expect((await facts(taskId)).latestCommit).toBeNull();
    // Nobody had stopped the work: whoever has the task may hand it back.
    const back = await w.rev.call('POST', `/tasks/${taskId}/assign`, {
      ...{ as: w.rev.ref, assignee: w.impl.ref },
    });
    expect(back.status).toBe(200);
    expect((await say(taskId, 'in_progress')).status).toBe(200);
    expect((await commit(taskId, 'b')).status).toBe(201);
    expect((await commit(taskId, 'c', { via: 'worker' })).status).toBe(409);
  });
});

describe('nobody but its person lets it go on', () => {
  const assign = (by: Pick<LoopWorld['rev'], 'ref' | 'call'>, taskId: string, assignee: object) =>
    by.call('POST', `/tasks/${taskId}/assign`, { as: by.ref, assignee });

  it.each([false, true])('not another agent that it went to meanwhile (ended: %s)', async (end) => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await stop(run);
    if (end) await w.complete(w.impl, run, {}, 'cancelled');
    expect((await assign(w.impl, taskId, w.rev.ref)).status).toBe(200);
    expect((await assign(w.rev, taskId, w.impl.ref)).status).toBe(200);
    expect((await say(taskId, 'in_progress')).status).toBe(409);
    expect((await commit(taskId, 'b')).status).toBe(409);
    expect((await giveBack(taskId)).status).toBe(200);
    expect((await say(taskId, 'in_progress')).status).toBe(200);
  });

  it('nor somebody else who was asked for a review', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await say(taskId, 'in_progress', token(run));
    const asked = await w.alan.call('POST', '/reviews', {
      ...{ as: w.alan.ref, project: 'core', taskId, reviewer: w.maya.ref, repository: REPO },
      ...{ commit: sha('a'), requirements: 'Look at it.' },
    });
    expect(asked.status).toBe(201);
    await stop(run);
    const answer = await w.maya.call('POST', `/reviews/${asked.data.id}/results`, {
      ...{ as: w.maya.ref, verdict: 'request_changes', summary: 'No.' },
      findings: [{ severity: 'major', summary: 'Wrong.' }],
    });
    expect(answer.status).toBe(201);
    expect((await w.task(taskId)).history.at(-1)).toMatchObject({ by: w.maya.ref });
    expect((await say(taskId, 'completed')).status).toBe(409);
    expect((await commit(taskId, 'b')).status).toBe(409);
  });
});

describe('a worker that sends no lease', () => {
  it('has nothing to say once no run is under way, however that ended', async () => {
    w = await loopWorld();
    for (const outcome of ['succeeded', 'failed'] as const) {
      const taskId = await newTask();
      const run = await start(taskId);
      expect((await say(taskId, 'in_progress', { via: 'worker' })).status).toBe(200);
      await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id), outcome);
      const before = await facts(taskId);
      expect((await say(taskId, 'completed', { via: 'worker' })).status).toBe(409);
      expect((await commit(taskId, 'b', { via: 'worker' })).status).toBe(409);
      expect(await facts(taskId)).toEqual(before);
      // The agent itself was not stopped.
      expect((await commit(taskId, 'b')).status).toBe(201);
    }
  });

  it('nor when managed runs were switched off meanwhile', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    expect((await say(taskId, 'in_progress', { via: 'worker' })).status).toBe(200);
    suspendLeasedRuns(w.s.app.ctx);
    expect((await w.alan.call<Run>('GET', `/runs/${run.id}`)).data.status).toBe('paused');
    for (const how of [{ via: 'worker' }, { via: 'worker', ...token(run) }]) {
      expect((await say(taskId, 'completed', how)).status).toBe(409);
      expect((await commit(taskId, 'b', how)).status).toBe(409);
    }
  });
});

describe('a worker’s message about its run', () => {
  const tell = (taskId: string | undefined, how: object) =>
    w.impl.call('POST', '/messages', {
      ...{ as: w.impl.ref, project: 'core', to: w.alan.ref, taskId, body: 'Run completed' },
      ...how,
    });

  it('comes while the run is its own, and names the task', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    const sent = await tell(taskId, token(run));
    expect(sent.status).toBe(201);
    expect(JSON.stringify(sent.data)).not.toContain(run.lease!.token!);
    expect((await tell(await newTask(), token(run))).status).toBe(409);
    expect((await tell(undefined, token(run))).status).toBe(409);
    expect((await tell(taskId, { leaseToken: 'another' })).status).toBe(409);
  });

  it.each(Object.entries(STOPS))('does not come from a run %s', async (_, end) => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await end(run);
    expect(await tell(taskId, token(run))).toMatchObject({ status: 409 });
    // Nor without the lease, from whoever says that they are its worker.
    expect(await tell(taskId, { via: 'worker' })).toMatchObject({ status: 409 });
    // What the agent says by itself is not about the run.
    expect((await tell(taskId, {})).status).toBe(201);
  });

  it('comes from a worker of an earlier version, which has no lease to show, until a stop', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const old = { via: 'worker' };
    expect((await tell(taskId, old)).status).toBe(409);
    const run = await start(taskId);
    expect((await tell(taskId, old)).status).toBe(201);
    expect((await tell(await newTask(), old)).status).toBe(409);
    expect((await tell(undefined, old)).status).toBe(400);
    await w.complete(w.impl, run, {});
    expect((await tell(taskId, old)).status).toBe(409);
  });

  it('nor after a pause: the next worker shows its lease', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    const as = { as: w.alan.ref };
    expect((await w.alan.call('POST', `/runs/${run.id}/pause`, as)).status).toBe(200);
    expect((await tell(taskId, { via: 'worker' })).status).toBe(409);
    expect((await w.alan.call('POST', `/runs/${run.id}/resume`, as)).status).toBe(200);
    const again = (await w.claim(w.impl))!;
    expect(again.id).toBe(run.id);
    for (const how of [{ via: 'worker' }, { via: 'worker', ...token(run) }]) {
      expect((await tell(taskId, how)).status).toBe(409);
      expect((await say(taskId, 'completed', how)).status).toBe(409);
    }
    expect((await tell(taskId, { via: 'worker', ...token(again) })).status).toBe(201);
  });

  it('is not sent once the time of the run is over, though nobody has noticed', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    pastItsTime(run);
    for (const how of [{ via: 'worker' }, token(run)])
      expect((await tell(taskId, how)).status).toBe(409);
  });
});

it('what a worker recorded counts no more once the time of its run is over', async () => {
  w = await loopWorld();
  const taskId = await newTask();
  const run = await start(taskId);
  const how = { via: 'worker', ...token(run) };
  expect((await commit(taskId, 'a', how)).status).toBe(201);
  expect((await passed(taskId, 'a', how)).status).toBe(201);
  const works = { latestCommit: sha('a'), latestObservedTest: 'passed' };
  expect(await facts(taskId)).toMatchObject(works);
  pastItsTime(run);
  expect((await w.runs()).find((r) => r.id === run.id)!.status).toBe('running');
  expect(await facts(taskId)).toMatchObject({ latestCommit: null, latestObservedTest: null });
});

it('but one that ended in time stands after its limit', async () => {
  w = await loopWorld();
  const taskId = await newTask();
  const run = await start(taskId);
  const how = { via: 'worker', ...token(run) };
  expect((await commit(taskId, 'a', how)).status).toBe(201);
  expect((await passed(taskId, 'a', how)).status).toBe(201);
  const end = await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
  expect(end.data.status).toBe('succeeded');
  pastItsTime(run);
  const works = { latestCommit: sha('a'), latestObservedTest: 'passed' };
  expect(await facts(taskId)).toMatchObject(works);
  expect((await say(taskId, 'in_progress')).status).toBe(200);
});

describe('a run of the review loop that is past its time', () => {
  it.each(['reports a success', 'is lost'])(
    'asks for no review when its worker %s',
    async (how) => {
      w = await loopWorld();
      const taskId = await newTask();
      const run = await start(taskId);
      pastItsTime(run);
      const before = (await w.told()).length;
      if (how === 'is lost') {
        w.later(3_600_000);
        expect(await w.claim(w.impl)).toBeNull();
      } else await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
      expect(await w.claim(w.rev)).toBeNull();
      expect((await w.task(taskId)).reviews).toEqual([]);
      const told = (await w.told()).slice(before).map((m) => m.body);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain('execution timeout exceeded');
    },
  );
});

describe('the run that the person starts next', () => {
  it('takes nothing from the stopped one, and its own worker goes on', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId, 60);
    w.later(120_000);
    await stop(first);
    const second = await start(taskId);
    const before = await facts(taskId);
    for (const how of [...LABELS.map((via) => (via ? { via } : {})), token(first)]) {
      expect((await say(taskId, 'in_progress', how)).status).toBe(409);
      expect((await say(taskId, 'completed', how)).status).toBe(409);
      expect((await commit(taskId, 'a', how)).status).toBe(409);
      expect((await passed(taskId, 'a', how)).status).toBe(409);
    }
    await hookCommit(taskId, 'a');
    expect(await facts(taskId)).toEqual(before);
    const lease = { via: 'worker', ...token(second) };
    for (const state of ['in_progress', 'completed'])
      expect((await say(taskId, state, lease)).status).toBe(200);
    expect((await commit(taskId, 'b', lease)).status).toBe(201);
    expect((await passed(taskId, 'b', lease)).status).toBe(201);
    const end = await w.complete(w.impl, second, w.made('src/pay.ts', sha('b'), second.id));
    expect(end.data.status).toBe('succeeded');
    expect(await facts(taskId)).toMatchObject({
      ...{ state: 'completed', latestCommit: sha('b'), latestObservedTest: 'passed' },
    });
    // It has ended too, so the agent may go on by itself. Whoever says to be a worker shows a lease.
    expect((await say(taskId, 'in_progress', { via: 'worker' })).status).toBe(409);
    expect((await say(taskId, 'in_progress')).status).toBe(200);
  });
});

describe('what the cancellation leaves alone', () => {
  it('the agent goes on once a person gives it the task again, a worker does not', async () => {
    w = await loopWorld();
    // Before it had begun, in the middle of it, and when it had been blocked.
    for (const state of [undefined, 'in_progress', 'blocked']) {
      const taskId = await newTask();
      const run = await start(taskId);
      if (state) expect((await say(taskId, state, token(run))).status).toBe(200);
      await stop(run);
      await w.complete(w.impl, run, {}, 'cancelled');
      // Its own word is not enough, nor that of another agent.
      await w.impl.call('POST', `/tasks/${taskId}/assign`, {
        ...{ as: w.impl.ref, assignee: w.impl.ref },
      });
      expect((await say(taskId, 'in_progress')).status).toBe(409);
      expect((await giveBack(taskId)).status).toBe(200);
      expect((await commit(taskId, 'a', { via: 'worker' })).status).toBe(409);
      expect((await say(taskId, 'in_progress')).status).toBe(200);
      expect((await commit(taskId, 'a')).status).toBe(201);
      expect((await passed(taskId, 'a')).status).toBe(201);
      expect((await say(taskId, 'completed')).status).toBe(200);
      expect(await facts(taskId)).toMatchObject({
        ...{ state: 'completed', latestCommit: sha('a'), latestObservedTest: 'passed' },
      });
      // Until the next one is stopped.
      await say(taskId, 'in_progress');
      await stop(await start(taskId));
      expect((await say(taskId, 'completed')).status).toBe(409);
    }
  });

  it('a run that never began, notes, giving the task up, and everybody else', async () => {
    w = await loopWorld();
    const waiting = await newTask();
    await stop(await ask(waiting));
    expect((await say(waiting, 'in_progress')).status).toBe(200);
    expect((await commit(waiting, 'a')).status).toBe(201);

    const taskId = await newTask();
    const run = await start(taskId);
    await say(taskId, 'in_progress', token(run));
    await stop(run);
    const note = await w.impl.call('POST', '/evidence', {
      ...{ as: w.impl.ref, project: 'core', taskId, kind: 'note', ref: 'n', summary: 'n' },
    });
    expect(note.status).toBe(201);
    // Another task of the same agent.
    expect((await commit(waiting, 'b')).status).toBe(201);
    expect((await say(taskId, 'blocked', { note: 'stopped' })).status).toBe(200);
    // The person, and their other AI.
    for (const who of [w.alan, w.rev]) {
      const theirs = await who.call('POST', '/evidence', {
        ...{ as: who.ref, project: 'core', taskId, kind: 'commit', ref: sha('c'), summary: 'c' },
      });
      expect(theirs.status).toBe(201);
    }
    expect((await say(taskId, 'cancelled')).status).toBe(200);
  });
});

/**
 * What came first is a matter of order, not of the clock (Codex's finding on 898394a): several requests
 * can fall into one millisecond, and a clock can be set back.
 */
describe.each([
  ['stands still', () => w.freeze()],
  ['is set back meanwhile', () => w.later(-3_600_000)],
])('when the clock %s', (_, clock) => {
  it.each([
    ['at once', false],
    ['once its worker has ended', true],
  ])('a person gives the task back %s, and the agent goes on', async (_when, ended) => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    clock();
    await stop(run);
    expect((await signOfLife(run)).status).toBe(200);
    if (ended) await w.complete(w.impl, run, {}, 'cancelled');
    expect((await say(taskId, 'in_progress')).status).toBe(409);
    expect((await giveBack(taskId)).status).toBe(200);
    if (!ended) await w.complete(w.impl, run, {}, 'cancelled');
    expect((await say(taskId, 'in_progress')).status).toBe(200);
    expect((await commit(taskId, 'b')).status).toBe(201);
    expect((await say(taskId, 'completed')).status).toBe(200);
    expect(await facts(taskId)).toMatchObject({ state: 'completed', latestCommit: sha('b') });
  });

  it('a new run that has ended lets it go on too', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    clock();
    await stop(run);
    await w.complete(w.impl, run, {}, 'cancelled');
    const next = await start(taskId);
    await w.complete(w.impl, next, w.made('src/pay.ts', sha('b'), next.id));
    expect((await commit(taskId, 'c')).status).toBe(201);
  });

  it('what a person had said before the stop does not lift it', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.alan.call('PATCH', `/tasks/${taskId}`, { as: w.alan.ref, state: 'in_progress' });
    clock();
    await stop(run);
    const refused = async () => {
      expect((await say(taskId, 'completed')).status).toBe(409);
      expect((await commit(taskId, 'b')).status).toBe(409);
      expect(await facts(taskId)).toMatchObject({ latestCommit: null, evidence: 0 });
    };
    await refused();
    await w.complete(w.impl, run, {}, 'cancelled');
    await refused();
  });

  it('what the agent said during the run ends with it', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    clock();
    await say(taskId, 'in_progress');
    expect((await say(taskId, 'completed')).status).toBe(200);
    await stop(run);
    await w.complete(w.impl, run, {}, 'cancelled');
    expect((await facts(taskId)).state).toBe('in_progress');
  });
});

describe('what the agent itself says while its run goes on', () => {
  it('ends with the run when that is stopped, and stays when it is not', async () => {
    w = await loopWorld();
    // With a policy the loop would look after the task when the run ends.
    await w.policy(w.alan, w.impl, w.rev, { enabled: false });
    for (const stopped of [true, false]) {
      const taskId = await newTask();
      const run = await start(taskId);
      // Not as the worker, and not under its lease.
      for (const state of ['in_progress', 'completed'])
        expect((await say(taskId, state)).status).toBe(200);
      expect((await commit(taskId, 'a')).status).toBe(201);
      expect((await passed(taskId, 'a')).status).toBe(201);
      await hookCommit(taskId, 'b');
      expect((await facts(taskId)).latestCommit).toBe(sha('b'));
      if (stopped) await stop(run);
      const result = w.made('src/pay.ts', sha('b'), run.id);
      const end = await w.complete(w.impl, run, result);
      expect(end.data.status).toBe(stopped ? 'cancelled' : 'succeeded');
      const { task, evidence, history } = await w.task(taskId);
      expect(task.verification).toMatchObject({
        latestCommit: stopped ? null : sha('b'),
        latestObservedTest: stopped ? null : 'passed',
      });
      // It stays the agent's own word. The server only knows during which run it was said.
      for (const e of evidence) {
        expect(e).toMatchObject({ duringRunId: run.id });
        expect(e.workerRunId).toBeUndefined();
      }
      expect(history.every((h) => !h.workerRunId)).toBe(true);
      expect(task.state).toBe(stopped ? 'in_progress' : 'completed');
    }
  });

  it('but what it completed after it had got the task back is not taken away', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId, 60);
    await say(taskId, 'in_progress');
    await stop(run);
    await w.complete(w.impl, run, {}, 'cancelled');
    await giveBack(taskId);
    for (const state of ['in_progress', 'completed'])
      expect((await say(taskId, state)).status).toBe(200);
    expect((await w.complete(w.impl, run, DONE)).status).toBe(409);
    expect((await facts(taskId)).state).toBe('completed');
  });
});

describe('what the agent’s own hooks report', () => {
  const testEvent = (c: string, exitCode: number) => ({
    type: 'test_run',
    test: { command: 'x', passed: 1, failed: exitCode, exitCode, commit: sha(c) },
  });
  const eventsOf = async (taskId: string) =>
    (await w.task(taskId)).events as Array<TaskDetail['events'][number]>;

  it('after the cancellation is shown, and is not the task’s work', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await hookCommit(taskId, 'a');
    await hook(taskId, testEvent('a', 0));
    expect(await facts(taskId)).toMatchObject({
      ...{ latestCommit: sha('a'), latestObservedTest: 'passed' },
    });
    await stop(run);
    expect(await facts(taskId)).toMatchObject({ latestCommit: null, latestObservedTest: null });
    for (const over of [false, true]) {
      if (over) await w.complete(w.impl, run, {}, 'cancelled');
      expect((await hookCommit(taskId, 'b')).data.results[0]!.status).toBe('created');
      await hook(taskId, testEvent('b', 0));
      expect(await facts(taskId)).toMatchObject({ latestCommit: null, latestObservedTest: null });
    }
    const seen = await eventsOf(taskId);
    expect(seen).toHaveLength(6);
    for (const e of seen) expect(e).toMatchObject({ duringRunId: run.id });

    await giveBack(taskId);
    await hookCommit(taskId, 'c');
    await hook(taskId, testEvent('c', 0));
    expect(await facts(taskId)).toMatchObject({
      ...{ latestCommit: sha('c'), latestObservedTest: 'passed' },
    });
  });

  it('counts as before without a run, and a caller cannot name one', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, DONE);
    await hook(taskId, { type: 'commit_created', sha: sha('a') });
    const forged = await w.impl.call('POST', '/events', {
      events: [
        {
          ...{
            eventKey: 'hook-event-forged',
            sessionId: w.impl.session,
            taskId,
            duringRunId: run.id,
          },
          ...{ occurredAt: '2026-12-24T09:00:00Z', source: 'observed' },
          data: { type: 'commit_created', sha: sha('b') },
        },
      ],
    });
    expect(forged.status).toBe(200);
    for (const e of await eventsOf(taskId)) expect(e.duringRunId).toBeUndefined();
    expect((await facts(taskId)).latestCommit).toBe(sha('b'));
  });

  it('cannot hide a failed test of the current commit by being stopped', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const first = await start(taskId);
    await w.complete(w.impl, first, w.made('src/pay.ts', sha('a'), first.id));
    const second = await start(taskId);
    await hook(taskId, testEvent('a', 1));
    await stop(second);
    await w.complete(w.impl, second, {}, 'cancelled');
    expect((await facts(taskId)).latestObservedTest).toBe('failed');
  });
});

describe('the verdict of a review run that was cancelled', () => {
  const answer = (id: string, how: object = {}) =>
    w.rev.call('POST', `/reviews/${id}/results`, {
      ...{ as: w.rev.ref, verdict: 'approve', summary: 'ok', findings: [], ...how },
    });

  it('is not taken under any label, nor for the review run that follows', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const first = (await w.claim(w.rev, 60))!;
    const id = first.workspace!.reviewRequestId!;
    w.later(120_000);
    await stop(first);
    const refused = async () => {
      for (const how of [...LABELS.map((via) => (via ? { via } : {})), token(first)])
        expect((await answer(id, how)).status).toBeGreaterThanOrEqual(400);
      const { task, reviews } = await w.task(taskId);
      expect(reviews.flatMap((r) => r.results)).toEqual([]);
      expect(task.verification.independentReview).toBeNull();
    };
    await refused();
    const again = await w.alan.call<Run>('POST', '/runs', {
      ...{ as: w.alan.ref, taskId, agent: w.rev.ref, mode: 'review' },
      workspace: { repository: REPO, commit: sha('a'), reviewRequestId: id },
    });
    expect(again.status).toBe(201);
    await refused();
    const second = (await w.claim(w.rev))!;
    expect(second.id).toBe(again.data.id);
    await refused();
    expect((await answer(id, { via: 'worker', ...token(second) })).status).toBe(201);
    expect((await w.task(taskId)).task.verification.independentReview).toBe('approve');
  });

  it('nor from a worker whose time is over, also once the review has another run', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const first = (await w.claim(w.rev))!;
    const id = first.workspace!.reviewRequestId!;
    pastItsTime(first);
    for (const how of [{ via: 'worker', ...token(first) }, token(first), { via: 'worker' }])
      expect((await answer(id, how)).status).toBe(400);
    const again = await w.alan.call<Run>('POST', '/runs', {
      ...{ as: w.alan.ref, taskId, agent: w.rev.ref, mode: 'review' },
      workspace: { repository: REPO, commit: sha('a'), reviewRequestId: id },
    });
    expect(again.status).toBe(201);
    const refused = async () => {
      expect((await w.runs()).find((r) => r.id === first.id)!.status).toBe('running');
      for (const how of [{ via: 'worker', ...token(first) }, token(first), { via: 'worker' }])
        expect((await answer(id, how)).status).toBe(409);
      for (const via of LABELS)
        expect((await answer(id, via ? { via } : {})).status, via).toBeGreaterThanOrEqual(400);
      const { task, reviews } = await w.task(taskId);
      expect(reviews.flatMap((r) => r.results)).toEqual([]);
      expect(task.verification.independentReview).toBeNull();
    };
    await refused();
    const second = (await w.claim(w.rev))!;
    expect(second.id).toBe(again.data.id);
    await refused();
    expect((await answer(id, { via: 'worker', ...token(second) })).status).toBe(201);
    expect((await w.task(taskId)).task.verification.independentReview).toBe('approve');
  });

  it('nor from a worker without a lease once a run of the review was paused', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const first = (await w.claim(w.rev))!;
    const id = first.workspace!.reviewRequestId!;
    const as = { as: w.alan.ref };
    expect((await w.alan.call('POST', `/runs/${first.id}/pause`, as)).status).toBe(200);
    expect((await answer(id, { via: 'worker' })).status).toBe(409);
    expect((await w.alan.call('POST', `/runs/${first.id}/resume`, as)).status).toBe(200);
    const next = (await w.claim(w.rev))!;
    expect(next.id).toBe(first.id);
    for (const how of [{ via: 'worker' }, { via: 'worker', ...token(first) }])
      expect((await answer(id, how)).status).toBe(409);
    expect((await w.task(taskId)).reviews.flatMap((r) => r.results)).toEqual([]);
    expect((await answer(id, { via: 'worker', ...token(next) })).status).toBe(201);
  });

  it('but a worker of an earlier version still delivers that of a run under way', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const id = (await w.claim(w.rev))!.workspace!.reviewRequestId!;
    expect((await answer(id, { via: 'worker' })).status).toBe(201);
  });

  it('nor from a worker that has not stopped yet, once the review has another run', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const first = (await w.claim(w.rev))!;
    const id = first.workspace!.reviewRequestId!;
    await stop(first);
    expect((await w.runs()).find((r) => r.id === first.id)!.status).toBe('running');
    const again = await w.alan.call<Run>('POST', '/runs', {
      ...{ as: w.alan.ref, taskId, agent: w.rev.ref, mode: 'review' },
      workspace: { repository: REPO, commit: sha('a'), reviewRequestId: id },
    });
    expect(again.status).toBe(201);
    for (const how of [{ via: 'worker', ...token(first) }, token(first), { via: 'worker' }, {}])
      expect((await answer(id, how)).status).toBeGreaterThanOrEqual(400);
    const { task, reviews } = await w.task(taskId);
    expect(reviews.flatMap((r) => r.results)).toEqual([]);
    expect(task.verification.independentReview).toBeNull();
  });

  it('the reviewer answers by themself when no run of theirs was stopped', async () => {
    w = await loopWorld();
    const taskId = await newTask();
    const run = await start(taskId);
    await w.complete(w.impl, run, w.made('src/pay.ts', sha('a'), run.id));
    const review = (await w.task(taskId)).reviews[0]!;
    expect((await answer(review.id)).status).toBe(201);
  });

  it('nor does a review that never had a run ask for one, under any label', async () => {
    w = await loopWorld();
    for (const via of LABELS) {
      const asked = await w.alan.call('POST', '/reviews', {
        ...{ as: w.alan.ref, project: 'core', reviewer: w.rev.ref, commit: sha('a') },
        requirements: 'Is it right?',
      });
      expect(asked.status).toBe(201);
      expect((await answer(asked.data.id, via ? { via } : {})).status, via).toBe(201);
    }
  });
});
