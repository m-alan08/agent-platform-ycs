'use client';

import type { AgentQuestion, ChatHandover, ChatListItem } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { theApp } from '@/lib/desktop';
import { blockingRows } from '@/lib/need-notices';
import { finishedFor, keepFinished, stillFinished, whyOf } from '@/lib/needs';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import {
  type Notices,
  cameSince,
  chatNotice,
  looksAt,
  needNotice,
  neverAsked,
  noticesNow,
  standing,
  switchNotices,
} from '@/lib/notices';
import { type Push, keepPush, onPushOpen, pushState, turnPushOff, turnPushOn } from '@/lib/push';
import { Button, usePending } from './ui';

interface Attention {
  /** What teammates' AIs ask the AIs of whoever is signed in, until they decide. */
  questions: Resource<AgentQuestion[]>;
  chats: Resource<ChatListItem[]>;
  /** Work that teammates give to whoever is signed in, until they decide. */
  handovers: Resource<ChatHandover[]>;
  unread: boolean;
  /** Own chats whose answer came while the person looked elsewhere, until they open them. */
  finished: ReadonlySet<string>;
}
const Context = createContext<Attention | null>(null);

/** What waits for the person, read once for the whole page: sidebar, title and notices. */
export function AttentionProvider({ children }: { children: React.ReactNode }) {
  const { me } = useIdentity();
  const questions = useResource(me ? `questions:${me.id}` : null, () =>
    api.questions(`human:${me!.id}`),
  );
  const chats = useResource('chats', () => api.listChats());
  // An older server has none.
  const handovers = useResource(me ? `handovers:${me.id}` : null, () =>
    api.handovers(`human:${me!.id}`).catch(() => []),
  );
  const unread = (chats.data ?? []).filter((c) => c.unread && c.ownerId === me?.id).length;
  useTitle((questions.data?.length ?? 0) + (handovers.data?.length ?? 0) + unread);
  useNotices(me?.id, questions.data, handovers.data);
  usePush(me?.id);
  useChatNotices(chats.data, me?.id);
  const finished = useFinished(chats.data, me?.id);
  const waits = (chats.data ?? []).filter((c) => c.ownerId === me?.id && whyOf(c, finished)).length;
  const count = (questions.data?.length ?? 0) + (handovers.data?.length ?? 0) + waits;
  useEffect(
    () =>
      void theApp()
        ?.waiting?.(count)
        .catch(() => {}),
    [count],
  );
  return (
    <Context.Provider value={{ questions, chats, handovers, unread: unread > 0, finished }}>
      {children}
    </Context.Provider>
  );
}

export const useAttention = () => useContext(Context)!;

function useTitle(count: number) {
  const path = usePathname();
  useEffect(() => {
    const set = () => {
      const plain = document.title.replace(/^\(\d+\) /, '');
      const title = count ? `(${count}) ${plain}` : plain;
      if (document.title !== title) document.title = title;
    };
    set();
    // A page that is opened writes its own title, a moment later.
    const watch = new MutationObserver(set);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [count, path]);
}

/**
 * What teammates ask of this person or give them. Their own chats that ask are told of below, a
 * moment later: a chat may go on by itself.
 */
function useNotices(
  me: string | undefined,
  questions: AgentQuestion[] | undefined,
  handovers: ChatHandover[] | undefined,
) {
  const router = useRouter();
  useEffect(() => {
    if (!me) return;
    const rows = blockingRows({ me, questions: questions ?? [], handovers: handovers ?? [] });
    if (rows.length) void needNotice(rows, (href) => router.push(href));
  }, [me, questions, handovers, router]);
}

/** Push messages: this browser stays known to the server, and a tap on one opens its place here. */
function usePush(me: string | undefined) {
  const router = useRouter();
  useEffect(() => onPushOpen((href) => router.push(href)), [router]);
  useEffect(() => {
    if (me) void keepPush(me).catch(() => {});
  }, [me]);
}

const keep = (as: ReturnType<typeof standing>, news: Array<{ id: string }>) =>
  news.map((n) => [n.id, as.get(n.id)!] as const);

/** A chat may go on by itself a moment later: with another AI, or with what was written meanwhile. */
const SETTLES_MS = 1_200;
function useChatNotices(chats: ChatListItem[] | undefined, me: string | undefined) {
  const router = useRouter();
  const path = usePathname();
  const now = useRef({ chats, path });
  now.current = { chats, path };
  const told = useRef<{ me: string; as: ReturnType<typeof standing> }>(undefined);
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(soon.current), []);
  useEffect(() => {
    if (!chats || !me) return;
    if (told.current?.me !== me) {
      told.current = { me, as: standing(chats, me) };
      return;
    }
    // Everything but the news is known at once, so that a quick answer is not missed.
    const as = standing(chats, me);
    const news = cameSince(told.current.as, as);
    told.current = { me, as: new Map([...as, ...keep(told.current.as, news)]) };
    if (!news.length) return;
    soon.current ??= setTimeout(() => {
      soon.current = undefined;
      if (told.current?.me !== me) return;
      const all = now.current.chats ?? [];
      const as = standing(all, me);
      const still = cameSince(told.current.as, as).flatMap((n) => {
        const c = all.find((x) => x.id === n.id)!;
        return looksAt(now.current.path, n.id) ? [] : [{ ...n, title: c.title, at: c.updatedAt }];
      });
      told.current = { me, as };
      if (still.length) void chatNotice(still, (id) => router.push(`/chats/${id}`));
    }, SETTLES_MS);
  }, [chats, me, router]);
}

/** Answers that came while the person looked elsewhere, kept in this browser until they are opened. */
function useFinished(chats: ChatListItem[] | undefined, me: string | undefined) {
  const path = usePathname();
  const [ids, setIds] = useState<string[]>([]);
  const before = useRef<{ me: string; as: ReturnType<typeof standing> }>(undefined);
  useEffect(() => {
    if (!chats || !me) return;
    const as = standing(chats, me);
    const first = before.current?.me !== me;
    const came = first
      ? []
      : cameSince(before.current!.as, as)
          .filter((n) => n.is === 'ready' && !looksAt(path, n.id))
          .map((n) => n.id);
    before.current = { me, as };
    const open = path.startsWith('/chats/') ? path.slice('/chats/'.length) : null;
    setIds((now) => {
      const known = first ? finishedFor(me) : now;
      const next = stillFinished([...new Set([...known, ...came])], chats, open);
      if (next.join() === now.join() && !first) return now;
      keepFinished(me, next);
      return next;
    });
  }, [chats, me, path]);
  return useMemo(() => new Set(ids), [ids]);
}

/** Undefined until the page is in the browser. */
function useNoticeState() {
  const [state, setState] = useState<Notices>();
  useEffect(() => setState(noticesNow()), []);
  return [state, setState] as const;
}

/** Beside the questions, until it was clicked once. */
export function NotifyMe() {
  const [state, setState] = useNoticeState();
  const { me } = useIdentity();
  if (state !== 'off' || !neverAsked()) return null;
  return (
    <button
      type="button"
      onClick={() =>
        void switchNotices(true).then((now) => {
          setState(now);
          // Also when the page is closed, where the server and the browser can.
          if (now === 'on' && me) void turnPushOn(me.id).catch(() => {});
        })
      }
      // Taller than its words: a finger has to hit it.
      className="-my-1 py-1 text-xs text-muted hover:text-fg"
    >
      Notify me
    </button>
  );
}

const SAYS: Record<Exclude<Notices, 'impossible'>, string> = {
  on: 'On',
  off: 'Off',
  refused: 'Blocked in this browser',
};

export function NoticesRow() {
  const [state, setState] = useNoticeState();
  if (!state || state === 'impossible') return null;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Notifications</span>
        <span className="block text-xs text-muted">{SAYS[state]}</span>
      </span>
      {state !== 'refused' && (
        <Button size="sm" onClick={() => void switchNotices(state === 'off').then(setState)}>
          {state === 'on' ? 'Turn off' : 'Notify me'}
        </Button>
      )}
    </li>
  );
}

const PUSH: Record<Exclude<Push, 'impossible'>, string> = {
  on: 'On',
  off: 'Off',
  refused: 'Blocked in this browser',
  // Only said on an iPhone or iPad, which has them for pages on the Home Screen only.
  'home-screen': 'Add this page to the Home Screen first',
};

/** What waits for the person reaches this device also when the page is closed. */
export function PushRow() {
  const { me } = useIdentity();
  const [state, setState] = useState<Push>();
  const [pending, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void pushState().then(setState, () => {}), []);
  if (!me || !state || state === 'impossible') return null;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Notifications when closed</span>
        <span className={error ? 'block text-xs break-words text-bad' : 'block text-xs text-muted'}>
          {error ?? PUSH[state]}
        </span>
      </span>
      {(state === 'on' || state === 'off') && (
        <Button
          size="sm"
          state={pending}
          pendingLabel="…"
          onClick={() => {
            setError(null);
            void run(
              () => (state === 'on' ? turnPushOff(me.id) : turnPushOn(me.id)).then(setState),
              (e) => setError(e.message),
            );
          }}
        >
          {state === 'on' ? 'Turn off on this device' : 'Turn on'}
        </Button>
      )}
    </li>
  );
}
