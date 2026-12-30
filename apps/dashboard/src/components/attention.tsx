'use client';

import type { AgentQuestion, ChatListItem } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { placeOf } from '@/lib/chats';
import { theApp } from '@/lib/desktop';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import {
  type Notices,
  cameSince,
  chatNotice,
  looksAt,
  neverAsked,
  notice,
  noticesNow,
  standing,
  switchNotices,
} from '@/lib/notices';
import { Button } from './ui';

interface Attention {
  /** What teammates' AIs ask the AIs of whoever is signed in, until they decide. */
  questions: Resource<AgentQuestion[]>;
  chats: Resource<ChatListItem[]>;
  unread: boolean;
}
const Context = createContext<Attention | null>(null);

/** What waits for the person, read once for the whole page: sidebar, title and notices. */
export function AttentionProvider({ children }: { children: React.ReactNode }) {
  const { me } = useIdentity();
  const questions = useResource(me ? `questions:${me.id}` : null, () =>
    api.questions(`human:${me!.id}`),
  );
  const chats = useResource('chats', () => api.listChats());
  const unread = (chats.data ?? []).filter((c) => c.unread && c.ownerId === me?.id).length;
  useTitle((questions.data?.length ?? 0) + unread);
  useNotices(questions.data);
  useChatNotices(chats.data, me?.id);
  const waits = (chats.data ?? []).filter(
    (c) => c.ownerId === me?.id && (c.unread || c.status.asks || c.status.paused),
  ).length;
  const count = (questions.data?.length ?? 0) + waits;
  useEffect(
    () =>
      void theApp()
        ?.waiting?.(count)
        .catch(() => {}),
    [count],
  );
  return (
    <Context.Provider value={{ questions, chats, unread: unread > 0 }}>{children}</Context.Provider>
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

function useNotices(questions: AgentQuestion[] | undefined) {
  const router = useRouter();
  useEffect(() => {
    if (questions?.length) void notice(questions, (q) => router.push(placeOf(q)));
  }, [questions, router]);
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

/** Undefined until the page is in the browser. */
function useNoticeState() {
  const [state, setState] = useState<Notices>();
  useEffect(() => setState(noticesNow()), []);
  return [state, setState] as const;
}

/** Beside the questions, until it was clicked once. */
export function NotifyMe() {
  const [state, setState] = useNoticeState();
  if (state !== 'off' || !neverAsked()) return null;
  return (
    <button
      type="button"
      onClick={() => void switchNotices(true).then(setState)}
      className="text-xs text-muted hover:text-fg"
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
