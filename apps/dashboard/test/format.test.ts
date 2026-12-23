import { describe, expect, it } from 'vitest';
import { relTime } from '../src/lib/format';

const now = Date.parse('2026-01-02T12:00:00.000Z');
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();

describe('relTime', () => {
  it('describes the past', () => {
    expect(relTime(at(-3), now)).toBe('just now');
    expect(relTime(at(-45), now)).toBe('45s ago');
    expect(relTime(at(-300), now)).toBe('5m ago');
    expect(relTime(at(-3 * 3600), now)).toBe('3h ago');
    expect(relTime(at(-49 * 3600), now)).toBe('2d ago');
  });

  it('describes the future without saying "ago"', () => {
    expect(relTime(at(300), now)).toBe('in 5m');
    expect(relTime(at(3 * 3600), now)).toBe('in 3h');
  });

  it('treats a server clock that is slightly ahead as now', () => {
    expect(relTime(at(2), now)).toBe('just now');
  });

  it('shows a dash for a missing or unreadable time', () => {
    expect(relTime(null, now)).toBe('—');
    expect(relTime('not a date', now)).toBe('—');
  });
});
