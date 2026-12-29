'use client';

import { MAX_POST } from '@ycs/protocol';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type Draft,
  MOST_MENTIONS,
  NOTHING,
  type Someone,
  type Picked,
  isUnder,
  offered,
  rewritten,
  someonesOf,
  together,
  typedAt,
  withSomeone,
} from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { leaves } from '@/lib/motion';
import { useAttention } from '../attention';
import { DictateButton, DictationNote, useDictation } from '../dictate';
import { Pop } from '../pop';
import { Button } from '../ui';
import { useChannels } from './data';
import { SmallFace } from './faces';

const keyOf = (me: string | undefined, place: string) => `ycs.post:${me}:${place}`;
const stored = (key: string): Draft => {
  try {
    const d = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null;
    if (typeof d?.text === 'string' && Array.isArray(d.picked)) return d;
  } catch {
    /* nothing kept, or not ours */
  }
  return NOTHING;
};
/** What this person has begun to write there. */
export const draftIn = (me: string | undefined, place: string): Draft => stored(keyOf(me, place));
export const forgetDraft = (me: string | undefined, place: string) =>
  sessionStorage.removeItem(keyOf(me, place));

/**
 * A box for a post. "@" offers people and the chats of their AIs; who is chosen is kept by id.
 * What is written is kept by `place` until the window is closed. With `first` a post is changed.
 */
export function Writer({
  label,
  projectId,
  place,
  first,
  focused,
  names,
  onSend,
  onCancel,
}: {
  label: string;
  projectId: string;
  place: string;
  first?: Draft;
  /** It takes the focus when it comes. */
  focused: boolean;
  /** Names of the work, for dictation to know. */
  names?: () => string[];
  /** Rejects when the server refused it: then the words come back, with the reason. */
  onSend: (d: Draft) => Promise<void>;
  onCancel?: () => void;
}) {
  const id = useId();
  const { me, reloadSession } = useIdentity();
  const { view } = useChannels();
  const { chats } = useAttention();
  const key = me && keyOf(me.id, place);
  const [draft, setDraft] = useState(first ?? NOTHING);
  const now = useRef(draft);
  const box = useRef<HTMLTextAreaElement>(null);
  const write = useCallback(
    (d: Draft) => {
      now.current = d;
      setDraft(d);
      if (!key) return;
      try {
        if (d.text) sessionStorage.setItem(key, JSON.stringify(d));
        else sessionStorage.removeItem(key);
      } catch {
        /* no room: the box still has it */
      }
    },
    [key],
  );
  const was = useRef(key);
  useEffect(() => {
    if (!key) return;
    const before = was.current;
    was.current = key;
    if (before && before !== key) {
      // The place has another name now, and what is in the box belongs to it.
      sessionStorage.removeItem(before);
      const there = stored(key);
      if (now.current.text) return write(there.text ? together(there, now.current) : now.current);
    }
    if (now.current.text) return;
    now.current = stored(key);
    setDraft(now.current);
  }, [key, write]);
  useEffect(() => {
    if (!focused) return;
    const el = box.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focused]);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const speech = useDictation(
    id,
    (text, at) => {
      write(rewritten(now.current, text, at));
      setClosed(true);
    },
    names,
    MAX_POST,
  );
  const speaks = speech.state !== 'off';
  const ending = useRef(false);
  const ready = !busy && (!!draft.text.trim() || speaks) && !!me;
  const send = async () => {
    if (!ready || ending.current) return;
    if (speaks) {
      ending.current = true;
      await speech.finish();
      ending.current = false;
      if (!now.current.text.trim()) return;
    }
    const sent = now.current;
    setError(null);
    if (first) setBusy(true);
    else {
      leaves(sent.text.trim(), box.current);
      write(NOTHING);
    }
    try {
      await onSend(sent);
    } catch (e) {
      setBusy(false);
      if (!first) write(together(sent, now.current));
      setError((e as Error).message);
      if ((e as { status?: number }).status === 401) reloadSession();
    }
  };

  const [cursor, setCursor] = useState(0);
  const [at, setAt] = useState(0);
  const [closed, setClosed] = useState(true);
  const typed = closed ? null : typedAt(draft.text, cursor);
  const asks = !!typed;
  const all = useMemo(
    () => (asks ? someonesOf(view?.team ?? [], chats.data ?? [], projectId, me?.id) : []),
    [asks, view, chats.data, projectId, me?.id],
  );
  // One AI at a time.
  const under = (p: Picked) => !!typed && isUnder(p, typed.from, cursor);
  const some = draft.picked.some((p) => 'chatId' in p.mention && !under(p))
    ? all.filter((s) => 'personId' in s.mention)
    : all;
  const found = typed && draft.picked.length < MOST_MENTIONS ? offered(some, typed.typed) : [];
  const chosen = found[Math.min(at, found.length - 1)];
  const pick = (s: Someone) => {
    speech.leave();
    const next = withSomeone(now.current, cursor, s);
    const el = box.current!;
    // Written as if typed, so that it can be undone.
    el.focus();
    el.setSelectionRange(typed!.from, cursor);
    document.execCommand('insertText', false, next.draft.text.slice(typed!.from, next.end));
    write(next.draft);
    setCursor(next.at);
    setClosed(true);
    requestAnimationFrame(() => {
      box.current?.focus();
      // Who types fast is further already.
      if (box.current?.value === next.draft.text) box.current.setSelectionRange(next.at, next.at);
    });
  };

  return (
    <form
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <People id={`${id}-people`} all={found} chosen={chosen} onUse={pick} />
      <div
        data-composer
        className={cx(
          'flex items-end gap-2 border border-line-strong bg-panel focus-within:border-faint focus-within:ring-2 focus-within:ring-accent/30',
          !first ? 'rounded-2xl py-1.5 pr-1.5 pl-4' : 'mt-1 rounded-2xl py-1.5 pr-1.5 pl-3',
        )}
      >
        <textarea
          ref={box}
          id={id}
          rows={1}
          aria-label={label}
          placeholder={first ? undefined : label}
          value={draft.text}
          onChange={(e) => {
            speech.leave();
            write(rewritten(now.current, e.target.value, e.target.selectionStart));
            setCursor(e.target.selectionStart);
            setAt(0);
            setClosed(false);
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onBlur={() => setClosed(true)}
          {...(found.length
            ? {
                role: 'combobox',
                'aria-expanded': true,
                'aria-autocomplete': 'list' as const,
                'aria-controls': `${id}-people`,
                'aria-activedescendant': `${id}-people-${chosen!.key}`,
              }
            : {})}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (speaks && e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              return speech.drop();
            }
            if (chosen) {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (step) {
                e.preventDefault();
                return setAt((found.indexOf(chosen) + step + found.length) % found.length);
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                return setClosed(true);
              }
              if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
                e.preventDefault();
                return pick(chosen);
              }
            }
            if (e.key === 'Escape' && onCancel) {
              e.preventDefault();
              e.stopPropagation();
              return onCancel();
            }
            if (e.key !== 'Enter' || e.shiftKey) return;
            e.preventDefault();
            void send();
          }}
          className="field-sizing-content block max-h-[35dvh] min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1 text-body leading-6 placeholder:text-muted focus:outline-none max-sm:text-base"
        />
        <DictateButton of={speech} disabled={!me || busy} small />
        {!first && (
          <button
            type="submit"
            aria-label="Send"
            aria-disabled={!ready || undefined}
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:opacity-85 aria-disabled:opacity-25"
          >
            <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current">
              <path
                d="M12 19V5M6 11l6-6 6 6"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-1.5 px-1 text-xs text-bad">
          {error}
        </p>
      ) : (
        (speech.problem || speech.state === 'loading') && (
          <p role="alert" className="mt-1.5 px-1 text-xs text-muted">
            <DictationNote of={speech} />
          </p>
        )
      )}
      {first && (
        <div className="mt-2 flex gap-2">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={!draft.text.trim() && !speaks}
            state={busy ? 'pending' : 'idle'}
            pendingLabel="Saving…"
          >
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}

function People({
  id,
  all,
  chosen,
  onUse,
}: {
  id: string;
  all: Someone[];
  chosen: Someone | undefined;
  onUse: (s: Someone) => void;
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
      ref={list}
      id={id}
      role="listbox"
      aria-label="People and AIs"
      className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-64 overflow-y-auto rounded-xl border border-line bg-panel p-1 text-ui shadow-lg"
    >
      {all.map((s) => (
        <li
          key={s.key}
          id={`${id}-${s.key}`}
          role="option"
          aria-selected={s.key === chosen?.key}
          // The box keeps the cursor.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onUse(s)}
          className={cx(
            'flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 hover:bg-raised',
            s.key === chosen?.key && 'bg-raised',
          )}
        >
          <SmallFace of={s.author} />
          <span className={cx('truncate', s.title && 'max-w-3/5 shrink-0')}>{s.name}</span>
          {s.title && <span className="min-w-0 truncate text-muted">{s.title}</span>}
        </li>
      ))}
    </Pop>
  );
}
