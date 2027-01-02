'use client';

import { type AgentCommand, type ChatFile, MAX_CHAT_TEXT, type NextMessage } from '@ycs/protocol';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DictateButton, DictationNote, useDictation } from '@/components/dictate';
import { AddFiles, AttachedFiles, useAttachments } from '@/components/files';
import { api } from '@/lib/api';
import { draftKey, onPut } from '@/lib/box';
import { useResource } from '@/lib/live';
import { commandsFor } from '@/lib/commands';
import { pastedFile } from '@/lib/files';
import { cx } from '@/lib/format';
import { mentionAt, withFile } from '@/lib/mentions';
import { leaves } from '@/lib/motion';
import { Grow, Pop } from './pop';
import { type Later, SendLater } from './send-later';
import { useNews } from './use-motion';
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
  filesOf,
  enough,
  askIn,
  onAsked,
  onEmptyUp,
  onLater,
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
  /** The project whose files "@" offers. */
  filesOf?: string | undefined;
  /** Something else was chosen that can be sent without a word, such as an issue. */
  enough?: boolean;
  /** The chat from which "@" can also ask the AI of whoever last worked on a file. */
  askIn?: string | undefined;
  onAsked?: () => void;
  /** The arrow up in an empty box: what to have there. */
  onEmptyUp?: () => string | undefined;
  /** Send what is written at another time: offered beside "Send" while there is text and no file. */
  onLater?: ((text: string, when: Later) => Promise<void>) | undefined;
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
  const some = !!text.trim() || attached.files.length > 0 || !!enough;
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
  const [cursor, setCursor] = useState(0);
  const mention = filesOf && !closed ? mentionAt(text, cursor) : null;
  const { data: found } = useResource(
    mention ? `files:${filesOf}:${mention.typed}` : null,
    // No list is no trouble: the name can be written.
    () => api.fileNames(filesOf!, mention!.typed).catch(() => ({ files: [] })),
  );
  const files = (mention && found?.files) || [];
  const file = files[Math.min(at, files.length - 1)];
  const name = (path: string) => {
    const next = withFile(text, mention!, path);
    setText(next.text);
    setCursor(next.at);
    requestAnimationFrame(() => {
      const box = document.getElementById(id) as HTMLTextAreaElement | null;
      box?.focus();
      box?.setSelectionRange(next.at, next.at);
    });
  };
  // "Whoever knows this file": who that is stands in the box before anything is sent.
  const [about, setAbout] = useState<string | null>(null);
  const knows = useResource(askIn && me && about ? `knows:${askIn}:${about}` : null, () =>
    api.whoKnows(askIn!, `human:${me}`, about!),
  );
  const asked = about && knows.data?.path === about ? knows.data.person : undefined;
  const askAbout = (path: string) => {
    name(path);
    setAbout(path);
  };
  const list = offered.length || files.length;
  const active = offered.length
    ? `${id}-commands-${chosen!.name}`
    : `${id}-files-${files.indexOf(file!)}`;
  const stop = async () => {
    setError(null);
    await onStop?.().catch((e: Error) => setError(e.message));
  };
  const speech = useDictation(id, setText, names);
  const speaks = speech.state !== 'off';
  const icon = stops && !speaks ? 'stop' : 'send';
  const turned = useNews(icon);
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
        if (asked && askIn && me) {
          // To that person's AI, and it waits for them. Files stay for the next message.
          if (!sent.trim()) throw new Error('Write what you want to know.');
          await api.askWhoKnows(askIn, {
            as: { kind: 'human', id: me },
            ...{ path: about!, personId: asked.id, text: sent.trim() },
          });
          draft.empty();
          draft.forget();
          setAbout(null);
          onAsked?.();
          sending.current = false;
          return setBusy(false);
        }
        const files = attached.files.map((f) => f.sent!);
        leaves(sent.trim(), document.getElementById(id));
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
        data-composer
        className={cx(
          'relative rounded-2xl border bg-panel p-2 shadow-sm focus-within:border-faint',
          over ? 'border-fg' : 'border-line-strong',
        )}
      >
        <Commands id={`${id}-commands`} all={offered} chosen={chosen} onUse={use} />
        <Files
          id={`${id}-files`}
          all={files}
          chosen={file}
          onUse={name}
          onAsk={askIn ? askAbout : undefined}
        />
        <Grow open={!!about && asked !== undefined}>
          <p role="status" className="flex items-center gap-2 px-3 pt-1 text-ui text-muted">
            <span className="min-w-0 truncate">
              {asked
                ? `To ${asked.name}’s AI, who last worked on ${about}`
                : `Nobody here is known to have worked on ${about}`}
            </span>
            <button
              type="button"
              aria-label={asked ? 'Do not ask them' : 'Close'}
              onClick={() => setAbout(null)}
              className="flex size-6 shrink-0 items-center justify-center rounded-lg hover:bg-raised hover:text-fg"
            >
              <span aria-hidden>×</span>
            </button>
          </p>
        </Grow>
        <Grow open={attached.files.length > 0}>
          <AttachedFiles of={attached} />
        </Grow>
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
            setCursor(e.target.selectionStart);
            setAt(0);
            setClosed(false);
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          {...(list
            ? {
                role: 'combobox',
                'aria-expanded': true,
                'aria-autocomplete': 'list' as const,
                'aria-controls': `${id}-${offered.length ? 'commands' : 'files'}`,
                'aria-activedescendant': active,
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
              if (e.key === 'Escape') {
                e.stopPropagation();
                return setClosed(true);
              }
              // The whole name is there: Enter sends it.
              const whole = e.key === 'Enter' && text === `/${chosen!.name}`;
              if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey && !whole) {
                e.preventDefault();
                return use(chosen!);
              }
            }
            if (file && !e.nativeEvent.isComposing) {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (step) {
                e.preventDefault();
                return setAt((files.indexOf(file) + step + files.length) % files.length);
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                return setClosed(true);
              }
              if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
                e.preventDefault();
                return e.altKey && askIn ? askAbout(file) : name(file);
              }
            }
            if (e.key === 'ArrowUp' && !text && !e.shiftKey && !e.altKey && !e.metaKey) {
              const last = onEmptyUp?.();
              if (last) {
                e.preventDefault();
                setText(last);
              }
            }
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!stops || speaks) void act();
          }}
          className="field-sizing-content block max-h-[40dvh] w-full resize-none bg-transparent px-3 pt-2 pb-1 text-body leading-relaxed placeholder:text-muted max-sm:text-base"
        />
        <div className="flex items-center gap-1">
          <AddFiles to={attached} disabled={!me} />
          {/* On a phone the choices take a second line before their names are cut to a letter. */}
          <div className="flex min-w-0 flex-1 items-center gap-1 max-sm:flex-wrap">{children}</div>
          <DictateButton of={speech} disabled={!me} />
          {onLater && !!text.trim() && !attached.files.length && !speaks && (
            <SendLater
              disabled={busy || !!disabled}
              onSchedule={async (when) => {
                setError(null);
                try {
                  await onLater(text.trim(), when);
                  draft.empty();
                  draft.forget();
                } catch (e) {
                  setError((e as Error).message);
                  throw e;
                }
              }}
            />
          )}
          {onStop && some && (
            <button
              type="button"
              aria-label="Stop"
              onClick={() => void stop()}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line-strong hover:bg-raised"
            >
              <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-current">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            aria-label={icon === 'stop' ? 'Stop' : asked ? `Ask ${asked.name}’s AI` : 'Send'}
            disabled={!ready && !(speaks && !disabled && !busy)}
            className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-fg text-bg transition-opacity hover:opacity-85 disabled:opacity-25"
          >
            <svg
              key={icon}
              viewBox="0 0 24 24"
              aria-hidden
              className={cx('size-4 fill-none stroke-current', turned && 'pop')}
            >
              {icon === 'stop' ? (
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

function Files({
  id,
  all,
  chosen,
  onUse,
  onAsk,
}: {
  id: string;
  all: string[];
  chosen: string | undefined;
  onUse: (path: string) => void;
  /** Ask the AI of whoever last worked on the chosen file. */
  onAsk?: ((path: string) => void) | undefined;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  return (
    <Pop
      as="ul"
      open={all.length > 0}
      from="bottom left"
      {...{ ref: list, id, role: 'listbox', className: offers }}
      aria-label="Files"
    >
      {all.map((path, i) => (
        <li
          key={path}
          id={`${id}-${i}`}
          role="option"
          aria-selected={path === chosen}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onUse(path)}
          className={cx(
            'group flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-3 hover:bg-raised',
            path === chosen && 'bg-raised',
          )}
        >
          <span className="max-w-3/5 shrink-0 truncate">
            {path.slice(path.lastIndexOf('/') + 1)}
          </span>
          <span className="min-w-0 truncate text-muted">
            {path.slice(0, Math.max(0, path.lastIndexOf('/')))}
          </span>
          {onAsk && (
            <button
              type="button"
              title="Alt+Enter"
              onPointerDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                onAsk(path);
              }}
              className={cx(
                'ml-auto shrink-0 rounded-lg px-2 py-1 text-muted hover:bg-line hover:text-fg',
                path !== chosen && 'hidden group-hover:block',
              )}
            >
              Ask who knows it
            </button>
          )}
        </li>
      ))}
    </Pop>
  );
}

const offers =
  'absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-xl border border-line bg-panel p-1 text-ui shadow-lg';

function Commands({
  id,
  all,
  chosen,
  onUse,
}: {
  id: string;
  all: AgentCommand[];
  chosen: AgentCommand | undefined;
  onUse: (c: AgentCommand) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  return (
    <Pop
      as="ul"
      open={all.length > 0}
      from="bottom left"
      {...{ ref: list, id, role: 'listbox', className: offers }}
      aria-label="Commands"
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
            'flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-3 hover:bg-raised',
            c === chosen && 'bg-raised',
          )}
        >
          <span className="max-w-1/2 shrink-0 truncate">/{c.name}</span>
          <span className="min-w-0 truncate text-muted">{c.hint}</span>
        </li>
      ))}
    </Pop>
  );
}

/**
 * What is being written, per person and page, until it is sent or the tab is closed: signing in again
 * leaves this page and comes back to it.
 */
function useDraft(me: string | undefined) {
  const key = draftKey(me, usePathname());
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
    empty: () => {
      // At once, and not at the next drawing: whoever forgets it right after must see it empty.
      now.current = '';
      setText('');
    },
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
        'field-sizing-content h-9 min-w-0 cursor-pointer truncate rounded-lg bg-transparent px-2 text-ui text-muted hover:bg-raised hover:text-fg [&_option]:bg-panel [&_option]:text-fg',
        className,
      )}
    />
  );
}
