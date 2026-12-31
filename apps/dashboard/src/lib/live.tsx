'use client';

import type { ChatLive, ChatParts, ChatPartsEvent, StreamEvent } from '@ycs/protocol';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { applyParts } from './parts';
import { LIVE_EVENTS, coalesce, createGate, pace } from './updates';

export type Connection = 'connecting' | 'live' | 'disconnected';

interface LiveState {
  /** Increments whenever the backend reports a change (debounced). Hooks refetch on change. */
  version: number;
  connection: Connection;
  lastEvent: StreamEvent | null;
  /** Ids of entities changed in the last few seconds, for subtle highlight. */
  recent: Set<string>;
}

const LiveContext = createContext<LiveState>({
  version: 0,
  connection: 'connecting',
  lastEvent: null,
  recent: new Set(),
});

/** `now`: the answer so far, when the server sent it along (1.26.0). */
const liveTexts = new Set<(chatId: string, now?: ChatLive) => void>();
const liveParts = new Set<(chatId: string, e: ChatPartsEvent) => void>();
const liveChannels = new Set<(channelId: string) => void>();
const liveTeam = new Set<() => void>();

/** Something in a channel changed: who shows channels asks for it. */
export function onChannel(hear: (channelId: string) => void): () => void {
  liveChannels.add(hear);
  return () => void liveChannels.delete(hear);
}

/** An AI connected: who shows the team asks for it. */
export function onTeam(hear: () => void): () => void {
  liveTeam.add(hear);
  return () => void liveTeam.delete(hear);
}

/** After a lost connection. */
const RETRY_MS = 2_500;

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<LiveState>({
    version: 0,
    connection: 'connecting',
    lastEvent: null,
    recent: new Set(),
  });

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    // Someone who is signed out is refused each time, so it asks less and less often.
    let wait = RETRY_MS;
    const again = () => {
      if (closed) return;
      retry = setTimeout(() => void connect(), wait);
      wait = Math.min(wait * 2, 8 * RETRY_MS);
    };
    const refresh = coalesce(() => setState((s) => ({ ...s, version: s.version + 1 })), 150);
    const connect = async () => {
      // EventSource sends cookies but no headers, so with a key each (re)connect redeems a fresh,
      // single-use ticket instead of putting the key in the URL.
      let url = api.streamUrl();
      if (api.token) {
        try {
          const { ticket } = await api.streamTicket();
          url += `?ticket=${encodeURIComponent(ticket)}`;
        } catch {
          setState((s) => ({ ...s, connection: 'disconnected' }));
          again();
          return;
        }
      }
      if (closed) return;
      es = new EventSource(url, { withCredentials: !api.token });
      es.onopen = () => {
        wait = RETRY_MS;
        setState((s) => ({ ...s, connection: 'live', version: s.version + 1 }));
      };
      es.onerror = () => {
        setState((s) => ({ ...s, connection: 'disconnected' }));
        es?.close();
        again();
      };
      es.onmessage = () => {};
      const onEvent = (raw: MessageEvent<string>) => {
        const e = JSON.parse(raw.data) as StreamEvent;
        if (e.type === 'hello') return;
        if (e.type === 'agent.registered') for (const hear of liveTeam) hear();
        setState((s) => {
          const recent = new Set(s.recent);
          if (e.entityId) recent.add(e.entityId);
          return { ...s, lastEvent: e, recent };
        });
        if (e.entityId) {
          const id = e.entityId;
          setTimeout(
            () =>
              setState((s) => {
                const recent = new Set(s.recent);
                recent.delete(id);
                return { ...s, recent };
              }),
            4000,
          );
        }
        refresh.call();
      };
      es.addEventListener('chat.live', ((raw: MessageEvent<string>) => {
        const e = JSON.parse(raw.data) as StreamEvent;
        if (e.entityId)
          for (const read of liveTexts) read(e.entityId, e.data as ChatLive | undefined);
      }) as EventListener);
      es.addEventListener('chat.parts', ((raw: MessageEvent<string>) => {
        const e = JSON.parse(raw.data) as StreamEvent;
        if (e.entityId && e.data)
          for (const hear of liveParts) hear(e.entityId, e.data as ChatPartsEvent);
      }) as EventListener);
      es.addEventListener('channel.updated', ((raw: MessageEvent<string>) => {
        const id = (JSON.parse(raw.data) as StreamEvent).entityId;
        if (id) for (const hear of liveChannels) hear(id);
      }) as EventListener);
      for (const t of LIVE_EVENTS) es.addEventListener(t, onEvent as EventListener);
    };
    void connect();
    // Connection state (online/stale/offline) is time-derived: refresh periodically.
    const tick = setInterval(() => setState((s) => ({ ...s, version: s.version + 1 })), 30_000);
    return () => {
      closed = true;
      es?.close();
      if (retry) clearTimeout(retry);
      refresh.cancel();
      clearInterval(tick);
    };
  }, []);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);

export interface Resource<T> {
  data: T | undefined;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

/**
 * What was on the screen last, so that going back to it shows it at once instead of an empty page. It
 * is asked for anew all the same. Only in this window, and only for who is signed in now.
 */
const kept = new Map<string, unknown>();
const KEPT = 60;
export const forgetKept = () => kept.clear();
export const keptOf = <T,>(key: string | null) =>
  key === null ? undefined : (kept.get(key) as T | undefined);
export function keep(key: string, data: unknown) {
  kept.delete(key);
  kept.set(key, data);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

const warming = new Set<string>();
/** Somebody is about to open it: then it is there when they do. */
export function warm(key: string, fetcher: () => Promise<unknown>) {
  if (kept.has(key) || warming.has(key)) return;
  warming.add(key);
  fetcher()
    .then(
      (data) => void (kept.has(key) || keep(key, data)),
      () => {}, // the page itself says what is wrong
    )
    .finally(() => warming.delete(key));
}

/** Fetch with automatic refetch on live events. Keeps previous data while refetching. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>): Resource<T> {
  const { version } = useLive();
  const begin = () => ({ key, data: keptOf<T>(key), old: true, error: null });
  const [got, setGot] = useState<{
    key: string | null;
    data?: T | undefined;
    /** From before this page: nobody knows yet whether it is still so. */
    old?: boolean;
    error: Error | null;
  }>(begin);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  // A new key starts clean, in the same moment: nothing from the previous one is seen under it.
  const now = got.key === key ? got : begin();
  if (now !== got) setGot(now);

  const [gate] = useState(createGate);
  useEffect(() => () => gate.close(), [key, gate]);

  useEffect(() => {
    if (key === null) return;
    const mayShow = gate.start(key);
    fetcherRef.current().then(
      (data) => {
        if (!mayShow()) return;
        keep(key, data);
        setGot({ key, data, error: null });
      },
      (error: Error & { status?: number }) => {
        if (!mayShow()) return;
        // It is gone, or not this person's any more: what was kept of it goes too.
        const over = error.status === 404 || error.status === 403 || error.status === 401;
        if (over) kept.delete(key);
        setGot((g) =>
          g.key === key && !(over && g.old) ? { ...g, error } : { key, data: undefined, error },
        );
      },
    );
  }, [key, version, nonce, gate]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  // Without a key nothing is being fetched.
  const loading = key !== null && now.data === undefined && !now.error;
  return { data: now.data, error: now.error, loading, reload };
}

/**
 * For a page that follows answers while they are written: also hears of each step, and asks at most
 * every two seconds, and never while it is hidden.
 */
export function usePaced<T>(key: string | null, fetcher: () => Promise<T>) {
  const { version } = useLive();
  const [got, setGot] = useState<{ data?: T | undefined; error: Error | null }>(() => ({
    data: keptOf<T>(key),
    error: null,
  }));
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const wantRef = useRef<() => void>(() => {});
  // Declared before the effect that asks first, so that the first time is one request, not two.
  useEffect(() => wantRef.current(), [version]);
  useEffect(() => {
    if (key === null) return;
    let gone = false;
    const { want, turn } = pace(
      () =>
        fetcherRef.current().then(
          (data) => {
            if (gone) return;
            keep(key, data);
            setGot({ data, error: null });
          },
          (error: Error & { status?: number }) => {
            if (gone) return;
            const over = error.status === 404 || error.status === 403;
            if (over) kept.delete(key);
            setGot((g) => ({ data: over ? undefined : g.data, error }));
          },
        ),
      2000,
    );
    const look = () => turn(!document.hidden);
    look();
    document.addEventListener('visibilitychange', look);
    liveTexts.add(want);
    wantRef.current = want;
    want();
    return () => {
      gone = true;
      turn(false);
      document.removeEventListener('visibilitychange', look);
      liveTexts.delete(want);
      wantRef.current = () => {};
      setGot({ error: null });
    };
  }, [key]);
  return got;
}

/**
 * The answer while it is written, asked for only when it grew. One request at a time: each brings
 * everything so far, so on a slow connection some are skipped and nothing is lost.
 */
export function useLiveAnswer(chatId: string, on: boolean): (ChatLive & { read: number }) | null {
  const { version } = useLive();
  const [answer, setAnswer] = useState<(ChatLive & { read: number }) | null>(null);
  const readRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!on) return;
    let gone = false;
    let busy = false;
    let again = false;
    let told = 0;
    const read = () => {
      again = busy;
      if (busy) return;
      busy = true;
      const asked = told;
      api
        .chatLive(chatId)
        .then(
          // What the stream brought meanwhile is newer than this.
          (a) => !gone && asked === told && setAnswer(a && { ...a, read: Date.now() }),
          () => {}, // an older server, or a lost connection: the state line still shows
        )
        .finally(() => {
          busy = false;
          if (again && !gone) read();
        });
    };
    const hear = (id: string, now?: ChatLive) => {
      if (id !== chatId) return;
      // An older server sends only the news that there is more.
      if (!now) return read();
      told++;
      setAnswer({ ...now, read: Date.now() });
    };
    readRef.current = read;
    liveTexts.add(hear);
    return () => {
      gone = true;
      liveTexts.delete(hear);
      readRef.current = () => {};
      setAnswer(null);
    };
  }, [chatId, on]);
  // Also after a lost connection, and when another run took over.
  useEffect(() => readRef.current(), [version, on]);
  return answer;
}

/**
 * What the answers of a chat did, part by part. Read once, and then each change comes by itself; read
 * anew when one was missed.
 */
export function useParts(
  chatId: string,
  on: boolean,
  version: string | undefined,
  deleted: boolean,
): ChatParts['runs'] {
  const { connection } = useLive();
  const [runs, setRuns] = useState<ChatParts['runs']>({});
  const readRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!on) return;
    let gone = false;
    let busy = false;
    let again = false;
    let have: ChatParts | null = null;
    /** What came while it was read. */
    let missed: ChatPartsEvent[] = [];
    let frame = 0;
    // A screen shows no more than one state in each of its own moments.
    const show = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        if (have && !gone) setRuns(have.runs);
      });
    };
    const read = () => {
      again = busy;
      if (busy) return;
      busy = true;
      missed = [];
      (deleted ? api.deletedChatParts(chatId) : api.chatParts(chatId, version))
        .then(
          (all) => {
            if (gone) return;
            let next: ChatParts | null = all;
            for (const e of missed) next = next && applyParts(next, e);
            again ||= !next;
            have = next ?? all;
            setRuns(have.runs);
          },
          () => {}, // an older server, or a lost connection: the answers themselves are there
        )
        .finally(() => {
          busy = false;
          if (again && !gone) read();
        });
    };
    const hear = (id: string, e: ChatPartsEvent) => {
      if (id !== chatId) return;
      if (busy) return void missed.push(e);
      const next = have && applyParts(have, e);
      if (!next) return read();
      have = next;
      show();
    };
    readRef.current = read;
    read();
    liveParts.add(hear);
    return () => {
      gone = true;
      liveParts.delete(hear);
      cancelAnimationFrame(frame);
      readRef.current = () => {};
      setRuns({});
    };
  }, [chatId, on, version, deleted]);
  // After a lost connection.
  useEffect(() => {
    if (connection === 'live') readRef.current();
  }, [connection]);
  return runs;
}
