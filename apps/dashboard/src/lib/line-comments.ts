/**
 * What a person notes on single lines of an answer's changes, before they send all of it as one
 * message. It is kept in their browser until then: nothing of it is on the server, and no AI is asked
 * anything before they send it.
 */

export interface LineComment {
  /** The answer whose changes it is about. */
  runId: string;
  path: string;
  /** Its number in the file: after the change, or for a removed line before it. Null: not known. */
  line: number | null;
  removed: boolean;
  /** The line itself, without its sign. */
  quote: string;
  text: string;
}

export interface DiffLine {
  /** As the diff has it, with its sign. */
  text: string;
  /** Null: a head of the diff, which is no line of the file. */
  at: Pick<LineComment, 'line' | 'removed' | 'quote'> | null;
}

export const MAX_COMMENTS = 50;
export const MAX_COMMENT = 1_000;
const MAX_QUOTE = 300;
/** What one message may have. */
const MAX_MESSAGE = 10_000;

/** The lines of a unified diff, each with its number in the file where the diff says it. */
export function diffLines(diff: string): DiffLine[] {
  let before: number | null = null;
  let after: number | null = null;
  return diff.split('\n').map((text) => {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (head) {
      before = Number(head[1]);
      after = Number(head[2]);
      return { text, at: null };
    }
    // "\ No newline at end of file" is about the line above it.
    if (text.startsWith('\\')) return { text, at: null };
    const quote = text.slice(1);
    if (text.startsWith('-')) {
      const line = before;
      if (before !== null) before++;
      return { text, at: { line, removed: true, quote } };
    }
    const line = after;
    if (after !== null) after++;
    if (!text.startsWith('+') && before !== null) before++;
    return { text, at: { line, removed: false, quote } };
  });
}

type Place = Omit<LineComment, 'text'>;
export const sameLine = (a: Place, b: Place) =>
  a.runId === b.runId &&
  a.path === b.path &&
  a.line === b.line &&
  a.removed === b.removed &&
  a.quote === b.quote;

/** With this comment on its line. Without words it is taken away. */
export function withComment(all: LineComment[], c: LineComment): LineComment[] {
  const text = c.text.trim().slice(0, MAX_COMMENT);
  const at = all.findIndex((x) => sameLine(x, c));
  if (!text) return all.filter((_, i) => i !== at);
  const next = { ...c, text };
  if (at >= 0) return all.map((x, i) => (i === at ? next : x));
  return all.length < MAX_COMMENTS ? [...all, next] : all;
}

/** File by file in the order in which the first comment on each was made, and down the file. */
export function ordered(all: LineComment[]): LineComment[] {
  const paths = [...new Set(all.map((c) => c.path))];
  return paths.flatMap((p) =>
    all
      .filter((c) => c.path === p)
      .map((c, i) => ({ c, i }))
      .sort((a, b) => (a.c.line ?? Infinity) - (b.c.line ?? Infinity) || a.i - b.i)
      .map((x) => x.c),
  );
}

const short = (s: string) => (s.length > MAX_QUOTE ? `${s.slice(0, MAX_QUOTE - 1)}…` : s);

/**
 * All of them as one message, in that order. Every comment names its file and line, and quotes the line. Comments that do not
 * fit into one message any more are left out, and `left` says how many.
 */
export function commentsMessage(all: LineComment[]): { text: string; sent: number; left: number } {
  const inOrder = ordered(all);
  let text = `Comments on the changes:`;
  let sent = 0;
  for (const c of inOrder) {
    const where = [
      c.path,
      ...(c.line === null ? [] : [`line ${c.line}`]),
      ...(c.removed ? ['removed'] : []),
    ].join(', ');
    // One line each: a quote or a comment cannot begin a part of its own.
    const part = `\n\n${where}\n> ${short(c.quote.replace(/\s+$/, ''))}\n${c.text.replace(/\s*\n\s*/g, ' ')}`;
    if (text.length + part.length > MAX_MESSAGE) break;
    text += part;
    sent++;
  }
  return { text: sent ? text : '', sent, left: inOrder.length - sent };
}

export const storageKey = (me: string, chatId: string) => `ycs:line-comments:${me}:${chatId}`;

/** What was kept, read as what it must be: somebody else may have written there. */
export function kept(raw: string | null): LineComment[] {
  let all: unknown;
  try {
    all = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(all)) return [];
  return all
    .filter(
      (c): c is LineComment =>
        !!c &&
        typeof c.runId === 'string' &&
        typeof c.path === 'string' &&
        (c.line === null || Number.isInteger(c.line)) &&
        typeof c.removed === 'boolean' &&
        typeof c.quote === 'string' &&
        typeof c.text === 'string' &&
        !!c.text.trim(),
    )
    .slice(0, MAX_COMMENTS)
    .map(({ runId, path, line, removed, quote, text }) => ({
      ...{ runId, path, line, removed, quote },
      text: text.slice(0, MAX_COMMENT),
    }));
}
