/**
 * What this person looked for and opened lately, per server, in this browser only. Cleared when they
 * sign out. Chats are kept as ids, so a title is only ever shown if they may still see it.
 */
import { api } from './api';

const PREFIX = 'ycs.recent:';
const KEPT = 5;

export interface Recents {
  searches: string[];
  chats: string[];
}

const key = (me: string) => `${PREFIX}${api.baseUrl}:${me}`;

export function recents(me: string): Recents {
  try {
    const r = JSON.parse(localStorage.getItem(key(me)) ?? 'null') as Recents | null;
    if (r && Array.isArray(r.searches) && Array.isArray(r.chats)) return r;
  } catch {
    /* nothing kept, or not ours */
  }
  return { searches: [], chats: [] };
}

/** Newest first, each once. */
export const newest = (list: string[], value: string) =>
  [value, ...list.filter((x) => x !== value)].slice(0, KEPT);

export function remember(me: string, what: keyof Recents, value: string) {
  const now = recents(me);
  try {
    localStorage.setItem(key(me), JSON.stringify({ ...now, [what]: newest(now[what], value) }));
  } catch {
    /* no room */
  }
}

export function forgetRecents() {
  for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
}
