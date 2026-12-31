'use client';

import { useEffect, useState } from 'react';
import { cx } from '@/lib/format';

/** An answer that comes faster than this shows no skeleton, so nothing flashes. */
const WAIT_MS = 150;

const bar = 'bone rounded-lg bg-raised';
const widths = ['w-3/5', 'w-4/5', 'w-2/5', 'w-3/4', 'w-1/2'];

/**
 * The shape of what is coming, for the first load of a page or a part of one. Show it only while
 * nothing has arrived: a refetch keeps what is on the screen.
 */
export function Skeleton({
  shape = 'list',
  rows = 3,
  className,
}: {
  shape?: 'list' | 'lines' | 'chat' | 'detail' | 'form';
  rows?: number;
  className?: string;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const each = Array.from({ length: rows }, (_, i) => i);
  return (
    <div role="status" data-testid="skeleton" className={cx(!shown && 'invisible', className)}>
      <span className="sr-only">Loading</span>
      <div aria-hidden>
        {shape === 'list' && (
          // Rows like those of `List`: nothing around them, and as wide.
          <div className="-mx-4 divide-y divide-line border-y border-line">
            {each.map((i) => (
              <div key={i} className="flex h-12 items-center gap-3 px-4">
                <div className={cx(bar, 'h-3', widths[i % widths.length])} />
                <div className={cx(bar, 'ml-auto h-3 w-12')} />
              </div>
            ))}
          </div>
        )}
        {shape === 'lines' &&
          each.map((i) => (
            <div key={i} className="flex h-8 items-center px-2">
              <div className={cx(bar, 'h-3', widths[i % widths.length])} />
            </div>
          ))}
        {shape === 'chat' &&
          each.map((i) => (
            <div key={i} className="mb-7 space-y-3">
              <div className={cx(bar, 'ml-auto h-11 w-3/5 rounded-2xl')} />
              <div className={cx(bar, 'h-3 w-16')} />
              <div className={cx(bar, 'h-3 w-full')} />
              <div className={cx(bar, 'h-3 w-4/5')} />
            </div>
          ))}
        {shape === 'detail' && (
          <div className="space-y-4">
            <div className={cx(bar, 'h-5 w-2/3')} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className={cx(bar, 'h-8')} />
              <div className={cx(bar, 'h-8')} />
            </div>
            {each.map((i) => (
              <div key={i} className={cx(bar, 'h-10')} />
            ))}
          </div>
        )}
        {shape === 'form' && (
          <div className="flex w-full max-w-sm flex-col items-center gap-5">
            <div className={cx(bar, 'h-7 w-48')} />
            <div className={cx(bar, 'h-8 w-44')} />
            <div className={cx(bar, 'h-3 w-64 max-w-full')} />
          </div>
        )}
      </div>
    </div>
  );
}
