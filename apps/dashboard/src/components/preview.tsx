'use client';

import type { ChatFile } from '@ycs/protocol';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { download } from '@/lib/files';
import { cx } from '@/lib/format';
import { type View, beginning, framed, rowsOf, viewOf } from '@/lib/preview';
import { Prose } from './prose';
import { Skeleton } from './skeleton';

const Ctx = createContext<(file: ChatFile) => void>(() => {});
/** Opens a file beside the chat. */
export const usePreview = () => useContext(Ctx);

/** A chat with room for one file beside it. On a phone the file covers the chat. */
export function WithPreview({ children }: { children: React.ReactNode }) {
  const [file, setFile] = useState<ChatFile | null>(null);
  const from = useRef<Element | null>(null);
  const open = (f: ChatFile) => {
    from.current = document.activeElement;
    setFile(f);
  };
  const close = () => {
    setFile(null);
    if (from.current instanceof HTMLElement) from.current.focus();
  };
  return (
    <Ctx value={open}>
      <div className={cx('flex min-h-full flex-col', file && 'lg:pe-[46vw]')}>{children}</div>
      {file && <Panel key={file.id} file={file} onClose={close} />}
    </Ctx>
  );
}

function Panel({ file, onClose }: { file: ChatFile; onClose: () => void }) {
  const view = viewOf(file)!;
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const closing = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closing.current?.focus();
    let gone = false;
    api.download(file.id).then(
      (b) => !gone && setBlob(b),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [file.id]);
  const save = () => void download(file).catch(() => setFailed(true));
  return (
    <aside
      role="dialog"
      aria-label={file.name}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className="fixed inset-0 z-30 flex flex-col border-line bg-bg lg:left-auto lg:w-[46vw] lg:border-s"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line ps-5 pe-3">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-medium" title={file.name}>
          <bdi>{file.name}</bdi>
        </h2>
        <IconButton label={`Download ${file.name}`} onClick={save}>
          <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
        </IconButton>
        <IconButton label="Close" onClick={onClose} ref={closing}>
          <path d="M6 6l12 12M18 6L6 18" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {failed ? (
          <p role="alert" className="p-5 text-[13px] text-bad">
            Could not load this file. Close it and try again.
          </p>
        ) : blob ? (
          <Contents blob={blob} view={view} file={file} onSave={save} />
        ) : (
          <Skeleton shape="lines" rows={6} className="p-5" />
        )}
      </div>
    </aside>
  );
}

function Contents({
  blob,
  view,
  file,
  onSave,
}: {
  blob: Blob;
  view: View;
  file: ChatFile;
  onSave: () => void;
}) {
  const type =
    view === 'pdf' ? 'application/pdf' : file.kind === 'text' ? 'image/svg+xml' : file.type;
  const url = useUrl(view === 'image' || view === 'pdf' ? blob : null, type);
  const text = useText(view === 'image' || view === 'pdf' ? null : blob);

  if (view === 'image')
    // As a picture, not as a page: what is drawn in an SVG shows, and its scripts never run.
    return url && <img src={url} alt={file.name} className="mx-auto max-w-full p-5" />;
  if (view === 'pdf') {
    if (navigator.pdfViewerEnabled)
      return url && <iframe title={file.name} src={url} className="block size-full" />;
    return <More onSave={onSave}>This browser cannot show a PDF here.</More>;
  }
  if (text === null) return null;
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
    const [head, ...rest] = rows;
    return (
      <>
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
                  <td
                    key={j}
                    title={c}
                    className="max-w-80 truncate border-b border-line px-3 py-1.5"
                  >
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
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

function More({ children, onSave }: { children?: React.ReactNode; onSave: () => void }) {
  return (
    <p className="p-5 text-[13px] text-muted">
      {children}{' '}
      <button
        type="button"
        onClick={onSave}
        className="text-fg underline focus-visible:outline-2 focus-visible:outline-fg"
      >
        {children ? 'Download' : 'Download to see all'}
      </button>
    </p>
  );
}

function IconButton({ label, children, ...p }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      {...p}
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-4.5 fill-none stroke-current stroke-[1.8] [stroke-linecap:round] [stroke-linejoin:round]"
      >
        {children}
      </svg>
    </button>
  );
}

/** The type is set here, whatever came with the contents. */
function useUrl(blob: Blob | null, type: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(new Blob([blob], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob, type]);
  return url;
}

function useText(blob: Blob | null): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    void blob?.text().then((t) => !gone && setText(t));
    return () => {
      gone = true;
    };
  }, [blob]);
  return text;
}
