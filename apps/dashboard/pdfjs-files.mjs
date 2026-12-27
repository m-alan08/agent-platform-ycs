// Puts what draws a PDF where our own address serves it: its worker, and the fonts, letters and
// decoders that some PDFs need. Not the part that runs a PDF's scripts. Runs before dev and build.
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const from = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
const all = join(import.meta.dirname, 'public', 'pdfjs');
const to = join(all, version);
rmSync(all, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
cpSync(join(from, 'legacy/build/pdf.worker.min.mjs'), join(to, 'pdf.worker.min.mjs'));
cpSync(join(from, 'LICENSE'), join(to, 'LICENSE'));
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs'])
  cpSync(join(from, folder), join(to, folder), {
    recursive: true,
    filter: (path) => !/quickjs/i.test(path),
  });
