/** What a corrective run is told about the attempts before it. */
import { expect, it } from 'vitest';
import type { Run, TaskDetail } from '@ycs/protocol';
import { priorAttemptsSummary } from '../packages/client/src/runtime/worker';

const run = { id: 'run_now', taskId: 'tsk_1' } as Run;
const detail = (rounds: number, perRound: number, summary: (r: number, i: number) => string) =>
  ({
    history: [],
    // Oldest first, as the backend returns them.
    reviews: Array.from({ length: rounds }, (_, r) => ({
      id: `rvw_${r}`,
      results: [
        {
          verdict: 'request_changes',
          findings: Array.from({ length: perRound }, (_, i) => ({
            severity: 'major',
            summary: summary(r, i),
          })),
        },
      ],
    })),
  }) as unknown as TaskDetail;

it('keeps the findings of the latest review when there are too many', () => {
  const text = priorAttemptsSummary(
    run,
    detail(6, 5, (r, i) => `round ${r} finding ${i}.`),
    [],
  );
  for (let i = 0; i < 5; i++) expect(text).toContain(`round 5 finding ${i}.`);
  expect(text).not.toContain('round 0 finding');
  expect(text).toContain('10 older');
});

it('stays within its limit without cutting a finding short', () => {
  const text = priorAttemptsSummary(
    run,
    detail(4, 5, (r, i) => `round ${r} finding ${i}. ${'x'.repeat(560)} END`),
    [],
  );
  expect(text.length).toBeLessThanOrEqual(8000);
  expect(text).toContain('round 3 finding 0.');
  const lines = text.split('\n').filter((l) => l.startsWith('- [major]'));
  expect(lines.length).toBeGreaterThan(5);
  for (const l of lines) expect(l).toContain('END');
  expect(text).toMatch(/\d+ older requested fixes? not shown/);
});
