import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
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
});
