'use client';

import { useEffect, useState } from 'react';
import { seconds } from '@/lib/chats';
import { Check } from './ui';

/** Whole seconds since `start`, counting while the page is open. Null: not counting. */
export function useSecondsSince(start: number | null) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (start === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [start]);
  return start === null || !now ? 0 : Math.max(0, Math.floor((now - start) / 1000));
}

/** How long it has been: seen, not read out each second. */
export function Elapsed({ since }: { since: number }) {
  const s = useSecondsSince(since);
  return s > 0 ? (
    <span aria-hidden className="tabular-nums">
      {seconds(s)}
    </span>
  ) : null;
}

/** How many stay in view. The count of those before them is real. */
const SHOWN = 4;

/**
 * What has happened, in order. Each step is over once the next has begun; while `active`, the last
 * one is still going on.
 */
export function StepList({
  steps,
  active,
  capped,
}: {
  steps: string[];
  active: boolean;
  /** Some between the last two are missing, so no number is given. */
  capped?: boolean;
}) {
  if (!steps.length) return null;
  const earlier = Math.max(0, steps.length - SHOWN);
  return (
    <ul className="mt-2 space-y-1 text-[13px] text-muted">
      {earlier > 0 && <li className="ps-5.5 text-xs">{capped ? 'More' : earlier} earlier</li>}
      {steps.slice(earlier).map((text, i, shown) => {
        const now = active && i === shown.length - 1;
        return (
          <li
            key={earlier + i}
            aria-current={now ? 'step' : undefined}
            className="rise flex items-start gap-2"
          >
            <span className="flex h-5 w-3.5 shrink-0 items-center justify-center">
              {now ? <span aria-hidden className="spinner" /> : <Check />}
            </span>
            <span className={now ? 'min-w-0 break-words text-fg' : 'min-w-0 break-words'}>
              {text}
            </span>
            <span className="sr-only">{now ? ', now' : ', done'}</span>
          </li>
        );
      })}
    </ul>
  );
}
