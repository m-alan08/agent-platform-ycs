/** The keys of the app. By where a key is, so that "[" works on every keyboard. */
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** A menu or a dialog has the keys now. Asked before they close on this very key. */
export const isTaken = (e: KeyboardEvent) =>
  !!document.querySelector('dialog[open],[role=menu]') ||
  !!(e.target as Element).closest?.('[role=dialog]');

/** A field of its own, such as the search, where Escape is not about the answer. */
export const isElsewhere = (e: KeyboardEvent) => {
  const at = e.target as Element;
  return !!at.matches?.('input,textarea,select') && !at.closest('[data-composer]');
};

export type Act = 'search' | 'find' | 'before' | 'after' | 'settings' | 'keys' | 'stop';

/** `inApp`: in a browser these belong to the browser. */
export function actOf(e: KeyboardEvent, mac: boolean, inApp: boolean): Act | null {
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return 'stop';
  const main = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!main || e.altKey) return null;
  if (e.shiftKey) {
    // "/" is there with the shift key on many keyboards.
    if (e.key === '/' || e.key === '?') return 'keys';
    if (!inApp) return null;
    return e.code === 'BracketLeft' ? 'before' : e.code === 'BracketRight' ? 'after' : null;
  }
  switch (e.key.toLowerCase()) {
    case 'k':
      return 'search';
    case 'f':
      return inApp ? 'find' : null;
    case ',':
      return 'settings';
    case '/':
      return 'keys';
    default:
      return null;
  }
}

/** The chat above or below this one in the list. At an end it starts from the other one. */
export function neighbour(
  ids: string[],
  now: string | undefined,
  step: 1 | -1,
): string | undefined {
  if (!ids.length) return undefined;
  const at = now ? ids.indexOf(now) : -1;
  if (at < 0) return step > 0 ? ids[0] : ids.at(-1);
  return ids[(at + step + ids.length) % ids.length];
}

/** Where a text stands in others that follow each other, `[text, place][]`. Also across them. */
export function hitsIn(
  texts: string[],
  typed: string,
): Array<{ from: [number, number]; to: [number, number] }> {
  const q = typed.toLowerCase();
  if (!q.trim()) return [];
  const all = texts.join('').toLowerCase();
  // Some letters are longer in small: then places would be wrong.
  if (all.length !== texts.reduce((n, t) => n + t.length, 0)) return [];
  const hits = [];
  let i = 0;
  let start = 0;
  const place = (at: number, end: boolean): [number, number] => {
    while (
      i < texts.length - 1 &&
      (end ? at > start + texts[i]!.length : at >= start + texts[i]!.length)
    )
      start += texts[i++]!.length;
    return [i, at - start];
  };
  for (let at = all.indexOf(q); at >= 0; at = all.indexOf(q, at + q.length))
    hits.push({ from: place(at, false), to: place(at + q.length, true) });
  return hits;
}
