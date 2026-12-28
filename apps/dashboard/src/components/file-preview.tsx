'use client';

import { sheetsOf, slidesOf } from '@ycs/client/office';
import type { ChatFile } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { atMost } from '@/lib/contents';
import { cx } from '@/lib/format';
import { download } from '@/lib/files';
import { drawPage, openPdf } from '@/lib/pdf';
import { rowsOf, viewOf, whyNot } from '@/lib/preview';
import { wordPage } from '@/lib/word';
import { SlideText, StillPage, bytesOf, imageType } from './file-view';
import { usePreview } from './preview';
import { Prose } from './prose';
import { useContents, useNear, useRead, useSize, useUrl } from './use-contents';

/** PDFs and office files are work: a chat with many of them stays quick. */
const inTurn = atMost(2);

/**
 * The room of a file in the chat, with its name. The same for every file and from the start, so that
 * nothing moves when the file arrives. Of spans, because it stands inside text.
 */
export function FileRoom({ name, children }: { name: string; children?: React.ReactNode }) {
  return (
    <span className="relative flex h-60 w-80 max-w-full flex-col overflow-hidden rounded-xl border border-line bg-panel text-start align-top text-ui leading-normal hover:border-line-strong">
      <span className="relative block min-h-0 flex-1 overflow-hidden bg-raised/50">{children}</span>
      <span className="flex h-10 shrink-0 items-center border-t border-line px-3">
        <bdi className="truncate">{name}</bdi>
      </span>
    </span>
  );
}

/** The beginning of a file. A click opens all of it beside the chat. */
export function FilePreview({ file }: { file: ChatFile }) {
  const view = viewOf(file);
  return view === 'none' || view === 'sound' ? (
    <NoBeginning file={file} plays={view === 'sound'} />
  ) : (
    <WithBeginning file={file} />
  );
}

/** A sound opens beside the chat. An archive and the like can only be downloaded. */
function NoBeginning({ file, plays }: { file: ChatFile; plays: boolean }) {
  const open = usePreview();
  const [failed, setFailed] = useState(false);
  return (
    <span className="block w-80 max-w-full text-ui">
      <button
        type="button"
        aria-label={`${plays ? 'Open' : 'Download'} ${file.name}`}
        title={file.name}
        onClick={() => {
          setFailed(false);
          if (plays) open(file);
          else download(file).catch(() => setFailed(true));
        }}
        className="flex h-10 w-full items-center gap-2 rounded-xl border border-line bg-panel px-3 text-start hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden
          className="size-4 shrink-0 fill-none stroke-current stroke-2 text-muted"
        >
          <path d={plays ? 'M8 5v14l11-7z' : 'M12 4v11M7 11l5 5 5-5M5 20h14'} />
        </svg>
        <bdi className="truncate">{file.name}</bdi>
      </button>
      {failed && (
        <span role="alert" className="block pt-1 text-bad">
          Could not download this file.
        </span>
      )}
    </span>
  );
}

function WithBeginning({ file }: { file: ChatFile }) {
  const open = usePreview();
  const box = useRef<HTMLSpanElement>(null);
  const near = useNear(box, { margin: '400px 0px', stays: true });
  const { blob, failed, again } = useContents(file, near);
  const [error, setError] = useState<unknown>(null);
  return (
    <span ref={box} className="relative block w-80 max-w-full">
      <FileRoom name={file.name}>
        {error || failed ? (
          <span
            role="status"
            className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-muted"
          >
            {failed ? 'Could not load this file.' : whyNot(error)}
            {failed && (
              <button
                type="button"
                onClick={again}
                className="relative z-10 rounded text-fg underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                Try again
              </button>
            )}
          </span>
        ) : (
          <span aria-hidden inert className="block h-full">
            {blob && <Beginning file={file} blob={blob} onFail={setError} />}
          </span>
        )}
      </FileRoom>
      <OpenOver name={file.name} onOpen={() => open(file)} />
    </span>
  );
}

/** Over it all: what is under it can be a frame, which would keep the click to itself. */
const OpenOver = ({ name, onOpen }: { name: string; onOpen: () => void }) => (
  <button
    type="button"
    aria-label={`Open ${name}`}
    title={name}
    onClick={onOpen}
    className="absolute inset-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
  />
);

interface Small {
  file: ChatFile;
  blob: Blob;
  onFail: (e: unknown) => void;
}

function Beginning(p: Small) {
  switch (viewOf(p.file)) {
    case 'image':
      return <SmallPicture {...p} />;
    case 'video':
      return <Still {...p} />;
    case 'pdf':
      return <FirstPage {...p} />;
    default:
      return <Rest {...p} />;
  }
}

function SmallPicture({ file, blob, onFail }: Small) {
  const url = useUrl(blob, imageType(file));
  return (
    url && (
      <img
        src={url}
        alt=""
        onError={() => onFail(new Error('no picture'))}
        className="size-full object-contain"
      />
    )
  );
}

function Still({ file, blob, onFail }: Small) {
  const url = useUrl(blob, file.type);
  return (
    url && (
      <video
        src={url}
        muted
        playsInline
        preload="metadata"
        onError={() => onFail(new Error('it does not play'))}
        className="size-full bg-black object-contain"
      />
    )
  );
}

function FirstPage({ blob, onFail }: Small) {
  const box = useRef<HTMLDivElement>(null);
  const { width, height } = useSize(box);
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    if (!width) return;
    const place = box.current!;
    let gone = false;
    inTurn(
      async () => {
        const { doc, close } = await openPdf(blob);
        try {
          const { canvas, task } = drawPage(await doc.getPage(1), width, height);
          await task.promise;
          if (!gone) place.replaceChildren(canvas);
        } finally {
          close();
        }
      },
      () => !gone,
    ).catch((e: unknown) => !gone && fail.current(e));
    return () => {
      gone = true;
    };
  }, [blob, width, height]);
  return <div ref={box} className="flex size-full items-start justify-center bg-white" />;
}

type Kept =
  | { rows: string[][] }
  | { html: string; width: number }
  | { slide: string }
  | { prose: string }
  | { code: string };

const ROWS = 9;
const COLUMNS = 6;
const few = (rows: string[][]) => rows.slice(0, ROWS).map((r) => r.slice(0, COLUMNS));

/** Only what fits is kept, so that a chat with many files stays light. */
async function beginningOf(file: ChatFile, blob: Blob): Promise<Kept> {
  const view = viewOf(file);
  if (view === 'word') return wordPage(blob, true);
  if (view === 'sheet') {
    const sheets = sheetsOf(await bytesOf(blob), ROWS);
    return { rows: few((sheets.find((s) => s.rows.length) ?? sheets[0]!).rows) };
  }
  if (view === 'slides') return { slide: slidesOf(await bytesOf(blob)).slides[0]! };
  if (view === 'page') return { html: await blob.text(), width: 1024 };
  const start = await blob.slice(0, 8_000).text();
  if (view === 'table') return { rows: few(rowsOf(start).rows) };
  return view === 'prose' ? { prose: start.slice(0, 1500) } : { code: start.slice(0, 2000) };
}

function Rest({ file, blob, onFail }: Small) {
  const read = useRead(blob, (b) =>
    inTurn(
      () => beginningOf(file, b),
      () => true,
    ),
  );
  const error = read && 'error' in read ? read.error : null;
  const fail = useRef(onFail);
  fail.current = onFail;
  useEffect(() => {
    if (error) fail.current(error);
  }, [error]);
  if (!read || 'error' in read || !read.ok) return null;
  const kept = read.ok;
  if ('html' in kept) return <StillPage hidden title={file.name} {...kept} />;
  if ('rows' in kept)
    return (
      <table className="w-max min-w-full border-collapse bg-panel text-xs">
        <tbody>
          {kept.rows.map((r, i) => (
            <tr key={i} className={cx(i === 0 && 'font-medium')}>
              {r.map((c, j) => (
                <td key={j} className="h-6 max-w-40 truncate border-e border-b border-line px-2">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  if ('slide' in kept)
    return (
      <div className="h-full bg-panel px-5 py-4">
        <SlideText text={kept.slide} />
      </div>
    );
  if ('prose' in kept)
    return (
      <div className="h-full bg-panel px-4 py-3 text-xs">
        <Prose text={kept.prose} />
      </div>
    );
  return (
    <pre
      dir="ltr"
      className="h-full bg-panel px-4 py-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {kept.code}
    </pre>
  );
}
