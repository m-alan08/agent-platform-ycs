'use client';

import type { PDFPageProxy } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import { safeUrl } from '@/lib/chat-text';
import { type OpenPdf, drawPage, openPdf } from '@/lib/pdf';
import { Skeleton } from './skeleton';
import { useNear, useSize } from './use-contents';

/** All pages of a PDF under each other. Each is drawn when it comes near, and only then. */
export function PdfPages({ blob, onFail }: { blob: Blob; onFail: (e: unknown) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { width } = useSize(box);
  const [pdf, setPdf] = useState<(OpenPdf & { shape: number }) | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    let gone = false;
    let close = () => {};
    void (async () => {
      try {
        const opened = await openPdf(blob);
        close = opened.close;
        if (gone) return close();
        const { width: w, height: h } = (await opened.doc.getPage(1)).getViewport({ scale: 1 });
        if (!gone) setPdf({ ...opened, shape: h / w });
      } catch (e) {
        if (!gone) fail.current(e);
      }
    })();
    return () => {
      gone = true;
      close();
    };
  }, [blob]);
  const wide = Math.floor(Math.min(width, 1100));
  return (
    <div ref={box} className="space-y-3 p-3">
      {!pdf && <Skeleton shape="lines" rows={6} />}
      {pdf &&
        wide > 0 &&
        Array.from({ length: pdf.doc.numPages }, (_, i) => (
          <PdfPage key={i} pdf={pdf} n={i + 1} width={wide} shape={pdf.shape} />
        ))}
    </div>
  );
}

interface PageLink {
  url: string;
  style: React.CSSProperties;
}

function PdfPage({
  pdf,
  n,
  width,
  shape,
}: {
  pdf: OpenPdf;
  n: number;
  width: number;
  /** Height for its width, of the first page: a guess until this one is read. */
  shape: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef<HTMLDivElement>(null);
  const near = useNear(box, { margin: '800px 0px' });
  const [own, setOwn] = useState(shape);
  const [links, setLinks] = useState<PageLink[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!near) return;
    const place = drawn.current!;
    let gone = false;
    let page: PDFPageProxy | undefined;
    let stop = () => {};
    void (async () => {
      try {
        page = await pdf.doc.getPage(n);
        if (gone) return;
        const { canvas, view, task } = drawPage(page, width);
        setOwn(view.height / view.width);
        const words = document.createElement('div');
        words.className = 'pdf-words';
        words.style.setProperty('--total-scale-factor', String(view.scale));
        const layer = new pdf.lib.TextLayer({
          textContentSource: page.streamTextContent(),
          container: words,
          viewport: view,
        });
        stop = () => {
          task.cancel();
          layer.cancel();
        };
        // It can be read and selected without its words; it cannot be read without its picture.
        layer.render().catch(() => {});
        await task.promise;
        if (gone) return;
        canvas.setAttribute('aria-hidden', 'true');
        place.replaceChildren(canvas, words);
        const found = (await page.getAnnotations()) as Array<{
          subtype?: string;
          url?: string;
          rect: number[];
        }>;
        if (gone) return;
        setLinks(
          found.flatMap(({ subtype, url, rect }) => {
            // Places inside the document stay without a link: ours are the only addresses here.
            if (subtype !== 'Link' || !url || !safeUrl(url)) return [];
            const [x1, y1] = view.convertToViewportPoint(rect[0]!, rect[1]!) as number[];
            const [x2, y2] = view.convertToViewportPoint(rect[2]!, rect[3]!) as number[];
            const share = (a: number, of: number) => `${(a / of) * 100}%`;
            return [
              {
                url,
                style: {
                  left: share(Math.min(x1!, x2!), view.width),
                  top: share(Math.min(y1!, y2!), view.height),
                  width: share(Math.abs(x2! - x1!), view.width),
                  height: share(Math.abs(y2! - y1!), view.height),
                },
              },
            ];
          }),
        );
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      stop();
      // Many large pages at once are more than a phone can hold.
      place.replaceChildren();
      setLinks([]);
      page?.cleanup();
    };
  }, [near, n, width, pdf]);
  return (
    <div
      ref={box}
      role="group"
      aria-label={`Page ${n}`}
      style={{ width, height: Math.floor(width * own) }}
      className="relative mx-auto overflow-hidden bg-white shadow-sm ring-1 ring-line"
    >
      <div ref={drawn} />
      {failed && <p className="p-5 text-[13px] text-[#66665f]">This page cannot be shown.</p>}
      {links.map((l, i) => (
        <a
          key={i}
          href={l.url}
          title={l.url}
          aria-label={l.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          referrerPolicy="no-referrer"
          style={l.style}
          className="absolute focus-visible:outline-2 focus-visible:outline-[#1c1c1a]"
        />
      ))}
    </div>
  );
}
