'use client';

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ChannelPost } from '@ycs/protocol';
import { type Kept, withNewest, withPage, withPost } from '@/lib/channels';
import { keep, keptOf, onChannel, useLive } from '@/lib/live';
import { Shift } from '@/lib/motion';
import { CLOSE_MS } from '../pop';
import { useChannels, useStable } from './data';

/** So many stay for coming back. */
const LEFT = 50;

/**
 * The posts of a channel or a thread: the newest page first, older ones on request, and everything
 * that changes, one paced request at a time with whatever else this window asks about channels.
 */
export function usePosts(
  key: string,
  channelId: string,
  rank: number,
  load: (before?: number) => Promise<Kept>,
  /** It may begin with what was there when it was left. */
  again = false,
) {
  const { turns } = useChannels();
  const { connection } = useLive();
  const [kept, setKept] = useState(() => (again ? keptOf<Kept>(key) : undefined));
  const [error, setError] = useState<(Error & { status?: number }) | null>(null);
  /** So much came that the pages do not meet: shown when the reader goes to the end. */
  const [ahead, setAhead] = useState<Kept>();
  const [older, setOlder] = useState<'idle' | 'busy' | 'failed'>('idle');
  const loadRef = useRef(load);
  loadRef.current = load;
  const keptRef = useRef(kept);
  keptRef.current = kept;
  useEffect(() => {
    if (!kept) return;
    const posts = kept.posts.slice(-LEFT);
    keep(key, { posts, more: kept.more || posts.length < kept.posts.length });
  }, [key, kept]);
  /** Whether the reader is at the end. */
  const at = useRef({ end: true });
  const newestFrom = useRef(0);
  const gone = useRef(false);
  /** Those that are as the server has them now. Any other one is asked for when it is looked at. */
  const fresh = useRef(new Set<string>());
  /** Counts what happens, to tell which came after a question was asked. */
  const step = useRef(0);
  const changed = useRef(0);
  const own = useRef<Array<{ post: ChannelPost; step: number }>>([]);
  /** The highest number of an old one on the screen. */
  const old = useRef(0);

  /** Asks for a page. What this person wrote meanwhile is in it, also when the answer is older. */
  const ask = useCallback(async (before?: number) => {
    const asked = ++step.current;
    const page = await loadRef.current(before);
    if (changed.current < asked) page.posts.forEach((p) => fresh.current.add(p.id));
    const late = own.current.filter((o) => o.step > asked);
    return { page, withOwn: (k: Kept) => late.reduce((all, o) => withPost(all, o.post), k) };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { page, withOwn } = await ask();
      if (gone.current) return;
      newestFrom.current = page.posts[0]?.seq ?? 0;
      const next = withNewest(keptRef.current, page, at.current.end);
      if (next) setKept(withOwn(next));
      setAhead(next ? undefined : withOwn(page));
      setError(null);
    } catch (e) {
      if (!gone.current) setError(e as Error);
    }
  }, [ask]);
  const stale = useCallback(() => {
    changed.current = ++step.current;
    fresh.current.clear();
  }, []);

  const seenRef = useRef<Look['there']>([]);
  const lookedRef = useRef<(there: Look['there']) => void>(() => {});
  lookedRef.current = (there) => {
    seenRef.current = there;
    // The newest ones are asked for by themselves.
    const last = there.findLast((p) => p.seq < newestFrom.current && !fresh.current.has(p.id));
    // The first post of a thread comes with every answer.
    if (!last || !keptRef.current?.posts.some((p) => p.id === last.id)) return;
    old.current = last.seq;
    turns.want(`${key}:view`);
  };

  useEffect(() => {
    gone.current = false;
    // Somebody opened it: this one does not wait for its turn.
    turns.asked();
    void refresh();
    const leave = turns.join(key, refresh, rank);
    // Somebody looks at older ones that may have changed.
    const leaveView = turns.join(
      `${key}:view`,
      async () => {
        const before = old.current + 1;
        const { page, withOwn } = await ask(before);
        if (!gone.current) setKept((k) => k && withOwn(withPage(k, page, before)));
      },
      rank,
    );
    const hear = onChannel((id) => {
      if (id !== channelId) return;
      stale();
      turns.want(key);
      lookedRef.current(seenRef.current);
    });
    return () => {
      gone.current = true;
      leave();
      leaveView();
      hear();
    };
  }, [key, channelId, rank, turns, refresh, ask, stale]);

  const lost = useRef(false);
  useEffect(() => {
    if (connection === 'disconnected') lost.current = true;
    if (connection !== 'live' || !lost.current) return;
    lost.current = false;
    stale();
    turns.want(key);
    lookedRef.current(seenRef.current);
  }, [connection, key, turns, stale]);

  const busy = useRef(false);
  const loadOlder = useCallback(async () => {
    const now = keptRef.current;
    const from = now?.posts[0]?.seq;
    if (busy.current || !now?.more || from === undefined) return;
    busy.current = true;
    setOlder('busy');
    try {
      const { page, withOwn } = await ask(from);
      if (!gone.current) setKept((k) => k && withOwn(withPage(k, page, from)));
      setOlder('idle');
    } catch {
      setOlder('failed');
    }
    busy.current = false;
  }, [ask]);
  const put = useStable((post: ChannelPost) => {
    own.current = [...own.current.slice(-20), { post, step: ++step.current }];
    setKept((k) => (k ? withPost(k, post) : k));
  });
  const want = useStable(() => turns.want(key));

  return {
    ...{ kept, error, ahead, older, loadOlder, at },
    reload: () => {
      setError(null);
      void refresh();
    },
    /** The newest ones in place of what is on the screen. */
    catchUp: () => {
      if (ahead) setKept(ahead);
      setAhead(undefined);
    },
    /** What is on the screen now. */
    looked: (l: Look) => {
      at.current = { end: l.end };
      lookedRef.current(l.there);
    },
    ...{ put, want },
  };
}

export interface Look {
  end: boolean;
  /** Every post of which something is on the screen. */
  there: Array<{ id: string; seq: number }>;
  /** The posts that are on the screen down to their last line. */
  seen: Array<{ id: string; seq: number }>;
}

/** Near enough to the end to be there. */
const NEAR = 40;
/** Older ones are asked for before somebody runs into the top. */
const EARLY = 500;
/** Pages of older ones that come by themselves, until the reader moves: updates take little room. */
const PAGES = 3;

/**
 * A list that begins at its end, or at what is new, and stays at the end only while the reader is
 * there. Whatever comes or grows above or below, what they read stays where it is.
 */
export function Log({
  label,
  quiet,
  onLook,
  onTop,
  children,
  ref,
}: {
  label: string;
  /** What comes now is not news: a page of older ones, or the first one. */
  quiet: boolean;
  onLook: (l: Look) => void;
  /** Whether it asks for older ones now. */
  onTop: () => boolean;
  children: React.ReactNode;
  ref: React.Ref<{ toEnd: () => void; hold: () => void }>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const begun = useRef(false);
  /** The newest that was there at the last change. */
  const newest = useRef(0);
  /** What is on the screen, and where. The first of it that is still there afterwards stays there. */
  const anchors = useRef<Array<{ row: Element; top: number }>>([]);
  const pages = useRef(PAGES);
  /** Until when something opens where the reader looks. */
  const held = useRef(0);
  const shift = useRef<Shift>(null);
  const tell = useRef({ onLook, onTop });
  tell.current = { onLook, onTop };

  const look = useCallback(() => {
    const el = box.current;
    if (!el || !begun.current || !el.clientHeight) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
    end.current = atEnd && performance.now() > held.current;
    const place = el.getBoundingClientRect();
    // Where the rows stand, not where they are seen on their way there.
    const way = shift.current?.left ?? 0;
    const [top, bottom] = [place.top + way, place.bottom + way];
    const seen: Look['seen'] = [];
    const there: Look['there'] = [];
    anchors.current = [];
    for (const row of el.querySelectorAll<HTMLElement>('[data-seq]')) {
      const r = row.getBoundingClientRect();
      if (r.bottom <= top) continue;
      if (r.top >= bottom) break;
      anchors.current.push({ row, top: r.top - top });
      const post = { id: row.dataset.id!, seq: Number(row.dataset.seq) };
      there.push(post);
      if (r.bottom <= bottom + 2) seen.push(post);
    }
    // On a phone a thread covers the channel.
    if (getComputedStyle(el).visibility === 'hidden') return;
    tell.current.onLook({ end: atEnd, seen, there });
    if (el.scrollTop < EARLY && pages.current > 0 && tell.current.onTop()) pages.current--;
  }, []);

  /** `news`: something was added or taken away, and it is seen to move. */
  const settle = useCallback(
    (news = false) => {
      const el = box.current;
      if (!el) return;
      if (!begun.current) {
        if (!el.querySelector('[data-seq]')) return;
        begun.current = true;
        const fresh = el.querySelector<HTMLElement>('[data-fresh]');
        if (fresh) {
          el.scrollTop += fresh.getBoundingClientRect().top - el.getBoundingClientRect().top - NEAR;
          return look();
        }
      }
      const seqs = [...el.querySelectorAll<HTMLElement>('[data-seq]')].map((x) =>
        Number(x.dataset.seq),
      );
      // Much at once, as after sleep, just stands there.
      const few = seqs.filter((n) => n > newest.current).length <= 3;
      newest.current = Math.max(newest.current, ...seqs.slice(-1));
      const kept = anchors.current.find((a) => a.row.isConnected);
      const way = shift.current?.left ?? 0;
      const from = () =>
        kept!.row.getBoundingClientRect().top - el.getBoundingClientRect().top - way - kept!.top;
      if (end.current) {
        el.scrollTop = el.scrollHeight;
        // The others make room.
        const by = news && few && kept ? -from() : 0;
        if (Math.abs(by) >= 1 && Math.abs(by) < el.clientHeight * 0.6) {
          shift.current ??= new Shift(inner.current!);
          shift.current.push(by);
        }
      } else if (kept) el.scrollTop += from();
      look();
    },
    [look],
  );

  // After every change of what is in it, before it is drawn.
  useLayoutEffect(() => settle(true));
  useEffect(() => {
    // And when a row, the box below or the window changes its size.
    const watch = new ResizeObserver(() => settle());
    watch.observe(box.current!);
    watch.observe(inner.current!);
    document.addEventListener('visibilitychange', look);
    return () => {
      watch.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
  }, [settle, look]);
  const frame = useRef(0);
  const over = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      clearTimeout(over.current);
    },
    [],
  );

  useImperativeHandle(ref, () => ({
    toEnd: () => {
      end.current = true;
      held.current = 0;
      settle();
    },
    /** Something opens where the reader looks: also at the end, that is where they stay. */
    hold: () => {
      end.current = false;
      held.current = performance.now() + CLOSE_MS;
      clearTimeout(over.current);
      over.current = setTimeout(look, CLOSE_MS + 20);
    },
  }));
  const moved = () => {
    pages.current = PAGES;
  };

  return (
    <div
      ref={box}
      role="log"
      aria-label={label}
      aria-live={quiet ? 'off' : 'polite'}
      aria-relevant="additions"
      tabIndex={0}
      {...{ onWheel: moved, onTouchMove: moved, onKeyDown: moved, onPointerDown: moved }}
      onScroll={() => {
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(look);
      }}
      className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <div ref={inner} className="pt-2 pb-3">
        {children}
      </div>
    </div>
  );
}
