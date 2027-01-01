import Link from 'next/link';
import type { ReactNode } from 'react';
import { cx } from '@/lib/format';
import type { Standing } from '@/lib/states';
import { StandingMark } from './standing';

/**
 * One thing that waits for the person, in the sidebar: a row like those below it, and not a card. What it
 * is about, two lines of what is asked, and small buttons. All of the words: on hover, and in the chat.
 */
export function NeedRow({
  mark,
  title,
  text,
  code,
  href,
  children,
}: {
  /** None where nothing stands still: an answer came, or news. */
  mark: Standing | null;
  title: string;
  text?: string | null | undefined;
  /** What would run. */
  code?: string | null | undefined;
  href?: string;
  /** What can be done about it right here. */
  children?: ReactNode;
}) {
  const words = (
    <>
      <span className="block truncate text-ui">{title}</span>
      {text && (
        <span
          title={text}
          className={cx('text-xs break-words text-muted', code ? 'line-clamp-1' : 'line-clamp-2')}
        >
          {text}
        </span>
      )}
      {code && (
        <code title={code} className="line-clamp-2 font-mono text-xs break-all text-fg">
          {code}
        </code>
      )}
    </>
  );
  return (
    <li data-need className="flex gap-1 rounded-lg py-1.5 pr-2 pl-1 hover:bg-raised/50">
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        {mark ? (
          <StandingMark standing={mark} label="" />
        ) : (
          <span aria-hidden className="size-1.5 rounded-full bg-faint" />
        )}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {href ? (
          <Link href={href} className="block">
            {words}
          </Link>
        ) : (
          <div>{words}</div>
        )}
        {children}
      </div>
    </li>
  );
}
