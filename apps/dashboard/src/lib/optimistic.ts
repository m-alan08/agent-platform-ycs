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
    // The client gives status 0 to a request that had no reply.
    if ((e as { status?: number }).status) throw e;
    const found = await look().catch(() => null);
    if (found) return found;
    throw e;
  }
}

/** `from`: the values it stands on top of, those of changes not yet seen included. */
type Field = { from: string[]; to: unknown };
type Change = Record<string, Field>;
let changes: ReadonlyMap<string, Change> = new Map();
const listeners = new Set<() => void>();
/** How long an accepted change stays on top of what was fetched before it. */
const SETTLE_MS = 5000;

/** Sets fields of one item, and takes a field away with null. Other fields stay. */
function put(id: string, fields: Record<string, Field | null>) {
  const change = { ...changes.get(id) };
  for (const [key, field] of Object.entries(fields))
    if (field) change[key] = field;
    else delete change[key];
  const next = new Map(changes);
  if (Object.keys(change).length) next.set(id, change);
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
    if (from.includes(JSON.stringify(out[key] ?? null))) out[key] = to;
  return out as T;
}

/** Shows `patch` at once, and takes it back when the server refuses. */
export async function optimistically<T extends { id: string }>(
  item: T,
  patch: Partial<T>,
  call: () => Promise<unknown>,
): Promise<void> {
  const mine: Change = {};
  for (const [key, to] of Object.entries(patch))
    mine[key] = {
      from: [
        ...(changes.get(item.id)?.[key]?.from ?? []),
        JSON.stringify(item[key as keyof T] ?? null),
      ],
      to,
    };
  put(item.id, mine);
  const drop = () =>
    put(
      item.id,
      Object.fromEntries(
        Object.keys(mine)
          // A later change of the same field is not this one's to take away.
          .filter((key) => changes.get(item.id)?.[key] === mine[key])
          .map((key) => [key, null]),
      ),
    );
  try {
    await call();
  } catch (e) {
    drop();
    throw e;
  }
  setTimeout(drop, SETTLE_MS);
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
