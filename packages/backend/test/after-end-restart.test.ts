/**
 * What follows a run's end (the review, the objective's next task, word to the owner) is owed from
 * the moment the end is stored. A server that stops right then does it when it starts again, once.
 */
import { afterEach, expect, it } from 'vitest';
import { afterRestart } from '../src/services/after-answer';
import { completeRun, reapExpiredRuns } from '../src/services/runs';
import { startServer } from './helpers';
import { type LoopWorld, loopWorld, sha } from './loop-world';

let w: LoopWorld;
let again: Awaited<ReturnType<typeof startServer>> | undefined;
afterEach(async () => {
  await again?.close();
  again = undefined;
  await w?.close();
});

/** The server stops where it is and starts again on the same database. */
async function restart() {
  const { dbPath } = w.s;
  const at = w.s.app.ctx.now().getTime() + 1000;
  await w.s.close();
  again = await startServer(dbPath, () => new Date(at), { auth: 'required', managedRuns: 'on' });
  const { db } = again.app;
  return {
    ctx: again.app.ctx,
    reviews: () => db.all('SELECT id FROM reviews').length,
    runs: () =>
      db
        .all<{ doc: string }>('SELECT doc FROM runs ORDER BY rowid')
        .map((r) => JSON.parse(r.doc) as { mode?: string; status: string })
        .map((r) => `${r.mode}:${r.status}`),
    told: () => db.all("SELECT id FROM messages WHERE sender LIKE 'system%'").length,
  };
}

it('an implementation that ended as the server stopped still gets its review', async () => {
  w = await loopWorld();
  await w.objective({ maxConcurrentRuns: 1 });
  const r = (await w.claim(w.impl))!;
  await w.impl.call('PATCH', `/tasks/${r.taskId}`, {
    ...{ as: w.impl.ref, state: 'in_progress', via: 'worker' },
  });
  // All that /complete stores before anything follows; then the process is gone.
  const ended = completeRun(w.s.app.ctx, r.id, {
    ...{ as: w.impl.ref, leaseToken: r.lease!.token, outcome: 'succeeded' },
    result: w.made('src/a.js', sha('a'), r.id),
  });
  expect(ended.status).toBe('succeeded');
  const now = await restart();
  expect(now.reviews()).toBe(1);
  expect(now.runs()).toEqual(['plan:succeeded', 'implement:succeeded', 'review:queued']);
  // Nothing is left to do, however often it looks.
  afterRestart(now.ctx);
  expect(now.reviews()).toBe(1);
});

it('a plan that was accepted as the server stopped still starts its tasks', async () => {
  w = await loopWorld();
  const o = await w.planning({ maxConcurrentRuns: 1 });
  completeRun(w.s.app.ctx, o.run.id, {
    ...{ as: w.rev.ref, leaseToken: o.run.lease!.token, outcome: 'succeeded' },
    result: {
      provider: 'simulated',
      output: {
        ...{ acknowledged: true, outcome: 'completed', summary: 'planned' },
        plan: { tasks: [w.planned('a'), w.planned('b')] },
      },
    },
  });
  const now = await restart();
  expect(now.runs()).toEqual(['plan:succeeded', 'implement:queued']);
});

it('a run the reaper ended as the server stopped is still reported to its owner', async () => {
  w = await loopWorld();
  await w.objective({ maxConcurrentRuns: 1 });
  const r = (await w.claim(w.impl, 60))!;
  w.db.run("UPDATE runs SET doc = json_set(doc, '$.maxAttempts', 1) WHERE id = ?", r.id);
  w.later(120_000);
  const before = w.db.all("SELECT id FROM messages WHERE sender LIKE 'system%'").length;
  expect(reapExpiredRuns(w.s.app.ctx)).toEqual([r.id]);
  const now = await restart();
  expect(now.told()).toBeGreaterThan(before);
});
