'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { Choices, DOTS, Icon, type Option, onMenuKey } from './channels/menu';
import { Pop } from './pop';

/** A finger that rests so long on a row asks for its menu. */
const HELD_MS = 500;
/** From here on it scrolls. */
const SLOP = 10;
const WIDTH = 176;
const EDGE = 8;

/** For the row itself: it makes room for the "…". */
export const ROW_ROOM =
  'group-hover/row:pr-9 group-data-open/row:pr-9 group-has-[button:focus-visible]/row:pr-9';

interface Place {
  left: number;
  top: number;
  from: string;
}

/** Below and to the right of a point, or where there is room for it. */
function placeAt(x: number, y: number, rows: number, above = y): Place {
  const height = rows * 36 + 10;
  const up = y + height > innerHeight - EDGE;
  const over = x + WIDTH > innerWidth - EDGE;
  return {
    left: Math.max(EDGE, over ? x - WIDTH : x),
    top: Math.max(EDGE, up ? above - height : y),
    from: `${up ? 'bottom' : 'top'} ${over ? 'right' : 'left'}`,
  };
}

/** A row that is a link. Its choices open with a right-click, a long press, or the "…" in it. */
export function MenuRow({
  label,
  options,
  children,
}: {
  label: string;
  options: Option[];
  children: React.ReactNode;
}) {
  const [place, setPlace] = useState<Place | null>(null);
  const open = !!place;
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** What had the focus, or stands for it. */
  const back = useRef<HTMLElement | null>(null);
  const finger = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  /** The finger that opened it is still to go up, and that is no click. */
  const held = useRef(false);

  const letGo = useCallback(() => {
    clearTimeout(finger.current?.timer);
    finger.current = null;
  }, []);
  useEffect(() => letGo, [letGo]);

  const openAt = (x: number, y: number) => {
    back.current = root.current?.querySelector('a') ?? null;
    setPlace(placeAt(x, y, options.length));
  };
  const close = () => {
    setPlace(null);
    back.current?.focus();
  };

  // Above everything, and not cut by the list that scrolls. In a dialog it is still a part of that.
  useLayoutEffect(() => {
    const el = menu.current?.querySelector<HTMLElement>('[role=menu]');
    if (!open || !el) return;
    if (!el.matches(':popover-open')) el.showPopover();
    el.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
    const away = (e: Event) => {
      const at = e.target as Node;
      if (!menu.current?.contains(at) && !button.current?.contains(at)) setPlace(null);
    };
    const gone = () => setPlace(null);
    // The list scrolled away under it. The end of an earlier scroll is still told, and is none.
    const top = () => root.current?.getBoundingClientRect().top ?? 0;
    const was = top();
    const moved = () => Math.abs(top() - was) > SLOP && setPlace(null);
    document.addEventListener('pointerdown', away);
    document.addEventListener('scroll', moved, true);
    addEventListener('resize', gone);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('scroll', moved, true);
      removeEventListener('resize', gone);
    };
  }, [open]);

  return (
    <>
      <div
        ref={root}
        data-open={open || undefined}
        className="group/row relative [-webkit-touch-callout:none] pointer-coarse:select-none"
        onContextMenu={(e) => {
          e.preventDefault();
          letGo();
          const box = e.currentTarget.getBoundingClientRect();
          // The keyboard's has no pointer: it may say 0, 0.
          const inside = e.clientY >= box.top && e.clientY <= box.bottom;
          openAt(inside ? e.clientX : box.left + EDGE, inside ? e.clientY : box.bottom);
        }}
        onPointerDown={(e) => {
          held.current = false;
          letGo();
          if (e.pointerType !== 'touch') return;
          const { clientX: x, clientY: y } = e;
          const timer = setTimeout(() => {
            held.current = true;
            openAt(x, y);
          }, HELD_MS);
          finger.current = { x, y, timer };
        }}
        onPointerMove={(e) => {
          const f = finger.current;
          if (f && Math.hypot(e.clientX - f.x, e.clientY - f.y) > SLOP) letGo();
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onClickCapture={(e) => {
          if (!held.current) return;
          held.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {children}
        <button
          ref={button}
          type="button"
          aria-label={`Options for ${label}`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => {
            if (open) return close();
            back.current = e.currentTarget;
            const box = e.currentTarget.getBoundingClientRect();
            setPlace(placeAt(box.left, box.bottom + 4, options.length, box.top - 4));
          }}
          className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-lg text-muted opacity-0 group-hover/row:opacity-100 hover:bg-line hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:hidden"
        >
          <Icon d={DOTS} className="size-4 stroke-[2.6]" />
        </button>
      </div>
      <span ref={menu} className="contents">
        <Pop
          popover="manual"
          open={open}
          from={place?.from ?? 'top left'}
          role="menu"
          aria-label={label}
          onKeyDown={(e) => onMenuKey(e, close)}
          style={{ left: place?.left, top: place?.top, width: WIDTH }}
          className={cx(
            'fixed inset-auto m-0 rounded-xl border border-line bg-panel p-1 text-start text-fg shadow-lg',
          )}
        >
          <Choices options={options} close={close} leave={() => setPlace(null)} />
        </Pop>
      </span>
    </>
  );
}
