'use client';

import type { AgentQuestion, Channel, ChannelsView, ChatListItem } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { api } from '@/lib/api';
import {
  type Loud,
  type Sent,
  channelName,
  channelsIn,
  isGrouped,
  louder,
  loudOf,
  withChannel,
} from '@/lib/channels';
import { useIdentity } from '@/lib/identity';
import { onChannel, useLive } from '@/lib/live';
import { channelNotice, looksAt } from '@/lib/notices';
import { type Turns, takeTurns } from '@/lib/updates';
import { useAttention } from '../attention';

interface Channels {
  /** `off`: this server has none, or they are switched off. */
  state: 'unknown' | 'on' | 'off';
  view: ChannelsView | undefined;
  /** Another answer told how a channel is now. */
  put: (c: Channel) => void;
  reload: () => void;
  turns: Turns;
  /** The channel on the screen asks for itself, and its answer says how it stands. */
  open: React.RefObject<string | null>;
}
const Context = createContext<Channels | null>(null);
export const useChannels = () => useContext(Context)!;

/** At most one request in this time, for everything about channels in this window. */
const EVERY_MS = 2_000;
/** For the notices, while nobody looks. */
const HIDDEN_MS = 10_000;
/** Whether an AI is connected, or at its limit, changes with time. */
const TEAM_MS = 30_000;

/** The sidebar's channels and people, asked for once for the whole page. */
export function ChannelsProvider({ children }: { children: React.ReactNode }) {
  const { me, auth, sessionEnded } = useIdentity();
  const { connection } = useLive();
  const [turns] = useState(() => takeTurns(EVERY_MS, HIDDEN_MS));
  const [got, setGot] = useState<{ me: string; view?: ChannelsView; off?: boolean }>();
  const open = useRef<string | null>(null);
  const id = sessionEnded ? undefined : me?.id;
  const off = useRef(false);

  useEffect(() => {
    if (!id) return;
    let gone = false;
    off.current = false;
    const ask = () =>
      api.channels(`human:${id}`).then(
        (view) => {
          off.current = false;
          if (!gone) setGot({ me: id, view });
        },
        (e: { status?: number }) => {
          if (gone) return;
          // An older server, or switched off: not asked again until it has started anew.
          off.current = e.status === 404;
          setGot((g) => (g?.me === id && g.view && !off.current ? g : { me: id, off: true }));
        },
      );
    const leave = turns.join('sidebar', ask, 2, true);
    turns.want('sidebar');
    const hear = onChannel((c) => c !== open.current && !off.current && turns.want('sidebar'));
    const tick = setInterval(
      () => !off.current && !document.hidden && turns.want('sidebar'),
      TEAM_MS,
    );
    return () => {
      gone = true;
      leave();
      hear();
      clearInterval(tick);
    };
  }, [id, turns]);

  useEffect(() => {
    const look = () => turns.turn(!document.hidden);
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [turns]);

  // What happened while the connection was lost.
  const lost = useRef(false);
  useEffect(() => {
    if (connection === 'disconnected') lost.current = true;
    if (connection !== 'live' || !lost.current) return;
    lost.current = false;
    turns.want('sidebar');
  }, [connection, turns]);

  const put = useCallback(
    (c: Channel) => setGot((g) => (g?.view ? { ...g, view: withChannel(g.view, c) } : g)),
    [],
  );
  const mine = got && got.me === id ? got : undefined;
  /** Who this is has not been said yet. */
  const coming = !id && !sessionEnded && auth === 'unknown' && connection !== 'disconnected';
  const value = useMemo<Channels>(
    () => ({
      state: mine?.view ? 'on' : mine?.off || (!id && !coming) ? 'off' : 'unknown',
      view: mine?.view,
      ...{ put, turns, open, reload: () => turns.want('sidebar') },
    }),
    [coming, mine, id, put, turns],
  );
  const { questions, chats } = useAttention();
  useChannelNotices(mine?.view, questions.data, chats.data, id);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Questions and chats tell of themselves, and may come a moment later than their channel. */
const SETTLES_MS = 1_500;
function useChannelNotices(
  view: ChannelsView | undefined,
  questions: AgentQuestion[] | undefined,
  chats: ChatListItem[] | undefined,
  me: string | undefined,
) {
  const router = useRouter();
  const path = usePathname();
  const now = useRef({ view, questions, chats, path });
  now.current = { view, questions, chats, path };
  const told = useRef<{ me: string; loud: Loud }>(undefined);
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useEffect(() => {
    if (!me || !view || !questions || !chats) return;
    const loud = () => {
      const n = now.current;
      return n.view && loudOf(n.view, n.questions ?? [], n.chats ?? [], me);
    };
    if (told.current?.me !== me) {
      told.current = { me, loud: loud()! };
      return;
    }
    soon.current ??= setTimeout(() => {
      soon.current = undefined;
      const { view, path } = now.current;
      const next = loud();
      if (!view || !next || told.current?.me !== me) return;
      const { news: all, told: heard } = louder(told.current.loud, next, channelsIn(view));
      const news = all.filter((c) => !looksAt(path, c.id, 'channels'));
      told.current = { me, loud: heard };
      const grouped = isGrouped(view);
      if (news.length)
        void channelNotice(
          news.map((c) => ({ id: c.id, name: channelName(c, grouped), forYou: c.forYou })),
          (id) => router.push(`/channels/${id}`),
        );
    }, SETTLES_MS);
  }, [view, questions, chats, me, router]);
}

// --- what was written and is not there yet. It outlives a thread that is closed.

const outbox = new Map<string, Sent[]>();
const listeners = new Set<() => void>();
const NONE: Sent[] = [];

export function setSent(place: string, change: (all: Sent[]) => Sent[]) {
  outbox.set(place, change(outbox.get(place) ?? NONE));
  listeners.forEach((f) => f());
}

export const useSent = (place: string) =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    () => outbox.get(place) ?? NONE,
    () => NONE,
  );
