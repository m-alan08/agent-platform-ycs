/**
 * What this person chose here last, kept in this browser per server, so it can be preselected.
 * Never for anything that gives access, approves, costs money or sends to another person.
 */
import { api } from './api';

const PREFIX = 'ycs.last:';
const key = (me: string, what: string) => `${PREFIX}${api.baseUrl}:${me}:${what}`;

export function lastUsed(me: string | undefined, what: string): string | null {
  if (!me || typeof localStorage === 'undefined') return null;
  return localStorage.getItem(key(me, what));
}

export function rememberLast(me: string, what: string, value: string) {
  try {
    if (value) localStorage.setItem(key(me, what), value);
  } catch {
    /* no room: nothing is preselected next time */
  }
}

/** The last one if it is still offered, else the only one there is, else nothing. */
export function preselect(offered: string[], last: string | null) {
  if (last && offered.includes(last)) return { value: last, last: true };
  return { value: offered.length === 1 ? offered[0]! : '', last: false };
}

export function forgetLast() {
  for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
}
