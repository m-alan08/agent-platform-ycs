/** (1.14.0) An answer while it is written: what there is of it, and what led to it. */
import {
  type AnswerStep,
  MAX_STEPS,
  type LiveAnswer,
  MAX_ANSWER,
  MAX_THINKING,
  redactSecrets,
  redactedHead,
  redactedTail,
} from '@ycs/protocol';

/** Filled by an executor from the provider's events. */
export class AnswerSoFar {
  private thoughts: string[] = [];
  private json = '';
  private steps: AnswerStep[] = [];
  private answeredAt: number | null = null;
  /** What comes now belongs to the answer, not to another tool. */
  writing = false;
  constructor(
    private startedAt = Date.now(),
    /** The answer is the text itself, not JSON. */
    private plain = false,
  ) {}

  /** A new block of thinking, or more of the one that is open. */
  think(text: string, more = false) {
    if (more && this.thoughts.length) this.thoughts[this.thoughts.length - 1] += text;
    else this.thoughts.push(text);
  }
  /** Something it did. The same thing twice in a row is one. */
  step(kind: AnswerStep['kind'], text: string) {
    const t = text.replace(/\s+/g, ' ').trim().slice(0, 1000);
    const last = this.steps.at(-1);
    if (t && !(last?.kind === kind && last.text === t)) this.steps.push({ kind, text: t });
  }
  /** The provider starts its answer (again: one that did not match the format is replaced). */
  startAnswer() {
    this.json = '';
  }
  /** More of the answer: JSON with the text in "reply", or the text itself. */
  answer(json: string) {
    this.answeredAt ??= Date.now();
    this.json += json;
  }
  now = (): LiveAnswer => ({
    text: this.plain ? plainSoFar(this.json).trim() : replySoFar(this.json),
    thinking: this.thoughts
      .map((t) => t.trim())
      .filter(Boolean)
      .join('\n\n'),
    thinkingSeconds: Math.min(
      86_400,
      Math.round(((this.answeredAt ?? Date.now()) - this.startedAt) / 1000),
    ),
    ...(this.steps.length ? { steps: this.steps.slice(0, MAX_STEPS) } : {}),
    ...(this.steps.length > MAX_STEPS ? { now: this.steps.at(-1)! } : {}),
  });
}

/** The text of "reply" in JSON that is still being written. */
export function replySoFar(json: string): string {
  const m = /"reply"\s*:\s*"([^"\\]*(?:\\[\s\S][^"\\]*)*)/.exec(json);
  if (!m) return '';
  // An escape that has only half arrived is not text yet, nor is half of an emoji.
  const whole = m[1]!.replace(/\\u[0-9a-fA-F]{0,3}$/, '');
  try {
    return (JSON.parse(`"${whole}"`) as string).replace(/[\uD800-\uDBFF]$/, '');
  } catch {
    return '';
  }
}

/**
 * Text without the block for the program at its end, also while that is only half there. A link to a
 * file on the AI's own computer opens nothing for whoever reads it, and says where that person's
 * folders are: only its words stay.
 */
export const plainSoFar = (text: string): string =>
  text
    .replace(/\[([^\]\n]*)\]\(<?file:[^)\n]*(\)|$)/g, '$1')
    .replace(/(^|\n)[ \t]*```agentycs[\s\S]*$/, '$1')
    .replace(/(^|\n)[ \t]*`{1,3}(a(g(e(n(t(y(cs?)?)?)?)?)?)?)?$/, '$1');

const fitStep = (s: AnswerStep) => ({ ...s, text: redactedHead(s.text, 200) });

/** Within bounds and without credentials: the beginning of the answer, the end of the thinking. */
export const fit = (a: LiveAnswer): LiveAnswer => ({
  text: redactedHead(a.text, MAX_ANSWER),
  thinking: redactedTail(a.thinking, MAX_THINKING),
  thinkingSeconds: a.thinkingSeconds,
  // Cut only after credentials are out: half of one would not be recognized.
  ...(a.steps ? { steps: a.steps.map(fitStep) } : {}),
  ...(a.now ? { now: fitStep(a.now) } : {}),
});

/** The last word may be the first half of a credential, which nothing would recognize yet. */
const settled = (s: string) => redactSecrets(s).text.replace(/\S+$/, '');

/** The AI's own app shows text as it comes. One report is under way at a time, so a slow line sends fewer. */
const EVERY_MS = 150;

/**
 * Sends an answer as it grows: every 150 ms at most, one report at a time, always the newest.
 * A report that fails is not repeated and never harms the run.
 */
export function liveReporter(send: (a: LiveAnswer, seq: number) => Promise<boolean>) {
  let get: (() => LiveAnswer) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sending = false;
  let changed = false;
  let on = true;
  let seq = 0;
  const flush = async () => {
    timer = null;
    if (!on || !get) return;
    changed = false;
    sending = true;
    const a = get();
    on =
      (await send(fit({ ...a, text: settled(a.text), thinking: settled(a.thinking) }), ++seq).catch(
        () => true,
      )) && on;
    sending = false;
    if (changed) arm();
  };
  const arm = () => {
    timer ??= setTimeout(() => void flush(), EVERY_MS);
    timer.unref?.();
  };
  return {
    update(now: () => LiveAnswer) {
      get = now;
      changed = true;
      if (on && !sending) arm();
    },
    /** Everything there is, for the end of the run. Null when nothing came. */
    last: () => (get ? fit(get()) : null),
    stop() {
      on = false;
      if (timer) clearTimeout(timer);
    },
  };
}
