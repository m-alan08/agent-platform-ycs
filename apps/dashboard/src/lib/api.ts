import { YcsClient } from '@ycs/client';

/**
 * Where the dashboard talks to. Default: the local backend. Somebody signed in with GitHub has a
 * cookie that no script can read. With an invite, the developer connects in Settings with the server
 * URL and their own key; both stay in this browser (localStorage) and the key is only ever sent to
 * that server over https (enforced by YcsClient).
 */
const built = process.env.NEXT_PUBLIC_YCS_API_URL ?? 'http://127.0.0.1:4317/v1';
/** Built with `/v1`: server and pages have one address, whatever it is. */
export const DEFAULT_API_URL = !built.startsWith('/')
  ? built
  : (typeof window === 'undefined' ? 'http://127.0.0.1:4317' : window.location.origin) + built;
const KEY = 'ycs.connection';

export interface Connection {
  apiUrl: string;
  token?: string;
}

export function loadConnection(): Connection {
  if (typeof window === 'undefined') return { apiUrl: DEFAULT_API_URL };
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Connection | null;
    if (c?.apiUrl) return c;
  } catch {
    /* fall through */
  }
  return { apiUrl: DEFAULT_API_URL };
}

const withCookie: typeof fetch = (input, init) => fetch(input, { ...init, credentials: 'include' });
const make = (c: Connection) =>
  new YcsClient({ baseUrl: c.apiUrl, ...(c.token ? { token: c.token } : { fetch: withCookie }) });

let current: YcsClient;
try {
  current = make(loadConnection());
} catch {
  current = make({ apiUrl: DEFAULT_API_URL });
}

/** Validates a connection (throws on failure) without switching to it. */
export async function testConnection(c: Connection) {
  const client = make(c);
  const [health, me] = await Promise.all([client.health(), client.me()]);
  return { health, me };
}

/** Persist a connection (or null for the local default) and reload so every view refetches. */
export function setConnection(c: Connection | null) {
  if (c) localStorage.setItem(KEY, JSON.stringify(c));
  else localStorage.removeItem(KEY);
  localStorage.removeItem('ycs.project'); // it belongs to the previous server
  window.location.reload();
}

/** The person is in another organization now, and with a key they got a new one. */
export function organizationChanged(token: string | null) {
  if (token) return setConnection({ apiUrl: loadConnection().apiUrl, token });
  localStorage.removeItem('ycs.project');
  window.location.reload();
}

/** Talk to the server under this address from the next page on. */
export const rememberServer = (apiUrl: string) =>
  localStorage.setItem(KEY, JSON.stringify({ apiUrl }));

/**
 * Give up a key for the cookie of a sign-in with GitHub: one from before 1.16 is traded for it, any
 * other when its person has just signed in. The key goes only when the cookie works.
 */
export async function preferCookie(signedIn: boolean): Promise<void> {
  const { apiUrl, token } = loadConnection();
  if (!token) return;
  try {
    if (!signedIn) {
      // With both: the cookie of the answer would be ignored without `withCookie`.
      const { cookie } = await new YcsClient({
        baseUrl: apiUrl,
        token,
        fetch: withCookie,
      }).keyToCookie();
      if (!cookie) return;
    }
    const next = make({ apiUrl });
    await next.me();
    rememberServer(apiUrl);
    current = next;
  } catch {
    /* an older server, no sign-in with GitHub, or a browser that did not keep the cookie */
  }
}

/** The active client. A proxy so modules can import it once and still follow reconnection. */
export const api: YcsClient = new Proxy({} as YcsClient, {
  get: (_t, k) => {
    const v = (current as unknown as Record<string | symbol, unknown>)[k];
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(current) : v;
  },
});

export const API_URL = loadConnection().apiUrl;
