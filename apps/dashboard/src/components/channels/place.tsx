'use client';

import type { Channel, ChannelPost } from '@ycs/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { type Draft, type Sent, isRefused, isThere, linesOf, mentionsOf } from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { pace } from '@/lib/updates';
import { Skeleton } from '../skeleton';
import { Button, Switch } from '../ui';
import { setSent, useChannels, useSent } from './data';
import { Log, type Look, type usePosts } from './log';
import { OnTheWay, Post, type Size } from './post';
import { Writer } from './write';

/** Tells the server what was before this person's eyes, now and then. */
export function useReading(channelId: string) {
  const { me } = useIdentity();
  const { put } = useChannels();
  const as = me?.id;
  const due = useRef<{ read: number; seen: Set<string> }>({ read: 0, seen: new Set() });
  /** What the server knows. */
  const told = useRef({ read: 0, seen: new Set<string>() });
  const wantRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!as) return;
    const { want, turn } = pace(async () => {
      const { read, seen } = due.current;
      const ids = [...seen].filter((id) => !told.current.seen.has(id)).slice(0, 200);
      if (read <= told.current.read && !ids.length) return;
      const c = await api
        .channelMine(channelId, {
          as: { kind: 'human', id: as },
          ...(read ? { read } : {}),
          ...(ids.length ? { seen: ids } : {}),
        })
        .catch(() => null); // said again with the next one
      if (!c) return;
      told.current.read = Math.max(told.current.read, read);
      ids.forEach((id) => told.current.seen.add(id));
      put(c);
    }, 2_000);
    wantRef.current = want;
    return () => {
      turn(false);
      wantRef.current = () => {};
    };
  }, [as, channelId, put]);
  return useCallback((read: number, seen: string[]) => {
    if (document.hidden) return;
    const news = seen.filter((id) => !told.current.seen.has(id));
    if (read <= Math.max(told.current.read, due.current.read) && !news.length) return;
    due.current.read = Math.max(due.current.read, read);
    news.forEach((id) => due.current.seen.add(id));
    wantRef.current();
  }, []);
}

/** The posts of a channel or of a thread, and the box to write in. */
export function Place({
  name,
  place,
  size,
  channel,
  posts: from,
  extra,
  read,
  rootId,
  openId,
  onOpen,
  onRead,
  tellAis,
  empty,
  label,
  focused,
  loading,
}: {
  /** For a screen reader. */
  name: string;
  /** Where drafts and what is on its way belong. */
  place: string;
  size: Size;
  channel: Channel | undefined;
  posts: ReturnType<typeof usePosts>;
  /** The first post of a thread. */
  extra?: ChannelPost | undefined;
  /** What was read before. */
  read?: number | undefined;
  rootId?: string;
  openId?: string | null;
  onOpen?: (id: string) => void;
  onRead: (l: Look) => void;
  tellAis?: { on: boolean } | undefined;
  empty?: React.ReactNode;
  label: string;
  focused?: boolean;
  loading?: boolean;
}) {
  const { me } = useIdentity();
  const log = useRef<{ toEnd: () => void }>(null);
  const [end, setEnd] = useState(true);
  /** The highest number that was on the screen. */
  const [top, setTop] = useState(0);
  const sent = useSent(place);
  const [tells, setTells] = useState<boolean>();
  const tell = tells ?? tellAis?.on ?? false;
  const { kept, ahead, older } = from;
  const posts = kept?.posts ?? [];
  const waiting = sent.filter((s) => !isThere(s, posts));
  const landed = sent.length - waiting.length;
  useEffect(() => {
    if (landed) setSent(place, (all) => all.filter((s) => !isThere(s, posts)));
  });

  // What was there when it opened, and older pages, are not read aloud.
  const first = posts[0]?.seq;
  const [settled, setSettled] = useState<number>();
  useEffect(() => {
    if (!kept) return;
    // The oldest ones went while the reader is at the end.
    setSettled((s) => (s === undefined ? s : Math.max(s, first ?? 0)));
    const t = setTimeout(() => setSettled(first ?? 0), 500);
    return () => clearTimeout(t);
  }, [kept, first]);

  const onLook = (l: Look) => {
    from.at.current = { end: l.end, to: l.seen.at(-1)?.seq ?? Infinity };
    if (l.end !== end) setEnd(l.end);
    const to = l.seen.at(-1)?.seq ?? 0;
    if (to > top && !document.hidden) setTop(to);
    onRead(l);
  };
  const news = !end && (!!ahead || posts.some((p) => p.seq > top && !p.mine));

  const deliver = async (s: Sent) => {
    const { key, draft, tellAis } = s;
    const mark = (failed: boolean) =>
      setSent(place, (all) => all.map((x) => (x.key === key ? { ...x, failed } : x)));
    const drop = () => setSent(place, (all) => all.filter((x) => x.key !== key));
    mark(false);
    try {
      const post = await api.post(channel!.id, {
        as: { kind: 'human', id: me!.id },
        body: draft.text.trim(),
        mentions: mentionsOf(draft),
        clientMessageId: key,
        ...(rootId ? { inReplyTo: rootId } : {}),
        ...(tellAis ? { tellAis } : {}),
      });
      drop();
      from.put(post);
    } catch (e) {
      if (!isRefused(e as { status?: number })) return mark(true);
      drop();
      throw e;
    }
  };
  const send = (draft: Draft) => {
    const s: Sent = {
      ...{ key: `post-${crypto.randomUUID()}`, draft, at: new Date().toISOString() },
      ...{ after: Math.max(posts.at(-1)?.seq ?? 0, extra?.seq ?? 0), failed: false },
      ...(tellAis && tell ? { tellAis: true } : {}),
    };
    setSent(place, (all) => [...all, s]);
    from.catchUp();
    log.current?.toEnd();
    return deliver(s);
  };
  const [again, setAgain] = useState<string | null>(null);

  const writable = !!channel && !channel.archived;
  const row = (post: ChannelPost, goesOn = false) => (
    <Post
      line={{ post, goesOn }}
      {...{ size, writable, open: post.id === openId }}
      onOpen={onOpen && (() => onOpen(post.id))}
      onChanged={(p) => (p && p.id !== extra?.id ? from.put(p) : from.want())}
      onGone={from.want}
    />
  );

  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Log
          ref={log}
          label={name}
          quiet={settled === undefined || (first ?? 0) < settled || older === 'busy'}
          onLook={onLook}
          onTop={() => older === 'idle' && void from.loadOlder()}
        >
          {loading && <Skeleton shape="lines" rows={6} className="px-3" />}
          {extra && row(extra)}
          {older === 'failed' && (
            <p className="px-5 py-2 text-ui text-muted">
              Older messages did not load.{' '}
              <button type="button" className="underline" onClick={() => void from.loadOlder()}>
                Try again
              </button>
            </p>
          )}
          {linesOf(posts, read).map((l) => (
            <div key={l.post.id}>
              {l.day && size === 'feed' && (
                <Rule>
                  <span className="text-muted">{l.day}</span>
                </Rule>
              )}
              {l.fresh && (
                <Rule fresh>
                  <span className="font-medium text-[var(--tag-info)]">New</span>
                </Rule>
              )}
              {row(l.post, l.goesOn && !(l.day && size === 'feed'))}
            </div>
          ))}
          {kept && !posts.length && !waiting.length && empty}
          {waiting.map((s) => (
            <OnTheWay
              key={s.key}
              sent={s}
              size={size}
              onRetry={() => {
                setAgain(null);
                deliver(s).catch((e: Error) => {
                  // Refused this time: it stays, with the reason.
                  setSent(place, (all) => [...all, { ...s, failed: true }]);
                  setAgain(e.message);
                });
              }}
              onDrop={() => setSent(place, (all) => all.filter((x) => x.key !== s.key))}
            />
          ))}
          {again && (
            <p role="alert" className="px-5 text-ui text-bad">
              {again}
            </p>
          )}
        </Log>
        {news && (
          <Button
            className="absolute bottom-3 left-1/2 -translate-x-1/2 !rounded-full shadow-lg"
            onClick={() => {
              from.catchUp();
              log.current?.toEnd();
            }}
          >
            New messages
          </Button>
        )}
      </div>
      {writable && (
        <div className={cx('shrink-0 pt-1 pb-4', size === 'feed' ? 'px-5' : 'px-4', 'max-sm:px-3')}>
          {tellAis && (
            <label className="mb-2 flex w-fit cursor-pointer items-center gap-2 pl-1 text-ui text-muted">
              <Switch on={tell} onChange={setTells} />
              Tell the AIs
            </label>
          )}
          <Writer
            key={place}
            {...{ label, place, projectId: channel.projectId, focused: !!focused }}
            onSend={send}
          />
        </div>
      )}
    </>
  );
}

const Rule = ({ fresh, children }: { fresh?: boolean; children: React.ReactNode }) => (
  <div
    {...(fresh ? { 'data-fresh': true } : {})}
    className="flex items-center gap-3 px-5 py-1.5 text-xs max-sm:px-4"
  >
    <span aria-hidden className={cx('h-px flex-1', fresh ? 'bg-info/50' : 'bg-line')} />
    {children}
    <span aria-hidden className={cx('h-px flex-1', fresh ? 'bg-info/50' : 'bg-line')} />
  </div>
);
