'use client';

import { type AgentCommand, type ChatFile, MAX_CHAT_TEXT, type NextMessage } from '@ycs/protocol';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DictateButton, DictationNote, useDictation } from '@/components/dictate';
import { AddFiles, AttachedFiles, useAttachments } from '@/components/files';
import { api } from '@/lib/api';
import { onPut } from '@/lib/box';
import { useResource } from '@/lib/live';
import { commandsFor } from '@/lib/commands';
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
  back,
  commandsOf,
  names,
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
  /** What was to be sent later, and is wanted in the box again. */
  back?: NextMessage | undefined;
  /** The AI whose commands "/" offers. */
  commandsOf?: string | undefined;
  /** Names of the work, for dictation to know. */
  names?: () => string[];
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
  const stops = !!onStop && !some;
  const ready = !busy && (stops || (!disabled && some && !!ids));
  const { restore } = draft;
  const { give } = attached;
  const given = useRef(back);
  useEffect(() => {
    if (!back || given.current === back) return;
    given.current = back;
    if (back.text) restore(back.text);
    give(back.files);
  }, [back, restore, give]);
  // A next message that the AI proposes. Pressed twice, it is there once.
  useEffect(
    () =>
      onPut((more) => {
        const box = document.getElementById(id) as HTMLTextAreaElement;
        if (!box.value.includes(more)) restore(more);
        box.focus();
      }),
    [id, restore],
  );
  const { data: setup } = useResource(
    commandsOf && text.startsWith('/') ? `setup:${commandsOf}` : null,
    () => api.agentSetup(commandsOf!),
  );
  const [at, setAt] = useState(0);
  const [closed, setClosed] = useState(false);
  const offered = closed ? [] : commandsFor(text, setup?.commands);
  const chosen = offered[Math.min(at, offered.length - 1)];
  const use = (command: AgentCommand) => {
    setText(`/${command.name} `);
    document.getElementById(id)?.focus();
  };
  const stop = async () => {
    setError(null);
    await onStop?.().catch((e: Error) => setError(e.message));
  };
  const speech = useDictation(id, setText, names);
  const speaks = speech.state !== 'off';
  const over = useDrop((files) => void attached.add(files));

  const act = async () => {
    if (sending.current) return;
    let said = text;
    if (speaks) {
      sending.current = true;
      said = await speech.finish();
      sending.current = false;
      if (!said.trim() && !attached.files.length) return;
      if (busy || disabled || !ids) return;
    } else if (!ready) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (stops && !speaks) await onStop();
      else {
        const sent = said;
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
          'relative rounded-3xl border bg-panel p-2 shadow-sm focus-within:border-faint focus-within:ring-2 focus-within:ring-accent/30',
          over ? 'border-fg' : 'border-line-strong',
        )}
      >
        {offered.length > 0 && (
          <Commands id={`${id}-commands`} all={offered} chosen={chosen!} onUse={use} />
        )}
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
          onChange={(e) => {
            speech.leave();
            setText(e.target.value);
            setAt(0);
            setClosed(false);
          }}
          {...(offered.length
            ? {
                role: 'combobox',
                'aria-expanded': true,
                'aria-autocomplete': 'list' as const,
                'aria-controls': `${id}-commands`,
                'aria-activedescendant': `${id}-commands-${chosen!.name}`,
              }
            : {})}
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
            if (speaks && e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              return speech.drop();
            }
            if (offered.length && !e.nativeEvent.isComposing) {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (step) {
                e.preventDefault();
                return setAt((offered.indexOf(chosen!) + step + offered.length) % offered.length);
              }
              if (e.key === 'Escape') return setClosed(true);
              // The whole name is there: Enter sends it.
              const whole = e.key === 'Enter' && text === `/${chosen!.name}`;
              if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey && !whole) {
                e.preventDefault();
                return use(chosen!);
              }
            }
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!stops || speaks) void act();
          }}
          className="field-sizing-content block max-h-[40dvh] w-full resize-none bg-transparent px-3 pt-2 pb-1 text-body leading-relaxed placeholder:text-muted focus:outline-none max-sm:text-base"
        />
        <div className="flex items-center gap-1">
          <AddFiles to={attached} disabled={!me} />
          <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
          <DictateButton of={speech} disabled={!me} />
          {onStop && some && (
            <button
              type="button"
              aria-label="Stop"
              onClick={() => void stop()}
              className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
            >
              <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-current">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            aria-label={stops && !speaks ? 'Stop' : 'Send'}
            disabled={!ready && !(speaks && !disabled && !busy)}
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-fg text-bg transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg disabled:opacity-25"
          >
            <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current">
              {stops && !speaks ? (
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
      ) : speech.problem || speech.state === 'loading' ? (
        <p role="alert" className="mt-2 text-center text-xs text-muted">
          <DictationNote of={speech} />
        </p>
      ) : (
        note && <p className="mt-2 text-center text-xs text-muted">{note}</p>
      )}
    </form>
  );
}

function Commands({
  id,
  all,
  chosen,
  onUse,
}: {
  id: string;
  all: AgentCommand[];
  chosen: AgentCommand;
  onUse: (c: AgentCommand) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  return (
    <ul
      ref={list}
      id={id}
      role="listbox"
      aria-label="Commands"
      className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-xl border border-line bg-panel p-1 text-ui shadow-lg"
    >
      {all.map((c) => (
        <li
          key={c.name}
          id={`${id}-${c.name}`}
          role="option"
          aria-selected={c === chosen}
          // The box keeps the cursor.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onUse(c)}
          className={cx(
            'flex min-h-9 cursor-pointer items-center gap-3 rounded-xl px-3 hover:bg-raised',
            c === chosen && 'bg-raised',
          )}
        >
          <span className="max-w-1/2 shrink-0 truncate">/{c.name}</span>
          <span className="min-w-0 truncate text-muted">{c.hint}</span>
        </li>
      ))}
    </ul>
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
        'field-sizing-content h-9 min-w-0 cursor-pointer truncate rounded-full bg-transparent px-2 text-ui text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg [&_option]:bg-panel [&_option]:text-fg',
        className,
      )}
    />
  );
}
