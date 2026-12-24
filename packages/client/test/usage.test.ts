import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '@ycs/protocol';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type UsageReading,
  readCodexUsage,
  usageFromClaudeEvent,
  usageFromCodexLimits,
} from '../src/runtime';

const AT = 1_798_000_000;
const resetsAt = new Date(AT * 1000).toISOString();
const claude = (rate_limit_info: unknown) => ({ type: 'rate_limit_event', rate_limit_info });

describe('what the providers say about usage', () => {
  it('Claude Code: the window that limits, as a percentage', () => {
    expect(
      usageFromClaudeEvent(claude({ status: 'allowed_warning', utilization: 0.96, resetsAt: AT })),
    ).toEqual({ usedPercent: 96, resetsAt });
    // Nothing at the top while all is well, but every window; another model's own does not count.
    expect(
      usageFromClaudeEvent(
        claude({
          status: 'allowed',
          unifiedWindows: {
            five_hour: { utilization: 0.4, resetsAt: AT - 10 },
            seven_day: { utilization: 0.57, resetsAt: AT },
            seven_day_opus: { utilization: 1.2, resetsAt: AT },
          },
        }),
      ),
    ).toEqual({ usedPercent: 57, resetsAt });
  });

  it('Codex: the tighter of its two windows', () => {
    expect(
      usageFromCodexLimits({
        rateLimits: {
          primary: { usedPercent: 12, resetsAt: AT - 10 },
          secondary: { usedPercent: 95, resetsAt: AT },
        },
      }),
    ).toEqual({ usedPercent: 95, resetsAt });
  });

  it.each([
    null,
    {},
    'x',
    claude(null),
    claude({ status: 'allowed' }),
    claude({ utilization: '1' }),
  ])('anything else is no reading: %j', (v) => {
    expect(usageFromClaudeEvent(v)).toBeNull();
    expect(usageFromCodexLimits(v)).toBeNull();
    expect(usageFromCodexLimits({ rateLimits: v })).toBeNull();
  });
});

/** Stand-ins for the CLIs, with the messages their documentation and source describe. */
describe('while a run works', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'ycs-usage-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const bin = (body: string) => {
    const f = join(dir, 'cli');
    writeFileSync(f, `#!${process.execPath}\n${body}`);
    chmodSync(f, 0o755);
    return f;
  };
  const output = { acknowledged: true, outcome: 'completed', summary: 'ok' };
  const input = (seen: UsageReading[]) => ({
    run: { id: 'run_1' } as Run,
    prompt: 'p',
    workdir: dir,
    signal: new AbortController().signal,
    onUsage: (u: UsageReading) => void seen.push(u),
  });
  const CODEX = `
const say = (m) => console.log(JSON.stringify(m));
if (process.argv[2] === 'app-server') {
  let ready = false;
  require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') say({ id: m.id, result: {} });
    if (m.method === 'initialized') ready = true;
    if (m.method === 'account/rateLimits/read')
      say(ready ? { id: m.id, result: { rateLimits: { primary: { usedPercent: 71, resetsAt: ${AT} }, secondary: null } } }
                : { id: m.id, error: { message: 'Not initialized' } });
  });
} else {
  setTimeout(() => say({ type: 'item.completed', item: { type: 'agent_message', text: ${JSON.stringify(JSON.stringify(output))} } }), 1500);
}`;

  it('Claude Code reports it by itself', async () => {
    const seen: UsageReading[] = [];
    const cli = bin(
      [claude({ utilization: 0.31, resetsAt: AT }), { type: 'result', structured_output: output }]
        .map((e) => `console.log(${JSON.stringify(JSON.stringify(e))});`)
        .join('\n'),
    );
    await new ClaudeHeadlessExecutor({ bin: cli }).execute(input(seen));
    expect(seen).toEqual([{ usedPercent: 31, resetsAt }]);
  });

  it('Codex is asked through its app server, again and again', async () => {
    const seen: UsageReading[] = [];
    await new CodexExecExecutor({ bin: bin(CODEX), usageEveryMs: 300 }).execute(input(seen));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[0]).toEqual({ usedPercent: 71, resetsAt });
  });

  it('a CLI that cannot say it changes nothing', async () => {
    const o = { cwd: dir, signal: new AbortController().signal, timeoutMs: 500 };
    expect(await readCodexUsage(bin('process.exit(2)'), o)).toBeNull();
    expect(await readCodexUsage(bin('setInterval(() => {}, 1000)'), o)).toBeNull();
    expect(await readCodexUsage(join(dir, 'missing'), o)).toBeNull();
  });
});
