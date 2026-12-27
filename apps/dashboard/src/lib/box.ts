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
