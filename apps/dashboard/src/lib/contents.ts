import type { ChatFile } from '@ycs/protocol';

type Sized = Pick<ChatFile, 'id' | 'size'>;

/**
 * Keeps the contents of the files that were asked for last, so that opening one that is in the chat
 * already loads nothing. What a file contains never changes. What failed is asked for again.
 */
export function keeper(load: (id: string) => Promise<Blob>, max: number) {
  const kept = new Map<string, { size: number; blob: Promise<Blob> }>();
  return ({ id, size }: Sized): Promise<Blob> => {
    const there = kept.get(id);
    kept.delete(id);
    const now = there ?? { size, blob: load(id) };
    kept.set(id, now); // the newest is last
    if (!there)
      now.blob.catch(() => {
        if (kept.get(id) === now) kept.delete(id);
      });
    let all = [...kept.values()].reduce((n, k) => n + k.size, 0);
    for (const [old, k] of kept) {
      if (all <= max || old === id) break;
      kept.delete(old);
      all -= k.size;
    }
    return now.blob;
  };
}

/** Runs at most `n` at once. What is no longer wanted when its turn comes is not begun. */
export function atMost(n: number) {
  const waiting: Array<() => void> = [];
  let busy = 0;
  const next = () => {
    if (busy < n) waiting.shift()?.();
  };
  return <T>(job: () => Promise<T>, wanted: () => boolean): Promise<T | undefined> =>
    new Promise((resolve, reject) => {
      waiting.push(() => {
        if (!wanted()) {
          resolve(undefined);
          return next();
        }
        busy++;
        job()
          .then(resolve, reject)
          .finally(() => {
            busy--;
            next();
          });
      });
      next();
    });
}
