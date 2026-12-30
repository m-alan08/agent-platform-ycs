'use client';

import type {
  AgentQuestion,
  Channel,
  ChannelPerson,
  ChannelsView,
  ChatListItem,
} from '@ycs/protocol';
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
  channelsIn,
  louder,
  loudOf,
  namesakes,
  wholeName,
  withChannel,
} from '@/lib/channels';
import { useIdentity } from '@/lib/identity';
import { onChannel, onTeam, useLive, useResource } from '@/lib/live';
import { channelNotice, looksAt } from '@/lib/notices';
import { type Turns, takeTurns } from '@/lib/updates';
import { useAttention } from '../attention';

interface Channels {
  /** `off`: this server has none, or they are switched off. `failed`: it did not say. */
  state: 'unknown' | 'on' | 'off' | 'failed';
  /** Why not. */
  error?: string | undefined;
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
/** The people alone: what changes in a channel is no reason to draw every face again. */
const Team = createContext<ChannelPerson[]>([]);
export const useTeam = () => useContext(Team);

/** The projects, when two of them are called the same and only this tells them apart. */
export function useNamesakes(view: ChannelsView | undefined) {
  const twice = !!view && namesakes(view).length > 0;
  return useResource(twice ? 'projects' : null, () => api.listProjects()).data;
}

/** At most one request in this time, for everything about channels in this window. */
const EVERY_MS = 2_000;
/** For the notices, while nobody looks. */
const HIDDEN_MS = 10_000;
/** Until there is something to show. */
const AGAIN_MS = 3_000;
/** Whether an AI is connected, or at its limit, changes with time. */
const TEAM_MS = 30_000;

/** The sidebar's channels and people, asked for once for the whole page. */
export function ChannelsProvider({ children }: { children: React.ReactNode }) {
  const { me, auth, sessionEnded, signedOut, reloadSession } = useIdentity();
  const { connection } = useLive();
  const [turns] = useState(() => takeTurns(EVERY_MS, HIDDEN_MS));
  const [got, setGot] = useState<{
    me: string;
    view?: ChannelsView;
    off?: boolean;
    error?: string;
  }>();
  const open = useRef<string | null>(null);
  const id = sessionEnded ? undefined : me?.id;
  const off = useRef(false);

  useEffect(() => {
    if (!id) return;
    let gone = false;
    off.current = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      api.channels(`human:${id}`).then(
        (view) => {
          off.current = false;
          if (!gone) setGot({ me: id, view });
        },
        (e: Error & { status?: number }) => {
          if (gone) return;
          // An older server, or switched off: not asked again until it has started anew.
          off.current = e.status === 404;
          if (off.current) return setGot({ me: id, off: true });
          setGot((g) => (g?.me === id && g.view ? g : { me: id, error: e.message }));
          clearTimeout(again);
          again = setTimeout(() => turns.want('sidebar'), AGAIN_MS);
        },
      );
    const leave = turns.join('sidebar', ask, 2, true);
    turns.want('sidebar');
    const hear = onChannel((c) => c !== open.current && !off.current && turns.want('sidebar'));
    const meet = onTeam(() => !off.current && turns.want('sidebar'));
    const tick = setInterval(
      () => !off.current && !document.hidden && turns.want('sidebar'),
      TEAM_MS,
    );
    return () => {
      gone = true;
      leave();
      hear();
      meet();
      clearInterval(tick);
      clearTimeout(again);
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
  // When their sign-in ends, the page stays as it is.
  const mine = got && got.me === me?.id ? got : undefined;
  /** Who this is has not been said yet. */
  const coming = !id && !sessionEnded && auth === 'unknown' && connection !== 'disconnected';
  const unsaid = !me && auth === 'unknown' && !sessionEnded && !signedOut;
  const people = JSON.stringify(mine?.view?.team ?? []);
  const team = useMemo(() => JSON.parse(people) as ChannelPerson[], [people]);
  const value = useMemo<Channels>(
    () => ({
      state: mine?.view
        ? 'on'
        : mine?.off
          ? 'off'
          : mine?.error || (unsaid && !coming)
            ? 'failed'
            : id || coming
              ? 'unknown'
              : 'off',
      view: mine?.view,
      error: mine?.error,
      ...{ put, turns, open },
      reload: () => (id ? turns.want('sidebar') : reloadSession()),
    }),
    [coming, unsaid, mine, id, put, turns, reloadSession],
  );
  const { questions, chats } = useAttention();
  useChannelNotices(mine?.view, questions.data, chats.data, id);
  return (
    <Context.Provider value={value}>
      <Team.Provider value={team}>{children}</Team.Provider>
    </Context.Provider>
  );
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
  const known = useNamesakes(view);
  const now = useRef({ view, questions, chats, path, known });
  now.current = { view, questions, chats, path, known };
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
      const { view, path, known } = now.current;
      const next = loud();
      if (!view || !next || told.current?.me !== me) return;
      const { news: all, told: heard } = louder(told.current.loud, next, channelsIn(view));
      const news = all.filter((c) => !looksAt(path, c.id, 'channels'));
      told.current = { me, loud: heard };
      if (news.length)
        void channelNotice(
          news.map((c) => ({ id: c.id, name: wholeName(view, c, known), forYou: c.forYou })),
          (id) => router.push(`/channels/${id}`),
        );
    }, SETTLES_MS);
  }, [view, questions, chats, me, router]);
}

// --- what was written and is not there yet, by person. It outlives a page that is left or reloaded.

const outbox = new Map<string, Sent[]>();
const listeners = new Set<() => void>();
const NONE: Sent[] = [];
const outboxKey = (me: string) => `ycs.sent:${me}`;

function sentBy(me: string): Sent[] {
  let all = outbox.get(me);
  if (!all) {
    try {
      const kept = JSON.parse(sessionStorage.getItem(outboxKey(me)) ?? '[]') as Sent[];
      // Whether it arrived, nobody can say any more. Tried again, it is still the same one.
      all = kept.map((s) => ({ ...s, failed: true }));
    } catch {
      all = NONE;
    }
    outbox.set(me, all);
  }
  return all;
}

export function setSent(me: string, change: (all: Sent[]) => Sent[]) {
  const was = sentBy(me);
  const all = change(was);
  if (all === was) return;
  outbox.set(me, all);
  try {
    if (all.length) sessionStorage.setItem(outboxKey(me), JSON.stringify(all));
    else sessionStorage.removeItem(outboxKey(me));
  } catch {
    /* no room: this page still has it */
  }
  listeners.forEach((f) => f());
}

export function useSent(me: string | undefined, place: string) {
  const all = useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    () => (me ? sentBy(me) : NONE),
    () => NONE,
  );
  return useMemo(() => all.filter((s) => s.place === place), [all, place]);
}

/** Always the same function, which does what the last one given does. */
export function useStable<A extends unknown[], R>(f: (...a: A) => R): (...a: A) => R {
  const now = useRef(f);
  now.current = f;
  return useCallback((...a: A) => now.current(...a), []);
}
