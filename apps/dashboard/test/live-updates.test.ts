import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamEventType } from '@ycs/protocol';
import { LIVE_EVENTS, coalesce, createGate } from '../src/lib/updates';

describe('coalesce', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('runs once for a burst', () => {
    const fn = vi.fn();
    const c = coalesce(fn, 150);
    for (let i = 0; i < 10; i++) c.call();
    vi.advanceTimersByTime(150);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('keeps running while events never pause', () => {
    const fn = vi.fn();
    const c = coalesce(fn, 150);
    for (let i = 0; i < 20; i++) {
      c.call();
      vi.advanceTimersByTime(100);
    }
    expect(fn.mock.calls.length).toBeGreaterThan(5);
  });

  it('does not run after it is cancelled', () => {
    const fn = vi.fn();
    const c = coalesce(fn, 150);
    c.call();
    c.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('createGate', () => {
  it('accepts a slow answer even though a newer request has started', () => {
    const g = createGate();
    const first = g.start('a');
    g.start('a');
    expect(first()).toBe(true);
  });

  it('refuses an older answer that arrives after a newer one', () => {
    const g = createGate();
    const first = g.start('a');
    const second = g.start('a');
    expect(second()).toBe(true);
    expect(first()).toBe(false);
  });

  it('refuses an answer for something no longer shown', () => {
    const g = createGate();
    const a = g.start('a');
    g.start('b');
    expect(a()).toBe(false);
  });

  it('refuses everything once closed', () => {
    const g = createGate();
    const a = g.start('a');
    g.close();
    expect(a()).toBe(false);
  });
});

it('listens for every change the backend announces', () => {
  expect([...LIVE_EVENTS].sort()).toEqual(
    StreamEventType.options.filter((t) => t !== 'hello' && t !== 'chat.live').sort(),
  );
});
