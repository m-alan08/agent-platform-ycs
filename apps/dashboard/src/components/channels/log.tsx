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
import { onChannel, useLive } from '@/lib/live';
import { useChannels } from './data';

/**
 * The posts of a channel or a thread: the newest page first, older ones on request, and everything
 * that changes, one paced request at a time with whatever else this window asks about channels.
 */
export function usePosts(
  key: string,
  channelId: string,
  rank: number,
  load: (before?: number) => Promise<Kept>,
) {
  const { turns } = useChannels();
  const { connection } = useLive();
  const [kept, setKept] = useState<Kept>();
  const [error, setError] = useState<(Error & { status?: number }) | null>(null);
  /** So much came that the pages do not meet: shown when the reader goes to the end. */
  const [ahead, setAhead] = useState<Kept>();
  const [older, setOlder] = useState<'idle' | 'busy' | 'failed'>('idle');
  const loadRef = useRef(load);
  loadRef.current = load;
  const keptRef = useRef(kept);
  keptRef.current = kept;
  /** Where the reader is: at the end, and the highest number on their screen. */
  const at = useRef({ end: true, to: Infinity });
  const newestFrom = useRef(0);
  const gone = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const page = await loadRef.current();
      if (gone.current) return;
      newestFrom.current = page.posts[0]?.seq ?? 0;
      const next = withNewest(keptRef.current, page, at.current.end);
      if (next) setKept(next);
      setAhead(next ? undefined : page);
      setError(null);
    } catch (e) {
      if (!gone.current) setError(e as Error);
    }
  }, []);

  useEffect(() => {
    gone.current = false;
    // Somebody opened it: this one does not wait for its turn.
    turns.asked();
    void refresh();
    const leave = turns.join(key, refresh, rank);
    // Somebody reads older ones: those are changed as well.
    const view = `${key}:view`;
    const leaveView = turns.join(
      view,
      async () => {
        const before = at.current.to + 1;
        const page = await loadRef.current(before);
        if (!gone.current) setKept((k) => k && withPage(k, page, before));
      },
      rank,
    );
    const hear = onChannel((id) => {
      if (id !== channelId) return;
      turns.want(key);
      if (at.current.to < newestFrom.current) turns.want(view);
    });
    return () => {
      gone.current = true;
      leave();
      leaveView();
      hear();
    };
  }, [key, channelId, rank, turns, refresh]);

  const lost = useRef(false);
  useEffect(() => {
    if (connection === 'disconnected') lost.current = true;
    if (connection !== 'live' || !lost.current) return;
    lost.current = false;
    turns.want(key);
  }, [connection, key, turns]);

  const busy = useRef(false);
  const loadOlder = useCallback(async () => {
    const now = keptRef.current;
    const from = now?.posts[0]?.seq;
    if (busy.current || !now?.more || from === undefined) return;
    busy.current = true;
    setOlder('busy');
    try {
      const page = await loadRef.current(from);
      if (!gone.current) setKept((k) => k && withPage(k, page, from));
      setOlder('idle');
    } catch {
      setOlder('failed');
    }
    busy.current = false;
  }, []);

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
    put: (p: ChannelPost) => setKept((k) => (k ? withPost(k, p) : k)),
    want: () => turns.want(key),
  };
}

export interface Look {
  end: boolean;
  /** The posts that are on the screen down to their last line. */
  seen: Array<{ id: string; seq: number }>;
}

/** Near enough to the end to be there. */
const NEAR = 40;
/** Older ones are asked for before somebody runs into the top. */
const EARLY = 500;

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
  onTop: () => void;
  children: React.ReactNode;
  ref: React.Ref<{ toEnd: () => void }>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const begun = useRef(false);
  const anchor = useRef<{ row: Element; top: number } | null>(null);
  const tell = useRef({ onLook, onTop });
  tell.current = { onLook, onTop };

  const look = useCallback(() => {
    const el = box.current;
    if (!el || !begun.current || !el.clientHeight) return;
    end.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
    const { top, bottom } = el.getBoundingClientRect();
    const seen: Look['seen'] = [];
    anchor.current = null;
    for (const row of el.querySelectorAll<HTMLElement>('[data-seq]')) {
      const r = row.getBoundingClientRect();
      if (r.bottom <= top) continue;
      if (r.top >= bottom) break;
      anchor.current ??= { row, top: r.top - top };
      if (r.bottom <= bottom + 2) seen.push({ id: row.dataset.id!, seq: Number(row.dataset.seq) });
    }
    // On a phone a thread covers the channel.
    if (getComputedStyle(el).visibility === 'hidden') return;
    tell.current.onLook({ end: end.current, seen });
    if (el.scrollTop < EARLY) tell.current.onTop();
  }, []);

  const settle = useCallback(() => {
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
    const kept = anchor.current;
    if (end.current) el.scrollTop = el.scrollHeight;
    else if (kept?.row.isConnected)
      el.scrollTop +=
        kept.row.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.top;
    look();
  }, [look]);

  // After every change of what is in it, before it is drawn.
  useLayoutEffect(settle);
  useEffect(() => {
    // And when a row, the box below or the window changes its size.
    const watch = new ResizeObserver(settle);
    watch.observe(box.current!);
    watch.observe(inner.current!);
    document.addEventListener('visibilitychange', look);
    return () => {
      watch.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
  }, [settle, look]);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useImperativeHandle(ref, () => ({
    toEnd: () => {
      end.current = true;
      settle();
    },
  }));

  return (
    <div
      ref={box}
      role="log"
      aria-label={label}
      aria-live={quiet ? 'off' : 'polite'}
      aria-relevant="additions"
      tabIndex={0}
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
