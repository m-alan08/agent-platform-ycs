'use client';

import type { ChatPart } from '@ycs/protocol';
import { type ReactNode, useState } from 'react';
import { seconds } from '@/lib/chats';
import { useEverything, useFinding } from '@/lib/everything';
import { cx } from '@/lib/format';
import { verbOf } from '@/lib/parts';
import { doneLine, isRunning, stepOf, thoughtFor } from '@/lib/steps';

/** What the reader opened, by run and part: it stays open while more comes and when it is over. */
const opened = new Map<string, boolean>();
export const wasOpened = (id: string) => !!opened.get(id);

export const Arrow = () => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden
    className="size-3.5 shrink-0 fill-none stroke-current stroke-2 transition-transform motion-reduce:transition-none [details[open]>summary>&]:rotate-90"
  >
    <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** One line, and the rest when somebody opens it. */
export function Line({
  id,
  begins = false,
  children,
  onOpen,
  inside,
}: {
  id: string;
  /** Open at first. */
  begins?: boolean;
  children: ReactNode;
  onOpen?: () => void;
  inside: () => ReactNode;
}) {
  const everything = useEverything();
  const finding = useFinding();
  const [now, setNow] = useState(() => ({
    ...{ everything, finding },
    open: everything || finding || (opened.get(id) ?? begins),
  }));
  if (now.everything !== everything) setNow({ everything, finding, open: everything });
  else if (now.finding !== finding)
    setNow({ everything, finding, open: everything || finding || (opened.get(id) ?? begins) });
  return (
    <details
      open={now.open}
      className="text-ui text-muted"
      onToggle={(e) => {
        if (e.target !== e.currentTarget) return; // one inside it
        const { open } = e.currentTarget;
        if (!everything && !finding) opened.set(id, open);
        setNow({ everything, finding, open });
        if (open) onOpen?.();
      }}
    >
      <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        {children}
        <Arrow />
      </summary>
      {now.open && <div className="mt-2 space-y-2">{inside()}</div>}
    </details>
  );
}

/** Everything that an AI did between two things that it said, as one line. */
export function Steps({
  steps,
  id,
  now,
  of,
  children,
}: {
  steps: ChatPart[];
  id: string;
  /** It is still at it. */
  now: boolean;
  /** What a step is remembered by. */
  of: (p: ChatPart) => string;
  children: () => ReactNode;
}) {
  const works = now || isRunning(steps);
  const step = works ? stepOf(steps) : null;
  const time = thoughtFor(steps);
  return (
    <Line
      id={id}
      // The first step was open when the second came.
      begins={steps.some((p) => wasOpened(of(p)))}
      inside={() => <div className="space-y-3 border-s-2 border-line ps-4">{children()}</div>}
    >
      {step ? (
        <>
          <span
            className={cx(
              'shrink-0',
              step.state === 'running' && 'live-pulse',
              (step.state === 'failed' || step.state === 'denied') && 'text-warn',
            )}
          >
            {verbOf(step)}
          </span>
          <span className="min-w-0 truncate text-fg">{step.title || step.name}</span>
        </>
      ) : (
        <span className={cx('min-w-0', works && 'live-pulse')}>
          {works
            ? 'Thinking'
            : doneLine(steps) || (time ? `Thought for ${seconds(time)}` : 'Thought')}
        </span>
      )}
    </Line>
  );
}
