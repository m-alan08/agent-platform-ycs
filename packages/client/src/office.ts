/**
 * What is in a Word, Excel or PowerPoint file. For the worker, which gives an AI the text, and for
 * the browser, which shows it: nothing here needs a computer's own functions. The files are
 * untrusted: how much is unpacked is bounded while it is unpacked, and nothing in them is run.
 */
import { Unzip, UnzipInflate, strFromU8, zipSync } from 'fflate';

export const MAX_FILE_TEXT = 2_000_000;
const MAX_UNPACKED = 50_000_000;

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (_, d, h, name) => {
    if (name) return ENTITY[name as string]!;
    const n = d ? Number(d) : parseInt(h as string, 16);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });

/** A file that cannot be shown or read, with the reason in words for a person. */
export class Unreadable extends Error {}

/** What is in an archive, as far as that is a sensible size. */
export const unzipped = (bytes: Uint8Array) => unpack(bytes, /[^/]$/);

/** The parts of an office file that `want` names, until the bound is reached, and all their names. */
function unpack(
  bytes: Uint8Array,
  want: RegExp,
): { files: Map<string, Uint8Array>; names: Set<string>; whole: boolean } {
  const files = new Map<string, Uint8Array>();
  const names = new Set<string>();
  let room = MAX_UNPACKED;
  let whole = true;
  const unzip = new Unzip((f) => {
    names.add(f.name);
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
      files.set(f.name, all);
    };
    f.start();
  });
  unzip.register(UnzipInflate);
  // In small steps: a tiny file can unpack to a huge one, and this stops in time.
  const STEP = 16_384;
  for (let i = 0; i < bytes.length && whole; i += STEP)
    unzip.push(bytes.subarray(i, i + STEP), i + STEP >= bytes.length);
  return { files, names, whole };
}

const asText = (files: Map<string, Uint8Array>) =>
  new Map([...files].map(([n, b]) => [n, strFromU8(b)]));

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

function sharedText(xml = ''): string[] {
  const shared: string[] = [];
  let reading = false; // the reading aid of Japanese text is not the text
  for (const t of tags(xml)) {
    if (t.name === 'si' && t.opens) shared.push('');
    else if (t.name === 'rPh') reading = !t.ends;
    else if (t.name === 't' && t.opens && !reading) shared[shared.length - 1] += plain(t.text);
  }
  return shared;
}

interface Cell {
  text: string;
  /** What Excel calls it: `s` shared text, `b` yes or no, `n` or nothing a number. */
  type: string;
  /** Its place in the list of formats. */
  format: string;
  formula: string;
}
const EMPTY: Cell = { text: '', type: 'str', format: '', formula: '' };

function* rowsIn(xml: string, shared: string[]): Generator<Cell[]> {
  let cells: Cell[] = [];
  let cell = { ...EMPTY };
  for (const t of tags(xml)) {
    if (t.name === 'row') {
      if (t.opens) cells = [];
      if (t.ends) yield cells;
    } else if (t.name === 'c') {
      if (t.opens) {
        cell = { text: '', type: attr(t.attrs, 't'), format: attr(t.attrs, 's'), formula: '' };
        // Empty cells are not in the file: the letter says where this one stands.
        const col = /^[A-Z]{1,3}/.exec(attr(t.attrs, 'r'))?.[0];
        const at = col ? [...col].reduce((x, l) => x * 26 + l.charCodeAt(0) - 64, 0) - 1 : 0;
        while (cells.length < Math.min(at, MAX_COLUMNS)) cells.push(EMPTY);
      }
      if (t.ends && cells.length <= MAX_COLUMNS)
        cells.push(cell.type === 's' ? { ...cell, text: shared[Number(cell.text)] ?? '' } : cell);
    } else if ((t.name === 'v' || t.name === 't') && t.opens) cell.text += plain(t.text);
    else if (t.name === 'f' && t.opens) cell.formula += plain(t.text);
  }
}

const sheetFiles = (files: Map<string, string>) =>
  [...files.keys()].filter((n) => /^xl\/worksheets\//.test(n)).sort(byNumber);

function sheetText(files: Map<string, string>): string {
  const shared = sharedText(files.get('xl/sharedStrings.xml'));
  const names = [...tags(files.get('xl/workbook.xml') ?? '')]
    .filter((t) => t.name === 'sheet' && t.opens)
    .map((t) => attr(t.attrs, 'name'));
  let size = 0;
  const sheet = (xml: string) => {
    let out = '';
    for (const cells of rowsIn(xml, shared)) {
      const line = `${cells
        .map(({ text }) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text))
        .join(',')}\n`;
      out += line;
      if ((size += line.length) > MAX_FILE_TEXT) break;
    }
    return out;
  };
  return sheetFiles(files)
    .map((n, i) => `Sheet: ${names[i] || i + 1}\n${sheet(files.get(n)!)}`)
    .join('\n\n');
}

const OFFICE = {
  word: [/^word\/document\.xml$/, wordText],
  sheet: [/^xl\/(workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/, sheetText],
  slides: [/^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/, slidesText],
} as const;

/** Throws for a file that is not one. `whole`: nothing was left out while it was unpacked. */
export function officeText(
  kind: keyof typeof OFFICE,
  bytes: Uint8Array,
): { text: string; whole: boolean } {
  const [want, read] = OFFICE[kind];
  const { files, whole } = unpack(bytes, want);
  if (whole && !files.size) throw new Error('not such a file');
  const text = read(asText(files))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, whole };
}

// --- For the screen

const TOO_LARGE = 'It is too large to show here.';

/** What an office file unpacks to, or an error that says why it is not shown. */
function open(bytes: Uint8Array, want: RegExp) {
  // What a password locks is no longer a zip, but a container of an older kind.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Unreadable('It is locked with a password.');
  const opened = unpack(bytes, want);
  if ([...opened.names].some((n) => /vbaProject\.bin$/i.test(n)))
    throw new Unreadable('It has macros, so it is not shown here.');
  if (opened.whole && !opened.files.size) throw new Error('not such a file');
  return opened;
}

/** The parts that `main` lists, in its order, with the attributes that it gives them. */
function listed(files: Map<string, string>, main: string, tag: string) {
  const [folder, file] = main.split('/') as [string, string];
  const targets = new Map(
    [...tags(files.get(`${folder}/_rels/${file}.rels`) ?? '')]
      .filter((t) => t.name === 'Relationship')
      .map((t) => [attr(t.attrs, 'Id'), attr(t.attrs, 'Target')]),
  );
  return [...tags(files.get(main) ?? '')]
    .filter((t) => t.name === tag && t.opens)
    .flatMap((t) => {
      const to = targets.get(attr(t.attrs, 'r:id'));
      const path = to?.startsWith('/') ? to.slice(1) : `${folder}/${to}`;
      return files.has(path) ? [{ path, attrs: t.attrs }] : [];
    });
}

type Format = 'date' | 'share' | undefined;
function formatsIn(xml = ''): Format[] {
  const own = new Map<string, string>();
  const out: Format[] = [];
  let inside = false;
  for (const t of tags(xml)) {
    if (t.name === 'numFmt') own.set(attr(t.attrs, 'numFmtId'), attr(t.attrs, 'formatCode'));
    else if (t.name === 'cellXfs') inside = !t.ends;
    else if (t.name === 'xf' && t.opens && inside) {
      const id = attr(t.attrs, 'numFmtId');
      // Words and colours in a format are no signs of it.
      const code = (own.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      const n = Number(id);
      if ((n >= 14 && n <= 22) || (n >= 45 && n <= 47) || /[dmyhs]/i.test(code)) out.push('date');
      else out.push(n === 9 || n === 10 || code.includes('%') ? 'share' : undefined);
    }
  }
  return out;
}

function shownAs(c: Cell, formats: Format[], from1904: boolean): string {
  // A sheet that a program wrote often has formulas that nothing has worked out yet.
  if (!c.text) return c.formula && `=${c.formula}`;
  if (c.type === 'b') return c.text === '1' ? 'TRUE' : 'FALSE';
  if (c.type && c.type !== 'n') return c.text;
  const n = Number(c.text);
  if (!Number.isFinite(n)) return c.text;
  const format = formats[Number(c.format)];
  if (format === 'share') return `${Number((n * 100).toFixed(2))}%`;
  // Day 1 is 1900-01-01, and Excel counts a 29 February 1900 that never was.
  const days = from1904 ? n + 1462 : n < 60 ? n + 1 : n;
  if (format !== 'date' || n < 0 || days > 2_958_466) return String(Number(n.toPrecision(12)));
  const at = new Date(Math.round((days - 25_569) * 86_400) * 1000).toISOString();
  if (n < 1) return at.slice(11, 16);
  return Number.isInteger(n) ? at.slice(0, 10) : at.slice(0, 16).replace('T', ' ');
}

export interface ShownSheet {
  name: string;
  rows: string[][];
  whole: boolean;
}
/** More are not looked at. */
const MAX_SHEETS = 50;
const MAX_SHOWN_COLUMNS = 50;

/** The first rows of each sheet, as Excel would show them as far as that is simple. */
export function sheetsOf(bytes: Uint8Array, maxRows: number): ShownSheet[] {
  const opened = open(
    bytes,
    /^xl\/(workbook|sharedStrings|styles|worksheets\/[^/]+)\.xml$|^xl\/_rels\/workbook\.xml\.rels$/,
  );
  const files = asText(opened.files);
  const shared = sharedText(files.get('xl/sharedStrings.xml'));
  const formats = formatsIn(files.get('xl/styles.xml'));
  const from1904 = /<workbookPr[^>]*\sdate1904="(1|true)"/.test(files.get('xl/workbook.xml') ?? '');
  const inOrder = listed(files, 'xl/workbook.xml', 'sheet').map((s) => ({
    path: s.path,
    name: attr(s.attrs, 'name'),
  }));
  const all = inOrder.length
    ? inOrder
    : sheetFiles(files).map((path, i) => ({ path, name: `Sheet ${i + 1}` }));
  if (!all.length) {
    if (opened.whole) throw new Error('no sheets');
    throw new Unreadable(TOO_LARGE);
  }
  return all.slice(0, MAX_SHEETS).map(({ path, name }) => {
    const rows: string[][] = [];
    let whole = opened.whole;
    for (const cells of rowsIn(files.get(path)!, shared)) {
      if (rows.length >= maxRows) {
        whole = false;
        break;
      }
      if (cells.length > MAX_SHOWN_COLUMNS) whole = false;
      rows.push(cells.slice(0, MAX_SHOWN_COLUMNS).map((c) => shownAs(c, formats, from1904)));
    }
    return { name, rows, whole };
  });
}

/** The text of each slide, in the order in which they are shown. */
export function slidesOf(bytes: Uint8Array): { slides: string[]; whole: boolean } {
  const opened = open(
    bytes,
    /^ppt\/(presentation|slides\/slide\d+)\.xml$|^ppt\/_rels\/presentation\.xml\.rels$/,
  );
  const files = asText(opened.files);
  const inOrder = listed(files, 'ppt/presentation.xml', 'p:sldId').map((s) => s.path);
  const all = inOrder.length
    ? inOrder
    : [...files.keys()].filter((n) => /^ppt\/slides\//.test(n)).sort(byNumber);
  if (!all.length) {
    if (opened.whole) throw new Error('no slides');
    throw new Unreadable(TOO_LARGE);
  }
  return {
    slides: all.map((n) => paragraphs(files.get(n)!, 'a').trim()),
    whole: opened.whole,
  };
}

/** Longer than this, laying it out would hold up the page. */
const MAX_WORD_XML = 5_000_000;

/**
 * A Word file packed anew with only what was measured here: the program that lays it out unpacks
 * without a bound.
 */
export function boundedWord(bytes: Uint8Array): Uint8Array {
  const { files, whole } = open(bytes, /[^/]$/);
  const xml = [...files].reduce(
    (n, [name, b]) => n + (/\.(xml|rels)$/i.test(name) ? b.length : 0),
    0,
  );
  if (!whole || xml > MAX_WORD_XML) throw new Unreadable(TOO_LARGE);
  if (!files.has('word/document.xml')) throw new Error('not a Word file');
  return zipSync(Object.fromEntries(files), { level: 0 });
}
