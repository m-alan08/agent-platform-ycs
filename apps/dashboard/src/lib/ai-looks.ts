import { useSyncExternalStore } from 'react';
import type { FaceKind } from './ai-faces';

/**
 * How somebody wants to see each AI. It is theirs alone: another person sees the same AI as they chose.
 * Kept in this browser, as the theme is.
 */

/** `ink` is black by day and light by night. The colours themselves are in `globals.css`. */
export const HUES = [
  'orange',
  'white',
  'blue',
  'ink',
  'green',
  'yellow',
  'pink',
  'red',
  'violet',
] as const;
export type Hue = (typeof HUES)[number];

/** Each a drawing of ours (`components/ai-faces.tsx`), never a maker's logo. */
export const ICONS = {
  round: 'Round',
  tall: 'Tall',
  sleek: 'Sleek',
  square: 'Square',
  half: 'Half',
  cat: 'Cat',
  robot: 'Robot',
  glasses: 'Glasses',
} as const;
export type FaceIcon = keyof typeof ICONS;

export interface AiLook {
  hue: Hue;
  icon: FaceIcon;
}
export type AiLooks = Record<FaceKind, AiLook>;

export const USUAL: AiLooks = {
  claude: { hue: 'orange', icon: 'round' },
  codex: { hue: 'white', icon: 'tall' },
  gemini: { hue: 'blue', icon: 'sleek' },
  grok: { hue: 'ink', icon: 'square' },
  cursor: { hue: 'ink', icon: 'half' },
  other: { hue: 'ink', icon: 'robot' },
};

/** What was kept, as far as it still makes sense. */
export function looksFrom(kept: string | null): AiLooks {
  let all: unknown;
  try {
    all = JSON.parse(kept ?? 'null');
  } catch {
    // damaged by hand
  }
  if (typeof all !== 'object' || !all) return USUAL;
  const looks = { ...USUAL };
  for (const kind of Object.keys(USUAL) as FaceKind[]) {
    const one = (all as Partial<Record<FaceKind, Partial<AiLook> | null>>)[kind];
    looks[kind] = {
      hue: HUES.find((h) => h === one?.hue) ?? USUAL[kind].hue,
      icon: one?.icon && Object.hasOwn(ICONS, one.icon) ? one.icon : USUAL[kind].icon,
    };
  }
  return looks;
}

const KEY = 'ycs.ai-looks';
const read = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // storage is not allowed
  }
};
let text: string | null = null;
let looks = USUAL;
const now = () => {
  const kept = read();
  if (kept !== text) {
    text = kept;
    looks = looksFrom(kept);
  }
  return looks;
};
const asking = new Set<() => void>();

/** Dots and names in an AI's colour follow it too. */
function paint() {
  const all = now();
  for (const kind of ['claude', 'codex', 'gemini', 'grok'] as const)
    document.documentElement.style.setProperty(`--${kind}`, `var(--hue-${all[kind].hue}-text)`);
}
const tell = () => {
  paint();
  for (const f of asking) f();
};
export function setLook(kind: FaceKind, look: AiLook) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...now(), [kind]: look }));
  } catch {
    return; // storage is not allowed
  }
  tell();
}
/** From now on, also when it is changed in another tab. */
export function followLooks() {
  paint();
  const other = (e: StorageEvent) => e.key === KEY && tell();
  addEventListener('storage', other);
  return () => removeEventListener('storage', other);
}
const listen = (f: () => void) => {
  asking.add(f);
  return () => void asking.delete(f);
};
export const useLooks = () => useSyncExternalStore(listen, now, () => USUAL);
