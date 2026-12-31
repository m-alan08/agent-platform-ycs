import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { foldedBy, rememberFolded } from '../src/lib/folded';

const { api } = vi.hoisted(() => ({ api: { baseUrl: 'http://one/v1' } }));
vi.mock('../src/lib/api', () => ({ api }));

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  api.baseUrl = 'http://one/v1';
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('remembers what is folded, by person and server', () => {
  rememberFolded('maya', 'p1', true);
  rememberFolded('maya', 'p2', true);
  rememberFolded('maya', 'p2', true);
  expect(foldedBy('maya')).toEqual(['p1', 'p2']);
  rememberFolded('maya', 'p1', false);
  expect(foldedBy('maya')).toEqual(['p2']);
  expect(foldedBy('sam')).toEqual([]);
  api.baseUrl = 'http://two/v1';
  expect(foldedBy('maya')).toEqual([]);
});

it('has everything open when what is kept is damaged', () => {
  rememberFolded('maya', 'p1', true);
  const [key] = [...kept.keys()];
  for (const [bad, left] of [
    ['{', []],
    ['null', []],
    ['{"p1":true}', []],
    ['"p1"', []],
    ['[1,null,"p1"]', ['p1']],
  ] as const) {
    kept.set(key!, bad);
    expect(foldedBy('maya')).toEqual(left);
  }
  kept.set(key!, '{');
  rememberFolded('maya', 'p3', true);
  expect(foldedBy('maya')).toEqual(['p3']);
});

it('has everything open when nothing can be kept', () => {
  const off = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  vi.stubGlobal('localStorage', { getItem: off, setItem: off });
  expect(() => rememberFolded('maya', 'p1', true)).not.toThrow();
  expect(foldedBy('maya')).toEqual([]);
  vi.stubGlobal('localStorage', undefined);
  expect(() => rememberFolded('maya', 'p1', true)).not.toThrow();
  expect(foldedBy('maya')).toEqual([]);
});
