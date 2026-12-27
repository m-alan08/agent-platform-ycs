/**
 * (1.15.0) The text of a document, for an AI that cannot open the document itself: Claude Code reads
 * no Word, Excel or PowerPoint file, and Codex no PDF. Runs on the person's own computer. The files
 * are untrusted: how much is unpacked is bounded while it is unpacked, and nothing in them is run.
 */
import type { FileKind } from '@ycs/protocol';
import { MAX_FILE_TEXT, officeText } from '../office';

export { MAX_FILE_TEXT };
const CUT = '\n[The rest is left out]';

/** `note` says why there is no text, or that some is missing. */
export type FileText = { text: string; note?: string };

const cut = (s: string): string => (s.length > MAX_FILE_TEXT ? s.slice(0, MAX_FILE_TEXT) + CUT : s);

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

/** Null for a kind that needs none. Never throws: a damaged file gives a note instead. */
export async function textOfFile(kind: FileKind, bytes: Uint8Array): Promise<FileText | null> {
  if (kind === 'image' || kind === 'text' || kind === 'other') return null;
  try {
    if (kind === 'pdf') return await pdfText(bytes);
    const read = officeText(kind, bytes);
    const text = cut(read.text);
    const { whole } = read;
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
