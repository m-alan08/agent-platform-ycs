'use client';

import type { ChatListItem, PartOf } from '@ycs/protocol';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { stateLine } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { type Why, WHY, needsOf } from '@/lib/needs';
import { NotifyMe, useAttention } from './attention';
import { OverlapChoices } from './overlap-ask';

/** More than these are behind a button. */
const FEW = 4;
import { ActionButton } from './ui';

/**
 * The person's own chats that wait for them, at the top of the sidebar and right under what
 * teammates' AIs ask: what the AI asks can be answered here, without opening the chat.
 */
export function NeedsYou({ alone }: { alone: boolean }) {
  const { me } = useIdentity();
  const { chats, finished, handovers } = useAttention();
  const router = useRouter();
  const needs = me ? needsOf(chats.data ?? [], me.id, finished) : [];
  const given = handovers.data ?? [];
  const [all, setAll] = useState(false);
  // One's own chats below stay on the screen.
  const shown = all ? needs : needs.slice(0, Math.max(1, FEW - given.length));
  if (!needs.length && !given.length) return null;
  return (
    <section aria-label="Needs you" className={alone ? 'pt-5' : 'pt-2'}>
      {alone && (
        <div className="flex items-baseline justify-between px-2 pb-1">
          <h2 className="text-xs text-muted">Needs you</h2>
          <NotifyMe />
        </div>
      )}
      <ul className="space-y-2">
        {given.map((h) => (
          <li key={h.id} className="space-y-2 rounded-xl bg-raised/70 p-2">
            <p className="text-ui">
              <span className="block truncate text-xs text-muted">{h.from.name} hands over</span>
              <span className="line-clamp-2 break-words">{h.title}</span>
              {h.note && (
                <span className="line-clamp-3 text-xs break-words text-muted">{h.note}</span>
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <ActionButton
                size="sm"
                variant="primary"
                pendingLabel="Starting…"
                action={() =>
                  api.takeHandover(h.id, { as: { kind: 'human', id: me!.id } }).then((t) => {
                    handovers.reload();
                    chats.reload();
                    if (t.chatId) router.push(`/chats/${t.chatId}`);
                  })
                }
              >
                Take
              </ActionButton>
              <ActionButton
                size="sm"
                variant="ghost"
                pendingLabel="…"
                action={() =>
                  api
                    .dismissHandover(h.id, { as: { kind: 'human', id: me!.id } })
                    .then(handovers.reload)
                }
              >
                Dismiss
              </ActionButton>
            </div>
          </li>
        ))}
        {shown.map(({ chat, why }) => (
          <li key={chat.id} className="space-y-2 rounded-xl bg-raised/70 p-2">
            <Link href={`/chats/${chat.id}`} className="block text-ui hover:underline">
              <span className="block truncate">{chat.title}</span>
              <Line chat={chat} why={why} />
            </Link>
            {why === 'asks' && <Answer chat={chat} me={me!.id} onDone={chats.reload} />}
            {why === 'paused' && <Overlap chat={chat} me={me!.id} onDone={chats.reload} />}
          </li>
        ))}
      </ul>
      {shown.length < needs.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="h-8 rounded-lg px-2 text-xs text-muted hover:text-fg"
        >
          Show all {needs.length}
        </button>
      )}
    </section>
  );
}

function Line({ chat, why }: { chat: ChatListItem; why: Why }) {
  const text = WHY[why] ?? stateLine(chat.status);
  return text && <span className="line-clamp-2 text-xs break-words text-muted">{text}</span>;
}

type Row = { chat: ChatListItem; me: string; onDone: () => void };

/** The question that is open, if it is one of a few buttons. Anything longer is answered in the chat. */
function Answer({ chat, me, onDone }: Row) {
  const parts = useResource(`chat-parts:${chat.id}`, () => api.chatParts(chat.id));
  const [error, setError] = useState<string | null>(null);
  const open = Object.entries(parts.data?.runs ?? {}).flatMap(([runId, r]) =>
    r.parts.flatMap((p) => (p.kind === 'ask' && p.state === 'open' ? [{ runId, p }] : [])),
  )[0] as { runId: string; p: PartOf<'ask'> } | undefined;
  if (!open) return null;
  const { p, runId } = open;
  const quick = !!p.options?.length && !p.questions?.length;
  return (
    <>
      <p className="line-clamp-3 text-ui break-words">{p.title}</p>
      {quick && (
        <div className="flex flex-wrap gap-2">
          {p.options!.map((o, i) => (
            <ActionButton
              key={o.id}
              size="sm"
              variant={i ? 'outline' : 'primary'}
              className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal [overflow-wrap:anywhere]"
              pendingLabel="Sending…"
              action={() => {
                setError(null);
                return api
                  .answerAsk(chat.id, p.id, { as: { kind: 'human', id: me }, runId, option: o.id })
                  .then(() => (parts.reload(), onDone()));
              }}
              onFail={(e) => setError(e.message)}
            >
              {o.label}
            </ActionButton>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs break-words text-bad">
          {error}
        </p>
      )}
    </>
  );
}

/** It stopped for a teammate's work on the same lines: go on, leave it, or split. */
function Overlap({ chat, me, onDone }: Row) {
  const detail = useResource(`chat:${chat.id}:`, () => api.getChat(chat.id));
  const pause = detail.data?.pause;
  if (!pause) return null;
  return (
    <>
      <p className="line-clamp-3 text-ui break-words">
        {pause.ownerName} changes the same lines in “{pause.title}”
      </p>
      <OverlapChoices
        other={pause.ownerName}
        onChoose={(choice) =>
          api.answerOverlap(chat.id, { as: { kind: 'human', id: me }, choice }).then(onDone)
        }
      />
    </>
  );
}
