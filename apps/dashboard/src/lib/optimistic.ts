/**
 * What is shown before the server has agreed. Only for what can be taken back: never for approvals,
 * merges, deletes, connecting or access.
 */
import type { ChatEntry, ChatFile } from '@ycs/protocol';
import { useSyncExternalStore } from 'react';

/** A message on its way. */
export interface Sending {
  text: string;
  files: ChatFile[];
  /** The messages that were there before, so that the same words sent twice are told apart. */
  seen: ReadonlySet<string>;
}

export const messageIds = (entries: ChatEntry[]) =>
  new Set(entries.flatMap((e) => (e.type === 'message' ? [e.id] : [])));

/** The message as the server has it, once it does. */
export const arrived = (entries: ChatEntry[], sent: Sending) =>
  entries.find((e) => e.type === 'message' && !sent.seen.has(e.id) && e.text === sent.text);

/**
 * Sends, and when no reply came at all, looks whether it arrived before calling it refused: else the
 * person gets it back and sends it a second time.
 */
export async function sendOnce<T>(
  call: () => Promise<T>,
  look: () => Promise<T | null>,
): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if ((e as { status?: number }).status !== undefined) throw e;
    const found = await look().catch(() => null);
    if (found) return found;
    throw e;
  }
}

type Change = Record<string, { from: string; to: unknown }>;
let changes: ReadonlyMap<string, Change> = new Map();
const listeners = new Set<() => void>();
/** How long an accepted change stays on top of what was fetched before it. */
const SETTLE_MS = 5000;

function put(id: string, change: Change | null) {
  const next = new Map(changes);
  if (change) next.set(id, change);
  else next.delete(id);
  changes = next;
  listeners.forEach((f) => f());
}

/** `item` as it will be: a change counts until the server's answer has moved on from the old value. */
export function changed<T extends { id: string }>(all: ReadonlyMap<string, Change>, item: T): T {
  const change = all.get(item.id);
  if (!change) return item;
  const out = { ...item } as Record<string, unknown>;
  for (const [key, { from, to }] of Object.entries(change))
    if (JSON.stringify(out[key] ?? null) === from) out[key] = to;
  return out as T;
}

/** Shows `patch` at once, and takes it back when the server refuses. */
export async function optimistically<T extends { id: string }>(
  item: T,
  patch: Partial<T>,
  call: () => Promise<unknown>,
): Promise<void> {
  const change: Change = {};
  for (const [key, to] of Object.entries(patch))
    change[key] = { from: JSON.stringify(item[key as keyof T] ?? null), to };
  put(item.id, change);
  const mine = () => changes.get(item.id) === change;
  try {
    await call();
  } catch (e) {
    if (mine()) put(item.id, null);
    throw e;
  }
  setTimeout(() => mine() && put(item.id, null), SETTLE_MS);
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** A function that shows things as they will be. */
export function useChanged() {
  const all = useSyncExternalStore(
    subscribe,
    () => changes,
    () => changes,
  );
  return <T extends { id: string }>(item: T) => changed(all, item);
}
