import { afterEach, expect, it, vi } from 'vitest';
import { lastMode, rememberMode } from '../src/lib/modes';

afterEach(() => vi.unstubAllGlobals());

const CLAUDE = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'].map((id) => ({
  id,
  name: id,
}));

it('starts the next chat with Claude in the mode of the last, but never planning or without asking', () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  });
  expect(lastMode('a', CLAUDE)).toBeUndefined();
  rememberMode('a', CLAUDE, 'auto');
  rememberMode('a', CLAUDE, 'bypassPermissions');
  rememberMode('a', CLAUDE, 'plan');
  expect(lastMode('a', CLAUDE)).toBe('auto');
  expect(lastMode('b', CLAUDE)).toBeUndefined();
  // Not on offer any more.
  expect(lastMode('a', CLAUDE.slice(0, 3))).toBeUndefined();
  // Other AIs go by what their own programs start in.
  const others = [{ id: 'auto', name: 'Auto' }];
  rememberMode('c', others, 'auto');
  expect(lastMode('c', others)).toBeUndefined();
});

it('goes on where nothing can be kept', () => {
  const off = () => {
    throw new Error('off');
  };
  vi.stubGlobal('localStorage', { getItem: off, setItem: off });
  rememberMode('a', CLAUDE, 'auto');
  expect(lastMode('a', CLAUDE)).toBeUndefined();
});
