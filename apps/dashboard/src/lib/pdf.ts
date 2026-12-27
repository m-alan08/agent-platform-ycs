import type * as Library from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist';

type Lib = typeof Library;
let library: Promise<Lib> | undefined;

/** Loaded only when there is a PDF. This build also runs in the browsers of older phones. */
const load = () =>
  (library ??= import('pdfjs-dist/legacy/build/pdf.min.mjs').then(
    (lib: Lib) => {
      lib.GlobalWorkerOptions.workerSrc = `${at(lib)}pdf.worker.min.mjs`;
      return lib;
    },
    (e: unknown) => {
      library = undefined;
      throw e;
    },
  ));
/** Where `pdfjs-files.mjs` puts what it needs: always from our own address. */
const at = (lib: Lib) => `/pdfjs/${lib.version}/`;

export interface OpenPdf {
  doc: PDFDocumentProxy;
  lib: Lib;
  close: () => void;
}

/** It only gets the contents, never an address, and the part that runs scripts is not there. */
export async function openPdf(blob: Blob): Promise<OpenPdf> {
  const lib = await load();
  const task = lib.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    cMapUrl: `${at(lib)}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${at(lib)}standard_fonts/`,
    wasmUrl: `${at(lib)}wasm/`,
    iccUrl: `${at(lib)}iccs/`,
    enableXfa: false,
    maxImageSize: 100_000_000,
    verbosity: 0,
  });
  const close = () => void task.destroy().catch(() => {});
  try {
    return { doc: await task.promise, lib, close };
  } catch (e) {
    close();
    throw e;
  }
}

/** Phones draw nothing at all on a larger one. */
const MAX_PIXELS = 12_000_000;

/** Draws a page as wide as `width`, down to `height` when only its beginning is wanted. */
export function drawPage(
  page: PDFPageProxy,
  width: number,
  height = Infinity,
): { canvas: HTMLCanvasElement; view: PageViewport; task: RenderTask } {
  const view = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  const shown = Math.min(view.height, height);
  const sharp = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (width * shown)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width * sharp));
  canvas.height = Math.max(1, Math.floor(shown * sharp));
  canvas.style.cssText = `display:block;width:${width}px;height:${shown}px`;
  const task = page.render({ canvas, viewport: view, transform: [sharp, 0, 0, sharp, 0, 0] });
  return { canvas, view, task };
}
