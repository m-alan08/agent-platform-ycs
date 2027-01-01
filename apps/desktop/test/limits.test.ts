/** #10: the limits of all AIs in the menu bar, and a warning before one runs out. */
import { describe, expect, it } from 'vitest';
import type { AgentUsage, UsageWindow } from '@ycs/protocol';
import {
  type LimitAi,
  type Said,
  fullest,
  limitsOf,
  notices,
  readLimitsFile,
  ringBitmap,
} from '../src/limits';
import { when } from '../../dashboard/src/lib/chats';

const NOW = new Date('2027-01-01T12:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const five = (usedPercent: number, resets: number | null = 190): UsageWindow => ({
  kind: 'five_hour',
  usedPercent,
  resetsAt: resets === null ? null : at(resets),
});
const week = (usedPercent: number): UsageWindow => ({
  kind: 'week',
  usedPercent,
  resetsAt: at(3 * 24 * 60),
});
const usage = (windows: UsageWindow[], more: Partial<AgentUsage> = {}): AgentUsage => ({
  agentId: 'agt_1',
  state: 'ok',
  usedPercent: windows[0]?.usedPercent ?? null,
  resetsAt: windows[0]?.resetsAt ?? null,
  windows,
  source: 'observed',
  reportedAt: at(-1),
  since: null,
  ...more,
});
const claude = (u: AgentUsage | null, more: Partial<LimitAi> = {}): LimitAi => ({
  name: 'Claude on Mac',
  provider: 'claude-code',
  usage: u,
  answers: true,
  ...more,
});
const codex = (u: AgentUsage | null): LimitAi => ({
  name: 'ChatGPT on Mac',
  provider: 'codex',
  usage: u,
  answers: true,
});

describe('the menu of limits', () => {
  it('has a line for each limit of each AI, the five hours first and in the name of the AI', () => {
    const all = limitsOf(
      [claude(usage([week(40), five(62)])), codex(usage([five(12), week(90)]))],
      NOW,
    );
    expect(all.map((a) => a.name)).toEqual(['Claude', 'ChatGPT']);
    expect(all[0]!.lines).toEqual([
      `Claude · 62% · resets ${when(at(190), NOW)}`,
      `Weekly · All models · 40% · resets ${when(at(3 * 24 * 60), NOW)}`,
    ]);
    expect(all[1]!.lines[0]).toBe(`ChatGPT · 12% · resets ${when(at(190), NOW)}`);
    expect(all.map((a) => a.five)).toEqual([62, 12]);
  });
  it('shows the fullest five hours, whoever has them', () => {
    const all = limitsOf([claude(usage([five(62)])), codex(usage([five(71)]))], NOW);
    expect(fullest(all)?.name).toBe('ChatGPT');
    expect(fullest(all)?.five).toBe(71);
    // A week alone is not the five hours: the sign stays empty.
    expect(fullest(limitsOf([claude(usage([week(99)]))], NOW))).toBeNull();
    expect(fullest([])).toBeNull();
  });
  it('names a limit that is not the five hours', () => {
    expect(limitsOf([claude(usage([week(40)]))], NOW)[0]!.lines).toEqual([
      `Claude · Weekly · All models · 40% · resets ${when(at(3 * 24 * 60), NOW)}`,
    ]);
  });
  it('gives the server’s estimate its own line, and makes none up', () => {
    const u = usage([five(62)]);
    const pace = [{ kind: 'five_hour' as const, usedUpAt: at(45) }];
    expect(limitsOf([claude(u, { pace })], NOW)[0]!.lines).toEqual([
      `Claude · 62% · resets ${when(at(190), NOW)}`,
      `Used up about ${when(at(45), NOW)} at this pace`,
    ]);
    expect(limitsOf([claude(u)], NOW)[0]!.lines).toHaveLength(1);
  });
  it('leaves out who has no reading and who does not answer, and shows one plan once', () => {
    const old = usage([five(10)], { reportedAt: at(-600) });
    const all = limitsOf(
      [
        claude(old, { name: 'Claude on the old Mac' }),
        claude(usage([five(62)])),
        codex(null),
        claude(usage([five(99)]), { answers: false }),
      ],
      NOW,
    );
    expect(all).toHaveLength(1);
    expect(all[0]!.five).toBe(62);
  });
  it('counts five hours that have reset as empty, and says that a limit was reached', () => {
    expect(limitsOf([claude(usage([five(97, -5)]))], NOW)[0]!.five).toBe(0);
    const limited = usage([], { state: 'limited', usedPercent: null, resetsAt: at(30) });
    expect(limitsOf([claude(limited)], NOW)[0]!.lines).toEqual([
      `Claude · Limit reached · resets ${when(at(30), NOW)}`,
    ]);
  });
});

describe('the warnings', () => {
  it('warns once when the five hours pass 85%, and again in the next five hours', () => {
    let said: Said = {};
    const look = (u: AgentUsage, now = NOW) => {
      const r = notices([claude(u)], said, now);
      said = r.said;
      return r.say;
    };
    expect(look(usage([five(84)]))).toEqual([]);
    expect(look(usage([five(86)]))).toEqual([
      { title: 'Claude: 86% of its five hours used', body: `Resets ${when(at(190), NOW)}` },
    ]);
    expect(look(usage([five(91)]))).toEqual([]);
    // Its service counts down, and is a few seconds off each time.
    expect(look(usage([five(92, 191)]))).toEqual([]);
    // A reading that dips does not warn a second time in the same five hours.
    expect(look(usage([five(80)]))).toEqual([]);
    expect(look(usage([five(88)]))).toEqual([]);
    const later = new Date(NOW.getTime() + 6 * 3_600_000);
    const next = { ...five(90), resetsAt: new Date(later.getTime() + 3_600_000).toISOString() };
    expect(look(usage([next]), later)).toHaveLength(1);
  });
  it('does not warn about a week, nor about five hours that are over', () => {
    expect(notices([claude(usage([week(95)]))], {}, NOW).say).toEqual([]);
    expect(notices([claude(usage([five(95, -1)]))], {}, NOW).say).toEqual([]);
  });
  it('warns once where the service gives no time', () => {
    const first = notices([claude(usage([five(90, null)]))], {}, NOW);
    expect(first.say).toHaveLength(1);
    expect(first.say[0]!.body).toBe('');
    expect(notices([claude(usage([five(93, null)]))], first.said, NOW).say).toEqual([]);
    // Under the mark again: the next time is a new one.
    const under = notices([claude(usage([five(10, null)]))], first.said, NOW);
    expect(notices([claude(usage([five(90, null)]))], under.said, NOW).say).toHaveLength(1);
  });
  it('says when a limit that was reached has reset, once', () => {
    const limited = usage([five(100, 30)], { state: 'limited', resetsAt: at(30) });
    const a = notices([claude(limited)], {}, NOW);
    expect(a.said.claude?.reached).toEqual({ until: at(30) });
    const after = new Date(NOW.getTime() + 31 * 60_000);
    // Nobody read anything since: its time is over.
    const b = notices([claude(limited)], a.said, after);
    expect(b.say).toEqual([
      { title: 'Claude can work again', body: `Its limit reset ${when(at(30), after)}` },
    ]);
    expect(notices([claude(limited)], b.said, after).say).toEqual([]);
    expect(notices([claude(usage([five(2, 300)]))], b.said, after).say).toEqual([]);
  });
  it('says nothing of a reset before its time, and nothing when no limit was reached', () => {
    const limited = usage([], { state: 'limited', usedPercent: null, resetsAt: at(30) });
    const a = notices([claude(limited)], {}, NOW);
    // Its service let it work again early: that is not a reset.
    const b = notices([claude(usage([five(50)]))], a.said, NOW);
    expect(b.say).toEqual([]);
    expect(b.said.claude?.reached).toBeUndefined();
    expect(notices([claude(usage([five(50)]))], {}, NOW).say).toEqual([]);
  });
  it('says that it can work again where nobody gave a time', () => {
    const limited = usage([], { state: 'limited', usedPercent: null, resetsAt: null });
    const a = notices([claude(limited)], {}, NOW);
    expect(notices([claude(limited)], a.said, NOW).say).toEqual([]);
    expect(notices([claude(usage([five(1)]))], a.said, NOW).say).toEqual([
      { title: 'Claude can work again', body: '' },
    ]);
  });
  it('keeps what was said of an AI that is not listed for a moment', () => {
    const a = notices([claude(usage([five(90)]))], {}, NOW);
    const b = notices([], a.said, NOW);
    expect(b.said).toEqual(a.said);
    expect(notices([claude(usage([five(91)]))], b.said, NOW).say).toEqual([]);
  });
});

describe('the sign', () => {
  const lit = (b: Buffer, size: number, x: number, y: number) => b[(y * size + x) * 4 + 3]!;
  it('is a ring that fills from the top, the way a clock goes', () => {
    const size = 32;
    const quarter = ringBitmap(25, size);
    expect(quarter).toHaveLength(size * size * 4);
    // Up and to the right it is full, up and to the left only the ring is there.
    expect(lit(quarter, size, 24, 6)).toBe(255);
    expect(lit(quarter, size, 7, 6)).toBeGreaterThan(0);
    expect(lit(quarter, size, 7, 6)).toBeLessThan(120);
    // Nothing in its middle, nothing in a corner.
    expect(lit(quarter, size, 16, 16)).toBe(0);
    expect(lit(quarter, size, 0, 0)).toBe(0);
    const full = ringBitmap(100, size);
    expect(lit(full, size, 7, 6)).toBe(255);
    const none = ringBitmap(null, size);
    expect(Math.max(...none.filter((_, i) => i % 4 === 3))).toBeLessThan(120);
    expect(ringBitmap(250, size).equals(full)).toBe(true);
  });
  it('is black for a Mac’s menu bar and grey elsewhere, counted with its cover', () => {
    expect(ringBitmap(100, 16)[(2 * 16 + 8) * 4]).toBe(0);
    const grey = ringBitmap(100, 32, 128);
    const i = (6 * 32 + 24) * 4;
    expect([grey[i], grey[i + 3]]).toEqual([128, 255]);
  });
});

describe('what is kept', () => {
  it('is on until the person turns it off, whatever the file says', () => {
    expect(readLimitsFile(null)).toEqual({ on: true, said: {} });
    expect(readLimitsFile('{')).toEqual({ on: true, said: {} });
    expect(readLimitsFile('{"on":false}')).toEqual({ on: false, said: {} });
    const said = { claude: { warned: at(10) } };
    expect(readLimitsFile(JSON.stringify({ on: true, said }))).toEqual({ on: true, said });
  });
});
