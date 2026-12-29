let write: ((text: string) => void) | undefined;

/** The box in which the person writes takes what others put in it. */
export function onPut(f: (text: string) => void): () => void {
  write = f;
  return () => {
    if (write === f) write = undefined;
  };
}

/** Puts words in the box. They are sent when the person sends them. */
export const putInBox = (text: string) => write?.(text);

export const draftKey = (me: string | undefined, path: string) => `ycs.draft:${me}:${path}`;

/** Puts words in the box of another page, before it opens. What was written there stays above them. */
export function leaveInBox(me: string, path: string, text: string) {
  if (window.location.pathname === path) return putInBox(text);
  const key = draftKey(me, path);
  const was = sessionStorage.getItem(key);
  if (!was?.includes(text)) sessionStorage.setItem(key, was ? `${was}\n${text}` : text);
}
