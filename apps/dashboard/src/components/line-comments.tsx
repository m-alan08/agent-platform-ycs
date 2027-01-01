'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cx } from '@/lib/format';
import {
  type DiffLine,
  type LineComment,
  MAX_COMMENT,
  commentsMessage,
  diffLines,
  kept,
  ordered,
  sameLine,
  storageKey,
  withComment,
} from '@/lib/line-comments';
import { ActionButton } from './ui';

// Kept in this browser, by person and chat, until they are sent. The chat and the file beside it
// are two places on the screen that show the same ones.
const listeners = new Set<() => void>();
/** Who may comment in which chat: its person, on the page of that chat. */
const writers = new Map<string, string>();
const read = new Map<string, { raw: string | null; all: LineComment[] }>();
const none: LineComment[] = [];
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};
function commentsOf(chatId: string): LineComment[] {
  const me = writers.get(chatId);
  if (!me) return none;
  const key = storageKey(me, chatId);
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    // A browser that keeps nothing: they last as long as the page.
    return read.get(key)?.all ?? none;
  }
  const known = read.get(key);
  if (known && known.raw === raw) return known.all;
  const all = kept(raw);
  read.set(key, { raw, all });
  return all;
}
function keep(chatId: string, all: LineComment[]) {
  const me = writers.get(chatId);
  if (!me) return;
  const key = storageKey(me, chatId);
  const raw = all.length ? JSON.stringify(all) : null;
  read.set(key, { raw, all });
  try {
    if (raw) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch {
    // See above.
  }
  tell();
}

function useComments(chatId: string) {
  const all = useSyncExternalStore(
    subscribe,
    () => commentsOf(chatId),
    () => none,
  );
  const can = useSyncExternalStore(
    subscribe,
    () => writers.has(chatId),
    () => false,
  );
  return { all, can };
}

/** On the page of a chat: its person can comment on the lines of its changes. */
export function useLineComments(chatId: string, me: string | undefined) {
  useEffect(() => {
    if (!me) return;
    writers.set(chatId, me);
    tell();
    return () => {
      writers.delete(chatId);
      tell();
    };
  }, [chatId, me]);
}

const tone = (l: string) =>
  l.startsWith('+') ? 'text-ok' : l.startsWith('-') ? 'text-bad' : 'text-muted';

/**
 * The lines of a change. For the person of the chat each one is a button: it opens a place for a
 * short comment under the line, which stays there until all of them are sent.
 */
export function DiffLines({
  diff,
  path,
  chatId,
  runId,
  pad = 'px-4',
}: {
  diff: string;
  path: string;
  chatId: string;
  runId: string;
  pad?: string;
}) {
  const { all, can } = useComments(chatId);
  const [open, setOpen] = useState<number | null>(null);
  const lines = diffLines(diff);
  if (!can)
    return lines.map((l, i) => (
      <span key={i} className={cx('block min-w-fit', pad, tone(l.text))}>
        {l.text || ' '}
      </span>
    ));
  return lines.map((l, i) => {
    const at = l.at && { runId, path, ...l.at };
    const made = at && all.find((c) => sameLine(c, at));
    return (
      <span key={i} className="block min-w-fit">
        {at ? (
          <button
            type="button"
            aria-expanded={open === i}
            aria-label={`Comment on ${at.line === null ? 'this line' : `line ${at.line}`}: ${l.text}`}
            onClick={() => setOpen(open === i ? null : i)}
            className={cx(
              'block w-full cursor-pointer text-left whitespace-pre hover:bg-line/50 focus-visible:bg-line/50',
              pad,
              tone(l.text),
              made && 'bg-line/50',
            )}
          >
            {l.text || ' '}
          </button>
        ) : (
          <span className={cx('block', pad, tone(l.text))}>{l.text || ' '}</span>
        )}
        {at && open === i ? (
          <Write
            line={l}
            text={made?.text ?? ''}
            pad={pad}
            onDone={(text) => {
              if (text !== null) keep(chatId, withComment(all, { ...at, text }));
              setOpen(null);
            }}
          />
        ) : (
          made && (
            <span className={cx('block py-1 font-sans text-ui whitespace-normal', pad)}>
              <button
                type="button"
                aria-label={`Change your comment: ${made.text}`}
                onClick={() => setOpen(i)}
                className="max-w-full rounded-lg border border-line-strong bg-bg px-3 py-1 text-left break-words text-fg hover:bg-raised"
              >
                {made.text}
              </button>
            </span>
          )
        )}
      </span>
    );
  });
}

/** One short comment. Enter keeps it, Escape leaves it as it was, and empty takes it away. */
function Write({
  line,
  text,
  pad,
  onDone,
}: {
  line: DiffLine;
  text: string;
  pad: string;
  onDone: (text: string | null) => void;
}) {
  const [draft, setDraft] = useState(text);
  // Once: leaving it by a key also takes the focus away.
  const over = useRef(false);
  const done = (next: string | null) => {
    if (over.current) return;
    over.current = true;
    onDone(next);
  };
  return (
    <span className={cx('block py-1 font-sans whitespace-normal', pad)}>
      <input
        autoFocus
        value={draft}
        maxLength={MAX_COMMENT}
        aria-label={`Your comment on ${line.at?.line == null ? 'this line' : `line ${line.at.line}`}`}
        placeholder="Comment"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            done(draft);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            done(null);
          }
        }}
        // What was typed is not lost by a click elsewhere.
        onBlur={() => done(draft.trim() || text ? draft : null)}
        className="h-8 w-full max-w-md rounded-lg border border-line-strong bg-bg px-3 text-ui text-fg outline-none focus-visible:border-fg"
      />
    </span>
  );
}

/** Above the box, once there are any: all comments go to the chat's AI as one message. */
export function SendComments({
  chatId,
  onSend,
}: {
  chatId: string;
  onSend: (text: string) => Promise<void>;
}) {
  const { all, can } = useComments(chatId);
  const [error, setError] = useState<string | null>(null);
  if (!can || !all.length) return null;
  const { text, sent, left } = commentsMessage(all);
  const n = all.length;
  return (
    <div className="mb-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-ui">
      {error && (
        <p role="alert" className="me-auto break-words text-bad">
          {error}
        </p>
      )}
      {left > 0 && !error && (
        <p className="me-auto text-muted">One message has room for {sent} of them.</p>
      )}
      <button
        type="button"
        onClick={() => keep(chatId, [])}
        className="py-1 text-muted underline hover:text-fg"
      >
        Discard
      </button>
      <ActionButton
        size="sm"
        pendingLabel="Sending…"
        action={async () => {
          setError(null);
          // Those that were read after it began stay: only what went is taken away.
          const going = all.slice();
          await onSend(text);
          const gone = sent === n ? going : ordered(going).slice(0, sent);
          keep(
            chatId,
            commentsOf(chatId).filter(
              (c) => !gone.some((g) => sameLine(g, c) && g.text === c.text),
            ),
          );
        }}
        onFail={(e) => setError(e.message)}
      >
        Send {n === 1 ? '1 comment' : `${n} comments`}
      </ActionButton>
    </div>
  );
}
