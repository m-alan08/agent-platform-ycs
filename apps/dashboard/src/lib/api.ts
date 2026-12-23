import { YcsClient } from '@ycs/client';

/**
 * Where the dashboard talks to. Default: the local backend. To use a shared team server, the
 * developer connects in Settings with the server URL and their own developer credential; both
 * stay in this browser (localStorage) and the credential is only ever sent to that server over
 * https (enforced by YcsClient).
 */
export const DEFAULT_API_URL = process.env.NEXT_PUBLIC_YCS_API_URL ?? 'http://127.0.0.1:4317/v1';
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

const make = (c: Connection) =>
  new YcsClient({ baseUrl: c.apiUrl, ...(c.token ? { token: c.token } : {}) });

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

/** The active client. A proxy so modules can import it once and still follow reconnection. */
export const api: YcsClient = new Proxy({} as YcsClient, {
  get: (_t, k) => {
    const v = (current as unknown as Record<string | symbol, unknown>)[k];
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(current) : v;
  },
});

export const API_URL = loadConnection().apiUrl;
