import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { LAST, between, shown } from '../src/components/landing/film';
import { isMac, showsFront } from '../src/lib/front';
import { FIRST } from '../src/lib/theme';

const stranger = { path: '/', search: '', app: false, arrived: false };

describe('the front page', () => {
  it('is for strangers in a browser, at the main address', () => {
    expect(showsFront(stranger)).toBe(true);
    expect(showsFront({ ...stranger, search: '?utm_source=a-friend' })).toBe(true);
    for (const other of [
      { path: '/chats/cht_1' },
      { path: '/sign-in' },
      { app: true },
      { arrived: true },
      { search: '?installation_id=1&setup_action=install' },
    ])
      expect(showsFront({ ...stranger, ...other })).toBe(false);
  });

  it('offers the app to those who can use it', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    expect(isMac(mac, 0)).toBe(true);
    expect(isMac(mac, 5)).toBe(false); // an iPad
    expect(isMac('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe(false);
    expect(isMac('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0)).toBe(false);
    expect(isMac('', 0)).toBe(false);
  });

  it('hides the inside of the app until it is known who is there', () => {
    const classes = (pathname: string, kept: Record<string, string>) => {
      const on = new Set<string>();
      runInNewContext(FIRST, {
        document: {
          documentElement: {
            classList: { toggle: (c: string, yes: boolean) => (yes ? on.add(c) : on.delete(c)) },
          },
        },
        localStorage: { getItem: (k: string) => kept[k] ?? null },
        location: { pathname },
        matchMedia: () => ({ matches: false }),
        navigator: { platform: 'MacIntel' },
      });
      return on;
    };
    expect(classes('/', {})).toContain('stranger');
    expect(classes('/sign-in', {})).toContain('stranger');
    expect(classes('/', { 'ycs.known': '1' })).not.toContain('stranger');
    expect(classes('/download', {})).not.toContain('stranger');
    expect(classes('/chats/cht_1', {})).not.toContain('stranger');
  });

  it('has the words of one scene at a time, while its dots rest', () => {
    for (let p = 0; p <= LAST; p += 0.01) {
      const seen = [0, 1, 2, 3, 4].filter((k) => shown(p, k) > 0);
      expect(seen.length).toBeLessThanOrEqual(1);
    }
    for (let k = 0; k <= LAST; k++) {
      expect(shown(k, k)).toBe(1);
      expect(between(k, k)).toBe(0);
      expect(between(k + 1, k, 0.09)).toBe(1);
    }
  });
});
