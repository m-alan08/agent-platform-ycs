'use client';

import type { ChatVersions } from '@ycs/protocol';
import { useState } from 'react';
import { cx } from '@/lib/format';

const small =
  'flex h-7 items-center justify-center rounded-lg px-1.5 text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40';

export function SmallButton({
  label,
  d,
  className,
  ...p
}: { label: string; d: string } & React.ComponentProps<'button'>) {
  return (
    <button type="button" aria-label={label} title={label} {...p} className={cx(small, className)}>
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-3.5 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]"
      >
        <path d={d} />
      </svg>
    </button>
  );
}

/** "2 / 3", with a way to the one before and after. */
export function Versions({
  of,
  what,
  onShow,
}: {
  of: ChatVersions | undefined;
  what: 'message' | 'answer';
  onShow: (id: string) => void;
}) {
  if (!of) return null;
  const { ids, index } = of;
  return (
    <span role="group" aria-label={`Versions of this ${what}`} className="flex items-center">
      <SmallButton
        label={`Previous ${what}`}
        d="M15 6l-6 6 6 6"
        disabled={index === 0}
        onClick={() => onShow(ids[index - 1]!)}
      />
      <span className="text-xs text-muted tabular-nums">
        {index + 1} / {ids.length}
      </span>
      <SmallButton
        label={`Next ${what}`}
        d="M9 6l6 6-6 6"
        disabled={index === ids.length - 1}
        onClick={() => onShow(ids[index + 1]!)}
      />
    </span>
  );
}

/** The message itself, to be written anew. */
export function EditMessage({
  text,
  empty,
  onSend,
  onCancel,
}: {
  text: string;
  /** It has files, so it may have no text. */
  empty: boolean;
  onSend: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(text);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !sending && (!!draft.trim() || empty);
  const send = async () => {
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      await onSend(draft);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  };
  return (
    <div className="w-full rounded-2xl bg-raised px-4 py-3">
      <textarea
        autoFocus
        aria-label="Edit message"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.setSelectionRange(text.length, text.length)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void send();
        }}
        className="field-sizing-content block max-h-[40dvh] w-full resize-none bg-transparent focus-visible:outline-2 focus-visible:outline-accent"
      />
      {error && (
        <p role="alert" className="pt-1 text-ui text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-2 text-ui">
        <button
          type="button"
          onClick={onCancel}
          className="h-8 rounded-lg px-3 hover:bg-line focus-visible:outline-2 focus-visible:outline-accent"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => void send()}
          className="h-8 rounded-lg bg-fg px-3.5 font-medium text-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40"
        >
          <span aria-live="polite">{sending ? 'Sending…' : 'Send'}</span>
        </button>
      </div>
    </div>
  );
}
