/**
 * (1.15.0) The text of a document, for an AI that cannot open the document itself: Claude Code reads
 * no Word, Excel or PowerPoint file, and Codex no PDF. Runs on the person's own computer. The files
 * are untrusted: how much is unpacked is bounded while it is unpacked, and nothing in them is run.
 */
import { Unzip, UnzipInflate, strFromU8 } from 'fflate';
import type { FileKind } from '@ycs/protocol';

export const MAX_FILE_TEXT = 2_000_000;
const MAX_UNPACKED = 50_000_000;
const CUT = '\n[The rest is left out]';

/** `note` says why there is no text, or that some is missing. */
export type FileText = { text: string; note?: string };

const cut = (s: string): string => (s.length > MAX_FILE_TEXT ? s.slice(0, MAX_FILE_TEXT) + CUT : s);

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (_, d, h, name) => {
    if (name) return ENTITY[name as string]!;
    const n = d ? Number(d) : parseInt(h as string, 16);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });

/** The parts of an office file that `want` names, as text, until the bound is reached. */
function parts(bytes: Uint8Array, want: RegExp): { files: Map<string, string>; whole: boolean } {
  const files = new Map<string, string>();
  let room = MAX_UNPACKED;
  let whole = true;
  const unzip = new Unzip((f) => {
    if (!want.test(f.name) || files.has(f.name)) return;
    const chunks: Uint8Array[] = [];
    f.ondata = (err, chunk, final) => {
      if (err) throw err;
      room -= chunk.length;
      if (room < 0) {
        whole = false;
        return;
      }
      chunks.push(chunk);
      if (!final) return;
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        all.set(c, at);
        at += c.length;
      }
      files.set(f.name, strFromU8(all));
    };
    f.start();
  });
  unzip.register(UnzipInflate);
  // In small steps: a tiny file can unpack to a huge one, and this stops in time.
  const STEP = 16_384;
  for (let i = 0; i < bytes.length && whole; i += STEP)
    unzip.push(bytes.subarray(i, i + STEP), i + STEP >= bytes.length);
  return { files, whole };
}

interface Tag {
  name: string;
  attrs: string;
  /** `<x>` opens, `</x>` ends, `<x/>` does both. */
  opens: boolean;
  ends: boolean;
  /** What stands between it and the next one. */
  text: string;
}
/** Every tag in order, in one pass: a hostile file costs no more time than its length. */
function* tags(xml: string): Generator<Tag> {
  for (const m of xml.matchAll(/<(\/?)([\w:]+)([^<>]*)>([^<]*)/g)) {
    const alone = m[3]!.endsWith('/');
    yield {
      name: m[2]!,
      attrs: m[3]!,
      opens: !m[1],
      ends: !!m[1] || alone,
      text: alone || m[1] ? '' : m[4]!,
    };
  }
}
const attr = (attrs: string, name: string) =>
  plain(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1] ?? '');

/** Paragraphs as lines. In Word a table row is one line, with its cells side by side. */
function paragraphs(xml: string, p: 'w' | 'a'): string {
  let out = '';
  let row = 0;
  for (const t of tags(xml)) {
    if (t.name === `${p}:t` && t.opens) out += plain(t.text);
    else if (t.name === `${p}:tab` && t.opens) out += '\t';
    else if ((t.name === `${p}:br` || t.name === `${p}:cr`) && t.opens) out += row ? ' ' : '\n';
    else if (t.name === 'w:tr' && t.opens !== t.ends) {
      row += t.opens ? 1 : -1;
      if (t.ends) out += '\n';
    } else if (t.name === 'w:tc' && t.ends) out += '| ';
    else if (t.name === `${p}:p` && t.ends) out += row ? ' ' : '\n';
  }
  return out;
}

const wordText = (files: Map<string, string>) =>
  paragraphs(files.get('word/document.xml') ?? '', 'w');

const byNumber = (a: string, b: string) =>
  Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]);

function slidesText(files: Map<string, string>): string {
  const read = (name: string) => paragraphs(files.get(name) ?? '', 'a').trim();
  return [...files.keys()]
    .filter((n) => /^ppt\/slides\//.test(n))
    .sort(byNumber)
    .map((n, i) => {
      const notes = read(n.replace('slides/slide', 'notesSlides/notesSlide'));
      return `Slide ${i + 1}\n${read(n)}${notes ? `\nNotes: ${notes}` : ''}`;
    })
    .join('\n\n');
}

const MAX_COLUMNS = 500;

function sheetText(files: Map<string, string>): string {
  const shared: string[] = [];
  let reading = false; // the reading aid of Japanese text is not the text
  for (const t of tags(files.get('xl/sharedStrings.xml') ?? '')) {
    if (t.name === 'si' && t.opens) shared.push('');
    else if (t.name === 'rPh') reading = !t.ends;
    else if (t.name === 't' && t.opens && !reading) shared[shared.length - 1] += plain(t.text);
  }
  const names = [...tags(files.get('xl/workbook.xml') ?? '')]
    .filter((t) => t.name === 'sheet' && t.opens)
    .map((t) => attr(t.attrs, 'name'));
  let size = 0;
  const sheet = (xml: string) => {
    let out = '';
    let cells: string[] = [];
    let type = '';
    let value = '';
    for (const t of tags(xml)) {
      if (t.name === 'row') {
        if (t.opens) cells = [];
        if (!t.ends) continue;
        const line = `${cells.join(',')}\n`;
        out += line;
        if ((size += line.length) > MAX_FILE_TEXT) break;
      } else if (t.name === 'c') {
        if (t.opens) {
          type = attr(t.attrs, 't');
          value = '';
          // Empty cells are not in the file: the letter says where this one stands.
          const col = /^[A-Z]{1,3}/.exec(attr(t.attrs, 'r'))?.[0];
          const at = col ? [...col].reduce((x, l) => x * 26 + l.charCodeAt(0) - 64, 0) - 1 : 0;
          while (cells.length < Math.min(at, MAX_COLUMNS)) cells.push('');
        }
        if (t.ends && cells.length <= MAX_COLUMNS) {
          const text = type === 's' ? (shared[Number(value)] ?? '') : value;
          cells.push(/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
        }
      } else if ((t.name === 'v' || t.name === 't') && t.opens) value += plain(t.text);
    }
    return out;
  };
  return [...files.keys()]
    .filter((n) => /^xl\/worksheets\//.test(n))
    .sort(byNumber)
    .map((n, i) => `Sheet: ${names[i] || i + 1}\n${sheet(files.get(n)!)}`)
    .join('\n\n');
}

async function pdfText(bytes: Uint8Array): Promise<FileText> {
  // Loaded only when there is a PDF.
  const { getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const out: string[] = [];
  let size = 0;
  let any = false;
  try {
    for (let i = 1; i <= doc.numPages && size < MAX_FILE_TEXT; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      const text = items
        .map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim();
      page.cleanup();
      any ||= !!text;
      size += text.length;
      out.push(`Page ${i}\n${text}`);
    }
  } finally {
    await doc.loadingTask.destroy();
  }
  return any
    ? { text: cut(out.join('\n\n')) }
    : { text: '', note: 'It has no text, probably because it was scanned.' };
}

const OFFICE = {
  word: [/^word\/document\.xml$/, wordText],
  sheet: [/^xl\/(workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/, sheetText],
  slides: [/^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/, slidesText],
} as const;

/** Null for a kind that needs none. Never throws: a damaged file gives a note instead. */
export async function textOfFile(kind: FileKind, bytes: Uint8Array): Promise<FileText | null> {
  if (kind === 'image' || kind === 'text') return null;
  try {
    if (kind === 'pdf') return await pdfText(bytes);
    const [want, read] = OFFICE[kind];
    const { files, whole } = parts(bytes, want);
    if (whole && !files.size) throw new Error('not such a file');
    const text = cut(
      read(files)
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    );
    if (!whole) return { text, note: 'It is too large, so some of it is missing.' };
    return text ? { text } : { text, note: 'It has no text.' };
  } catch (e) {
    return {
      text: '',
      note:
        (e as Error).name === 'PasswordException'
          ? 'It is locked with a password.'
          : 'It is damaged or cannot be read.',
    };
  }
}
