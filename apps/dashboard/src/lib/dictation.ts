/** What is dictated into a box: where it goes, and which names of the work it should know. */
import type { DictationEnd } from '@ycs/protocol';

/** Where the cursor was when it began. What was selected is replaced. */
export interface Place {
  before: string;
  after: string;
}

/** The box with what was said in it, and where the cursor stands then. */
export function withSpoken(
  { before, after }: Place,
  said: string,
  max: number,
): { text: string; at: number; full: boolean } {
  const words = said.trim();
  if (!words) return { text: before + after, at: before.length, full: false };
  const left = before && !/[\s([{"'“‘/@-]$/.test(before) ? ' ' : '';
  const right = after && !/^[\s.,;:!?)\]}"'”’]/.test(after) ? ' ' : '';
  const room = max - before.length - after.length - left.length - right.length;
  const fits = words.slice(0, Math.max(0, room));
  const head = before + left + fits;
  return { text: head + right + after, at: head.length, full: fits.length < words.length };
}

/** The bars beside the microphone. */
export const QUIET: number[] = Array.from({ length: 24 }, () => 0);

/** The next one comes in at the end. A room that is only not silent is a row of dots. */
export function heard(levels: number[], level: number): number[] {
  const loud = Math.max(0, Math.min(1, (level - 0.2) / 0.7));
  return [...levels.slice(1), loud];
}

export const WHY: Record<Exclude<DictationEnd, 'stopped'>, string> = {
  silent: 'Dictation stopped: nothing was heard for a minute.',
  long: 'Dictation stopped after 10 minutes.',
  refused: 'Agentycs may not use the microphone.',
  'no-microphone': 'No microphone was found.',
  lost: 'Dictation stopped: the microphone is gone.',
  'no-language': 'This language must be loaded once. Connect to the internet and try again.',
  failed: 'Dictation did not work. Try again.',
};

/** Names as they are written in code, the newest first: what was talked about last is said again. */
export function namesIn(texts: string[], most = 60): string[] {
  const found = new Set<string>();
  for (const t of texts.toReversed())
    for (const [name] of t
      .slice(-20_000)
      .matchAll(
        /[A-Za-z_$][\w$]*(?:[-./][\w$]+)*\.[a-z]{1,5}\b|\b[a-z]+[A-Z]\w*|\b(?:[A-Z][a-z0-9]+){2,}\b/g,
      )) {
      const last = name.split('/').at(-1)!;
      if (last.length >= 4 && last.length <= 60 && !/^(?:www|e\.g|i\.e)/i.test(last))
        found.add(last);
      if (found.size >= most) return [...found];
    }
  return [...found];
}
