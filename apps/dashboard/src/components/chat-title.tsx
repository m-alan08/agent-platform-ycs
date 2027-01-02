'use client';

import type { ChatDetail, ChatListItem } from '@ycs/protocol';
import { DELETED_CHAT_DAYS, MAX_HANDOVER_SAID, MAX_HANDOVER_TRIED } from '@ycs/protocol';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { appName } from '@/lib/apps';
import { useApp } from '@/lib/desktop';
import { showEverything, useEverything } from '@/lib/everything';
import { givenWith, receiptOf } from '@/lib/handovers';
import { useResource } from '@/lib/live';
import { optimistically } from '@/lib/optimistic';
import { useChannels } from './channels/data';
import { Pop, useDialog } from './pop';
import { LetIn } from './shared';
import { Check, usePending } from './ui';

/** The name of a chat. For its owner it opens rename, pin and delete. */
export function ChatTitle({
  chat,
  own,
  me,
  shared,
  session,
  hasParts,
  onChange,
}: {
  chat: ChatListItem;
  /** Who looks at it: a teammate whom its owner let in can leave. */
  me?: string | undefined;
  /** Where its AI's own app has it. */
  session?: ChatDetail['session'];
  /** Its answers show what the AI did. */
  hasParts: boolean;
  own: boolean;
  /** The founder is somebody else, perhaps. */
  shared: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [asking, setAsking] = useState(false);
  const [giving, setGiving] = useState(false);
  const [letting, setLetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const as = { kind: 'human' as const, id: chat.ownerId };
  const app = useApp();
  const everything = useEverything();
  // What became of its work, given to a teammate. An older server has none.
  const given = useResource(own && shared ? `handovers-from:${chat.id}` : null, () =>
    api.handoversFrom(chat.id, `human:${chat.ownerId}`).catch(() => []),
  );
  const receipt = receiptOf(given.data, chat);
  const openIn = async (s: NonNullable<ChatDetail['session']>) => {
    setError(null);
    setNote(null);
    const r = await app!.openIn!(s.app, s.id).catch(() => 'missing' as const);
    if (r === 'copied') setNote('Command copied. Paste it in a terminal.');
    if (r === 'missing') setError(`${appName(s.app)} does not have it on this computer.`);
  };
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role^=menuitem]')?.focus();
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const change = async (more: { title?: string; pinned?: boolean }) => {
    setError(null);
    try {
      await optimistically(chat, more, () => api.updateChat(chat.id, { as, ...more }));
      onChange();
    } catch (e) {
      setError(`Not saved. ${(e as Error).message}`);
    }
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const name = 'min-w-0 truncate text-body font-semibold';
  if (!own && !hasParts && !chat.guest) return <h1 className={name}>{chat.title}</h1>;
  if (naming)
    return (
      <>
        <h1 className="sr-only">{chat.title}</h1>
        <Name
          title={chat.title}
          onDone={(title) => {
            setNaming(false);
            if (title && title !== chat.title) void change({ title });
          }}
        />
      </>
    );
  const item =
    'flex h-9 w-full items-center rounded-lg px-3 text-start text-ui hover:bg-raised focus-visible:bg-raised';
  return (
    <div ref={root} className="relative me-2 min-w-0">
      <h1 className="flex min-w-0">
        <button
          ref={button}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-mx-2 flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-raised"
        >
          <span className={name}>{chat.title}</span>
          <svg
            viewBox="0 0 24 24"
            aria-hidden
            className="size-3.5 shrink-0 fill-none stroke-current stroke-2 text-muted"
          >
            <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </h1>
      {error && (
        <p role="alert" className="absolute top-full left-0 text-ui whitespace-nowrap text-bad">
          {error}
        </p>
      )}
      {note && !error && (
        <p role="status" className="absolute top-full left-0 text-ui whitespace-nowrap text-muted">
          {note}
        </p>
      )}
      {receipt && !note && !error && (
        // Pulled up under the name: the bar of the chat is 56 px, and its lower edge would cross the line.
        <p className="absolute top-full left-0 -mt-1.5 flex gap-2 text-xs whitespace-nowrap text-muted">
          <span role="status">{receipt.text}</span>
          {receipt.takeBack && (
            <button
              type="button"
              className="hover:text-fg"
              onClick={() =>
                void api.takeBackHandover(receipt.takeBack!, { as }).then(
                  () => (given.reload(), onChange()),
                  (e: Error) => (given.reload(), setError(e.message)),
                )
              }
            >
              Take back
            </button>
          )}
        </p>
      )}
      <Pop
        open={open}
        from="top left"
        role="menu"
        aria-label="Chat"
        onKeyDown={(e) => {
          if (e.key === 'Escape' || e.key === 'Tab') return close();
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^=menuitem]')];
          const at = all.indexOf(document.activeElement as HTMLElement);
          all.at((at + step) % all.length)?.focus();
        }}
        className="absolute top-full -left-2 z-20 mt-1 w-44 rounded-xl border border-line bg-panel p-1 shadow-lg"
      >
        {own && (
          <>
            {' '}
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setOpen(false);
                setNaming(true);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                close();
                void change({ pinned: !chat.pinned });
              }}
            >
              {chat.pinned ? 'Unpin' : 'Pin'}
            </button>
          </>
        )}
        {own && shared && (
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false);
              setGiving(true);
            }}
          >
            Hand over
          </button>
        )}
        {own && shared && (
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false);
              setLetting(true);
            }}
          >
            Let in
          </button>
        )}
        {chat.guest && (
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              close();
              // Out of it, there is nothing here to read any more.
              void api.endGuest(chat.id, { kind: 'human', id: me ?? '' }).then(
                () => router.push('/'),
                (e: Error) => setError(e.message),
              );
            }}
          >
            Leave
          </button>
        )}
        {session && app?.openIn && (
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              close();
              void openIn(session);
            }}
          >
            Open in {appName(session.app)}
          </button>
        )}
        {hasParts && (
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={everything}
            className={`${item} justify-between`}
            onClick={() => {
              close();
              showEverything(!everything);
            }}
          >
            Show everything
            {everything && <Check />}
          </button>
        )}
        {own && (
          <button
            type="button"
            role="menuitem"
            className={`${item} text-bad`}
            onClick={() => {
              setOpen(false);
              setAsking(true);
            }}
          >
            Delete
          </button>
        )}
      </Pop>
      <HandOver
        chat={chat}
        open={giving}
        onClose={(to) => {
          setGiving(false);
          setError(null);
          setNote(null);
          // The line under the name says whom it waits for.
          if (to) {
            given.reload();
            onChange();
          }
          button.current?.focus();
        }}
      />
      <LetIn
        chat={chat}
        open={letting}
        onClose={(changed) => {
          setLetting(false);
          if (changed) onChange();
          button.current?.focus();
        }}
      />
      <DeleteChat
        chat={chat}
        shared={shared}
        open={asking}
        onCancel={() => {
          setAsking(false);
          button.current?.focus();
        }}
        onDone={() => router.push('/')}
      />
    </div>
  );
}

/** The question before it, in the chat and in the list. */
export function DeleteChat({
  chat,
  shared,
  open,
  onCancel,
  onDone,
}: {
  chat: ChatListItem;
  shared: boolean;
  open: boolean;
  onCancel: () => void;
  onDone: () => void;
}) {
  return (
    <Confirm
      open={open}
      title="Delete this chat?"
      action="Delete"
      pendingLabel="Deleting…"
      onCancel={onCancel}
      onConfirm={async () => {
        await api.deleteChat(chat.id, `human:${chat.ownerId}`).catch((e: { status?: number }) => {
          // It is gone already: from another window, or with an answer that got lost.
          if (e.status !== 404) throw e;
        });
        onDone();
      }}
    >
      {shared
        ? `The founder can still read it for ${DELETED_CHAT_DAYS} days. Then it is erased.`
        : `It stays in Settings for ${DELETED_CHAT_DAYS} days. Then it is erased.`}
    </Confirm>
  );
}

export function Name({
  title,
  className = '-mx-2 h-8 w-full max-w-md min-w-0 rounded-lg bg-raised px-2 text-body font-semibold max-sm:text-base',
  onDone,
}: {
  title: string;
  className?: string;
  onDone: (title: string | null) => void;
}) {
  const done = useRef(false);
  const end = (t: string | null) => {
    if (done.current) return; // leaving the field follows Enter and Escape
    done.current = true;
    onDone(t);
  };
  return (
    <input
      autoFocus
      aria-label="Name of this chat"
      defaultValue={title}
      maxLength={200}
      onFocus={(e) => e.target.select()}
      onBlur={(e) => end(e.target.value.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') end(e.currentTarget.value.trim());
        if (e.key !== 'Escape') return;
        e.preventDefault(); // on a phone it would close the drawer
        end(null);
      }}
      className={className}
    />
  );
}

/**
 * The chat's work, given to a teammate: they get its title, the branch on GitHub, the end of the chat
 * and a line from its person, and take it into a chat of their own. This one stays as it is.
 */
function HandOver({
  chat,
  open,
  onClose,
}: {
  chat: ChatListItem;
  open: boolean;
  /** With the name of whoever got it. */
  onClose: (to?: string) => void;
}) {
  const { ref, there } = useDialog(open);
  // Everybody the sidebar lists: the people of this person's projects. The server checks the rest.
  const team = useChannels().view?.team;
  const [note, setNote] = useState('');
  const [tried, setTried] = useState('');
  /** The end of the chat as it goes over. Null: as the preview has it. */
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  // Asked for each time it opens: the chat may have gone on. An older server has none.
  const preview = useResource(open ? `handover-preview:${chat.id}` : null, () =>
    api.handoverPreview(chat.id, `human:${chat.ownerId}`).catch(() => null),
  ).data;
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaid(null);
  }, [open]);
  if (!there) return null;
  const goes = said ?? preview?.said ?? '';
  const field =
    'w-full rounded-lg border border-line bg-bg px-3 text-ui outline-none focus-visible:border-line-strong';
  const others = (team ?? []).filter((p) => p.id !== chat.ownerId);
  return (
    <dialog
      ref={ref}
      aria-label="Hand over"
      onClose={() => open && onClose()}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-2xl border border-line bg-panel p-5 text-fg backdrop:bg-black/40"
    >
      <h2 className="text-body font-medium">Hand over to</h2>
      {preview ? (
        <section aria-label="What they get" className="mt-2">
          <p className="truncate text-ui">{preview.title}</p>
          <p className="truncate text-xs text-muted">
            {preview.branch ?? 'Nothing is on GitHub yet'}
          </p>
          <textarea
            value={goes}
            onChange={(e) => setSaid(e.target.value)}
            maxLength={MAX_HANDOVER_SAID}
            rows={5}
            aria-label="The end of this chat"
            placeholder="Nothing of this chat goes along"
            className={`${field} mt-2 resize-none py-2 text-xs`}
          />
          <button
            type="button"
            className="text-xs text-muted hover:text-fg"
            onClick={() => setSaid(goes === preview.said ? '' : null)}
          >
            {goes === preview.said ? 'Remove' : 'Put back'}
          </button>
        </section>
      ) : (
        <p className="mt-1.5 text-ui text-muted">
          They get the branch and the end of this chat, and go on in a chat of their own.
        </p>
      )}
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={2000}
        aria-label="What is left to do"
        placeholder="What is left to do (optional)"
        className={`${field} mt-3 h-9`}
      />
      {preview && (
        <textarea
          value={tried}
          onChange={(e) => setTried(e.target.value)}
          maxLength={MAX_HANDOVER_TRIED}
          rows={2}
          aria-label="Tried, did not work"
          placeholder="Tried, did not work (optional)"
          className={`${field} mt-2 resize-none py-2`}
        />
      )}
      <ul className="mt-3 max-h-60 overflow-y-auto">
        {others.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={state !== 'idle'}
              className="flex h-9 w-full items-center rounded-lg px-3 text-left text-ui hover:bg-raised disabled:opacity-50"
              onClick={() => {
                setError(null);
                void run(
                  () =>
                    api
                      .handOverChat(chat.id, {
                        as: { kind: 'human', id: chat.ownerId },
                        to: p.id,
                        note,
                        ...givenWith(preview, { said: goes, tried }),
                      })
                      .then(() => (setNote(''), setTried(''), onClose(p.name))),
                  (e) => setError(e.message),
                );
              }}
            >
              <span className="min-w-0 truncate">{p.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {team && !others.length && <p className="mt-3 text-ui text-muted">Nobody else is here.</p>}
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

/** A question before something that cannot be taken back. */
export function Confirm({
  open,
  title,
  action,
  pendingLabel,
  children,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  action: string;
  pendingLabel: string;
  children: React.ReactNode;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const { ref, there } = useDialog(open);
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  // An answer to the last question is none to this one.
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  if (!there) return null;
  const button =
    'h-9 rounded-lg px-4 text-ui font-medium hover:opacity-90 disabled:opacity-40 aria-disabled:opacity-60';
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={() => open && onCancel()}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-2xl border border-line bg-panel p-5 text-fg backdrop:bg-black/40"
    >
      <h2 className="text-body font-medium">{title}</h2>
      <p className="mt-1.5 text-ui text-muted">{children}</p>
      {error && (
        <p role="alert" className="mt-2 text-ui text-bad">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          className={`${button} hover:bg-raised`}
          onClick={() => ref.current?.close()}
        >
          Cancel
        </button>
        <button
          type="button"
          aria-disabled={state !== 'idle' || undefined}
          className={`${button} bg-bad text-bg`}
          onClick={() => {
            setError(null);
            void run(onConfirm, (e) => setError(e.message));
          }}
        >
          <span aria-live="polite">{state === 'pending' ? pendingLabel : action}</span>
        </button>
      </div>
    </dialog>
  );
}
