'use client';

import type { ChatAi } from '@ycs/protocol';
import Link from 'next/link';
import { useId, useState } from 'react';
import { usageNote } from '@/lib/chats';
import { cx } from '@/lib/format';

/** One box, one button. What can be chosen sits inside it. */
export function Composer({
  label,
  rows = 1,
  disabled,
  onSend,
  onStop,
  mustStop,
  note,
  children,
}: {
  label: string;
  rows?: number;
  disabled?: boolean;
  /** Resolves when it was accepted; the text stays when it was not. */
  onSend: (text: string) => Promise<void>;
  /** An answer is under way or waiting: the button stops it. */
  onStop?: (() => Promise<void>) | undefined;
  /** Nothing can be sent until then. */
  mustStop?: boolean;
  note?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stops = !!onStop && (mustStop || !text.trim());
  const ready = !busy && (stops || (!disabled && !!text.trim()));

  const act = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      if (stops) await onStop();
      else {
        await onSend(text.trim());
        setText('');
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void act();
      }}
    >
      <div className="rounded-3xl border border-line-strong bg-panel p-2 shadow-[0_1px_2px_rgb(0_0_0/0.04)] focus-within:border-faint">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <textarea
          id={id}
          rows={rows}
          value={text}
          placeholder={label}
          maxLength={10_000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!stops) void act();
          }}
          className="field-sizing-content block max-h-[40dvh] w-full resize-none bg-transparent px-3 pt-2 pb-1 text-[15px] leading-relaxed placeholder:text-muted focus:outline-none max-sm:text-base"
        />
        <div className="flex items-center gap-1 pl-1">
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
      {error ? (
        <p role="alert" className="mt-2 text-center text-xs text-bad">
          {error}
        </p>
      ) : (
        note && <p className="mt-2 text-center text-xs text-muted">{note}</p>
      )}
    </form>
  );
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

/** Auto keeps the AI that is on it, and takes another one near a limit. */
export function AiChoice({
  ais,
  value,
  onChange,
}: {
  ais: ChatAi[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (!ais.length)
    return (
      <Link href="/connect" className="rounded-full px-2 py-2 text-[13px] underline">
        Connect an AI
      </Link>
    );
  return (
    <Choice label="AI" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Auto</option>
      {ais.map((a) => {
        const note = usageNote(a.usage);
        return (
          <option key={a.id} value={a.id}>
            {a.name}
            {note && ` (${note})`}
          </option>
        );
      })}
    </Choice>
  );
}
