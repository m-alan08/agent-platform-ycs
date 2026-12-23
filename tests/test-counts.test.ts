import { describe, expect, it } from 'vitest';
import { parseTestOutput, testCounts } from '../packages/client/src/cli-parse';
import { parseCounts } from '../packages/client/src/runtime';

describe('test counts read from a runner’s own summary', () => {
  it.each([
    ['Vitest', ' Test Files  3 passed (3)\n      Tests  34 passed (34)\n', [34, 0, 0]],
    ['Vitest, everything failed', '      Tests  3 failed (3)\n', [0, 3, 0]],
    ['Vitest, mixed', '      Tests  1 failed | 5 passed | 2 skipped (8)\n', [5, 1, 2]],
    [
      'Vitest, in color',
      '\u001b[2m      Tests \u001b[22m \u001b[32m7 passed\u001b[39m (7)\n',
      [7, 0, 0],
    ],
    ['Jest, mixed', 'Tests:       1 failed, 2 skipped, 12 passed, 15 total\n', [12, 1, 2]],
    ['node --test, TAP', '# tests 4\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 1\n', [2, 1, 1]],
    ['node --test, spec', 'ℹ tests 4\nℹ pass 3\nℹ fail 1\nℹ skipped 0\n', [3, 1, 0]],
    ['pytest', '==== 1 failed, 11 passed, 2 skipped in 0.12s ====\n', [11, 1, 2]],
    [
      'Playwright',
      '  1 failed\n    a.spec.ts:3:1 › logs in\n  2 skipped\n  5 passed (3.2s)\n',
      [5, 1, 2],
    ],
    // `test.fails`: an item this parser does not know must not discard the ones it does.
    ['Vitest, an expected failure', '      Tests  3 passed | 1 expected fail (4)\n', [3, 0, 0]],
    ['pytest, reruns', '==== 1 failed, 5 passed, 2 rerun in 0.12s ====\n', [5, 1, 0]],
    ['several packages', 'a:  Tests  2 passed (2)\nb:  Tests  3 passed (3)\n', [5, 0, 0]],
  ])('%s', (_name, text, [passed, failed, skipped]) => {
    expect(testCounts(text)).toEqual({ passed, failed, skipped });
    expect(parseTestOutput(text)).toEqual({ passed, failed, skipped });
    expect(parseCounts(text)).toEqual({ passed, failed });
  });

  it('does not take ordinary log lines for a summary', () => {
    const log =
      'retrying after 5 failed attempts\nuser 12 passed validation\nTests: 4 passed validation\nTests 5 retries\n';
    expect(testCounts(log)).toBeNull();
    expect(parseTestOutput(log)).toEqual({ passed: 0, failed: 0, skipped: 0 });
    expect(parseCounts(log)).toEqual({});
  });
});
