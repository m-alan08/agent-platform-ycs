import type { ChatStatus } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { standingOf } from '../src/lib/states';

const of = (s: Partial<ChatStatus>) =>
  standingOf({
    ...{ state: 'done', agentId: null, agentName: 'Claude', until: null, reason: null },
    ...s,
  } as ChatStatus);

describe('how a chat stands', () => {
  it('says that an AI works only while the server says so', () => {
    expect(of({ state: 'working' })).toBe('working');
    for (const state of ['queued', 'done', 'limited', 'unavailable', 'failed', 'stopped'] as const)
      expect(of({ state })).not.toBe('working');
  });

  it('keeps apart what goes on by itself and what waits for a person', () => {
    expect(of({ state: 'queued' })).toBe('waiting');
    expect(of({ state: 'queued', computer: 'starting', offline: true })).toBe('waiting');
    expect(of({ state: 'limited' })).toBe('waiting');
    expect(of({ state: 'working', asks: true })).toBe('needs');
    expect(of({ state: 'queued', paused: true })).toBe('needs');
    expect(of({ state: 'queued', offline: true })).toBe('needs');
    expect(of({ state: 'queued', computer: 'signed_out' })).toBe('needs');
    expect(of({ state: 'unavailable' })).toBe('needs');
  });

  it('tells what failed, and nothing about what is over', () => {
    expect(of({ state: 'failed' })).toBe('failed');
    expect(of({ state: 'queued', computer: 'failed' })).toBe('failed');
    expect(of({ state: 'done' })).toBeNull();
    expect(of({ state: 'stopped' })).toBeNull();
  });
});
