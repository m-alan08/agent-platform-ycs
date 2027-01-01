import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Run, type UsageWindow, usageStateOf } from '@ycs/protocol';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type UsageReading,
  readCodexUsage,
  readClaudeUsage,
  usageFromClaudeEvent,
  usageFromClaudeReport,
  usageFromCodexLimits,
} from '../src/runtime';

const AT = 1_798_000_000;
const resetsAt = new Date(AT * 1000).toISOString();
const before = new Date((AT - 10) * 1000).toISOString();
const claude = (rate_limit_info: unknown) => ({ type: 'rate_limit_event', rate_limit_info });

describe('what the providers say about usage', () => {
  it('Claude Code: the window that limits, as a percentage', () => {
    expect(
      usageFromClaudeEvent(claude({ status: 'allowed_warning', utilization: 0.96, resetsAt: AT })),
    ).toMatchObject({ usedPercent: 96, resetsAt });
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
    ).toEqual({
      usedPercent: 57,
      resetsAt,
      windows: [
        { kind: 'five_hour', usedPercent: 40, resetsAt: before },
        { kind: 'week', usedPercent: 57, resetsAt },
      ],
      models: [{ kind: 'week', usedPercent: 100, resetsAt, model: 'opus' }],
    });
  });

  it('Claude Code: refused is used up, also where paid credits would go on', () => {
    const info = { status: 'rejected', rateLimitType: 'seven_day', utilization: 1, resetsAt: AT };
    const u = usageFromClaudeEvent(claude({ ...info, overageStatus: 'allowed' }))!;
    expect(u).toMatchObject({ allowed: false, usedPercent: 100 });
    expect(usageStateOf(u)).toMatchObject({ state: 'limited', resetsAt });
    const extra = { status: 'rejected', rateLimitType: 'overage', utilization: 0 };
    expect(usageFromClaudeEvent(claude(extra))).toBeNull();
  });

  it('Claude Code: its usage report', () => {
    const report = (limits: unknown) => ({ usage_report: { rate_limits: { limits } } });
    expect(
      usageFromClaudeReport(
        report([
          { kind: 'session', percent: 23, resets_at: resetsAt },
          { kind: 'weekly_all', percent: 55, resets_at: null },
          { kind: 'weekly_scoped', percent: 100, resets_at: resetsAt },
        ]),
      ),
    ).toMatchObject({
      usedPercent: 55,
      windows: [
        { kind: 'five_hour', usedPercent: 23, resetsAt },
        { kind: 'week', usedPercent: 55, resetsAt: null },
      ],
    });
    for (const bad of [null, {}, report(null), report([null, { kind: 'session', percent: '9' }])])
      expect(usageFromClaudeReport(bad)).toBeNull();
  });

  it('Codex: which window is which comes from its length', () => {
    const week = { usedPercent: 98, resetsAt: AT, windowDurationMins: 10_080 };
    const now = { usedPercent: 0, resetsAt: AT - 10, windowDurationMins: 300 };
    const u = usageFromCodexLimits({
      ordinaryUsageAllowed: true,
      rateLimits: { primary: now, secondary: week, rateLimitReachedType: null },
    })!;
    expect(u.windows!.map((w) => w.kind)).toEqual(['five_hour', 'week']);
    // 98 % of a week leaves work to do.
    expect(usageStateOf(u)).toEqual({ state: 'near', usedPercent: 98, resetsAt });
    const alone = usageFromCodexLimits({ rateLimits: { primary: week, secondary: null } })!;
    expect(alone.windows).toMatchObject([{ kind: 'week' }]);
    const reached = { primary: now, rateLimitReachedType: 'rate_limit_reached' };
    expect(usageFromCodexLimits({ rateLimits: reached })).toMatchObject({ allowed: false });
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

describe('what the numbers mean', () => {
  const w = (kind: UsageWindow['kind'], usedPercent: number, at = resetsAt) => ({
    kind,
    usedPercent,
    resetsAt: at,
  });
  const state = (...windows: UsageWindow[]) => usageStateOf({ windows }).state;
  it('uses the 5 hours to 98 % and the week to its end', () => {
    expect(state(w('five_hour', 97.9))).toBe('near');
    expect(state(w('five_hour', 98))).toBe('limited');
    expect(state(w('five_hour', 0), w('week', 99.9))).toBe('near');
    expect(state(w('week', 100))).toBe('limited');
    expect(usageStateOf({ allowed: true, windows: [w('week', 100)] }).state).toBe('near');
    expect(state(w('other', 100))).toBe('near');
    expect(state(w('five_hour', 79))).toBe('ok');
  });
  it('believes a refusal, and goes on when the last full window resets', () => {
    expect(usageStateOf({ allowed: false, windows: [w('week', 10)] })).toEqual({
      state: 'limited',
      usedPercent: null,
      resetsAt: null,
    });
    expect(usageStateOf({ windows: [w('week', 100), w('five_hour', 99, before)] })).toMatchObject({
      resetsAt,
    });
    expect(usageStateOf({ usedPercent: 97 }).state).toBe('near');
    expect(usageStateOf({ usedPercent: 98 }).state).toBe('limited');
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
  require('node:fs').writeFileSync(__filename + '.asked-in', process.cwd());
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
    expect(seen).toMatchObject([{ usedPercent: 31, resetsAt }]);
  });

  it('Codex is asked through its app server, again and again', async () => {
    const seen: UsageReading[] = [];
    await new CodexExecExecutor({ bin: bin(CODEX), usageEveryMs: 300 }).execute(input(seen));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[0]).toMatchObject({ usedPercent: 71, resetsAt });
    // Not among the files that the answer may write: it would read settings there.
    const askedIn = readFileSync(join(dir, 'cli.asked-in'), 'utf8');
    expect(realpathSync(askedIn)).toBe(realpathSync(tmpdir()));
  });

  it('Claude Code is asked for its report without a question to a model', async () => {
    const o = { cwd: dir, signal: new AbortController().signal, timeoutMs: 5_000 };
    const cli = (reply: object) =>
      bin(`process.stdin.once('data', (d) => {
        if (JSON.parse(d).message.content === '/usage') console.log(${JSON.stringify(JSON.stringify(reply))});
      });`);
    const limits = [{ kind: 'session', percent: 23, resets_at: resetsAt }];
    const said = { type: 'assistant', usage_report: { rate_limits: { limits } } };
    expect(await readClaudeUsage(cli(said), o)).toMatchObject({ usedPercent: 23, resetsAt });
    // An older one takes it for a question and answers without a report.
    expect(await readClaudeUsage(cli({ type: 'result' }), o)).toBeNull();
  });

  it('a CLI that cannot say it changes nothing', async () => {
    const o = { cwd: dir, signal: new AbortController().signal, timeoutMs: 500 };
    expect(await readCodexUsage(bin('process.exit(2)'), o)).toBeNull();
    expect(await readCodexUsage(bin('setInterval(() => {}, 1000)'), o)).toBeNull();
    expect(await readCodexUsage(join(dir, 'missing'), o)).toBeNull();
  });
  describe('the limits of single models (1.29.0)', () => {
    const week = (model: string, usedPercent: number, at: string | null = resetsAt) => ({
      ...{ kind: 'week', usedPercent, resetsAt: at },
      model,
    });
    it('Claude Code: each model its own, beside the plan and never in its place', () => {
      const event = (info: object) =>
        usageFromClaudeEvent(
          { type: 'rate_limit_event', rate_limit_info: info },
          'claude-opus-5-6',
        );
      expect(
        event({
          status: 'allowed',
          unifiedWindows: {
            seven_day: { utilization: 0.57, resetsAt: AT },
            seven_day_opus: { utilization: 0.9, resetsAt: AT },
            seven_day_fable: { utilization: 0.12, resetsAt: AT },
          },
        }),
      ).toMatchObject({
        usedPercent: 57,
        windows: [{ kind: 'week', usedPercent: 57 }],
        models: [week('opus', 90), week('fable', 12)],
      });
      // Only the model's own is told: no reading of the plan, so nothing to report.
      expect(event({ rateLimitType: 'seven_day_opus', utilization: 0.99 })).toBeNull();
      const report = (limits: unknown) =>
        usageFromClaudeReport({ usage_report: { rate_limits: { limits } } });
      expect(
        report([
          { kind: 'session', percent: 23, resets_at: resetsAt },
          { kind: 'weekly_all', percent: 55, resets_at: resetsAt },
          ...[{ kind: 'weekly_scoped', percent: 80, resets_at: resetsAt }].map((r) => ({
            ...r,
            scope: { model: { display_name: 'Fable' } },
          })),
          { kind: 'weekly_scoped', percent: 9, resets_at: resetsAt },
        ])?.models,
      ).toEqual([week('Fable', 80)]);
    });
    it('Codex: every named limit beside the plan own', () => {
      const w = (usedPercent: number, windowDurationMins: number) => ({
        ...{ usedPercent, windowDurationMins },
        resetsAt: AT,
      });
      const rateLimits = { limitId: 'codex', primary: w(10, 300), secondary: w(20, 10_080) };
      const got = usageFromCodexLimits({
        rateLimits,
        rateLimitsByLimitId: {
          codex: rateLimits,
          spark: { limitId: 'spark', limitName: 'GPT-5.3-Codex-Spark', primary: w(64, 300) },
          unnamed: { limitId: 'unnamed', primary: w(1, 300) },
        },
      });
      expect(got?.windows).toHaveLength(2);
      expect(got?.models).toEqual([
        { kind: 'five_hour', usedPercent: 64, resetsAt, model: 'GPT-5.3-Codex-Spark' },
      ]);
      expect(
        usageFromCodexLimits({ rateLimits: { primary: w(5, 43_200) } })?.windows,
      ).toMatchObject([{ kind: 'other', span: 'month' }]);
    });
  });
});
