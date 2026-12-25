'use client';

import { type ChatFile, MAX_CHAT_TEXT } from '@ycs/protocol';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AddFiles, AttachedFiles, useAttachments } from '@/components/files';
import { pastedFile } from '@/lib/files';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';

/** One box, one button. What can be chosen sits inside it. */
export function Composer({
  me,
  label,
  rows = 1,
  disabled,
  onSend,
  onStop,
  mustStop,
  note,
  children,
}: {
  /** Who writes: files are theirs until the message is sent. */
  me: string | undefined;
  label: string;
  rows?: number;
  disabled?: boolean;
  /**
   * Resolves when it was accepted. The box is empty meanwhile; a refusal puts text and files back.
   * Whoever takes it shows the message as on its way.
   */
  onSend: (text: string, fileIds: string[], files: ChatFile[]) => Promise<void>;
  /** An answer is under way or waiting: the button stops it. */
  onStop?: (() => Promise<void>) | undefined;
  /** Nothing can be sent until then. */
  mustStop?: boolean;
  note?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const id = useId();
  const [text, setText, draft] = useDraft(me);
  const { reloadSession } = useIdentity();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const attached = useAttachments(me);
  const { ids } = attached;
  const some = !!text.trim() || attached.files.length > 0;
  const stops = !!onStop && (mustStop || !some);
  const ready = !busy && (stops || (!disabled && some && !!ids));
  const over = useDrop((files) => void attached.add(files));

  const act = async () => {
    if (!ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (stops) await onStop();
      else {
        const sent = text;
        const files = attached.files.map((f) => f.sent!);
        draft.empty();
        const giveBack = attached.take();
        try {
          await onSend(sent.trim(), ids!, files);
          draft.forget();
        } catch (e) {
          giveBack();
          draft.restore(sent);
          throw e;
        }
      }
    } catch (e) {
      setError((e as Error).message);
      if ((e as { status?: number }).status === 401) reloadSession();
    }
    sending.current = false;
    setBusy(false);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void act();
      }}
    >
      <div
        className={cx(
          'relative rounded-3xl border bg-panel p-2 shadow-[0_1px_2px_rgb(0_0_0/0.04)] focus-within:border-faint',
          over ? 'border-fg' : 'border-line-strong',
        )}
      >
        <AttachedFiles of={attached} />
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <textarea
          id={id}
          rows={rows}
          value={text}
          placeholder={label}
          maxLength={MAX_CHAT_TEXT}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text/plain');
            // Word and Excel copy a picture of the text along with it.
            const files = pasted ? [] : [...e.clipboardData.files];
            const { selectionStart, selectionEnd } = e.currentTarget;
            const long = pastedFile(text.length - (selectionEnd - selectionStart), pasted);
            if (long) files.push(long);
            if (!files.length) return;
            e.preventDefault();
            void attached.add(files);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!stops) void act();
          }}
          className="field-sizing-content block max-h-[40dvh] w-full resize-none bg-transparent px-3 pt-2 pb-1 text-[15px] leading-relaxed placeholder:text-muted focus:outline-none max-sm:text-base"
        />
        <div className="flex items-center gap-1">
          <AddFiles to={attached} disabled={!me} />
          <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
          <button
            type="submit"
            aria-label={stops ? 'Stop' : 'Send'}
            disabled={!ready}
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-fg text-bg transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg disabled:opacity-25"
          >
            <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current">
              {stops ? (
                <rect x="6" y="6" width="12" height="12" rx="2" className="fill-current" />
              ) : (
                <path
                  d="M12 19V5M6 11l6-6 6 6"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </button>
        </div>
      </div>
      {(error ?? attached.error) ? (
        <p role="alert" className="mt-2 text-center text-xs text-bad">
          {error ?? attached.error}
        </p>
      ) : (
        note && <p className="mt-2 text-center text-xs text-muted">{note}</p>
      )}
    </form>
  );
}

/**
 * What is being written, per person and page, until it is sent or the tab is closed: signing in again
 * leaves this page and comes back to it.
 */
function useDraft(me: string | undefined) {
  const key = `ycs.draft:${me}:${usePathname()}`;
  const [text, setText] = useState('');
  useEffect(() => {
    if (me) setText((t) => t || (sessionStorage.getItem(key) ?? ''));
  }, [me, key]);
  const write = useCallback(
    (t: string) => {
      setText(t);
      try {
        if (t) sessionStorage.setItem(key, t);
        else sessionStorage.removeItem(key);
      } catch {
        /* no room: the box still has it */
      }
    },
    [key],
  );
  const now = useRef(text);
  now.current = text;
  const draft = {
    /** The box only: what was typed is kept until it has been accepted. */
    empty: () => setText(''),
    /** It was accepted. What has been typed since stays. */
    forget: () => {
      if (!now.current) sessionStorage.removeItem(key);
    },
    restore: (sent: string) => write(now.current ? `${sent}\n${now.current}` : sent),
  };
  return [text, write, draft] as const;
}

/** Files can be dropped anywhere in the window. True while some are held over it. */
function useDrop(onDrop: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const act = useRef(onDrop);
  useEffect(() => {
    act.current = onDrop;
  });
  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const hold = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault(); // otherwise the browser opens the file in place of this page
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver(false);
      act.current([...e.dataTransfer!.files]);
    };
    window.addEventListener('dragover', hold);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', hold);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return over;
}

export function Choice({
  label,
  className,
  ...p
}: { label: string } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      aria-label={label}
      {...p}
      className={cx(
        'field-sizing-content h-9 min-w-0 cursor-pointer truncate rounded-full bg-transparent px-2 text-[13px] text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg [&_option]:bg-panel [&_option]:text-fg',
        className,
      )}
    />
  );
}
