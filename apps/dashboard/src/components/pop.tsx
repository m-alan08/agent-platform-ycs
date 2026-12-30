'use client';

import { createElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { still } from '@/lib/motion';
import { useMark } from './use-motion';

/** What goes stays for so long, to be seen going. As `--leave` in globals.css. */
export const LEAVE_MS = 180;
/** And what closes in height or to a side. As `--spring-ms`. */
export const CLOSE_MS = 517;

/** Whether it is still in the page: open, or on its way out. */
export function useStay(open: boolean, ms = LEAVE_MS): boolean {
  const [there, setThere] = useState(open);
  if (open && !there) setThere(true);
  useEffect(() => {
    if (open) return;
    const t = setTimeout(() => setThere(false), still() ? 0 : ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return open || there;
}

/** A native dialog that is seen to come and go. Render it while `there`. */
export function useDialog(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  const there = useStay(open);
  // At once: closing gives the focus back, and what happens next may want it elsewhere.
  useLayoutEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open) ref.current?.close();
  }, [open]);
  return { ref, there };
}

/** Behind the chosen one of a few. */
export function Mark({ group, className }: { group: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useMark(ref, group);
  return <span ref={ref} aria-hidden className={className} />;
}

/** Where the person is. It goes along to the next place. */
export const Here = () => (
  <Mark group="nav" className="absolute inset-0 -z-10 rounded-lg bg-raised" />
);

/** While it goes nobody can use it, and a screen reader does not know it any more. */
const going = { inert: true, 'aria-hidden': true, role: undefined, 'data-closing': true } as const;

/**
 * What floats over the page after a press: it grows out of its button and shrinks back into it. Opened
 * again on its way out it turns round. `from`: the corner at the button, such as "top left".
 */
export function Pop({
  open,
  from,
  as = 'div',
  className,
  style,
  children,
  ...p
}: {
  open: boolean;
  from: string;
  as?: 'div' | 'span' | 'ul';
  ref?: React.Ref<HTMLUListElement>;
} & React.HTMLAttributes<HTMLElement>) {
  const there = useStay(open);
  const last = useRef({ children, className, style, from });
  if (open) last.current = { children, className, style, from };
  if (!there) return null;
  const now = last.current;
  return createElement(
    as,
    {
      ...p,
      ...(open ? {} : going),
      className: cx('floats', now.className),
      style: { ...now.style, transformOrigin: now.from },
    },
    now.children,
  );
}

/** Opens in height where it stands, and what is below moves along. */
export function Grow({
  open,
  className,
  children,
  ...p
}: { open: boolean } & React.HTMLAttributes<HTMLDivElement>) {
  const there = useStay(open, CLOSE_MS);
  // What is open when the page comes just stands there.
  const [begun, setBegun] = useState(open);
  const [settled, setSettled] = useState(open);
  const last = useRef(children);
  if (open) last.current = children;
  useEffect(() => {
    if (!open) {
      setBegun(false);
      return setSettled(false);
    }
    const t = setTimeout(() => setSettled(true), CLOSE_MS);
    return () => clearTimeout(t);
  }, [open]);
  if (!there) return null;
  return (
    <div
      {...p}
      {...(open ? {} : going)}
      className={cx('unfolds', className)}
      data-begun={begun || undefined}
      data-settled={(open && settled) || undefined}
    >
      <div>{last.current}</div>
    </div>
  );
}
