import { useSyncExternalStore } from 'react';

const KEY = 'ycs.everything';
const listeners = new Set<() => void>();
let on: boolean | undefined;
const now = () => (on ??= localStorage.getItem(KEY) === '1');

/** Whether answers show all that the AI did, opened. Remembered on this computer. */
export const useEverything = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => void listeners.delete(f);
    },
    now,
    () => false,
  );

export function showEverything(yes: boolean): void {
  on = yes;
  localStorage.setItem(KEY, yes ? '1' : '0');
  listeners.forEach((f) => f());
}
