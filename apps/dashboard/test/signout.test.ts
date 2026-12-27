import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('../src/lib/identity', () => ({ useIdentity: () => ({}) }));
vi.mock('../src/lib/api', () => ({
  api: { baseUrl: 'http://server/v1', signOut: async () => {} },
  loadConnection: () => ({}),
  preferCookie: async () => {},
  rememberServer: () => {},
}));

/** Storage whose keys are what is kept in it, as in a browser. */
function storage() {
  const methods = {
    getItem(this: Record<string, string>, k: string) {
      return this[k] ?? null;
    },
    setItem(this: Record<string, string>, k: string, v: string) {
      this[k] = v;
    },
    removeItem(this: Record<string, string>, k: string) {
      delete this[k];
    },
    clear(this: Record<string, string>) {
      for (const k of Object.keys(this)) delete this[k];
    },
  };
  return Object.create(methods) as Storage;
}

afterEach(() => vi.unstubAllGlobals());

describe('signing out', () => {
  it('forgets what was searched, opened and last picked, and keeps the rest', async () => {
    const local = storage();
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('sessionStorage', storage());
    vi.stubGlobal('window', { location: { assign: vi.fn() } });
    const { remember, recents } = await import('../src/lib/recents');
    const { rememberLast, lastUsed } = await import('../src/lib/last');
    const { signOut } = await import('../src/lib/signin');
    remember('dev_1', 'searches', 'discount');
    remember('dev_1', 'chats', 'cht_1');
    rememberLast('dev_1', 'repository', 'acme/shop');
    local.setItem('ycs.theme', 'light');

    await signOut();

    expect(recents('dev_1')).toEqual({ searches: [], chats: [] });
    expect(lastUsed('dev_1', 'repository')).toBeFalsy();
    expect(Object.keys(local)).toEqual(['ycs.theme']);
  });
});
