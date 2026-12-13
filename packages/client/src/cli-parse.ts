import type { TestOutcome } from '@ycs/protocol';

export function parseTestOutput(text: string): Pick<TestOutcome, 'passed' | 'failed' | 'skipped'> {
  // Prefer a summary line such as Vitest "Tests  12 passed | 1 failed (13)" or Jest "Tests: 1 failed, 12 passed".
  const line = /^[ \t]*Tests:?[ \t]+(.*\d+[ \t]+(?:passed|failed).*)$/m.exec(text)?.[1] ?? text;
  const pick = (re: RegExp) => Number(re.exec(line)?.[1] ?? 0);
  return {
    passed: pick(/(\d+)\s+passed/),
    failed: pick(/(\d+)\s+failed/),
    skipped: pick(/(\d+)\s+skipped/),
  };
}
