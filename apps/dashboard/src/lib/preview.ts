import type { ChatFile } from '@ycs/protocol';

/** How a file is shown beside the chat. Null: it can only be downloaded. */
export type View = 'image' | 'pdf' | 'page' | 'table' | 'prose' | 'code';

export function viewOf({ kind, name }: Pick<ChatFile, 'kind' | 'name'>): View | null {
  if (kind === 'image' || kind === 'pdf') return kind;
  if (kind !== 'text') return null;
  const end = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (end === 'html' || end === 'htm') return 'page';
  if (end === 'svg') return 'image';
  if (end === 'csv' || end === 'tsv') return 'table';
  return end === 'md' ? 'prose' : 'code';
}

export const MAX_ROWS = 500;
export const MAX_SHOWN = 200_000;

/** The beginning of a long text, and whether that is all of it. */
export const beginning = (text: string) => ({
  text: text.slice(0, MAX_SHOWN),
  whole: text.length <= MAX_SHOWN,
});

/** The first rows of a table. The separator is whichever the first line has most of. */
export function rowsOf(source: string): { rows: string[][]; whole: boolean } {
  const text = source.replace(/^\uFEFF/, '');
  const first = /^[^\n]*/.exec(text)![0];
  const count = (c: string) => first.split(c).length;
  const by = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (rows.length >= MAX_ROWS || i > MAX_SHOWN) return { rows, whole: false };
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === by) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      rows.push([...row, cell.replace(/\r$/, '')]);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return { rows, whole: true };
}

/**
 * A web page that an AI made, for a frame of its own. It may run its scripts and use what is in it,
 * and can reach nothing: not this page, not the sign-in, not the internet.
 */
export const framed = (html: string) =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'">${html}`;
