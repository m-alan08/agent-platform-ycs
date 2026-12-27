import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyProviderError, runProcess } from '../packages/client/src/runtime/executor';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-process-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const node = (script: string, onStdoutLine?: (l: string) => void) =>
  runProcess(process.execPath, ['-e', script], {
    cwd: dir,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
    ...(onStdoutLine ? { onStdoutLine } : {}),
  });

describe('provider output', () => {
  it('keeps a character whose bytes arrive in two pieces', async () => {
    const lines: string[] = [];
    const r = await node(
      `const b = Buffer.from('{"summary":"prêt ✓ 完了"}\\n');
       const cut = b.indexOf(0xe2) + 1; // inside the check mark
       process.stdout.write(b.subarray(0, cut));
       setTimeout(() => process.stdout.write(b.subarray(cut)), 200);
       process.stderr.write(Buffer.from([0xc3]));
       setTimeout(() => process.stderr.write(Buffer.from([0xa9])), 200);`,
      (l) => lines.push(l),
    );
    expect(lines).toEqual(['{"summary":"prêt ✓ 完了"}']);
    expect(r.stdout).toBe('{"summary":"prêt ✓ 完了"}\n');
    expect(r.stderr).toBe('é');
  });

  it('delivers a last line that has no line break', async () => {
    const lines: string[] = [];
    await node(`process.stdout.write('first\\nlast')`, (l) => lines.push(l));
    expect(lines).toEqual(['first', 'last']);
  });
});

describe('when a provider limit resets', () => {
  const now = new Date(2026, 11, 1, 13, 30, 0); // 1 December 2026, 13:30 local time
  const after = (text: string) => classifyProviderError(text, now).retryAfterSeconds;
  const until = (d: Date) => (d.getTime() - now.getTime()) / 1000 + 60;

  it('knows a free plan that is used up from a moment of too many requests', () => {
    // Grok's own words, 2026-12-25.
    const text =
      "Rate limited API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now.";
    expect(classifyProviderError(text, now).kind).toBe('usage_limit');
    expect(classifyProviderError('status 429 Too Many Requests', now).kind).toBe('rate_limit');
  });

  it.each([
    ['5-hour limit reached ∙ resets 3pm', new Date(2026, 11, 1, 15, 0)],
    [
      'Claude usage limit reached. Your limit will reset at 3pm (Europe/Paris).',
      new Date(2026, 11, 1, 15, 0),
    ],
    ['Usage limit reached, resets 9:15am', new Date(2026, 11, 2, 9, 15)],
    ['You have hit your usage limit. Try again at 5:04 AM.', new Date(2026, 11, 2, 5, 4)],
    ['You have hit your usage limit. Try again at 15:04.', new Date(2026, 11, 1, 15, 4)],
    [
      'You have hit your usage limit. Try again at Dec 4th, 2026 5:04 AM.',
      new Date(2026, 11, 4, 5, 4),
    ],
  ])('%s', (text, when) => {
    expect(classifyProviderError(text, now).kind).toBe('usage_limit');
    expect(after(text)).toBe(until(when));
  });

  it('adds up every part of a duration', () => {
    expect(after('usage limit reached, try again in 2 hours 30 minutes')).toBe(9000);
    expect(after('usage limit reached, resets in 1h 5m')).toBe(3900);
    expect(after('usage limit reached, try again in 3 days 4 hours')).toBe(76 * 3600);
    expect(after('rate limit: retry in 20 seconds')).toBe(20);
  });

  it('reads the time Claude Code appends to the message', () => {
    const at = Math.floor(now.getTime() / 1000) + 7200;
    expect(after(`Claude AI usage limit reached|${at}`)).toBe(7260);
  });

  it('never exceeds what the server accepts', () => {
    expect(after('usage limit reached, try again in 30 days')).toBe(7 * 24 * 3600);
  });

  it('does not invent a time', () => {
    expect(after('usage limit reached')).toBeUndefined();
    expect(after('usage limit reached, resets 5 of 7 quotas')).toBeUndefined();
    expect(after('usage limit reached, try again at 99:99')).toBeUndefined();
  });
});
