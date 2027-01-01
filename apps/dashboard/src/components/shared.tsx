'use client';

import type { ChatGuests, ChatListItem } from '@ycs/protocol';
import { MAX_GUIDE_LINE } from '@ycs/protocol';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useResource } from '@/lib/live';
import { letInLine, oneLine } from '@/lib/shared';
import { useDialog } from './pop';
import { usePending } from './ui';

/**
 * Under an answer, for the chat's person alone: a line its AI proposes for the project's guide. It
 * is the AI's text until they add it, as it is or as they changed it.
 */
export function Proposal({
  text,
  onAdd,
  onDismiss,
}: {
  text: string;
  onAdd: (text: string) => Promise<unknown>;
  onDismiss: () => Promise<unknown>;
}) {
  const [line, setLine] = useState(text);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const act = (what: () => Promise<unknown>) => {
    setError(null);
    void run(what, (e) => setError(e.message));
  };
  const quiet = 'h-7 rounded-lg px-2 text-ui hover:bg-raised disabled:opacity-50';
  return (
    <form
      aria-label="Add to the project’s guide?"
      className="mt-3 text-ui text-muted"
      onSubmit={(e) => {
        e.preventDefault();
        if (oneLine(line)) act(() => onAdd(oneLine(line)));
      }}
    >
      <p>Add to the project’s guide?</p>
      <div className="mt-1 flex items-center gap-1">
        <input
          value={line}
          onChange={(e) => setLine(e.target.value)}
          maxLength={MAX_GUIDE_LINE}
          aria-label="The line"
          className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 text-fg outline-none focus-visible:border-line-strong"
        />
        <button
          type="submit"
          disabled={state === 'pending' || !oneLine(line)}
          className={`${quiet} text-fg`}
        >
          Add
        </button>
        <button
          type="button"
          disabled={state === 'pending'}
          className={quiet}
          onClick={() => act(onDismiss)}
        >
          Dismiss
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * For a teammate whom the chat's owner let in to write: a message, and nothing with it. The owner's
 * AI answers it.
 */
export function GuestReply({
  owner,
  busy,
  onSend,
}: {
  owner: string;
  /** An answer is under way: they wait like everybody. */
  busy: boolean;
  onSend: (text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const send = () => {
    const said = text.trim();
    if (!said || busy) return;
    setError(null);
    void run(
      () => onSend(said).then(() => setText('')),
      (e) => setError(e.message),
    );
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="flex items-end gap-2 rounded-2xl border border-line bg-panel p-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
          rows={1}
          aria-label="Reply"
          placeholder="Reply"
          className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-body outline-none placeholder:text-muted max-sm:text-base"
        />
        <button
          type="submit"
          disabled={busy || state === 'pending' || !text.trim()}
          className="h-9 shrink-0 rounded-lg bg-fg px-3 text-ui font-medium text-bg disabled:opacity-40"
        >
          Send
        </button>
      </div>
      <p className="mt-1 text-center text-xs text-muted">{owner}’s AI answers.</p>
      {error && (
        <p role="alert" className="mt-1 text-center text-ui text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * One teammate of the project in this chat: to read it, or to read it and write in it. What they
 * write is answered by the owner's AI. Everything else of the chat stays closed to them.
 */
export function LetIn({
  chat,
  open,
  onClose,
}: {
  chat: ChatListItem;
  open: boolean;
  /** True: something changed. */
  onClose: (changed?: boolean) => void;
}) {
  const { ref, there } = useDialog(open);
  const as = { kind: 'human' as const, id: chat.ownerId };
  const [write, setWrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  // Asked for each time it opens: somebody may have left the project.
  const res = useResource<ChatGuests | null>(open ? `chat-guests:${chat.id}` : null, () =>
    api.chatGuests(chat.id, as).catch(() => null),
  );
  const now = res.data?.guest ?? null;
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  useEffect(() => {
    if (now) setWrite(now.write);
  }, [now]);
  if (!there) return null;
  const act = (what: () => Promise<unknown>) => {
    setError(null);
    void run(
      () => what().then(() => onClose(true)),
      (e) => setError(e.message),
    );
  };
  const others = res.data?.teammates ?? [];
  const choice = (on: boolean) =>
    `h-8 flex-1 rounded-lg text-ui ${write === on ? 'bg-raised font-medium' : 'text-muted hover:text-fg'}`;
  return (
    <dialog
      ref={ref}
      aria-label="Let in"
      onClose={() => open && onClose()}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-2xl border border-line bg-panel p-5 text-fg backdrop:bg-black/40"
    >
      <h2 className="text-body font-medium">Let in</h2>
      <div role="group" aria-label="They can" className="mt-3 flex gap-1">
        <button
          type="button"
          aria-pressed={!write}
          className={choice(false)}
          onClick={() => setWrite(false)}
        >
          Read
        </button>
        <button
          type="button"
          aria-pressed={write}
          className={choice(true)}
          onClick={() => setWrite(true)}
        >
          Read and write
        </button>
      </div>
      <p className="mt-2 text-xs text-muted">
        {write ? 'Your AI answers them, on your plan.' : 'They see this chat, and nothing else.'}
      </p>
      {now && (
        <p className="mt-3 flex items-center justify-between gap-2 text-ui">
          <span role="status" className="min-w-0 truncate">
            {letInLine(now)}
          </span>
          <button
            type="button"
            disabled={state === 'pending'}
            className="h-8 shrink-0 rounded-lg px-3 hover:bg-raised disabled:opacity-50"
            onClick={() => act(() => api.endGuest(chat.id, as))}
          >
            End
          </button>
        </p>
      )}
      <ul className="mt-2 max-h-60 overflow-y-auto">
        {others.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={state === 'pending' || (now?.id === p.id && now.write === write)}
              aria-current={now?.id === p.id || undefined}
              className="flex h-9 w-full items-center rounded-lg px-3 text-left text-ui hover:bg-raised disabled:opacity-50"
              onClick={() => act(() => api.letIn(chat.id, { as, to: p.id, write }))}
            >
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {res.data && !others.length && (
        <p className="mt-3 text-ui text-muted">Nobody else is here.</p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-ui text-bad">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          className="h-9 rounded-lg px-4 text-ui font-medium hover:bg-raised"
          onClick={() => ref.current?.close()}
        >
          Cancel
        </button>
      </div>
    </dialog>
  );
}
