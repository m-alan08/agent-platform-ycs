'use client';

import type { Channel, ChannelPost } from '@ycs/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  type Draft,
  type Sent,
  type Line,
  foldedOf,
  isNews,
  isRefused,
  linesOf,
  mentionsOf,
  stillOut,
} from '@/lib/channels';
import { namesIn } from '@/lib/dictation';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { pace } from '@/lib/updates';
import { Grow } from '../pop';
import { Skeleton } from '../skeleton';
import { Button, Switch } from '../ui';
import { setSent, useChannels, useSent, useStable } from './data';
import { Log, type Look, type usePosts } from './log';
import { OnTheWay, Post, type Size, Updates } from './post';
import { Writer, draftIn } from './write';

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
    const tell = async () => {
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
    };
    const { want, turn } = pace(tell, 2_000);
    wantRef.current = want;
    // Who leaves has read it as well.
    const leave = () => document.hidden && void tell();
    document.addEventListener('visibilitychange', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      turn(false);
      void tell();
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
  const log = useRef<{ toEnd: () => void; hold: () => void }>(null);
  const [end, setEnd] = useState(true);
  /** The highest number that was on the screen. */
  const [top, setTop] = useState(0);
  const sent = useSent(me?.id, place);
  const [tells, setTells] = useState<boolean>();
  const tell = tells ?? tellAis?.on ?? false;
  const { kept, ahead, older } = from;
  const posts = kept?.posts ?? [];
  const waiting = stillOut(sent, posts);
  const landed = sent.length - waiting.length;
  useEffect(() => {
    if (!landed || !me) return;
    setSent(me.id, (all) => {
      const left = stillOut(
        all.filter((s) => s.place === place),
        posts,
      );
      return all.flatMap((s) => (s.place === place ? left.filter((l) => l.key === s.key) : [s]));
    });
  });
  // Opened by one of its replies, a thread says only later which one it is.
  const was = useRef(place);
  useEffect(() => {
    const from = was.current;
    was.current = place;
    if (from !== place && me)
      setSent(me.id, (all) => all.map((s) => (s.place === from ? { ...s, place } : s)));
  }, [place, me]);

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
    from.looked(l);
    if (l.end !== end) setEnd(l.end);
    const to = l.seen.at(-1)?.seq ?? 0;
    if (to > top && !document.hidden) setTop(to);
    onRead(l);
  };
  const news = !end && (!!ahead || posts.some((p) => p.seq > top && isNews(p)));

  const boxRef = useRef<HTMLDivElement>(null);
  /** `again`: it stands in the list, and stays there. */
  const deliver = async (s: Sent, again = false) => {
    const { key, draft, tellAis } = s;
    const by = me!.id;
    const mark = (now: Pick<Sent, 'failed' | 'reason'>) =>
      setSent(by, (all) =>
        all.map((x) => {
          if (x.key !== key) return x;
          const { reason: _, ...rest } = x;
          return { ...rest, ...now };
        }),
      );
    mark({ failed: false });
    try {
      const post = await api.post(channel!.id, {
        as: { kind: 'human', id: by },
        body: draft.text.trim(),
        mentions: mentionsOf(draft),
        clientMessageId: key,
        ...(rootId ? { inReplyTo: rootId } : {}),
        ...(tellAis ? { tellAis } : {}),
      });
      setSent(by, (all) => stillOut(all, [{ ...post, mine: true, clientMessageId: key }]));
      from.put(post);
    } catch (e) {
      const refused = isRefused(e as { status?: number });
      // The words go back to the box they came from, if it is still there.
      if (!refused || again || !boxRef.current)
        return mark({ failed: true, ...(refused ? { reason: (e as Error).message } : {}) });
      setSent(by, (all) => all.filter((x) => x.key !== key));
      throw e;
    }
  };
  const send = (draft: Draft) => {
    const s: Sent = {
      ...{ key: `post-${crypto.randomUUID()}`, place, draft, at: new Date().toISOString() },
      ...{ after: Math.max(posts.at(-1)?.seq ?? 0, extra?.seq ?? 0), failed: false },
      ...(tellAis && tell ? { tellAis: true } : {}),
    };
    setSent(me!.id, (all) => [...all, s]);
    from.catchUp();
    log.current?.toEnd();
    return deliver(s);
  };

  const writable = !!channel && !channel.archived;
  /** Words for a place that takes no more of them stay until they are sent somewhere, or removed. */
  const left = !writable && !!channel && !!draftIn(me?.id, place).text;
  const opens = useStable((id: string) => onOpen?.(id));
  const changed = useStable((p?: ChannelPost) =>
    p && p.id !== extra?.id ? from.put(p) : from.want(),
  );
  const row = (post: ChannelPost, goesOn = false) => (
    <Post
      {...{ post, goesOn, size, writable, open: post.id === openId }}
      me={me?.id}
      onOpen={onOpen && opens}
      onChanged={changed}
      onGone={from.want}
    />
  );

  const inFeed = size === 'feed';
  const lines = linesOf(posts, read);
  const rows = inFeed ? foldedOf(lines, me?.id) : lines;
  /** Of updates that were opened. Any one of them keeps the others open that join it. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (all: Line[], open: boolean) => {
    log.current?.hold();
    setOpened((was) => {
      const now = new Set(was);
      for (const { post } of all) {
        if (open) now.add(post.id);
        else now.delete(post.id);
      }
      return now;
    });
  };
  // Whose thread was opened is still there when it closes.
  if (inFeed && openId && !opened.has(openId)) setOpened(new Set([...opened, openId]));

  const before = (l: Line) => (
    <>
      {l.day && inFeed && (
        <Rule>
          <span className="text-muted">{l.day}</span>
        </Rule>
      )}
      {l.fresh && (
        <Rule fresh>
          <span className="font-medium text-[var(--tag-info)]">New</span>
        </Rule>
      )}
    </>
  );
  const lineOf = (l: Line) => (
    <div key={l.post.id}>
      {before(l)}
      {row(l.post, l.goesOn && !(l.day && inFeed))}
    </div>
  );

  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Log
          ref={log}
          label={name}
          quiet={settled === undefined || (first ?? 0) < settled || older === 'busy'}
          onLook={onLook}
          onTop={() => {
            const asks = older === 'idle' && !!kept?.more;
            if (asks) void from.loadOlder();
            return asks;
          }}
        >
          {extra && row(extra)}
          {loading && <Skeleton shape="lines" rows={6} className="px-3" />}
          {older === 'failed' && (
            <p className="px-6 py-2 text-ui text-muted">
              Older messages did not load.{' '}
              <button type="button" className="underline" onClick={() => void from.loadOlder()}>
                Try again
              </button>
            </p>
          )}
          {older === 'idle' && kept?.more && (
            <button
              type="button"
              className="mx-auto block rounded px-2 py-1 text-ui text-muted hover:text-fg"
              onClick={() => void from.loadOlder()}
            >
              Older messages
            </button>
          )}
          {rows.map((r) => {
            if (!('text' in r)) return lineOf(r);
            const open = r.lines.some((l) => opened.has(l.post.id) || l.post.id === openId);
            return (
              <div key={`fold:${r.id}`}>
                {before(r.lines[0]!)}
                <Updates fold={r} open={open} onToggle={() => toggle(r.lines, !open)} />
                <Grow open={open}>
                  {open && r.lines.map((l) => <div key={l.post.id}>{row(l.post)}</div>)}
                </Grow>
              </div>
            );
          })}
          {kept && !posts.length && !waiting.length && empty}
          {waiting.map((s) => (
            <OnTheWay
              key={s.key}
              sent={s}
              size={size}
              onRetry={() => void deliver(s, true)}
              onDrop={() => setSent(me!.id, (all) => all.filter((x) => x.key !== s.key))}
            />
          ))}
        </Log>
        {news && (
          <Button
            className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-lg"
            onClick={() => {
              from.catchUp();
              log.current?.toEnd();
            }}
          >
            New messages
          </Button>
        )}
      </div>
      {(writable || left) && (
        <div
          ref={boxRef}
          className={cx('shrink-0 pt-1 pb-4', size === 'feed' ? 'px-6' : 'px-4', 'max-sm:px-3')}
        >
          {tellAis && (
            <label className="mb-2 flex w-fit cursor-pointer items-center gap-2 pl-1 text-ui text-muted">
              <Switch on={tell} onChange={setTells} />
              Tell the AIs
            </label>
          )}
          <Writer
            {...{ label, place, projectId: channel.projectId, focused: !!focused && writable }}
            names={() => namesIn(posts.map((p) => p.body))}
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
    className="flex items-center gap-3 px-6 py-1.5 text-xs max-sm:px-4"
  >
    <span aria-hidden className={cx('h-px flex-1', fresh ? 'bg-info/50' : 'bg-line')} />
    {children}
    <span aria-hidden className={cx('h-px flex-1', fresh ? 'bg-info/50' : 'bg-line')} />
  </div>
);
