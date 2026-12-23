import { YcsClient } from '@ycs/client';
import { loadConnection } from './api';

/**
 * Sign-in with GitHub happens on the server's own pages. The browser comes back to /connect with a
 * one-time code in the fragment, which browsers never send to a server.
 */
const PENDING = 'ycs.signin';

export function startSignIn(url: string) {
  const { apiUrl } = loadConnection();
  // Remembered, so that a code is accepted only in the tab that asked for it: otherwise a link
  // from someone else could sign this browser in to their account.
  sessionStorage.setItem(PENDING, apiUrl);
  window.location.assign(url);
}

/** Takes the code out of the address bar. Null: this is not a return from sign-in. */
export function takeSignInCode(): { code: string; apiUrl: string | null } | null {
  const code = new URLSearchParams(window.location.hash.slice(1)).get('code');
  if (!code) return null;
  history.replaceState(null, '', window.location.pathname);
  const apiUrl = sessionStorage.getItem(PENDING);
  sessionStorage.removeItem(PENDING);
  return { code, apiUrl };
}

/** A client that acts with a given token, or with none: not the one the dashboard is using. */
export const clientFor = (apiUrl: string, token?: string) =>
  new YcsClient({ baseUrl: apiUrl, ...(token ? { token } : {}) });
