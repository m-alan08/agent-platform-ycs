/**
 * The statements every claim, every heartbeat of the reaper and every look at a task's runs make
 * must find their rows through an index: the runs table keeps every run there ever was.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { SqlValue } from '@ycs/storage';
import { afterRestart } from '../src/services/after-answer';
import { reapExpiredRuns } from '../src/services/runs';
import { type LoopWorld, loopWorld } from './loop-world';

let w: LoopWorld;
afterEach(() => w?.close());

/** How SQLite reads `runs` for each statement on it that `act` makes. */
async function plans(act: () => unknown) {
  const { db } = w;
  const seen = new Map<string, SqlValue[]>();
  const all = db.all.bind(db);
  db.all = ((sql: string, ...params: SqlValue[]) => {
    if (/FROM runs\b/.test(sql)) seen.set(sql, params);
    return all(sql, ...params);
  }) as typeof db.all;
  try {
    await act();
  } finally {
    db.all = all;
  }
  return [...seen].map(([sql, params]) => ({
    sql: sql.replace(/\s+/g, ' ').trim(),
    plan: all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
      .map((p) => p.detail)
      .filter((d) => /\bruns\b/.test(d))
      .join('; '),
  }));
}
const planOf = (found: Awaited<ReturnType<typeof plans>>, start: string) => {
  const one = found.find((p) => p.sql.startsWith(start));
  expect(one, start).toBeDefined();
  return one!.plan;
};

describe('the runs table is read through its indexes', () => {
  it('a claim looks only at the runs of its agent that are still open', async () => {
    w = await loopWorld();
    await w.objective();
    const found = await plans(() => w.claim(w.impl));
    const plan = planOf(found, 'SELECT doc FROM runs WHERE agent_id = ?');
    expect(plan).toContain('agent_id=? AND status=?');
  });

  it("a task's runs are found by the task", async () => {
    w = await loopWorld();
    await w.objective();
    const found = await plans(() => w.implement('src/a.js', 'a'.repeat(40)));
    const byTask = found.filter((p) => /FROM runs WHERE task_id = \?/.test(p.sql));
    expect(byTask.length).toBeGreaterThan(0);
    for (const p of byTask) expect(p.plan, p.sql).not.toMatch(/SCAN runs/);
  });

  it('the reaper and what a stopped server left undone do not read every run', async () => {
    w = await loopWorld();
    await w.objective();
    const found = await plans(() => {
      reapExpiredRuns(w.s.app.ctx);
      afterRestart(w.s.app.ctx);
    });
    expect(planOf(found, "SELECT doc FROM runs WHERE status = 'running'")).toContain(
      'USING INDEX runs_leased',
    );
    expect(planOf(found, 'SELECT id FROM runs WHERE')).toContain('USING INDEX runs_owing');
  });
});
