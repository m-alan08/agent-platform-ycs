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
