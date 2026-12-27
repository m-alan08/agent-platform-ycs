'use client';

import type { ChatListItem } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { cx } from '@/lib/format';
import { type Recents, recents, remember } from '@/lib/recents';

/**
 * What the empty search box offers when somebody steps into it: what was looked for and opened
 * before. Arrows move through it, Enter takes one, Escape closes it. Once something has been typed,
 * an emptied box means the list of chats again, until the arrow down asks for this one.
 */
export function useRecent(
  text: string,
  search: (text: string) => void,
  me: string | undefined,
  chats: ChatListItem[],
) {
  const id = useId();
  const router = useRouter();
  const path = usePathname();
  const [offered, setOffered] = useState(false);
  const [kept, setKept] = useState<Recents>({ searches: [], chats: [] });
  const [at, setAt] = useState(-1);

  useEffect(() => {
    const chat = /^\/chats\/([^/]+)/.exec(path)?.[1];
    if (me && chat) remember(me, 'chats', chat);
  }, [me, path]);

  useEffect(() => {
    if (text) setOffered(false);
  }, [text]);

  const items = [
    ...kept.searches.map((q) => ({ key: `q:${q}`, label: q, hint: 'Search', go: () => search(q) })),
    ...kept.chats.flatMap((chatId) => {
      const c = chats.find((x) => x.id === chatId);
      return c
        ? [{ key: c.id, label: c.title, hint: 'Chat', go: () => router.push(`/chats/${c.id}`) }]
        : [];
    }),
  ];
  const open = offered && !text && items.length > 0;
  const active = open && at >= 0 ? Math.min(at, items.length - 1) : -1;

  return {
    open,
    close: () => setOffered(false),
    input: {
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': active >= 0 ? `${id}-${active}` : undefined,
      onFocus: () => {
        if (me) setKept(recents(me));
        setAt(-1);
        setOffered(true);
      },
      onBlur: () => setOffered(false),
    },
    /** True when the key was for the list. */
    onKey: (e: React.KeyboardEvent) => {
      if (!open) {
        if (e.key !== 'ArrowDown' || text || !items.length) return false;
        setOffered(true);
        e.preventDefault();
        return true;
      }
      if (e.key === 'ArrowDown') setAt((active + 1) % items.length);
      else if (e.key === 'ArrowUp') setAt((active <= 0 ? items.length : active) - 1);
      else if (e.key === 'Enter' && active >= 0) items[active]!.go();
      else if (e.key === 'Escape') {
        e.stopPropagation(); // on a phone it would close the drawer too
        setOffered(false);
      } else return false;
      e.preventDefault();
      return true;
    },
    list: (
      <div className="pt-5">
        <p aria-hidden className="px-2 pb-1 text-xs text-muted">
          Recent
        </p>
        <ul id={id} role="listbox" aria-label="Recent">
          {items.map((item, i) => (
            <li
              key={item.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // The box keeps the focus, so the list is still there when the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={item.go}
              className={cx(
                'flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 text-[13px]',
                i === active ? 'bg-raised' : 'hover:bg-raised/70',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 text-xs text-muted">{item.hint}</span>
            </li>
          ))}
        </ul>
      </div>
    ),
  };
}
