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

let finding = false;
const searchers = new Set<() => void>();
/** Somebody searches in the chat: closed steps are open as long as they do. */
export const useFinding = () =>
  useSyncExternalStore(
    (f) => {
      searchers.add(f);
      return () => void searchers.delete(f);
    },
    () => finding,
    () => false,
  );
export function setFinding(yes: boolean): void {
  if (finding === yes) return;
  finding = yes;
  searchers.forEach((f) => f());
}

export function showEverything(yes: boolean): void {
  on = yes;
  localStorage.setItem(KEY, yes ? '1' : '0');
  listeners.forEach((f) => f());
}
