'use client';

import type { ChatFile, PartFile } from '@ycs/protocol';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { download } from '@/lib/files';
import { cx } from '@/lib/format';
import { type Spot, glide, goInto, settle } from '@/lib/motion';
import { changesIn } from '@/lib/preview';
import { FileView } from './file-view';
import { CLOSE_MS, useStay } from './pop';
import { Skeleton } from './skeleton';
import { useContents } from './use-contents';

/** What an answer changed in a file of the repository, by the file's name. */
interface Change {
  chatId: string;
  runId: string;
  name: string;
}
type Shown = { file: ChatFile } | { change: Change };

const Ctx = createContext<((shown: Shown) => void) | null>(null);
/** Opens a file beside the chat. */
export const usePreview = () => {
  const open = useContext(Ctx);
  return (file: ChatFile) => open?.({ file });
};
/** Opens what an answer changed in a file. Null where there is no room for it. */
export const useChange = () => {
  const open = useContext(Ctx);
  return open && ((change: Change) => open({ change }));
};

/** A chat with room for one file beside it. On a phone the file covers the chat. */
export function WithPreview({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const there = useStay(!!shown, CLOSE_MS);
  const last = useRef(shown);
  if (shown) last.current = shown;
  const seen = shown ?? (there ? last.current : null);
  const from = useRef<Element | null>(null);
  const open = (s: Shown) => {
    from.current = document.activeElement;
    setShown(s);
  };
  const close = () => {
    setShown(null);
    if (from.current instanceof HTMLElement) from.current.focus();
  };
  /** Where the card is that it came out of, if one still sees it. */
  const spot = () => {
    const card = from.current;
    if (!card?.isConnected || !card.closest('#chat')) return null;
    const r = card.getBoundingClientRect();
    return r.width && r.bottom > 0 && r.top < innerHeight ? r : null;
  };
  return (
    <Ctx value={open}>
      <div className={cx('flex min-h-full flex-col', shown && 'lg:pe-[46vw]')}>{children}</div>
      {seen &&
        ('file' in seen ? (
          <FilePanel
            key={seen.file.id}
            file={seen.file}
            {...{ spot, going: !shown }}
            onClose={close}
          />
        ) : (
          <ChangePanel
            key={`${seen.change.runId} ${seen.change.name}`}
            {...seen.change}
            {...{ spot, going: !shown }}
            onClose={close}
          />
        ))}
    </Ctx>
  );
}

interface Moves {
  spot: () => Spot | null;
  /** It is on its way out. */
  going: boolean;
}

function Panel({
  name,
  spot,
  going,
  onSave,
  onClose,
  children,
}: Moves & {
  name: string;
  onSave?: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const closing = useRef<HTMLButtonElement>(null);
  useEffect(() => closing.current?.focus({ preventScroll: true }), []);
  // Out of the card, and back into it.
  const panel = useRef<HTMLElement>(null);
  const card = useRef(spot);
  useLayoutEffect(() => {
    card.current = spot;
  });
  useLayoutEffect(() => {
    const el = panel.current!;
    if (going) return goInto(el, card.current());
    const from = card.current();
    settle(el);
    if (from) glide(el, from, { fade: true });
  }, [going]);
  return (
    <aside
      ref={panel}
      {...(going ? { inert: true, 'aria-hidden': true } : {})}
      role="dialog"
      aria-label={name}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className="fixed inset-0 z-30 flex flex-col border-line bg-bg max-lg:pt-(--bar) lg:left-auto lg:w-[46vw] lg:border-s"
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line ps-5 pe-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-medium" title={name}>
          <bdi>{name}</bdi>
        </h2>
        {onSave && (
          <IconButton label={`Download ${name}`} onClick={onSave}>
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </IconButton>
        )}
        <IconButton label="Close" onClick={onClose} ref={closing}>
          <path d="M6 6l12 12M18 6L6 18" />
        </IconButton>
      </header>
      <div data-scrolls className="min-h-0 flex-1 overflow-auto">
        {children}
      </div>
    </aside>
  );
}

function FilePanel({ file, onClose, ...moves }: Moves & { file: ChatFile; onClose: () => void }) {
  const { blob, failed, again } = useContents(file);
  const [notSaved, setNotSaved] = useState(false);
  const save = () => {
    setNotSaved(false);
    download(file).catch(() => setNotSaved(true));
  };
  return (
    <Panel name={file.name} {...moves} onSave={save} onClose={onClose}>
      {notSaved && (
        <p role="alert" className="px-5 pt-4 text-ui text-bad">
          Could not download this file.
        </p>
      )}
      {failed ? (
        <p role="alert" className="p-5 text-ui text-bad">
          Could not load this file.{' '}
          <button
            type="button"
            onClick={again}
            className="text-fg underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Try again
          </button>
        </p>
      ) : blob ? (
        <FileView blob={blob} file={file} onSave={save} />
      ) : (
        <Skeleton shape="lines" rows={6} className="p-5" />
      )}
    </Panel>
  );
}

function ChangePanel({
  chatId,
  runId,
  name,
  onClose,
  ...moves
}: Moves & Change & { onClose: () => void }) {
  const [files, setFiles] = useState<PartFile[] | 'failed' | null>(null);
  useEffect(() => {
    let gone = false;
    api.chatParts(chatId).then(
      (all) => !gone && setFiles(changesIn(all, runId, name)),
      () => !gone && setFiles('failed'),
    );
    return () => {
      gone = true;
    };
  }, [chatId, runId, name]);
  return (
    <Panel name={name} {...moves} onClose={onClose}>
      {!files ? (
        <Skeleton shape="lines" rows={6} className="p-5" />
      ) : files === 'failed' ? (
        <p role="alert" className="p-5 text-ui text-bad">
          Could not load the changes.
        </p>
      ) : files.length ? (
        files.map((f, i) => (
          <section key={i} aria-label={f.path} className="border-b border-line py-3">
            <h3 className="truncate px-5 pb-2 text-xs text-muted" title={f.path}>
              <bdi>{f.path}</bdi>
            </h3>
            <pre dir="ltr" className="overflow-x-auto font-mono text-xs leading-relaxed">
              {f.diff.split('\n').map((l, j) => (
                <span
                  key={j}
                  className={cx(
                    'block min-w-fit px-5',
                    l.startsWith('+') ? 'text-ok' : l.startsWith('-') ? 'text-bad' : 'text-muted',
                  )}
                >
                  {l || ' '}
                </span>
              ))}
            </pre>
          </section>
        ))
      ) : (
        <p className="p-5 text-ui text-muted">The lines that changed are not kept here.</p>
      )}
    </Panel>
  );
}

function IconButton({ label, children, ...p }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      {...p}
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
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
