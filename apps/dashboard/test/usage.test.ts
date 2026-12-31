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

  it('leaves out a window that has reset, and says nothing where nothing was read', () => {
    const gone = [{ kind: 'five_hour' as const, usedPercent: 99, resetsAt: at(-1) }, windows[0]!];
    expect(labels({ provider: 'codex', usage: usage({ windows: gone }) })).toEqual([
      'Weekly limit 57',
    ]);
    expect(ringOf(usage({ windows: gone }), NOW)).toBe(57);
    expect(usageRows({ provider: 'codex', usage: null }, NOW)).toEqual([]);
    expect(ringOf(null)).toBeNull();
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
