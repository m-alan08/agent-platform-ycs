import { useEffect, useRef } from 'react';

/** From here on a finger means to pull, and not to scroll or to press. */
const SLOP = 10;
/** How far it would still go with the speed it has: seconds. */
const ON = 0.18;

export interface Drag {
  /** Whether it may begin here, with a finger that goes to the right (1) or the left (-1). */
  begin: (at: Element, way: 1 | -1) => boolean;
  /** How far the finger is from where it began. */
  move: (x: number) => void;
  /** It let go. `to`: where it was heading. */
  end: (to: number) => void;
}

/** What moves sideways itself keeps the finger, also a short piece of code: the browser asks no one. */
const scrolls = (at: Element | null) => {
  for (let e = at; e && e !== document.body; e = e.parentElement)
    if (
      e.matches('.overflow-x-auto') ||
      (e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX))
    )
      return true;
  return false;
};

/** One finger that pulls something sideways, anywhere on the page. A mouse has buttons for that. */
export function useDrag(on: boolean, drag: Drag) {
  const now = useRef(drag);
  useEffect(() => {
    now.current = drag;
  });
  useEffect(() => {
    if (!on) return;
    let from: { id: number; x: number; y: number; at: Element } | null = null;
    let pulls = false;
    let last: Array<{ t: number; x: number }> = [];
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || from) return;
      const at = e.target as Element;
      if (at.closest('input,textarea,select,video,audio') || scrolls(at)) return;
      from = { id: e.pointerId, x: e.clientX, y: e.clientY, at };
      pulls = false;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      const [x, y] = [e.clientX - from.x, e.clientY - from.y];
      if (!pulls) {
        if (Math.max(Math.abs(x), Math.abs(y)) < SLOP) return;
        if (Math.abs(x) < Math.abs(y) * 1.5 || !now.current.begin(from.at, x > 0 ? 1 : -1))
          return void (from = null);
        pulls = true;
        // It begins where it is, not with a jump.
        from.x = e.clientX;
        last = [];
      }
      last = [...last.filter((p) => e.timeStamp - p.t < 80), { t: e.timeStamp, x: e.clientX }];
      now.current.move(e.clientX - from.x);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      // The system took the finger: as if nothing had been.
      if (e.type === 'pointercancel') {
        from = null;
        if (pulls) now.current.end(0);
        return;
      }
      const x = e.clientX;
      const first = last[0];
      const speed =
        first && e.timeStamp - last.at(-1)!.t < 80 && last.at(-1)!.t > first.t
          ? (last.at(-1)!.x - first.x) / ((last.at(-1)!.t - first.t) / 1000)
          : 0;
      const to = x - from.x + speed * ON;
      from = null;
      if (pulls) now.current.end(to);
    };
    addEventListener('pointerdown', down);
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    return () => {
      removeEventListener('pointerdown', down);
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      if (pulls && from) now.current.end(0);
    };
  }, [on]);
}

/** Under the finger it is where the finger is. Null: it goes on by itself. */
export function hold(el: HTMLElement | null, x: number | null) {
  if (!el) return;
  el.style.transition = x === null ? '' : 'none';
  el.style.transform = x === null ? '' : `translateX(${x}px)`;
}
