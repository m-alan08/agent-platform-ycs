import { describe, expect, it } from 'vitest';
import type { AgentUsage, LimitBoardAi } from '@ycs/protocol';
import { boardAi } from '../src/lib/limit-board';

/** A Friday noon, in whatever time zone the test runs: the days counted are the viewer's own. */
const NOW = new Date(2027, 0, 1, 12, 0);
/** `days` ago at `hour` o'clock, local time. */
const on = (days: number, hour = 10) => new Date(2027, 0, 1 - days, hour, 0).toISOString();
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();
const usage = (more: Partial<AgentUsage>): AgentUsage => ({
  ...{ agentId: 'agt_1', state: 'ok', usedPercent: 0, resetsAt: null, since: null },
  ...{ source: 'observed', reportedAt: NOW.toISOString() },
  ...more,
});
const ai = (more: Partial<LimitBoardAi>): LimitBoardAi => ({
  ...{ id: 'agt_1', name: 'Claude', provider: 'claude-code', usage: null },
  ...{ reached: [], takeovers: [], usedAt: [] },
  ...more,
});

describe("one AI on the founder's board of limits", () => {
  it('shows its limits as they read now, the five hours first, with the pace', () => {
    const b = boardAi(
      ai({
        usage: usage({
          windows: [
            { kind: 'week', usedPercent: 57, resetsAt: inHours(60) },
            { kind: 'five_hour', usedPercent: 40, resetsAt: inHours(2) },
          ],
        }),
        pace: [{ kind: 'five_hour', usedUpAt: inHours(1) }],
      }),
      NOW,
    );
    expect(b.rows.map((r) => `${r.label} ${r.percent}`)).toEqual([
      'Current session 40',
      'Weekly · All models 57',
    ]);
    expect(b.rows[0]!.resets).toMatch(/^Resets \d/);
    expect(b.rows[0]!.pace).toMatch(/^Used up about \d.* at this pace$/);
    expect(b.none).toBe('');
  });

  it('counts the days it ran out among the days it was used', () => {
    const b = boardAi(
      ai({
        // Twice on one day, and once on three others.
        reached: [on(4, 9), on(4, 16), on(3), on(1), on(0, 8)],
        takeovers: [on(4, 9), on(3)],
        // Used on five days; one of them is only known from the limit it reached.
        usedAt: [on(5), on(4, 8), on(4, 15), on(3, 9), on(1, 9)],
      }),
      NOW,
    );
    expect(b.ranOut).toBe('Ran out of Claude on 4 of 5 days');
    expect(b.counts).toBe('Limit reached 5 times, another AI took over twice in 7 days');
  });

  it('leaves out what is older than today and the six days before', () => {
    const b = boardAi(
      ai({
        reached: [on(9), on(7, 23), on(6, 1), on(2)],
        takeovers: [on(7, 23)],
        usedAt: [on(8), on(6, 0), on(2, 9)],
      }),
      NOW,
    );
    expect(b.ranOut).toBe('Ran out of Claude on 2 of 2 days');
    expect(b.counts).toBe('Limit reached twice in 7 days');
  });

  it('draws no conclusion from one day, and none where nothing was recorded', () => {
    const once = boardAi(ai({ reached: [on(1)], takeovers: [on(1)], usedAt: [on(1), on(2)] }), NOW);
    expect(once.ranOut).toBe('');
    expect(once.counts).toBe('Limit reached once, another AI took over once in 7 days');
    const calm = boardAi(ai({ usedAt: [on(1), on(2)] }), NOW);
    expect([calm.ranOut, calm.counts]).toEqual(['', 'No limit reached in 7 days']);
    const unused = boardAi(ai({}), NOW);
    expect([unused.ranOut, unused.counts]).toEqual(['', '']);
    // A time after now is no record of anything.
    const ahead = boardAi(ai({ reached: [on(-1), on(-2)] }), NOW);
    expect([ahead.ranOut, ahead.counts]).toEqual(['', '']);
  });

  it('says in a few words why an AI shows no limits', () => {
    expect(boardAi(ai({}), NOW).none).toBe('No reading yet');
    expect(boardAi(ai({ provider: 'other', app: 'cursor', name: 'Cursor' }), NOW).none).toBe(
      'Cursor gives no reading',
    );
    expect(boardAi(ai({ provider: 'other', app: 'grok', name: 'Grok' }), NOW).none).toBe(
      'No reading. Grok’s free plan gives none',
    );
    // Grok on a plan that says how full it is shows that, and no excuse.
    const paid = boardAi(
      ai({
        ...{ provider: 'other', app: 'grok' },
        usage: usage({
          windows: [{ kind: 'other', span: 'month', usedPercent: 25, resetsAt: inHours(90) }],
        }),
      }),
      NOW,
    );
    expect(paid.none).toBe('');
    expect(paid.rows.map((r) => r.label)).toEqual(['Monthly limit']);
  });
});

describe('a teammate’s limit that resets soon with much unused', () => {
  it('has the same one line on the founder’s board, and none otherwise', () => {
    const rows = (percent: number, hours: number) =>
      boardAi(
        ai({
          usage: usage({
            windows: [{ kind: 'week', usedPercent: percent, resetsAt: inHours(hours) }],
          }),
        }),
        NOW,
      ).rows.map((r) => r.left);
    expect(rows(55, 5)).toEqual(['45% left, resets in 5 h']);
    expect(rows(20, 5)).toEqual(['80% left, resets in 5 h']);
    expect(rows(20, 30)).toEqual([undefined]);
  });
});
