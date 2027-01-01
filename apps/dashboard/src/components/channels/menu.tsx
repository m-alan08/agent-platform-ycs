'use client';

import { useEffect, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { Pop } from '../pop';

export interface Option {
  label: string;
  act: () => void;
  /** It cannot be taken back. */
  bad?: boolean;
  /** It takes the focus elsewhere: the button does not get it back. */
  leaves?: boolean;
}

/** Escape and Tab close it, the arrows go round. */
export function onMenuKey(e: React.KeyboardEvent<HTMLElement>, close: () => void) {
  if (e.key === 'Escape' || e.key === 'Tab') {
    if (e.key === 'Escape') e.preventDefault();
    e.stopPropagation(); // the thread behind it stays
    return close();
  }
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')];
  const at = all.indexOf(document.activeElement as HTMLElement);
  all.at((at + step) % all.length)?.focus();
}

export function Choices({
  options,
  close,
  leave,
}: {
  options: Option[];
  /** With the focus back where it was. */
  close: () => void;
  leave: () => void;
}) {
  return options.map((o) => (
    <button
      key={o.label}
      type="button"
      role="menuitem"
      onClick={() => {
        if (o.leaves) leave();
        else close();
        o.act();
      }}
      className={cx(
        'flex h-9 w-full items-center rounded-lg px-3 text-ui font-normal hover:bg-raised focus-visible:bg-raised',
        o.bad && 'text-bad',
      )}
    >
      {o.label}
    </button>
  ));
}

/** A button that opens a few choices. */
export function Options({
  label,
  button,
  className,
  end,
  options,
}: {
  label: string;
  button: React.ReactNode;
  className?: string;
  /** It opens towards the left. */
  end?: boolean;
  options: Option[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    // The last post's would open below the edge.
    root.current?.querySelector('[role=menu]')?.scrollIntoView({ block: 'nearest' });
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <span ref={root} className="relative inline-flex min-w-0">
      <button
        ref={opener}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={className}
      >
        {button}
      </button>
      <Pop
        as="span"
        open={open}
        from={end ? 'top right' : 'top left'}
        role="menu"
        aria-label={label}
        onKeyDown={(e) => onMenuKey(e, close)}
        className={cx(
          'absolute top-full z-20 mt-1 flex w-40 flex-col rounded-xl border border-line bg-panel p-1 text-start text-fg shadow-lg',
          end ? 'right-0' : 'left-0',
        )}
      >
        <Choices options={options} close={close} leave={() => setOpen(false)} />
      </Pop>
    </span>
  );
}

export const Icon = ({ d, className = 'size-4' }: { d: string; className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden
    className={cx('shrink-0 fill-none stroke-current', className)}
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={d} />
  </svg>
);
export const CROSS = 'M6 6l12 12M18 6L6 18';
export const DOTS = 'M5 12h.01M12 12h.01M19 12h.01';
export const PLUS = 'M12 5v14M5 12h14';

export const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg';
