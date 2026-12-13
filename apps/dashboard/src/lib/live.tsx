'use client';

import type { StreamEvent } from '@ycs/protocol';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from './api';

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

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<LiveState>({
    version: 0,
    connection: 'connecting',
    lastEvent: null,
    recent: new Set(),
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const connect = async () => {
      // Shared servers: EventSource cannot send headers, so each (re)connect redeems a fresh,
      // single-use ticket instead of putting the credential in the URL.
      let url = api.streamUrl();
      if (api.token) {
        try {
          const { ticket } = await api.streamTicket();
          url += `?ticket=${encodeURIComponent(ticket)}`;
        } catch {
          setState((s) => ({ ...s, connection: 'disconnected' }));
          if (!closed) retry = setTimeout(() => void connect(), 5000);
          return;
        }
      }
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => setState((s) => ({ ...s, connection: 'live', version: s.version + 1 }));
      es.onerror = () => {
        setState((s) => ({ ...s, connection: 'disconnected' }));
        es?.close();
        if (!closed) retry = setTimeout(() => void connect(), 2500);
      };
      es.onmessage = () => {};
      const onEvent = (raw: MessageEvent<string>) => {
        const e = JSON.parse(raw.data) as StreamEvent;
        if (e.type === 'hello') return;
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
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState((s) => ({ ...s, version: s.version + 1 })), 150);
      };
      for (const t of [
        'agent.registered',
        'session.updated',
        'activity.recorded',
        'message.created',
        'message.updated',
        'task.created',
        'task.updated',
        'handoff.created',
        'review.created',
        'review.updated',
        'evidence.recorded',
        'decision.recorded',
        'project.created',
        'run.updated',
      ])
        es.addEventListener(t, onEvent as EventListener);
    };
    void connect();
    // Connection state (online/stale/offline) is time-derived: refresh periodically.
    const tick = setInterval(() => setState((s) => ({ ...s, version: s.version + 1 })), 30_000);
    return () => {
      closed = true;
      es?.close();
      if (retry) clearTimeout(retry);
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

/** Fetch with automatic refetch on live events. Keeps previous data while refetching. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>): Resource<T> {
  const { version } = useLive();
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    fetcherRef
      .current()
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: Error) => !cancelled && setError(e))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [key, version, nonce]);

  useEffect(() => {
    setData(undefined);
    setLoading(true);
  }, [key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload };
}
