import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { type Spot, Shift, SNAP, glide, handOver, lands, resize, takeOver } from '@/lib/motion';

/** Call it before a change: what `ref` holds is then seen to go from where it was. */
export function useGlide(ref: RefObject<HTMLElement | null>) {
  const from = useRef<Spot | null>(null);
  useLayoutEffect(() => {
    if (from.current && ref.current) glide(ref.current, from.current);
    from.current = null;
  });
  return useCallback(() => {
    from.current = ref.current?.getBoundingClientRect() ?? null;
  }, [ref]);
}

/** The same thing on two pages: when one gives way to the other, it moves on as if it were one. */
export function useSame(ref: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    takeOver(name, el);
    return () => handOver(name, el);
  }, [ref, name]);
}

/** A message that has just been sent comes out of the box. */
export function useLanding(ref: RefObject<HTMLElement | null>, text: string | null) {
  const first = useRef(text);
  useLayoutEffect(
    () => (ref.current && first.current !== null ? lands(ref.current, first.current) : undefined),
    [ref],
  );
}

/** When what is in it changes, its height goes there smoothly. */
export function useHeight(ref: RefObject<HTMLElement | null>) {
  const was = useRef<number>(undefined);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (was.current !== undefined) resize(el, was.current);
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // As it was drawn last, also in the middle of the way.
    const watch = new ResizeObserver(() => {
      was.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
}

/** Whether it is another one than at first: what is there when a page comes does not jump about. */
export function useNews(value: unknown) {
  const [first] = useState(value);
  const [changed, setChanged] = useState(false);
  if (!changed && value !== first) setChanged(true);
  return changed;
}

/** The rows of a list go to their new places, and a new one comes in. */
export function useRows(ref: RefObject<HTMLElement | null>) {
  const places = useRef(new Map<Element, { top: number; shift: Shift }>());
  const begun = useRef(false);
  useLayoutEffect(() => {
    const rows = ref.current ? [...ref.current.children] : [];
    const first = ref.current?.offsetTop ?? 0;
    const now = new Map<Element, { top: number; shift: Shift }>();
    for (const row of rows as HTMLElement[]) {
      // In the list: when the list itself moves, its heading does too.
      const top = row.offsetTop - first;
      const was = places.current.get(row);
      now.set(row, { top, shift: was?.shift ?? new Shift(row, undefined, SNAP) });
      if (was && was.top !== top) was.shift.push(was.top - top);
    }
    // Only one or two: more of them are a list that somebody asked for.
    const fresh = rows.filter((row) => !places.current.has(row));
    if (begun.current && fresh.length <= 2)
      for (const row of fresh) {
        row.classList.add('pop');
        row.addEventListener('animationend', () => row.classList.remove('pop'), { once: true });
      }
    places.current = now;
    begun.current = rows.length > 0;
  });
}

const last = new Map<string, { at: Element | null; spot: Spot }>();
/** What marks the chosen one of a few goes over to the next. */
export function useMark(ref: RefObject<HTMLElement | null>, group: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const at = el.closest('nav,[role=tablist]');
    const was = last.get(group);
    if (was && was.at === at) glide(el, was.spot, { spring: SNAP });
    return () => {
      last.set(group, { at, spot: el.getBoundingClientRect() });
      // Whoever comes next is there in the same moment, or it is another page.
      queueMicrotask(() => last.delete(group));
    };
  }, [ref, group]);
}
