'use client';

import { sheetsOf, slidesOf } from '@ycs/client/office';
import type { ChatFile } from '@ycs/protocol';
import { useId, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { MAX_ROWS, beginning, framed, rowsOf, viewOf, whyNot } from '@/lib/preview';
import { wordPage } from '@/lib/word';
import { PdfPages } from './pdf';
import { Prose } from './prose';
import { Skeleton } from './skeleton';
import { useRead, useSize, useUrl } from './use-contents';

interface Shown {
  blob: Blob;
  file: ChatFile;
  onSave: () => void;
}

/** All of a file, beside the chat. */
export function FileView({ blob, file, onSave }: Shown) {
  const view = viewOf(file);
  const [error, setError] = useState<unknown>(null);
  if (error) return <NotShown error={error} onSave={onSave} />;
  if (view === 'pdf') return <PdfPages blob={blob} onFail={setError} />;
  if (view === 'image') return <Picture blob={blob} file={file} onFail={setError} />;
  if (view === 'video' || view === 'sound')
    return <Plays blob={blob} file={file} onFail={setError} />;
  if (view === 'none')
    return (
      <More onSave={onSave} label="Download">
        This file has no preview.
      </More>
    );
  if (view === 'word') return <Word blob={blob} file={file} onSave={onSave} />;
  if (view === 'sheet') return <Sheets blob={blob} onSave={onSave} />;
  if (view === 'slides') return <Slides blob={blob} onSave={onSave} />;
  return <Written blob={blob} file={file} onSave={onSave} />;
}

export const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
export const imageType = (file: ChatFile) => (file.kind === 'text' ? 'image/svg+xml' : file.type);

const Waiting = () => <Skeleton shape="lines" rows={6} className="p-5" />;

const NotShown = ({ error, onSave }: { error: unknown; onSave: () => void }) => (
  <div role="status">
    <More onSave={onSave} label="Download">
      {whyNot(error)}
    </More>
  </div>
);

function Plays({ blob, file, onFail }: Omit<Shown, 'onSave'> & { onFail: (e: unknown) => void }) {
  const url = useUrl(blob, file.type);
  const failed = () => onFail(new Error('it does not play'));
  if (!url) return null;
  return file.type.startsWith('video/') ? (
    <video src={url} controls playsInline onError={failed} className="max-h-full w-full bg-black" />
  ) : (
    <audio src={url} controls onError={failed} className="m-5 w-[calc(100%-2.5rem)]" />
  );
}

function Picture({
  blob,
  file,
  onFail,
}: {
  blob: Blob;
  file: ChatFile;
  onFail: (e: unknown) => void;
}) {
  const url = useUrl(blob, imageType(file));
  // As a picture, not as a page: what is drawn in an SVG shows, and its scripts never run.
  return (
    url && (
      <img
        src={url}
        alt={file.name}
        onError={() => onFail(new Error('no picture'))}
        className="mx-auto max-w-full p-5"
      />
    )
  );
}

function Word({ blob, file, onSave }: Shown) {
  const page = useRead(blob, (b) => wordPage(b));
  if (!page) return <Waiting />;
  if ('error' in page) return <NotShown error={page.error} onSave={onSave} />;
  return <StillPage title={file.name} {...page.ok} />;
}

/**
 * A page that is only looked at: no script, no origin, nothing loaded. As wide as it was made, and
 * made smaller where there is less room.
 */
export function StillPage({
  title,
  html,
  width,
  hidden,
}: {
  title: string;
  html: string;
  width: number;
  /** Only a picture of something that has its name elsewhere. */
  hidden?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const room = useSize(box);
  const scale = Math.min(1, room.width / width);
  return (
    <div ref={box} className="size-full overflow-hidden bg-white">
      {scale > 0 && (
        <iframe
          title={hidden ? undefined : title}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={framed(html, false)}
          tabIndex={hidden ? -1 : undefined}
          scrolling={hidden ? 'no' : undefined}
          style={{
            width: room.width / scale,
            height: room.height / scale,
            transform: `scale(${scale})`,
          }}
          className={cx('block origin-top-left', hidden && 'pointer-events-none')}
        />
      )}
    </div>
  );
}

function Sheets({ blob, onSave }: Omit<Shown, 'file'>) {
  const book = useRead(blob, async (b) => sheetsOf(await bytesOf(b), MAX_ROWS));
  const [at, setAt] = useState(0);
  const id = useId();
  const tabs = useRef<HTMLDivElement>(null);
  if (!book) return <Waiting />;
  if ('error' in book) return <NotShown error={book.error} onSave={onSave} />;
  const sheets = book.ok;
  const sheet = sheets[at] ?? sheets[0]!;
  const go = (to: number) => {
    const n = (to + sheets.length) % sheets.length;
    setAt(n);
    tabs.current?.querySelectorAll<HTMLElement>('[role=tab]')[n]?.focus();
  };
  return (
    <div className="flex h-full flex-col">
      {sheets.length > 1 && (
        <div
          ref={tabs}
          role="tablist"
          aria-label="Sheets"
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') go(at + 1);
            if (e.key === 'ArrowLeft') go(at - 1);
          }}
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2 py-1.5"
        >
          {sheets.map((s, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              id={`${id}-${i}`}
              aria-selected={i === at}
              aria-controls={`${id}-panel`}
              tabIndex={i === at ? 0 : -1}
              onClick={() => setAt(i)}
              className={cx(
                'h-8 max-w-48 shrink-0 truncate rounded-md px-2.5 text-[13px] focus-visible:outline-2 focus-visible:outline-fg',
                i === at ? 'bg-raised font-medium' : 'text-muted hover:text-fg',
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div
        key={at}
        id={`${id}-panel`}
        tabIndex={0}
        {...(sheets.length > 1
          ? { role: 'tabpanel', 'aria-labelledby': `${id}-${at}` }
          : { role: 'region', 'aria-label': sheet.name })}
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fg"
      >
        {sheet.rows.length ? (
          <Table rows={sheet.rows} />
        ) : (
          <p className="p-5 text-[13px] text-muted">This sheet is empty.</p>
        )}
        {!sheet.whole && <More onSave={onSave} />}
      </div>
    </div>
  );
}

function Slides({ blob, onSave }: Omit<Shown, 'file'>) {
  const deck = useRead(blob, async (b) => slidesOf(await bytesOf(b)));
  if (!deck) return <Waiting />;
  if ('error' in deck) return <NotShown error={deck.error} onSave={onSave} />;
  return (
    <>
      <ol className="space-y-3 p-5">
        {deck.ok.slides.map((text, i) => (
          <li key={i} className="rounded-xl border border-line px-5 py-4">
            <p className="mb-2 text-xs text-muted">Slide {i + 1}</p>
            <SlideText text={text} />
          </li>
        ))}
      </ol>
      <More onSave={onSave} label="Download for the layout" />
    </>
  );
}

/** The first line of a slide is nearly always its title. */
export function SlideText({ text }: { text: string }) {
  const [title, ...rest] = text.split('\n');
  return (
    <div dir="auto" className="text-[15px] leading-relaxed break-words">
      {title ? (
        <p className="font-semibold">{title}</p>
      ) : (
        <p className="text-[13px] text-muted">No text</p>
      )}
      {rest.length > 0 && <p className="mt-1 whitespace-pre-wrap">{rest.join('\n')}</p>}
    </div>
  );
}

function Written({ blob, file, onSave }: Shown) {
  const read = useRead(blob, (b) => b.text());
  const view = viewOf(file);
  if (!read) return null;
  if ('error' in read) return <NotShown error={read.error} onSave={onSave} />;
  const text = read.ok;
  if (view === 'page')
    return (
      <iframe
        title={file.name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={framed(text)}
        className="block size-full bg-white"
      />
    );
  if (view === 'table') {
    const { rows, whole } = rowsOf(text);
    return (
      <>
        <Table rows={rows} />
        {!whole && <More onSave={onSave} />}
      </>
    );
  }
  const shown = beginning(text);
  return (
    <>
      {view === 'prose' ? (
        <div className="px-6 py-5 text-[15px] leading-[1.65]">
          <Prose text={shown.text} />
        </div>
      ) : (
        <pre
          dir="ltr"
          className="p-5 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap"
        >
          {shown.text}
        </pre>
      )}
      {!shown.whole && <More onSave={onSave} />}
    </>
  );
}

export function Table({ rows: [head, ...rest] }: { rows: string[][] }) {
  return (
    <table className="w-max min-w-full border-separate border-spacing-0 text-[13px]">
      <thead>
        <tr>
          {head?.map((c, i) => (
            <th
              key={i}
              scope="col"
              className="sticky top-0 max-w-80 truncate border-b border-line-strong bg-bg px-3 py-2 text-start font-medium"
            >
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rest.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j} title={c} className="max-w-80 truncate border-b border-line px-3 py-1.5">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function More({
  children,
  label = 'Download to see all',
  onSave,
}: {
  children?: React.ReactNode;
  label?: string;
  onSave: () => void;
}) {
  return (
    <p className="p-5 text-[13px] text-muted">
      {children}{' '}
      <button
        type="button"
        onClick={onSave}
        className="text-fg underline focus-visible:outline-2 focus-visible:outline-fg"
      >
        {label}
      </button>
    </p>
  );
}
