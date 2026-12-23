import type { TestOutcome } from '@ycs/protocol';

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
}

const KNOWN =
  'passed|failed|skipped|todo|pending|total|xfailed|xpassed|warnings?|errors?|deselected';
// An item of another kind ("1 expected fail", "2 rerun") is passed over, not a reason to discard the
// line, but only next to a count that is known: "4 passed validation" is no summary.
const COUNT = String.raw`\d+[ \t]+(?:(?:${KNOWN})|(?!(?:${KNOWN})\b)[a-z]+(?:[ \t]+[a-z]+)?)`;
const COUNTS = String.raw`(?=.*\d[ \t]+(?:${KNOWN})\b)${COUNT}(?:[ \t]*[|,][ \t]*${COUNT})*`;
/** Vitest "Tests  1 failed | 5 passed (6)", Jest "Tests: 1 failed, 5 passed, 6 total". */
const TESTS_LINE = new RegExp(
  String.raw`^(?:.*[: \t])?Tests:?[ \t]+(${COUNTS})[ \t]*(?:\(\d+\))?[ \t]*$`,
  'gm',
);
/** pytest "=== 1 failed, 5 passed in 0.12s ===". */
const PYTEST_LINE = new RegExp(String.raw`^=+ (${COUNTS}) in [\d.]+s.*$`, 'gm');
/** node --test, as TAP ("# pass 3") or, from Node 24 on, the spec reporter ("ℹ pass 3"). */
const NODE_LINE = /^(?:.*[: \t])?[#ℹ] (pass|fail|skipped) (\d+)[ \t]*$/gm;
/** Playwright: one count per line, "  5 passed (3.2s)". */
const PLAYWRIGHT_LINE = /^[ \t]*(\d+) (passed|failed|skipped)(?: \([\d.]+m?s\))?[ \t]*$/gm;

/**
 * The counts in a test runner's own summary, or null when there is none. Only summary lines are
 * read, never numbers in ordinary output. Several summaries (one per package) are added up.
 */
export function testCounts(output: string): TestCounts | null {
  // eslint-disable-next-line no-control-regex
  const text = output.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r$/gm, '');
  const c: TestCounts = { passed: 0, failed: 0, skipped: 0 };
  for (const re of [TESTS_LINE, PYTEST_LINE]) {
    const lines = [...text.matchAll(re)];
    if (!lines.length) continue;
    for (const [, counts] of lines)
      for (const [, n, what] of counts!.matchAll(/(\d+)[ \t]+(passed|failed|skipped)\b/g))
        c[what as keyof TestCounts] += Number(n);
    return c;
  }
  const node = [...text.matchAll(NODE_LINE)];
  if (node.some(([, what]) => what !== 'skipped')) {
    const key = { pass: 'passed', fail: 'failed', skipped: 'skipped' } as const;
    for (const [, what, n] of node) c[key[what as keyof typeof key]] += Number(n);
    return c;
  }
  const playwright = [...text.matchAll(PLAYWRIGHT_LINE)];
  for (const [, n, what] of playwright) c[what as keyof TestCounts] += Number(n);
  return playwright.length ? c : null;
}

export const parseTestOutput = (text: string): Pick<TestOutcome, 'passed' | 'failed' | 'skipped'> =>
  testCounts(text) ?? { passed: 0, failed: 0, skipped: 0 };

/** Text safe to print: no terminal control characters except newline and tab. */
export const printable = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** Options as `parseArgs` (tokens, not strict) saw them; `value` is missing for a bare flag. */
type Token = { kind: string; name?: string; rawName?: string; value?: string | undefined };
/** `--commit` alone means HEAD. */
const VALUE_OPTIONAL = new Set(['commit']);

/** What is wrong with the given options (unknown, or without its value), if anything. */
export function optionProblem(
  tokens: readonly Token[],
  known: Record<string, { type: 'string' | 'boolean' }>,
): string | null {
  for (const t of tokens) {
    if (t.kind !== 'option' || !t.name) continue;
    const def = Object.hasOwn(known, t.name) ? known[t.name] : undefined;
    if (!def) return `unknown option ${t.rawName ?? t.name}`;
    if (def.type === 'string' && t.value === undefined && !VALUE_OPTIONAL.has(t.name))
      return `--${t.name} needs a value`;
    if (def.type === 'boolean' && t.value !== undefined) return `--${t.name} takes no value`;
  }
  return null;
}
