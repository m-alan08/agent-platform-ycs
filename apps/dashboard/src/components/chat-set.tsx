'use client';

import type { ChatSetMember } from '@ycs/protocol';
import Link from 'next/link';
import { cx } from '@/lib/format';
import { ActionButton } from './ui';

/**
 * In the header of a chat whose first message went to several AIs: which one this is, the way to the
 * others, and "Keep this one". The others stay readable, and their branches stay where they are.
 */
export function ChatSet({
  set,
  chatId,
  keep,
}: {
  set: ChatSetMember[];
  chatId: string;
  /** Absent: the reader is not its person. */
  keep?: (() => Promise<unknown>) | undefined;
}) {
  const at = set.findIndex((m) => m.chatId === chatId);
  const here = set[at];
  return (
    <nav aria-label="The same message to several AIs" className="flex shrink-0 items-center gap-2">
      <p className="text-xs text-muted">
        {/* On a phone the names say it: the title of the chat needs the room. */}
        <span className="max-sm:hidden">
          {at + 1} of {set.length} ·{' '}
        </span>
        {set.map((m, i) => (
          <span key={m.chatId}>
            {i > 0 && ' / '}
            {m.chatId === chatId ? (
              <span aria-current="page" className="text-fg">
                {m.agentName}
              </span>
            ) : (
              <Link
                href={`/chats/${m.chatId}`}
                className={cx('hover:text-fg hover:underline', m.kept === false && 'line-through')}
              >
                {m.agentName}
              </Link>
            )}
          </span>
        ))}
      </p>
      {here?.kept ? (
        <span className="text-xs text-muted">Kept</span>
      ) : (
        keep && (
          <ActionButton size="xs" variant="soft" pendingLabel="…" action={keep}>
            Keep this one
          </ActionButton>
        )
      )}
    </nav>
  );
}
