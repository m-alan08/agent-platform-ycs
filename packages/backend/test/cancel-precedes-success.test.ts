/**
 * A run that somebody cancelled never ends as a success, whatever its worker reports afterwards and
 * however valid its lease is (Codex's finding on 62e7cd6: `completeRun` looked at the reported
 * outcome first). Workers are played over HTTP and do not cooperate: they report success although
 * they were asked to stop. See loop-world.ts for the people and agents.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatDetail, Run } from '@ycs/protocol';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(() => w?.close());

const DONE = {
  provider: 'simulated',
  output: { acknowledged: true, outcome: 'completed', summary: 'done' },
};
const cancelRun = (id: string) =>
  w.alan.call<Run>('POST', `/runs/${id}/cancel`, { as: w.alan.ref });
const cancelTask = (id: string) =>
  w.alan.call('PATCH', `/tasks/${id}`, { as: w.alan.ref, state: 'cancelled' });
const cancelObjective = (id: string) =>
  w.alan.call('POST', `/objectives/${id}/cancel`, { as: w.alan.ref });
const stored = async (id: string) => (await w.alan.call<Run>('GET', `/runs/${id}`)).data;
const beat = (run: Run, token = run.lease!.token) =>
  w.impl.call<{ cancelRequested: boolean }>('POST', `/runs/${run.id}/heartbeat`, {
    ...{ as: w.impl.ref, leaseToken: token, leaseSeconds: 600 },
  });
const subjects = async () => (await w.told()).map((m) => m.subject);
/** What the real worker does to the task just before it reports a success. */
const claimsCompleted = async (run: Run) => {
  const lease = { as: w.impl.ref, via: 'worker', leaseToken: run.lease!.token };
  for (const state of ['in_progress', 'completed'])
    await w.impl.call('PATCH', `/tasks/${run.taskId}`, { ...lease, state });
};
const reviewsOf = async (taskId: string) => (await w.task(taskId)).reviews;
const reviewRuns = async () => (await w.runs()).filter((r) => r.mode === 'review');

/** A task of Alan's outside any objective. */
const aTask = async () =>
  (
    await w.alan.call('POST', '/tasks', {
      ...{ as: w.alan.ref, project: 'core', title: 'Alone', assignee: w.impl.ref },
    })
  ).data.id;
const ask = async (taskId: string, mode: 'task' | 'implement') => {
  const res = await w.alan.call<Run>('POST', '/runs', {
    ...{ as: w.alan.ref, taskId, agent: w.impl.ref, mode },
    ...(mode === 'implement'
      ? { workspace: { repository: REPO, scope: ['src/'], test: 'unit' } }
      : {}),
  });
  expect(res.data.status).toBe('queued');
  return res.data;
};
/** A run of such a task that the implementer's worker holds. */
const held = async (mode: 'task' | 'implement') => {
  const taskId = await aTask();
  const { id } = await ask(taskId, mode);
  const run = (await w.claim(w.impl))!;
  expect(run.id).toBe(id);
  return run;
};

describe('a success reported after the run was cancelled', () => {
  it('ends the run as cancelled under a valid lease, and keeps what was reported', async () => {
    w = await loopWorld();
    const run = await held('task');
    expect((await cancelRun(run.id)).data).toMatchObject({
      ...{ status: 'running', cancelRequested: true },
    });
    const done = await w.complete(w.impl, run, DONE);
    expect(done.status).toBe(200);
    expect(done.data.status).toBe('cancelled');
    const after = await stored(run.id);
    expect(after).toMatchObject({ status: 'cancelled', result: DONE });
    expect(after.lease).toBeUndefined();
    expect(after.cancelRequested).toBeUndefined();
    expect(after.history.map((h) => h.to)).toEqual(['queued', 'running', 'running', 'cancelled']);
    expect(after.history.at(-2)).toMatchObject({
      ...{ note: 'cancel requested', by: `human:${w.alan.ref.id}` },
    });
  });

  it('does so too when the worker had acknowledged the request and renewed its lease', async () => {
    w = await loopWorld();
    const run = await held('task');
    await cancelRun(run.id);
    for (let i = 0; i < 2; i++) expect((await beat(run)).data.cancelRequested).toBe(true);
    expect((await w.complete(w.impl, run, DONE)).data.status).toBe('cancelled');
  });

  it('does so for a lease that lapsed after the request and that nobody took over', async () => {
    w = await loopWorld();
    const run = await held('task');
    await cancelRun(run.id);
    w.later(3_600_000);
    expect((await w.complete(w.impl, run, DONE)).data.status).toBe('cancelled');
  });

  it('is refused when the run had ended at once, because the lease had lapsed before', async () => {
    w = await loopWorld();
    const run = await held('task');
    w.later(3_600_000);
    expect((await cancelRun(run.id)).data.status).toBe('cancelled');
    const before = await stored(run.id);
    expect((await w.complete(w.impl, run, DONE)).status).toBe(409);
    expect(await stored(run.id)).toEqual(before);
  });

  it('is refused without the lease, and the request stays pending', async () => {
    w = await loopWorld();
    const run = await held('task');
    await cancelRun(run.id);
    const before = await stored(run.id);
    const forged = { ...run, lease: { ...run.lease!, token: 'not-the-token' } };
    expect((await w.complete(w.impl, forged, DONE)).status).toBe(409);
    expect(await stored(run.id)).toEqual(before);
    expect(before).toMatchObject({ status: 'running', cancelRequested: true });
  });

  it('counts once: sent again it changes nothing, and only the same report is answered', async () => {
    w = await loopWorld();
    const run = await held('implement');
    await cancelRun(run.id);
    const result = w.made('src/x.js', sha('a'), run.id);
    expect((await w.complete(w.impl, run, result)).data.status).toBe('cancelled');
    const before = [await stored(run.id), await subjects(), (await w.runs()).length];
    // Its worker may not have heard the answer: the same report gets it again.
    const again = await w.complete(w.impl, run, result);
    expect([again.status, again.data.status]).toEqual([200, 'cancelled']);
    for (const outcome of ['failed', 'cancelled'] as const)
      expect((await w.complete(w.impl, run, result, outcome)).status).toBe(409);
    expect((await beat(run)).status).toBe(409);
    expect([await stored(run.id), await subjects(), (await w.runs()).length]).toEqual(before);
  });

  it('is refused after the worker itself had reported that it stopped', async () => {
    w = await loopWorld();
    const run = await held('task');
    await cancelRun(run.id);
    expect((await w.complete(w.impl, run, {}, 'cancelled')).data.status).toBe('cancelled');
    expect((await w.complete(w.impl, run, DONE)).status).toBe(409);
    expect((await stored(run.id)).status).toBe('cancelled');
  });

  it('makes no difference when the cancellation is repeated, before or after', async () => {
    w = await loopWorld();
    const run = await held('task');
    const all = await Promise.all([1, 2, 3].map(() => cancelRun(run.id)));
    expect(all.map((r) => r.data.status)).toEqual(['running', 'running', 'running']);
    expect((await w.complete(w.impl, run, DONE)).data.status).toBe('cancelled');
    const before = await stored(run.id);
    expect(before.history.filter((h) => h.note === 'cancel requested')).toHaveLength(1);
    expect((await cancelRun(run.id)).status).toBe(400);
    expect(await stored(run.id)).toEqual(before);
  });

  it('never wins the race: whichever comes first decides', async () => {
    for (let i = 0; i < 4; i++) {
      w = await loopWorld();
      const run = await held('task');
      const [asked, done] = await Promise.all(
        i % 2
          ? [cancelRun(run.id), w.complete(w.impl, run, DONE)]
          : [w.complete(w.impl, run, DONE), cancelRun(run.id)].reverse(),
      );
      expect(done!.status).toBe(200);
      // Either the request was taken and the run is cancelled, or it came too late and was refused.
      expect((await stored(run.id)).status).toBe(asked!.status === 200 ? 'cancelled' : 'succeeded');
      if (i < 3) await w.close();
    }
  });
});

describe('what stays as it was', () => {
  it('without a cancellation a success is a success, and the loop goes on', async () => {
    w = await loopWorld();
    const run = await held('implement');
    await claimsCompleted(run);
    const done = await w.complete(w.impl, run, w.made('src/x.js', sha('a'), run.id));
    expect(done.data.status).toBe('succeeded');
    expect((await reviewsOf(run.taskId)).map((r) => r.commit)).toEqual([sha('a')]);
    expect((await reviewRuns()).map((r) => r.status)).toEqual(['queued']);
    // Cancelling it now is too late, and says so.
    expect((await cancelRun(run.id)).status).toBe(400);
    expect((await stored(run.id)).status).toBe('succeeded');
    // Said once more, it is answered and asks for no second review.
    expect((await w.complete(w.impl, run, DONE)).status).toBe(200);
    expect((await reviewsOf(run.taskId)).map((r) => r.commit)).toEqual([sha('a')]);
    expect((await w.complete(w.impl, run, DONE, 'failed')).status).toBe(409);
  });

  it('an objective without a cancellation starts the dependent task after the review', async () => {
    w = await loopWorld();
    const o = await w.objective({}, true);
    await w.implement('src/a.js', sha('a'));
    await w.verdict('approve');
    expect(await w.open()).toEqual(['Task b:implement:queued']);
    await w.implement('src/b.js', sha('b'));
    await w.verdict('approve');
    expect((await o.detail()).objective.status).toBe('ready_for_approval');
  });

  it.each([false, true])(
    'inconsistent evidence fails the run (cancel requested: %s)',
    async (cancelled) => {
      w = await loopWorld();
      const run = await held('implement');
      if (cancelled) await cancelRun(run.id);
      // Outside the declared scope, and not reported as such.
      const done = await w.complete(w.impl, run, w.made('secret/x.js', sha('a'), run.id));
      expect(done.data).toMatchObject({ status: 'failed', lastError: { kind: 'bad_output' } });
      expect(await reviewRuns()).toEqual([]);
      expect(await w.open()).toEqual([]);
    },
  );

  it('a failure reported after the request is cancelled and not tried again', async () => {
    w = await loopWorld();
    const run = await held('task');
    await cancelRun(run.id);
    expect((await w.complete(w.impl, run, {}, 'failed')).data.status).toBe('cancelled');
    expect(await w.claim(w.impl)).toBeNull();
  });
});

describe('nothing is built on a run that was cancelled', () => {
  it.each([0, 1])(
    'no review, no fix, no completed task; the owner decides (test exit %i)',
    async (exitCode) => {
      w = await loopWorld();
      const run = await held('implement');
      await cancelRun(run.id);
      await claimsCompleted(run);
      const result = w.made('src/x.js', sha('a'), run.id, exitCode);
      expect((await w.complete(w.impl, run, result)).data.status).toBe('cancelled');
      expect(await reviewsOf(run.taskId)).toEqual([]);
      expect(await w.open()).toEqual([]);
      const { task } = await w.task(run.taskId);
      expect(task.state).toBe('blocked');
      // The commit stays on record with the run, and is not the task's work.
      expect((await stored(run.id)).result?.workspace?.commit).toBe(sha('a'));
      expect(task.verification.latestCommit ?? null).toBeNull();
      expect(await subjects()).toEqual(['Needs you: Alone']);
      expect((await w.told())[0]!.body).toContain(sha('a'));
    },
  );

  it('does not disturb the run that the owner has started since', async () => {
    w = await loopWorld();
    const run = await held('implement');
    await cancelRun(run.id);
    const next = await ask(run.taskId, 'implement');
    const result = w.made('src/x.js', sha('a'), run.id);
    expect((await w.complete(w.impl, run, result)).data.status).toBe('cancelled');
    expect(await reviewsOf(run.taskId)).toEqual([]);
    expect(await subjects()).toEqual([]);
    expect((await w.task(run.taskId)).task.state).not.toBe('blocked');
    const claimed = (await w.claim(w.impl))!;
    expect(claimed.id).toBe(next.id);
    await claimsCompleted(claimed);
    await w.complete(w.impl, claimed, w.made('src/x.js', sha('b'), next.id));
    expect((await reviewsOf(run.taskId)).map((r) => r.commit)).toEqual([sha('b')]);
  });

  it('does not replace what the run started since has already made', async () => {
    w = await loopWorld();
    const run = await held('implement');
    await cancelRun(run.id);
    await ask(run.taskId, 'implement');
    const next = (await w.claim(w.impl))!;
    await claimsCompleted(next);
    await w.complete(w.impl, next, w.made('src/x.js', sha('b'), next.id));
    const late = await w.complete(w.impl, run, w.made('src/x.js', sha('a'), run.id));
    expect(late.data.status).toBe('cancelled');
    const { task, reviews } = await w.task(run.taskId);
    expect(reviews.map((r) => r.commit)).toEqual([sha('b')]);
    expect(task).toMatchObject({ state: 'completed', verification: { latestCommit: sha('b') } });
    expect(await subjects()).toEqual([]);
  });

  it('an approval that waited for it counts for the commit before it', async () => {
    w = await loopWorld();
    const first = await held('implement');
    await ask(first.taskId, 'implement');
    await claimsCompleted(first);
    await w.complete(w.impl, first, w.made('src/x.js', sha('a'), first.id));
    const second = (await w.claim(w.impl))!;
    await w.verdict('approve');
    await cancelRun(second.id);
    const result = w.made('src/x.js', sha('b'), second.id);
    expect((await w.complete(w.impl, second, result)).data.status).toBe('cancelled');
    const { task, reviews } = await w.task(first.taskId);
    expect(reviews.map((r) => r.commit)).toEqual([sha('a')]);
    expect(task.verification).toMatchObject({
      ...{ latestCommit: sha('a'), independentReview: 'approve' },
    });
    expect(await subjects()).toEqual(['Ready for your approval: Alone']);
    expect(await w.open()).toEqual([]);
  });

  it('a review run counts neither, and its verdict is refused', async () => {
    w = await loopWorld();
    const run = await held('implement');
    await w.complete(w.impl, run, w.made('src/x.js', sha('a'), run.id));
    const review = (await w.claim(w.rev))!;
    await cancelRun(review.id);
    const id = review.workspace!.reviewRequestId!;
    const verdict = await w.rev.call('POST', `/reviews/${id}/results`, {
      ...{ as: w.rev.ref, verdict: 'approve', summary: 'ok', findings: [], via: 'worker' },
    });
    expect(verdict.status).toBe(400);
    expect((await w.complete(w.rev, review, DONE)).data.status).toBe('cancelled');
    const { task, reviews } = await w.task(run.taskId);
    expect(reviews.flatMap((r) => r.results)).toEqual([]);
    expect(task.verification.independentReview).toBeNull();
  });
});

it('an answer that was stopped stays stopped, and shows what had been seen of it', async () => {
  w = await loopWorld();
  const { chat } = (
    await w.alan.call<ChatDetail>('POST', '/chats', {
      ...{ as: w.alan.ref, project: 'core', repository: REPO, text: 'Fix it' },
      agentId: w.impl.ref.id,
    })
  ).data;
  const run = (await w.claim(w.impl))!;
  const lease = { as: w.impl.ref, leaseToken: run.lease!.token };
  await w.impl.call('POST', `/runs/${run.id}/live`, {
    ...{ ...lease, seq: 1, text: 'The first half', thinking: '', thinkingSeconds: 1 },
  });
  await w.alan.call('POST', `/chats/${chat.id}/stop`, { as: w.alan.ref });
  const made = w.made('src/x.js', sha('a'), run.id);
  const done = await w.impl.call<Run>('POST', `/runs/${run.id}/complete`, {
    ...{ ...lease, outcome: 'succeeded', trace: { thinkingSeconds: 2 } },
    result: { ...made, output: { ...made.output, reply: 'The first half and the rest' } },
  });
  expect(done.data.status).toBe('cancelled');
  const { data } = await w.alan.call<ChatDetail>('GET', `/chats/${chat.id}`);
  expect(data.chat.status.state).toBe('stopped');
  expect(data.entries.at(-1)).toMatchObject({
    ...{ type: 'answer', text: 'The first half', unfinished: true },
  });
});

it('leaves no completed task behind when the server ends the task with the answer (1.21.0)', async () => {
  w = await loopWorld();
  for (const stopped of [true, false]) {
    const { chat } = (
      await w.alan.call<ChatDetail>('POST', '/chats', {
        ...{ as: w.alan.ref, project: 'core', text: `Say it ${stopped}`, agentId: w.impl.ref.id },
      })
    ).data;
    const run = (await w.claim(w.impl))!;
    if (stopped) await w.alan.call('POST', `/chats/${chat.id}/stop`, { as: w.alan.ref });
    const done = await w.impl.call<Run>('POST', `/runs/${run.id}/complete`, {
      ...{ as: w.impl.ref, leaseToken: run.lease!.token, outcome: 'succeeded', settle: true },
      result: { ...DONE, output: { ...DONE.output, reply: 'All of it' } },
    });
    expect(done.data.status).toBe(stopped ? 'cancelled' : 'succeeded');
    expect((await w.task(run.taskId)).task.state).toBe(stopped ? 'in_progress' : 'completed');
  }
});

describe('the task of a run that was cancelled', () => {
  const stateOf = async (taskId: string) => (await w.task(taskId)).task.state;
  /** Without a policy nobody looks after the task when its run ends. */
  const alone = async () => {
    const off = await w.alan.call('PUT', `/agents/${w.impl.ref.id}/autonomy`, {
      ...{ as: w.alan.ref, reviewer: w.rev.ref, project: 'core', repository: REPO },
      ...{ scope: ['src/'], test: 'unit', enabled: false },
    });
    expect(off.status).toBe(200);
  };

  it.each(['cancelled before', 'cancelled after'] as const)(
    'does not stay completed: %s the worker said that it is',
    async (order) => {
      w = await loopWorld();
      await alone();
      const run = await held('task');
      if (order === 'cancelled before') await cancelRun(run.id);
      await claimsCompleted(run);
      if (order === 'cancelled after') await cancelRun(run.id);
      expect((await w.complete(w.impl, run, DONE)).data.status).toBe('cancelled');
      expect(await stateOf(run.taskId)).toBe('in_progress');
      const { history } = await w.task(run.taskId);
      expect(history.at(-1)).toMatchObject({ from: 'completed', by: { kind: 'system' } });
      expect(history.at(-1)!.note).toContain(run.id);
    },
  );

  it('nor when the worker is gone before it reports the run', async () => {
    w = await loopWorld();
    await alone();
    const taskId = await aTask();
    await ask(taskId, 'task');
    const run = (await w.claim(w.impl, 30))!;
    await claimsCompleted(run);
    await cancelRun(run.id);
    w.later(3_600_000);
    expect(await w.claim(w.impl)).toBeNull();
    expect((await stored(run.id)).status).toBe('cancelled');
    expect(await stateOf(taskId)).toBe('in_progress');
  });

  it('nor when its lease had lapsed before the request', async () => {
    w = await loopWorld();
    await alone();
    const taskId = await aTask();
    await ask(taskId, 'task');
    const run = (await w.claim(w.impl, 30))!;
    await claimsCompleted(run);
    w.later(3_600_000);
    expect((await cancelRun(run.id)).data.status).toBe('cancelled');
    expect(await stateOf(taskId)).toBe('in_progress');
  });

  it('nor when the run fails instead, because its evidence contradicts itself', async () => {
    w = await loopWorld();
    await alone();
    const run = await held('implement');
    await claimsCompleted(run);
    await cancelRun(run.id);
    const result = w.made('elsewhere/x.js', sha('a'), run.id);
    expect((await w.complete(w.impl, run, result)).data.status).toBe('failed');
    expect(await stateOf(run.taskId)).toBe('in_progress');
  });

  it('stays completed when its run had succeeded first, or another run completed it', async () => {
    w = await loopWorld();
    await alone();
    const run = await held('task');
    await claimsCompleted(run);
    expect((await w.complete(w.impl, run, DONE)).data.status).toBe('succeeded');
    expect((await cancelRun(run.id)).status).toBe(400);
    expect(await stateOf(run.taskId)).toBe('completed');

    const first = await held('task');
    await cancelRun(first.id);
    const { id } = await ask(first.taskId, 'task');
    const second = (await w.claim(w.impl))!;
    expect(second.id).toBe(id);
    await claimsCompleted(second);
    await w.complete(w.impl, second, DONE);
    expect((await w.complete(w.impl, first, DONE)).data.status).toBe('cancelled');
    expect(await stateOf(first.taskId)).toBe('completed');
  });
});

describe('an objective', () => {
  const finish = async (run: Run, file: string, commit: string) => {
    await claimsCompleted(run);
    return w.complete(w.impl, run, w.made(file, commit, run.id));
  };

  it('does not start the task that depends on the cancelled run', async () => {
    w = await loopWorld();
    const o = await w.objective({}, true);
    const run = (await w.claim(w.impl))!;
    expect(run.taskId).toBe(o.a);
    await cancelRun(run.id);
    expect((await finish(run, 'src/a.js', sha('a'))).data.status).toBe('cancelled');
    expect(await w.open()).toEqual([]);
    expect((await w.runs()).filter((r) => r.taskId === o.b)).toEqual([]);
    expect(await reviewsOf(o.a)).toEqual([]);
    const { objective } = await o.detail();
    expect(objective.status).toBe('blocked');
    expect(objective.reportedReviewed ?? []).toEqual([]);
  });

  it('goes on with an independent task, and only with that', async () => {
    w = await loopWorld();
    const o = await w.objective({ maxConcurrentRuns: 1 });
    const run = (await w.claim(w.impl))!;
    await cancelRun(run.id);
    await finish(run, 'src/a.js', sha('a'));
    expect(await reviewsOf(o.a)).toEqual([]);
    expect(await w.open()).toEqual(['Task b:implement:queued']);
    expect((await o.detail()).objective.status).toBe('running');
  });

  it.each([false, true])(
    'a cancelled task stays cancelled when its worker reports success (dependent task: %s)',
    async (dependent) => {
      w = await loopWorld();
      const o = await w.objective({ maxConcurrentRuns: 1 }, dependent);
      const run = (await w.claim(w.impl))!;
      expect((await cancelTask(o.a)).status).toBe(200);
      expect(await stored(run.id)).toMatchObject({ status: 'running', cancelRequested: true });
      expect((await finish(run, 'src/a.js', sha('a'))).data.status).toBe('cancelled');
      const { task, reviews } = await w.task(o.a);
      expect(task.state).toBe('cancelled');
      expect(reviews).toEqual([]);
      expect(await w.open()).toEqual(dependent ? [] : ['Task b:implement:queued']);
      expect((await o.detail()).objective.status).toBe(dependent ? 'blocked' : 'running');
      expect(await subjects()).not.toContain('Needs you: Task a');
    },
  );

  it.each([false, true])(
    'a cancelled objective stays cancelled when a worker reports success (heartbeat first: %s)',
    async (first) => {
      w = await loopWorld();
      const o = await w.objective({ maxConcurrentRuns: 1 });
      const run = (await w.claim(w.impl))!;
      expect((await cancelObjective(o.id)).status).toBe(200);
      if (first) expect((await beat(run)).data.cancelRequested).toBe(true);
      const told = await subjects();
      expect((await finish(run, 'src/a.js', sha('a'))).data.status).toBe('cancelled');
      expect((await o.detail()).objective.status).toBe('cancelled');
      expect(await w.open()).toEqual([]);
      expect(await reviewsOf(o.a)).toEqual([]);
      expect(await subjects()).toEqual(told);
      expect([await w.claim(w.impl), await w.claim(w.rev)]).toEqual([null, null]);
    },
  );

  it('does not accept the plan of a cancelled planning run', async () => {
    w = await loopWorld();
    const o = await w.planning();
    await cancelRun(o.run.id);
    expect((await w.plan(o.run, [w.planned('a')])).data.status).toBe('cancelled');
    const { objective } = await o.detail();
    expect(objective.status).toBe('blocked');
    expect(objective.statusReason).toContain('the planning run cancelled');
    expect(objective.tasks).toEqual([]);
    expect(await w.open()).toEqual([]);
    expect(await w.claim(w.impl)).toBeNull();
  });

  it('does not accept a plan after it was cancelled itself', async () => {
    w = await loopWorld();
    const o = await w.planning();
    await cancelObjective(o.id);
    expect((await w.plan(o.run, [w.planned('a')])).data.status).toBe('cancelled');
    const { objective } = await o.detail();
    expect(objective).toMatchObject({ status: 'cancelled', tasks: [] });
    expect(await w.open()).toEqual([]);
  });
});
