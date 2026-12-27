'use client';

import type { ChatFile } from '@ycs/protocol';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { keeper } from '@/lib/contents';

const contents = keeper((id) => api.download(id), 60_000_000);

/** What is in a file, once `wanted`. */
export function useContents(file: Pick<ChatFile, 'id' | 'size'>, wanted = true) {
  const { id, size } = file;
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    contents({ id, size }).then(
      (b) => !gone && setBlob(b),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [id, size, wanted, attempt]);
  const again = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  return { blob, failed, again };
}

/** The outcome of reading a file, and why not when that is not possible. Null: not yet. */
export type Read<T> = { ok: T } | { error: unknown } | null;

export function useRead<T>(blob: Blob | null, read: (blob: Blob) => Promise<T>): Read<T> {
  const [got, setGot] = useState<Read<T>>(null);
  const how = useRef(read);
  useEffect(() => {
    if (!blob) return;
    let gone = false;
    how.current(blob).then(
      (ok) => !gone && setGot({ ok }),
      (error: unknown) => !gone && setGot({ error }),
    );
    return () => {
      gone = true;
      setGot(null);
    };
  }, [blob]);
  return got;
}

/** The type is set here, whatever came with the contents. */
export function useUrl(blob: Blob | null, type: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(new Blob([blob], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob, type]);
  return url;
}

/** Whether something came near the screen. `stays`: once is enough. */
export function useNear(
  box: RefObject<HTMLElement | null>,
  { margin, stays = false }: { margin: string; stays?: boolean },
): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const seen = new IntersectionObserver(
      ([e]) => {
        setNear(!!e?.isIntersecting);
        if (e?.isIntersecting && stays) seen.disconnect();
      },
      // The margin only counts for the part that scrolls.
      { root: box.current.closest('[data-scrolls]'), rootMargin: margin },
    );
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [box, margin, stays]);
  return near;
}

/** How wide something is, whenever that changes. 0: not known yet. */
export function useSize(box: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!box.current) return;
    const seen = new ResizeObserver(([e]) => {
      const { width, height } = e!.contentRect;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [box]);
  return size;
}
