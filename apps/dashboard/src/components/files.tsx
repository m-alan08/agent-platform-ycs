'use client';

import type { ChatFile } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { fileSize, prepare, upload } from '@/lib/files';
import { cx } from '@/lib/format';
import { FilePreview } from './file-preview';
import { useFirst } from './use-first';
import { usePreview } from './preview';

interface Attached {
  key: number;
  /** Absent: it came back from the server. */
  file?: File;
  share: number;
  sent?: ChatFile;
  error?: string;
}

/** The files of a message that is being written. Each is sent to the server at once. */
export function useAttachments(me: string | undefined) {
  const [files, setFiles] = useState<Attached[]>([]);
  const [error, setError] = useState<string | null>(null);
  const next = useRef(0);
  const count = useRef(0);
  const stops = useRef(new Map<number, () => void>());
  useEffect(() => {
    const running = stops.current;
    return () => running.forEach((stop) => stop());
  }, []);
  const change = (key: number, to: Partial<Attached>) =>
    setFiles((all) => all.map((f) => (f.key === key ? { ...f, ...to } : f)));
  const send = (key: number, file: File) => {
    const { done, stop } = upload(file, me!, (share) => change(key, { share }));
    stops.current.set(key, stop);
    done
      .then((sent) => change(key, { sent }))
      .catch((e: Error) => change(key, { error: e.message }))
      .finally(() => stops.current.delete(key));
  };
  return {
    files,
    error: error ?? files.find((f) => f.error)?.error ?? null,
    /** Null while one is under way or did not arrive. */
    ids: files.every((f) => f.sent) ? files.map((f) => f.sent!.id) : null,
    add: async (chosen: Iterable<File>) => {
      if (!me) return;
      setError(null);
      for (const f of chosen) {
        try {
          const file = await prepare(f, count.current);
          const key = next.current++;
          count.current++;
          setFiles((all) => [...all, { key, file, share: 0 }]);
          send(key, file);
        } catch (e) {
          setError((e as Error).message);
        }
      }
    },
    retry: (f: Attached) => {
      setFiles((all) =>
        all.map((x) => (x.key === f.key ? { key: f.key, file: f.file!, share: 0 } : x)),
      );
      send(f.key, f.file!);
    },
    /** Files that the server has already come back into the box. */
    give: (back: ChatFile[]) => {
      const keyed = back.map((sent) => ({ key: next.current++, sent, share: 1 }));
      count.current += keyed.length;
      setFiles((all) => [...keyed, ...all]);
    },
    remove: (f: Attached) => {
      stops.current.get(f.key)?.();
      count.current--;
      setFiles((all) => all.filter((x) => x.key !== f.key));
      // Not being able to is no harm: the server erases what was never sent.
      if (f.sent) void api.removeFile({ kind: 'human', id: me! }, f.sent.id).catch(() => {});
    },
    /** Takes all of them out of the box, and returns how to put them back. */
    take: () => {
      const taken = files;
      count.current = 0;
      setFiles([]);
      setError(null);
      return () => {
        count.current += taken.length;
        setFiles((since) => [...taken, ...since]);
      };
    },
  };
}
const nameOf = (f: Attached) => (f.file ?? f.sent)?.name ?? '';
export type Attachments = ReturnType<typeof useAttachments>;

const card =
  'flex h-12 max-w-60 min-w-0 items-center gap-2.5 rounded-xl border border-line bg-panel ps-2 pe-3 text-start text-ui';

export function AttachedFiles({ of: a }: { of: Attachments }) {
  if (!a.files.length) return null;
  return (
    <ul aria-label="Files" className="flex flex-wrap gap-2 px-1 pt-1 pb-2">
      {a.files.map((f) => (
        <li key={f.key} className={cx(card, 'pe-1.5', f.error && 'border-bad')}>
          <Thumb blob={f.file?.type.startsWith('image/') ? f.file : null} />
          <span className="min-w-0 leading-tight">
            <span className="block truncate" title={nameOf(f)}>
              {nameOf(f)}
            </span>
            <span className="block truncate text-xs text-muted" title={f.error}>
              {f.error ? (
                <button
                  type="button"
                  onClick={() => a.retry(f)}
                  className="text-bad underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  Try again
                </button>
              ) : f.sent ? (
                fileSize((f.file ?? f.sent).size)
              ) : (
                <progress
                  aria-label={`Sending ${nameOf(f)}`}
                  value={f.share}
                  className="h-1 w-20 appearance-none overflow-hidden rounded-full align-middle [&::-moz-progress-bar]:bg-fg [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-fg"
                />
              )}
            </span>
          </span>
          <button
            type="button"
            aria-label={`Remove ${nameOf(f)}`}
            onClick={() => a.remove(f)}
            className="ms-auto flex size-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          >
            <svg viewBox="0 0 24 24" aria-hidden className="size-3.5 stroke-current stroke-2">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The button that opens the choice of files, which on a phone also offers the camera. */
export function AddFiles({ to, disabled }: { to: Attachments; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Files to add"
        data-testid="files"
        onChange={(e) => {
          void to.add([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        aria-label="Add files"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
      >
        <svg viewBox="0 0 24 24" aria-hidden className="size-5 stroke-current stroke-[1.8]">
          <path d="M12 5v14M5 12h14" strokeLinecap="round" />
        </svg>
      </button>
    </>
  );
}

/** The files of a message that was sent. A click opens one. */
export function SentFiles({ files, className }: { files: ChatFile[]; className?: string }) {
  return (
    <ul aria-label="Files" className={cx('flex flex-wrap gap-2', className)}>
      {files.map((f) => (
        <li key={f.id} className="min-w-0">
          <SentFile file={f} />
        </li>
      ))}
    </ul>
  );
}

/** The files that an AI made with an answer. One that the answer itself shows is not shown again. */
export function MadeFiles({ files, runId }: { files: ChatFile[]; runId: string }) {
  return (
    <ul aria-label="Files" className="flex flex-wrap gap-2 has-[>li:not([hidden])]:mt-3">
      {files.map((f) => (
        <MadeFile key={f.id} file={f} runId={runId} />
      ))}
    </ul>
  );
}

function MadeFile({ file, runId }: { file: ChatFile; runId: string }) {
  const place = useRef<HTMLLIElement>(null);
  const first = useFirst(place, `${runId} ${file.id}`);
  return (
    <li ref={place} hidden={!first} className="max-w-full">
      {first && <FilePreview file={file} />}
    </li>
  );
}

function SentFile({ file }: { file: ChatFile }) {
  const box = useRef<HTMLButtonElement>(null);
  const picture = usePicture(file, box);
  const preview = usePreview();
  return (
    <button
      ref={box}
      type="button"
      aria-label={`Open ${file.name}`}
      title={file.name}
      onClick={() => preview(file)}
      className={cx(
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        // A picture's room is there before the picture, so nothing moves when it arrives.
        file.kind === 'image'
          ? 'flex h-60 w-80 max-w-full items-center justify-center overflow-hidden rounded-xl bg-raised/50'
          : cx(card, 'hover:bg-raised'),
      )}
    >
      {picture ? (
        <img src={picture} alt={file.name} className="max-h-full max-w-full object-contain" />
      ) : file.kind === 'image' ? (
        <span className="text-xs text-muted">{file.name}</span>
      ) : (
        <>
          <Thumb blob={null} />
          <span className="min-w-0 leading-tight">
            <span className="block truncate">{file.name}</span>
            <span className="block text-xs text-muted">{fileSize(file.size)}</span>
          </span>
        </>
      )}
    </button>
  );
}

/** The contents of a picture, fetched when it comes into view. */
function usePicture(file: ChatFile, box: React.RefObject<HTMLElement | null>): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const { id, kind } = file;
  useEffect(() => {
    if (kind !== 'image' || !box.current) return;
    let made: string | null = null;
    let gone = false;
    const seen = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        seen.disconnect();
        api
          .download(id)
          .then((b) => {
            if (!gone) setUrl((made = URL.createObjectURL(b)));
          })
          .catch(() => {}); // the card stays, and can be tried
      },
      { rootMargin: '400px' },
    );
    seen.observe(box.current);
    return () => {
      gone = true;
      seen.disconnect();
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, kind, box]);
  return url;
}

function Thumb({ blob }: { blob: Blob | null }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  if (url) return <img src={url} alt="" className="size-8 shrink-0 rounded-lg object-cover" />;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-raised text-muted">
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-4 fill-none stroke-current stroke-[1.8] [stroke-linejoin:round]"
      >
        <path d="M14 3H6v18h12V7zM14 3v4h4" />
      </svg>
    </span>
  );
}
