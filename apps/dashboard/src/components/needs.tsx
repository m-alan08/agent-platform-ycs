'use client';

import type { ChatListItem, PartOf } from '@ycs/protocol';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { stateLine } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { WHY, askedBack, needsOf, prNeeds, wanted } from '@/lib/needs';
import { stoppedOf } from '@/lib/schedules';
import { NotifyMe, useAttention } from './attention';
import { NeedRow } from './need-row';
import { OwnerLooks, useOwnerLooks } from './owner-looks';
import { OverlapChoices } from './overlap-ask';
import { StoppedSchedules, useSchedules } from './scheduled';
import { ActionButton } from './ui';

/** More than these are behind a button. */
const FEW = 4;

/**
 * The person's own chats that wait for them, at the top of the sidebar and right under what
 * teammates' AIs ask: what the AI asks can be answered here, without opening the chat.
 */
export function NeedsYou({ alone }: { alone: boolean }) {
  const { me } = useIdentity();
  const { chats, finished, handovers } = useAttention();
  const router = useRouter();
  const path = usePathname();
  // In the chat that is open it stands already.
  const needs = (me ? needsOf(chats.data ?? [], me.id, finished) : []).filter(
    (n) => path !== `/chats/${n.chat.id}`,
  );
  const given = handovers.data ?? [];
  const looks = useOwnerLooks();
  const schedules = useSchedules();
  const stopped = stoppedOf(schedules.data).length;
  const [all, setAll] = useState(false);
  // One's own chats below stay on the screen.
  const shown = all ? needs : needs.slice(0, Math.max(1, FEW - given.length));
  if (!needs.length && !given.length && !looks.data?.length && !stopped) return null;
  return (
    <section aria-label="Needs you" className={alone ? 'pt-5' : 'pt-2'}>
      {alone && (
        <div className="flex items-baseline justify-between px-2 pb-1">
          <h2 className="text-xs text-muted">Needs you</h2>
          <NotifyMe />
        </div>
      )}
      <ul>
        <OwnerLooks looks={looks} />
        <StoppedSchedules schedules={schedules} />
        {given.map((h) => (
          <NeedRow
            key={h.id}
            mark="needs"
            title={`${h.from.name} hands over`}
            text={[h.title, h.note].filter(Boolean).join(': ')}
          >
            <div className="flex flex-wrap gap-1">
              <ActionButton
                size="xs"
                variant="soft"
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
                size="xs"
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
          </NeedRow>
        ))}
        {shown.map(({ chat, why }) => {
          const row = { chat, me: me!.id, onDone: chats.reload };
          return why === 'asks' && askedBack(chat) ? (
            <AskedBack key={chat.id} chat={chat} />
          ) : why === 'asks' ? (
            <Asks key={chat.id} {...row} />
          ) : why === 'paused' ? (
            <Overlap key={chat.id} {...row} />
          ) : why === 'pr' ? (
            <PullRequest key={chat.id} {...row} />
          ) : (
            <NeedRow
              key={chat.id}
              mark={why === 'failed' ? 'failed' : why === 'blocked' ? 'needs' : null}
              title={chat.title}
              text={WHY[why] ?? stateLine(chat.status)}
              href={`/chats/${chat.id}`}
            />
          );
        })}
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

type Row = { chat: ChatListItem; me: string; onDone: () => void };

/** The question that is open, if it is one of a few buttons. Anything longer is answered in the chat. */
function Asks({ chat, me, onDone }: Row) {
  const parts = useResource(`chat-parts:${chat.id}`, () => api.chatParts(chat.id));
  const [error, setError] = useState<string | null>(null);
  const open = Object.entries(parts.data?.runs ?? {}).flatMap(([runId, r]) =>
    r.parts.flatMap((p) => (p.kind === 'ask' && p.state === 'open' ? [{ runId, p }] : [])),
  )[0] as { runId: string; p: PartOf<'ask'> } | undefined;
  const p = open?.p;
  // The long ones, such as "Always allow" with what it covers, under the short ones.
  const quick =
    p?.options?.length && !p.questions?.length
      ? p.options.toSorted((a, b) => Number(a.kind === 'always') - Number(b.kind === 'always'))
      : null;
  return (
    <NeedRow
      mark="needs"
      title={chat.title}
      text={p?.title ?? stateLine(chat.status)}
      code={p && wanted(p)}
      href={`/chats/${chat.id}`}
    >
      {quick && (
        <div className="flex flex-wrap gap-1">
          {quick.map((o, i) => (
            <ActionButton
              key={o.id}
              size="xs"
              variant={i ? 'ghost' : 'soft'}
              className="h-auto min-h-6 max-w-full py-0.5 text-left whitespace-normal [overflow-wrap:anywhere]"
              pendingLabel="Sending…"
              action={() => {
                setError(null);
                return api
                  .answerAsk(chat.id, p!.id, {
                    ...{ as: { kind: 'human', id: me }, runId: open!.runId, option: o.id },
                  })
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
    </NeedRow>
  );
}

/**
 * Asked to fix its pull request by "Keep this pull request green", its AI changed nothing: what it
 * answered instead, which its person answers in the chat.
 */
function AskedBack({ chat }: { chat: ChatListItem }) {
  const detail = useResource(`chat:${chat.id}:`, () => api.getChat(chat.id));
  const answer = detail.data?.entries.findLast((e) => e.type === 'answer')?.text.trim();
  return (
    <NeedRow
      mark="needs"
      title={chat.title}
      text={answer || (chat.pullRequest && prNeeds(chat.pullRequest))}
      href={`/chats/${chat.id}`}
    />
  );
}

/** It stopped for a teammate's work on the same lines: go on, leave it, or split. */
function Overlap({ chat, me, onDone }: Row) {
  const detail = useResource(`chat:${chat.id}:`, () => api.getChat(chat.id));
  const pause = detail.data?.pause;
  return (
    <NeedRow
      mark="needs"
      title={chat.title}
      text={
        pause
          ? `${pause.ownerName} changes the same lines in “${pause.title}”`
          : stateLine(chat.status)
      }
      href={`/chats/${chat.id}`}
    >
      {pause && (
        <OverlapChoices
          size="xs"
          other={pause.ownerName}
          onChoose={(choice) =>
            api.answerOverlap(chat.id, { as: { kind: 'human', id: me }, choice }).then(onDone)
          }
        />
      )}
    </NeedRow>
  );
}

/** Its pull request needs work: the chat's own AI is asked to do it, with what GitHub says. */
function PullRequest({ chat, me, onDone }: Row) {
  const [error, setError] = useState<string | null>(null);
  return (
    <NeedRow
      mark="needs"
      title={chat.title}
      text={chat.pullRequest && prNeeds(chat.pullRequest)}
      href={`/chats/${chat.id}`}
    >
      <ActionButton
        size="xs"
        variant="soft"
        pendingLabel="Sending…"
        action={() => {
          setError(null);
          return api.fixPullRequest(chat.id, { as: { kind: 'human', id: me } }).then(onDone);
        }}
        onFail={(e) => setError(e.message)}
      >
        Fix
      </ActionButton>
      {error && (
        <p role="alert" className="text-xs break-words text-bad">
          {error}
        </p>
      )}
    </NeedRow>
  );
}
