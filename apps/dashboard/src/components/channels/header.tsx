'use client';

import type { Channel, ChannelPost } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { authorName, channelName, dayOf, isGrouped, projectName, timeOf } from '@/lib/channels';
import { useIdentity } from '@/lib/identity';
import { Skeleton } from '../skeleton';
import { Button } from '../ui';
import { useChannels, useNamesakes } from './data';
import { SmallFace } from './faces';
import { CROSS, Icon, Options, iconButton } from './menu';
import { PeopleButton } from './people';

export function useName(c: Channel | undefined) {
  const { view } = useChannels();
  return c && channelName(c, !!view && isGrouped(view));
}

export function Header({
  channel: c,
  onSearch,
  onOpen,
  people,
  onPeople,
}: {
  channel: Channel;
  onSearch: () => void;
  onOpen: (postId: string) => void;
  /** Their list is open. */
  people: boolean;
  onPeople: () => void;
}) {
  const { me } = useIdentity();
  const { view, put, reload } = useChannels();
  const name = useName(c)!;
  const known = useNamesakes(view);
  const [naming, setNaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const as = { kind: 'human' as const, id: me?.id ?? '' };
  const change = (call: Promise<Channel>) => {
    setError(null);
    call.then(
      (now) => {
        put(now);
        reload();
      },
      (e: Error) => setError(e.message),
    );
  };
  return (
    <header
      ref={root}
      className="relative flex h-14 shrink-0 items-center gap-3 border-b border-line px-6 max-sm:px-4"
    >
      {naming ? (
        <>
          <h1 className="sr-only">{name}</h1>
          <Name
            name={c.name}
            onDone={(to, left) => {
              setNaming(false);
              if (!left)
                requestAnimationFrame(() => root.current?.querySelector('button')?.focus());
              if (to && to !== c.name) change(api.updateChannel(c.id, { as, name: to }));
            }}
          />
        </>
      ) : (
        <h1 className="flex min-w-0">
          <Options
            label={`# ${name}`}
            className="-mx-2 flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 hover:bg-raised"
            button={
              <>
                <span aria-hidden className="text-muted">
                  #
                </span>
                <span className="min-w-0 truncate text-body font-semibold">{name}</span>
                <Icon d="M6 9l6 6 6-6" className="size-4 text-muted" />
              </>
            }
            options={[
              { label: 'Search', leaves: true, act: onSearch },
              {
                label: c.muted ? 'Unmute' : 'Mute',
                act: () => change(api.channelMine(c.id, { as, muted: !c.muted })),
              },
              ...(c.yours
                ? [
                    ...(c.archived
                      ? []
                      : [{ label: 'Rename', leaves: true, act: () => setNaming(true) }]),
                    {
                      label: c.archived ? 'Bring back' : 'Archive',
                      act: () => change(api.updateChannel(c.id, { as, archived: !c.archived })),
                    },
                  ]
                : []),
            ]}
          />
        </h1>
      )}
      {!naming && (
        <p className="min-w-0 truncate text-ui text-muted">
          {[
            c.archived && 'Archived',
            c.muted && 'Muted',
            // Which "general" it is.
            view && isGrouped(view) && projectName(view, c.projectId, known),
          ]
            .filter(Boolean)
            .join(', ')}
        </p>
      )}
      <div className="-mr-2 ml-auto flex shrink-0 items-center gap-2">
        {!naming && c.next && c.forYou > 0 && (
          <Button size="sm" className="shrink-0" onClick={() => onOpen(c.next!)}>
            {c.forYou > 99 ? '99+' : c.forYou} for you
          </Button>
        )}
        <PeopleButton projectId={c.projectId} open={people} onOpen={onPeople} />
      </div>
      {error && (
        <p
          role="alert"
          className="absolute top-full left-6 z-10 rounded-lg bg-panel px-2 py-1 text-ui text-bad shadow-lg"
        >
          {error}
        </p>
      )}
    </header>
  );
}

export function Name({
  name,
  className = '-mx-2 h-8 w-full max-w-md min-w-0 rounded-lg bg-raised px-2 text-body font-semibold max-sm:text-base',
  onDone,
}: {
  name: string;
  className?: string;
  onDone: (name: string | null, left?: boolean) => void;
}) {
  const done = useRef(false);
  const end = (to: string | null, left?: boolean) => {
    if (done.current) return; // leaving the field follows Enter and Escape
    done.current = true;
    onDone(to, left);
  };
  return (
    <input
      autoFocus
      aria-label="Name of this channel"
      defaultValue={name}
      maxLength={41}
      onFocus={(e) => e.target.select()}
      onBlur={(e) => end(e.target.value.trim(), true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') end(e.currentTarget.value.trim());
        if (e.key !== 'Escape') return;
        e.preventDefault(); // so does the drawer of a phone
        e.stopPropagation(); // the thread beside it stays
        end(null);
      }}
      className={className}
    />
  );
}

/** Takes the place of the header and the feed while somebody looks for something. */
export function Search({
  channel: c,
  onOpen,
  onClose,
}: {
  channel: Channel;
  onOpen: (postId: string) => void;
  onClose: () => void;
}) {
  const { me } = useIdentity();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), text ? 250 : 0);
    return () => clearTimeout(t);
  }, [text]);
  const as = `human:${me?.id}`;
  const [found, setFound] = useState<{ q: string; posts: ChannelPost[]; more: boolean }>();
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!q || !me) return;
    let gone = false;
    setFailed(null);
    api.posts(c.id, { as, q }).then(
      ({ posts, more }) => !gone && setFound({ q, posts, more }),
      (e: Error) => !gone && setFailed(e.message),
    );
    return () => {
      gone = true;
    };
  }, [q, me, as, c.id]);
  // What was found before stays until the next answer is there.
  const shown = q ? found : undefined;
  const more = async () => {
    const { posts } = shown!;
    const page = await api.posts(c.id, { as, q, before: posts[0]!.seq });
    setFound((f) => (f?.q === q ? { q, posts: [...page.posts, ...posts], more: page.more } : f));
  };
  return (
    <div
      role="search"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <h1 className="sr-only">Search in {c.name}</h1>
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line pr-3 pl-6 max-sm:pl-4">
        <Icon
          d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.5 16.5 21 21"
          className="size-4 text-muted"
        />
        <input
          type="search"
          autoFocus
          aria-label="Search in this channel"
          placeholder="Search"
          maxLength={100}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="h-8 min-w-0 flex-1 bg-transparent text-body placeholder:text-muted max-sm:text-base"
        />
        <button type="button" aria-label="Close search" onClick={onClose} className={iconButton}>
          <Icon d={CROSS} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {failed && (
          <p role="alert" className="px-2 text-ui text-bad">
            {failed}
          </p>
        )}
        {q && !failed && !shown && <Skeleton shape="lines" />}
        {shown?.q === q && !shown?.posts.length && (
          <p className="px-2 text-ui text-muted">Nothing found</p>
        )}
        <ul aria-label="Found">
          {shown?.posts.toReversed().map((p) => (
            <li key={p.id}>
              <button
                type="button"
                data-opens={p.rootId ?? p.id}
                onClick={() => onOpen(p.rootId ?? p.id)}
                className="flex w-full gap-3 rounded-lg px-2 py-2 text-left text-ui hover:bg-raised/70"
              >
                <SmallFace of={p.author} />
                <span className="min-w-0 flex-1">
                  <span className="flex gap-2">
                    <span className="truncate font-medium">{authorName(p.author)}</span>
                    <span className="shrink-0 text-muted">
                      {dayOf(p.at)} {timeOf(p.at)}
                    </span>
                  </span>
                  <span className="line-clamp-2 break-words text-muted">{around(p.body, q)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {shown?.more && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void more().catch((e: Error) => setFailed(e.message))}
          >
            Show more
          </Button>
        )}
      </div>
    </div>
  );
}

const BEFORE = 40;
/** The part of a long text in which it stands. */
const around = (text: string, q: string) => {
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  return at > BEFORE * 2 ? `…${text.slice(at - BEFORE, at + 300)}` : text.slice(0, 300);
};
