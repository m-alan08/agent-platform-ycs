/**
 * The sections of the sidebar that this person folded, per server, in this browser only. When it
 * cannot be read, all of them are open.
 */
import { api } from './api';

const key = (me: string) => `ycs.folded:${api.baseUrl}:${me}`;

export function foldedBy(me: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key(me)) ?? '[]');
    return Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : [];
  } catch {
    return []; // switched off, or not ours
  }
}

/** Only this one: another window may have folded others since. */
export function rememberFolded(me: string, id: string, folded: boolean) {
  const others = foldedBy(me).filter((x) => x !== id);
  try {
    localStorage.setItem(key(me), JSON.stringify(folded ? [...others, id] : others));
  } catch {
    /* no room, or switched off: it holds as long as the page */
  }
}
