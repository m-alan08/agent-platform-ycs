import { boundedWord } from '@ycs/client/office';
import { safeUrl } from './chat-text';

/** In CSS pixels: a sheet of letter paper, when the file does not say. */
const PAPER = 816;

/** The marks of lists in Word are letters of fonts that phones and Linux do not have. */
const MARKS: Record<string, string> = {
  '\uf0b7': '•',
  '\uf0a7': '▪',
  '\uf0a8': '▫',
  '\uf0d8': '➤',
  '\uf0fc': '✓',
  '\uf076': '❖',
};

/**
 * A Word file as a page, for a frame that runs no script and can load nothing. It is built from an
 * untrusted file, so it is never put into our own page. `first`: only as much as its first page.
 */
export async function wordPage(
  blob: Blob,
  first = false,
): Promise<{ html: string; width: number }> {
  const file = boundedWord(new Uint8Array(await blob.arrayBuffer()));
  const { parseAsync, renderDocument } = await import('docx-preview');
  const options = {
    inWrapper: false,
    // Its frame has no origin, so an address of ours would show nothing there.
    useBase64URL: true,
    // Whole web pages inside the document.
    renderAltChunks: false,
    ignoreLastRenderedPageBreak: false,
  };
  const nodes = await renderDocument(await parseAsync(file, options), options);
  // Parsed without a window: nothing in it is loaded or run while it is looked through.
  const out = document.implementation.createHTMLDocument('').body;
  out.append(...nodes);
  const pages = [...out.querySelectorAll<HTMLElement>('section')];
  if (!pages.length) throw new Error('no page');
  if (first) pages.slice(1).forEach((p) => p.remove());
  out.querySelectorAll('script,iframe,object,embed,link,meta,base').forEach((e) => e.remove());
  for (const a of out.querySelectorAll('a')) {
    const to = a.getAttribute('href') ?? '';
    if (to.startsWith('#')) continue; // a place in the document
    a.removeAttribute('href');
    if (safeUrl(to)) a.title = to;
  }
  const points = parseFloat(pages[0]!.style.width);
  const width = points > 0 ? Math.min(Math.max((points * 96) / 72, 300), 2400) : PAPER;
  return {
    width,
    html: `<style>:root{color-scheme:light;background:#fff}body{margin:0}section+section{border-top:1px solid #ddd}</style>${out.innerHTML.replace(/[\uf000-\uf0ff]/g, (c) => MARKS[c] ?? c)}`,
  };
}
