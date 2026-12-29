import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamEventType } from '@ycs/protocol';
import { LIVE_EVENTS, coalesce, createGate, pace } from '../src/lib/updates';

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

describe('pace', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('asks at once, then at most every two seconds, and not while hidden', async () => {
    const ask = vi.fn(() => Promise.resolve());
    const p = pace(ask, 2000);
    p.want();
    expect(ask).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i++) {
      p.want();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(ask.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(6);
    p.turn(false);
    ask.mockClear();
    p.want();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ask).not.toHaveBeenCalled();
    p.turn(true);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('waits for a slow answer, and asks once more for what came meanwhile', async () => {
    let done = () => {};
    const ask = vi.fn(() => new Promise<void>((r) => (done = r)));
    const p = pace(ask, 2000);
    p.want();
    p.want();
    p.want();
    await vi.advanceTimersByTimeAsync(9000);
    expect(ask).toHaveBeenCalledTimes(1);
    done();
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(2);
    done();
    await vi.advanceTimersByTimeAsync(9000);
    expect(ask).toHaveBeenCalledTimes(2);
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
    StreamEventType.options
      .filter((t) => !['hello', 'chat.live', 'chat.parts', 'channel.updated'].includes(t))
      .sort(),
  );
});
