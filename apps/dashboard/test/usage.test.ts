import { describe, expect, it } from 'vitest';
import type { AgentUsage, ChatAi } from '@ycs/protocol';
import { ringOf, shownAi, toneOf, usageRows } from '../src/lib/usage';

const NOW = new Date('2026-12-31T12:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const usage = (more: Partial<AgentUsage>): AgentUsage => ({
  ...{ agentId: 'agt_1', state: 'ok', usedPercent: 0, resetsAt: null, since: null },
  ...{ source: 'observed', reportedAt: NOW.toISOString() },
  ...more,
});
type Ai = Pick<ChatAi, 'provider' | 'app' | 'usage'>;
const labels = (ai: Ai) => usageRows(ai, NOW).map((r) => `${r.label} ${r.percent}`);
const windows: AgentUsage['windows'] = [
  { kind: 'week', usedPercent: 57, resetsAt: at(60) },
  { kind: 'five_hour', usedPercent: 40.4, resetsAt: at(2) },
];

describe('the limits behind the ring beside the name', () => {
  it('names each limit as its own service does, the plan first and then each model', () => {
    const models = [{ kind: 'week' as const, usedPercent: 12, resetsAt: at(60), model: 'fable' }];
    expect(labels({ provider: 'claude-code', usage: usage({ windows, models }) })).toEqual([
      'Current session 40',
      'Weekly · All models 57',
      'Weekly · Fable 12',
    ]);
    expect(labels({ provider: 'codex', usage: usage({ windows }) })).toEqual([
      '5h limit 40',
      'Weekly limit 57',
    ]);
    expect(
      labels({
        ...{ provider: 'other', app: 'grok' },
        usage: usage({
          windows: [{ kind: 'other', usedPercent: 25, resetsAt: at(9), span: 'month' }],
        }),
      }),
    ).toEqual(['Monthly limit 25']);
    expect(
      labels({
        ...{ provider: 'other', app: 'gemini' },
        usage: usage({
          windows,
          models: [{ kind: 'week', usedPercent: 90, resetsAt: null, model: 'Other models' }],
        }),
      }),
    ).toEqual(['5-hour limit 40', 'Weekly limit 57', 'Weekly · Other models 90']);
  });

  it('keeps the five hours first and in sight after they have reset, and says nothing where nothing was read', () => {
    const gone = [windows[0]!, { kind: 'five_hour' as const, usedPercent: 99, resetsAt: at(-1) }];
    // What was used is gone with the window. The limit is still one of this plan.
    expect(usageRows({ provider: 'claude-code', usage: usage({ windows: gone }) }, NOW)).toEqual([
      {
        label: 'Current session',
        percent: 0,
        tone: 'calm',
        resets: expect.stringMatching(/^Reset \d/),
      },
      {
        label: 'Weekly · All models',
        percent: 57,
        tone: 'calm',
        resets: expect.stringMatching(/^Resets /),
      },
    ]);
    expect(ringOf(usage({ windows: gone }), NOW)).toBe(57);
    expect(ringOf(usage({ windows: gone.slice(1) }), NOW)).toBe(0);
    // A model's own limit that has reset is not one to watch.
    const models = [{ kind: 'week' as const, usedPercent: 80, resetsAt: at(-1), model: 'fable' }];
    expect(labels({ provider: 'codex', usage: usage({ windows: gone, models }) })).toEqual([
      '5h limit 0',
      'Weekly limit 57',
    ]);
    expect(usageRows({ provider: 'codex', usage: null }, NOW)).toEqual([]);
    expect(ringOf(null)).toBeNull();
  });

  it('shows what was read on a Mac on 2027-01-01, the five hours where the service has them', () => {
    const real = (provider: Ai['provider'], app: Ai['app'], windows: AgentUsage['windows']) =>
      labels({
        provider,
        ...(app ? { app } : {}),
        usage: usage({ windows }),
      });
    expect(
      real('claude-code', undefined, [
        { kind: 'five_hour', usedPercent: 14, resetsAt: at(1) },
        { kind: 'week', usedPercent: 2, resetsAt: at(160) },
      ]),
    ).toEqual(['Current session 14', 'Weekly · All models 2']);
    expect(
      real('other', 'gemini', [
        { kind: 'week', usedPercent: 45, resetsAt: at(3) },
        { kind: 'five_hour', usedPercent: 0, resetsAt: at(2) },
      ]),
    ).toEqual(['5-hour limit 0', 'Weekly limit 45']);
    // Grok has a week and no five hours: none is made up.
    expect(real('other', 'grok', [{ kind: 'week', usedPercent: 0, resetsAt: at(160) }])).toEqual([
      'Weekly limit 0',
    ]);
  });

  it('says a refusal though no window shows it', () => {
    const refused = usage({ state: 'limited', usedPercent: null, resetsAt: at(3), windows });
    const [first] = usageRows({ provider: 'codex', usage: refused }, NOW);
    expect(first).toMatchObject({ label: 'Limit reached', percent: null, tone: 'full' });
    expect(first!.resets).toMatch(/^Resets /);
    expect(ringOf(refused, NOW)).toBe(100);
  });

  it('warns from 80 and is full from 95', () => {
    expect([79, 80, 94, 95, null].map(toneOf)).toEqual(['calm', 'near', 'near', 'full', 'full']);
  });

  it('shows the AI of the open chat first, else one that has a reading', () => {
    const ais = [
      { id: 'a', usage: null },
      { id: 'b', usage: usage({}) },
      { id: 'c', usage: usage({}) },
    ];
    expect(shownAi(ais, 'c')?.id).toBe('c');
    expect(shownAi(ais, null)?.id).toBe('b');
    expect(shownAi(ais.slice(0, 1))?.id).toBe('a');
  });
});

describe('when a limit is used up at this pace', () => {
  const ai = (pace: ChatAi['pace']): Pick<ChatAi, 'provider' | 'usage' | 'pace'> => ({
    provider: 'claude-code',
    usage: usage({ windows }),
    pace,
  });
  const paces = (a: ReturnType<typeof ai>) => usageRows(a, NOW).map((r) => r.pace);

  it('says so under the limit it is about, in a few words', () => {
    const [five, week] = paces(ai([{ kind: 'five_hour', usedUpAt: at(1) }]));
    expect(five).toMatch(/^Used up about \d{1,2}[:.]\d{2}.* at this pace$/);
    expect(week).toBeUndefined();
  });

  it('says nothing without an estimate, or with one that is past or after the reset', () => {
    expect(paces(ai(undefined))).toEqual([undefined, undefined]);
    expect(paces(ai([]))).toEqual([undefined, undefined]);
    // The five hours reset in two hours, the week in sixty.
    expect(paces(ai([{ kind: 'five_hour', usedUpAt: at(3) }]))).toEqual([undefined, undefined]);
    expect(paces(ai([{ kind: 'five_hour', usedUpAt: at(-1) }]))).toEqual([undefined, undefined]);
    // One for a limit of another length is not this limit's.
    expect(paces(ai([{ kind: 'other', span: 'day', usedUpAt: at(1) }]))).toEqual([
      undefined,
      undefined,
    ]);
    // A window that has reset since shows empty, with no estimate from before.
    const gone: AgentUsage['windows'] = [{ kind: 'five_hour', usedPercent: 90, resetsAt: at(-1) }];
    expect(
      usageRows(
        {
          provider: 'codex',
          usage: usage({ windows: gone }),
          pace: [{ kind: 'five_hour', usedUpAt: at(1) }],
        },
        NOW,
      )[0]!.pace,
    ).toBeUndefined();
  });

  it('says nothing once the AI is at its limit: there is nothing left to use up', () => {
    const rows = usageRows(
      {
        provider: 'claude-code',
        usage: usage({ state: 'limited', resetsAt: at(4), windows }),
        pace: [{ kind: 'five_hour', usedUpAt: at(1) }],
      },
      NOW,
    );
    expect(rows[0]).toMatchObject({ label: 'Limit reached' });
    expect(rows.map((r) => r.pace)).toEqual([undefined, undefined, undefined]);
  });
});

describe('a lot left shortly before a limit resets', () => {
  const lefts = (
    windows: AgentUsage['windows'],
    more: Partial<AgentUsage> = {},
    pace?: ChatAi['pace'],
  ) =>
    usageRows({ provider: 'claude-code', usage: usage({ windows, ...more }), pace }, NOW).map(
      (r) => r.left,
    );
  const five = (usedPercent: number, hours: number) => ({
    kind: 'five_hour' as const,
    usedPercent,
    resetsAt: at(hours),
  });
  const week = (usedPercent: number, hours: number) => ({
    kind: 'week' as const,
    usedPercent,
    resetsAt: at(hours),
  });

  it('is one line under that limit: how much, and how long', () => {
    expect(lefts([five(20, 0.75), week(55, 5.5)])).toEqual([
      '80% left, resets in 45 min',
      '45% left, resets in 5 h',
    ]);
    // The last minute is still a minute.
    expect(lefts([five(0, 0.001)])).toEqual(['100% left, resets in 1 min']);
  });

  it('says nothing while the reset is far, or where little is left', () => {
    // An hour for the five hours, a day for the week.
    expect(lefts([five(20, 1.1), week(20, 25)])).toEqual([undefined, undefined]);
    // More than 40% left.
    expect(lefts([five(60, 0.5), week(60, 5)])).toEqual([undefined, undefined]);
    expect(lefts([five(59, 0.5), week(59, 5)])).toEqual([
      '41% left, resets in 30 min',
      '41% left, resets in 5 h',
    ]);
    // Nobody said when it resets, or it has reset already.
    expect(lefts([{ kind: 'week', usedPercent: 10, resetsAt: null }, five(10, -1)])).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('says nothing of what it cannot know', () => {
    // A reading from before the time that counts says nothing of what is left now.
    expect(lefts([five(20, 0.5)], { reportedAt: at(-1.5) })).toEqual([undefined]);
    expect(lefts([week(20, 5)], { reportedAt: at(-25) })).toEqual([undefined]);
    expect(lefts([week(20, 5)], { reportedAt: at(-23) })).toEqual(['80% left, resets in 5 h']);
    // Its service refuses work: room in these windows is no room.
    expect(lefts([week(20, 5)], { state: 'limited' })).toEqual([undefined, undefined]);
    expect(lefts([week(20, 5)], { refused: true })).toEqual([undefined]);
    // A limit of another length, or of one model alone: not judged.
    expect(lefts([{ kind: 'other', usedPercent: 5, resetsAt: at(0.5), span: 'day' }])).toEqual([
      undefined,
    ]);
    const models = [{ kind: 'week' as const, usedPercent: 5, resetsAt: at(5), model: 'fable' }];
    expect(lefts([week(90, 5)], { models })).toEqual([undefined, undefined]);
    // Where the server expects it used up before the reset, that is said and not this.
    const rows = usageRows(
      {
        provider: 'claude-code',
        usage: usage({ windows: [week(50, 5)] }),
        pace: [{ kind: 'week', usedUpAt: at(4) }],
      },
      NOW,
    );
    expect(rows[0]!.left).toBeUndefined();
    expect(rows[0]!.pace).toMatch(/^Used up about/);
  });
});
