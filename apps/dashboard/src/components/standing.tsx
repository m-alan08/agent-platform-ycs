'use client';

import type { ChatStatus } from '@ycs/protocol';
import { cx } from '@/lib/format';
import { STANDING_LABEL, type Standing, inkOf, standingOf } from '@/lib/states';
import { useDirectory } from './directory';

/** The three dots of our icon, in the colour of the AI. Only while it is at work. */
export const AtWork = ({ className }: { className?: string }) => (
  <span aria-hidden className={cx('at-work', className)}>
    <i />
    <i />
    <i />
  </span>
);

/** How something stands, as one small mark that has a place of its own and moves nothing. */
export function StandingMark({
  standing,
  ink,
  label = STANDING_LABEL[standing],
}: {
  standing: Standing;
  /** The colour of the AI at work (`inkOf`). */
  ink?: string;
  /** Empty where words beside it say it. */
  label?: string;
}) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={!label || undefined}
      title={label || undefined}
      className="inline-flex w-4 shrink-0 items-center justify-center"
    >
      {standing === 'working' ? (
        <AtWork className={ink} />
      ) : (
        <span
          className={cx(
            'size-2 rounded-full',
            standing === 'waiting' && 'border-[1.5px] border-faint',
            standing === 'needs' && 'bg-warn',
            standing === 'failed' && 'bg-bad',
          )}
        />
      )}
    </span>
  );
}

/** The mark of a chat. Nothing when it is answered or was stopped. */
export function ChatMark({ status, label }: { status: ChatStatus; label?: string }) {
  const { get } = useDirectory();
  const standing = standingOf(status);
  if (!standing) return null;
  const ai = status.agentId ? get({ kind: 'agent', id: status.agentId }) : undefined;
  return (
    <StandingMark standing={standing} ink={inkOf(ai)} {...(label === undefined ? {} : { label })} />
  );
}
