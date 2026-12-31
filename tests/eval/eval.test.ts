/**
 * The evaluation of the harness: every scenario, measured. `pnpm eval` writes the scorecard to
 * docs/evals/scorecard.json; `YCS_EVAL_BASELINE=1` measures without holding it to anything, which
 * is how the numbers from before a change are taken. See docs/evals/README.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type Row, runScenario, summarize } from './run';
import { SCENARIOS } from './scenarios';

const rows: Row[] = [];
const baseline = !!process.env.YCS_EVAL_BASELINE;

describe('evaluation of the harness', () => {
  it.each(SCENARIOS.map((s) => [s.name, s] as const))(
    '%s',
    async (_name, sc) => {
      const row = await runScenario(sc);
      rows.push(row);
      if (baseline) return;
      // Never: work that is wrong handed over as done.
      expect(row.falseCompletion, 'reviewed and wrong').toBe(false);
      expect(row.completed, `ended ${row.status}`).toBe(sc.expect.completes);
      if (row.completed) expect(row.correct).toBe(true);
      // Work that cannot go on comes to the owner; it does not just stop.
      else expect(row.ownerAsked).toBeGreaterThan(0);
      expect(row.modelCalls).toBeLessThanOrEqual(sc.expect.maxModelCalls);
    },
    180_000,
  );

  afterAll(() => {
    const out = process.env.YCS_EVAL_OUT;
    if (!out || rows.length !== SCENARIOS.length) return;
    const file = resolve(out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ summary: summarize(rows), scenarios: rows }, null, 2) + '\n',
    );
  });
});
