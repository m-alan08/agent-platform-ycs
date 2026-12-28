'use client';

import type { AnswerStep, ChatLive, ChatThinking } from '@ycs/protocol';
import { stepText } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { seconds, stepNow } from '@/lib/chats';
import { cx } from '@/lib/format';
import { StepList, useSecondsSince } from './live-steps';
import { Prose } from './prose';
import { Skeleton } from './skeleton';

/** How the AI got to its answer: one line, and the rest when somebody opens it. */
export function Thinking(
  p:
    | { live: ChatLive & { read: number } }
    | { chatId: string; runId: string; seconds: number; deleted?: boolean },
) {
  const live = 'live' in p ? p.live : null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<ChatThinking | null>(null);
  const [failed, setFailed] = useState(false);
  const working = !!live && !live.text;
  const ticking = useSecondsSince(working ? live.read : null);
  const now = live?.now ?? live?.steps?.at(-1);
  if (live && !live.thinking && !now) return null;

  const time = live ? live.thinkingSeconds + ticking : 'seconds' in p ? p.seconds : 0;
  const shown = live ? { text: live.thinking, steps: live.steps } : text;
  const load = async () => {
    if ('live' in p || text !== null) return;
    setFailed(false);
    try {
      setText(
        await (p.deleted
          ? api.deletedThinking(p.chatId, p.runId)
          : api.chatThinking(p.chatId, p.runId)),
      );
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="mb-3">
      <details
        className="group text-ui text-muted"
        onToggle={(e) => {
          setOpen(e.currentTarget.open);
          if (e.currentTarget.open) void load();
        }}
      >
        <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
          <span className={cx('min-w-0 truncate', working && 'live-pulse')}>
            {working
              ? 'Thinking'
              : time
                ? `Thought for ${seconds(time)}`
                : live
                  ? 'Thinking'
                  : 'Steps'}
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
            className="mt-2.5 max-h-96 overflow-y-auto border-s-2 border-line ps-4 leading-relaxed focus-visible:outline-2 focus-visible:outline-accent"
          >
            {failed ? (
              'Could not load it. Close and open to try again.'
            ) : !shown ? (
              <Skeleton shape="lines" rows={2} />
            ) : (
              <>
                <Steps steps={shown.steps} />
                {shown.text && <Prose text={shown.text} live={!!live} />}
              </>
            )}
          </div>
        )}
      </details>
      {/* Closed, the steps of the work under way are still in view. Past the most that are kept,
          the newest comes by itself and how many there were is not known. */}
      {!open && working && (
        <StepList
          steps={[...(live.steps ?? []), ...(live.now ? [live.now] : [])].map((s, i, all) =>
            i === all.length - 1 ? stepNow(s) : stepText(s),
          )}
          capped={!!live.now}
          active
        />
      )}
    </div>
  );
}

function Steps({ steps }: { steps: AnswerStep[] | undefined }) {
  if (!steps?.length) return null;
  return (
    <ul className="mb-3 space-y-1 last:mb-0">
      {steps.map((s, i) => (
        <li key={i} className="break-words">
          {stepText(s)}
        </li>
      ))}
    </ul>
  );
}
