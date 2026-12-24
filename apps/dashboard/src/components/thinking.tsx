'use client';

import type { ChatLive } from '@ycs/protocol';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { seconds } from '@/lib/chats';
import { cx } from '@/lib/format';
import { Prose } from './prose';

/** How the AI got to its answer: one line, and the rest when somebody opens it. */
export function Thinking(
  p: { live: ChatLive & { read: number } } | { chatId: string; runId: string; seconds: number },
) {
  const live = 'live' in p ? p.live : null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const working = !!live && !live.text;
  const ticking = useSecondsSince(working ? live.read : null);
  if (live && !live.thinking) return null;

  const time = live ? live.thinkingSeconds + ticking : 'seconds' in p ? p.seconds : 0;
  const shown = live ? live.thinking : text;
  const load = async () => {
    if ('live' in p || text !== null) return;
    setFailed(false);
    try {
      setText((await api.chatThinking(p.chatId, p.runId)).text);
    } catch {
      setFailed(true);
    }
  };
  return (
    <details
      className="group mb-3 text-[13px] text-muted"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (e.currentTarget.open) void load();
      }}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg [&::-webkit-details-marker]:hidden">
        <span className={cx(working && 'live-pulse')}>
          {working ? 'Thinking' : time ? `Thought for ${seconds(time)}` : 'Thinking'}
        </span>
        {working && time > 0 && (
          <span aria-hidden className="tabular-nums">
            {seconds(time)}
          </span>
        )}
        <svg
          viewBox="0 0 24 24"
          aria-hidden
          className="size-3.5 fill-none stroke-current stroke-2 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        >
          <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      {open && (
        <div
          tabIndex={0}
          className="mt-2.5 max-h-96 overflow-y-auto border-s-2 border-line ps-4 leading-relaxed focus-visible:outline-2 focus-visible:outline-fg"
        >
          {failed
            ? 'Could not load it. Close and open to try again.'
            : shown && <Prose text={shown} live={!!live} />}
        </div>
      )}
    </details>
  );
}

function useSecondsSince(start: number | null) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (start === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [start]);
  return start === null ? 0 : Math.max(0, Math.floor((now - start) / 1000));
}
