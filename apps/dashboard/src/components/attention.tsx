'use client';

import type { AgentQuestion, ChatListItem } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import { type Notices, neverAsked, notice, noticesNow, switchNotices } from '@/lib/notices';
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
    if (questions?.length) void notice(questions, (q) => router.push(`/chats/${q.toChatId}`));
  }, [questions, router]);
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
