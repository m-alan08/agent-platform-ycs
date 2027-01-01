'use client';

import { type Dictation, MAX_CHAT_TEXT } from '@ycs/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Place, QUIET, WHY, heard, withSpoken } from '@/lib/dictation';
import { useApp } from '@/lib/desktop';
import { cx } from '@/lib/format';

/** After Enter the last words are waited for, but not long. */
const LAST_MS = 500;
type State = 'off' | 'starting' | 'loading' | 'listening' | 'ending';

/** The boxes of the page that can be spoken into, the newest last. One listens at a time. */
interface Box {
  id: string;
  on: () => boolean;
  toggle: () => void;
  leave: () => void;
}
const boxes: Box[] = [];
/** The one that ⌃M is for: it listens, or has the cursor, or came last. */
const aimed = () =>
  boxes.find((b) => b.on()) ??
  boxes.find((b) => b.id === document.activeElement?.id) ??
  boxes.at(-1);

export interface Dictates {
  /** Whether this window can do it at all. */
  can: boolean;
  state: State;
  /** How loud it was in the last moments, the newest at the end. */
  levels: number[];
  problem: { text: string; settings: boolean } | null;
  toggle: () => void;
  /** Ends it, and gives the whole text of the box. */
  finish: () => Promise<string>;
  /** The box as it was before. */
  drop: () => void;
  /** The person writes: what was heard so far stays as it is. */
  leave: () => void;
  settings: () => void;
}

/** Dictation into one box, in the app (`dictate` in packages/protocol/src/desktop.ts). */
export function useDictation(
  id: string,
  /** `at`: where the cursor stands then. */
  set: (text: string, at?: number) => void,
  names?: () => string[],
  max = MAX_CHAT_TEXT,
): Dictates {
  const app = useApp();
  const [can, setCan] = useState(false);
  const [state, setState] = useState<State>('off');
  const [levels, setLevels] = useState(QUIET);
  const [problem, setProblem] = useState<Dictates['problem']>(null);
  const place = useRef<Place | null>(null);
  const text = useRef('');
  const ended = useRef<(() => void) | null>(null);
  /** The frame that puts the cursor behind the words. None once the person writes. */
  const cursor = useRef(0);
  const put = useRef(set);
  const most = useRef(max);
  useEffect(() => {
    put.current = set;
    most.current = max;
  });
  const box = useCallback(() => document.getElementById(id) as HTMLTextAreaElement | null, [id]);

  useEffect(() => {
    void app?.dictates?.().then(
      (x) => setCan(!!x),
      () => {},
    );
  }, [app]);

  const over = useCallback(() => {
    place.current = null;
    setState('off');
    setLevels(QUIET);
    ended.current?.();
    ended.current = null;
  }, []);

  useEffect(() => {
    if (!can || !app?.onDictation) return;
    const off = app.onDictation((d: Dictation) => {
      if (!place.current) return;
      if (d.is === 'level') return setLevels((all) => heard(all, d.level));
      if (d.is === 'loading') return setState('loading');
      if (d.is === 'listening') return setState((s) => (s === 'ending' ? s : 'listening'));
      if (d.is === 'text') {
        const next = withSpoken(place.current, d.done + d.now, most.current);
        text.current = next.text;
        put.current(next.text, next.at);
        cancelAnimationFrame(cursor.current);
        cursor.current = requestAnimationFrame(() => {
          const b = box();
          if (!b || document.activeElement !== b) return;
          b.setSelectionRange(next.at, next.at);
          if (next.at === b.value.length) b.scrollTop = b.scrollHeight;
        });
        if (next.full) {
          setProblem({ text: 'The message is full.', settings: false });
          void app.dictated?.('drop');
          over();
        }
        return;
      }
      if (d.why !== 'stopped') setProblem({ text: WHY[d.why], settings: d.why === 'refused' });
      over();
    });
    return () => {
      off();
      // Another page: the words so far are in the draft of this one.
      if (place.current) void app.dictated?.('drop');
      place.current = null;
    };
  }, [can, app, box, over]);

  const toggle = () => {
    if (!can || !app) return;
    setProblem(null);
    if (state === 'listening') {
      setState('ending');
      void app.dictated?.('stop');
      return;
    }
    if (state !== 'off') return drop();
    const b = box();
    if (!b || b.disabled) return;
    // What was said into another box stays there.
    for (const other of boxes) if (other.id !== id && other.on()) other.leave();
    b.focus();
    place.current = {
      before: b.value.slice(0, b.selectionStart),
      after: b.value.slice(b.selectionEnd),
    };
    text.current = b.value;
    before.current = b.value;
    setState('starting');
    void app.dictate?.(names?.() ?? []).catch(() => {
      setProblem({ text: WHY.failed, settings: false });
      over();
    });
  };
  const before = useRef('');
  const drop = () => {
    cancelAnimationFrame(cursor.current);
    if (!place.current) return;
    void app?.dictated?.('drop');
    put.current(before.current);
    over();
  };
  const leave = () => {
    cancelAnimationFrame(cursor.current);
    if (!place.current) return;
    void app?.dictated?.('drop');
    over();
  };
  const finish = async () => {
    if (!place.current) return text.current;
    setState('ending');
    const last = new Promise<void>((r) => (ended.current = r));
    void app?.dictated?.('stop');
    await Promise.race([last, new Promise((r) => setTimeout(r, LAST_MS))]);
    leave();
    return text.current;
  };

  // The same key as in ChatGPT's app, and wherever one is on this page.
  const mine = useRef({ toggle, leave });
  useEffect(() => {
    mine.current = { toggle, leave };
  });
  useEffect(() => {
    if (!can) return;
    const self: Box = {
      id,
      on: () => !!place.current,
      toggle: () => mine.current.toggle(),
      leave: () => mine.current.leave(),
    };
    boxes.push(self);
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.code !== 'KeyM' || e.repeat)
        return;
      if (aimed() !== self) return;
      const over = document.querySelectorAll(
        'dialog[open],[role=dialog],[role=menu],[role=alertdialog]',
      );
      // On a small window a thread is a dialog, with a box of its own.
      if ([...over].some((d) => !d.contains(box()))) return;
      // Whichever box comes next in line has the same key.
      e.stopImmediatePropagation();
      e.preventDefault();
      self.toggle();
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      boxes.splice(boxes.indexOf(self), 1);
    };
  }, [can, id, box]);

  return {
    can,
    state,
    levels,
    problem,
    toggle,
    finish,
    drop,
    leave,
    settings: () => void app?.microphoneSettings?.(),
  };
}

export function DictateButton({
  of,
  disabled,
  small,
}: {
  of: Dictates;
  disabled?: boolean;
  /** In a box of one line. */
  small?: boolean;
}) {
  if (!of.can) return null;
  const on = of.state !== 'off';
  return (
    <>
      {/* It moves with the voice, so that people see that they are heard. */}
      {on && (
        <span
          aria-hidden
          data-levels
          className={cx(
            'flex shrink-0 items-center gap-[3px] text-fg',
            small ? 'h-8' : 'h-9',
            of.state !== 'listening' && 'opacity-40',
          )}
        >
          {of.levels.map((l, i) => (
            <span
              key={i}
              className={cx(
                'w-[3px] rounded-full bg-current transition-[height] duration-120 ease-out',
                i < of.levels.length / 2 && 'max-sm:hidden',
              )}
              style={{ height: `${Math.round(3 + l * 21)}px` }}
            />
          ))}
        </span>
      )}
      <button
        type="button"
        aria-label={on ? 'Stop dictating' : 'Dictate'}
        aria-pressed={on}
        title={on ? undefined : 'Dictate (⌃M)'}
        disabled={disabled && !on}
        // The box keeps the cursor.
        onMouseDown={(e) => e.preventDefault()}
        onClick={of.toggle}
        className={cx(
          small ? 'size-8' : 'size-9',
          'flex shrink-0 items-center justify-center rounded-lg disabled:opacity-25',
          on ? 'bg-line-strong text-fg' : 'text-muted hover:bg-raised hover:text-fg',
        )}
      >
        <svg viewBox="0 0 24 24" aria-hidden className="size-[18px] fill-none stroke-current">
          <rect x="9" y="3" width="6" height="11" rx="3" strokeWidth="1.8" />
          <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      <span role="status" className="sr-only">
        {of.state === 'loading'
          ? 'Loading the language'
          : of.state === 'listening'
            ? 'Listening'
            : ''}
      </span>
    </>
  );
}

/** Why it ended, under the box. */
export function DictationNote({ of }: { of: Dictates }) {
  if (of.state === 'loading') return <>Loading the language. Once only.</>;
  if (!of.problem) return null;
  return (
    <>
      {of.problem.text}
      {of.problem.settings && (
        <>
          {' '}
          <button
            type="button"
            onClick={of.settings}
            className="underline underline-offset-2 hover:text-fg"
          >
            Open settings
          </button>
        </>
      )}
    </>
  );
}
