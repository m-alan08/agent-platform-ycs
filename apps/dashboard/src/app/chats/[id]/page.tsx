'use client';

import type { ChatChanges, ChatDetail, ChatEntry } from '@ycs/protocol';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AiChoice, Composer } from '@/components/composer';
import { Prose } from '@/components/prose';
import { Dot, ErrorNote } from '@/components/ui';
import { api } from '@/lib/api';
import { isBusy, newTeammates, readers, stateLine } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

export default function ChatPage() {
  const { id } = useParams<{ id: string }>();
  // A new key per chat: nothing typed or chosen in one carries over to another.
  return <ChatView key={id} id={id} />;
}

function ChatView({ id }: { id: string }) {
  const { me, auth } = useIdentity();
  const res = useResource(`chat:${id}`, () => api.getChat(id));
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const [ai, setAi] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const chat = res.data?.chat;
  const entries = res.data?.entries ?? [];
  const count = entries.length;
  const state = chat?.status.state;
  const ready = !!options.data; // the box below grows when it is
  const shown = useRef(false);

  // Start at the newest part, and stay there while the reader is there.
  useEffect(() => {
    const box = document.getElementById('main');
    if (!count || !box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 400;
    if (!shown.current || near) end.current?.scrollIntoView({ block: 'end' });
    shown.current = true;
  }, [count, state, ready]);

  if (!chat)
    return res.error ? (
      <>
        <h1 className="sr-only">Chat</h1>
        <ErrorNote error={res.error} />
      </>
    ) : (
      <h1 className="sr-only">Chat</h1>
    );

  const as = { kind: 'human' as const, id: me?.id ?? '' };
  const own = me?.id === chat.ownerId;
  const project = options.data?.places.find((p) => p.projectId === chat.projectId)?.projectName;
  const ais = (options.data?.ais ?? []).filter(
    (a) => a.answers && a.projectIds.includes(chat.projectId),
  );
  const chosen = ais.some((a) => a.id === ai) ? ai : '';
  const waiting = ['limited', 'unavailable'].includes(chat.status.state);
  const stop = async () => {
    await api.stopChat(id, { as });
    res.reload();
  };

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 flex h-14 items-center gap-3 bg-bg px-6 max-sm:px-4">
        <h1 className="min-w-0 truncate text-[15px] font-medium">{chat.title}</h1>
        <p className="min-w-0 shrink-0 truncate text-[13px] text-muted">
          {own ? chat.repository : chat.ownerName}
        </p>
      </header>

      <div className="mx-auto w-full max-w-[720px] flex-1 space-y-7 px-4 pt-4 pb-10 text-[15px] leading-[1.65]">
        {entries.map((e, i) => (
          <Entry key={e.id + e.type} entry={e} entries={entries} index={i} ownerId={chat.ownerId} />
        ))}
        <State
          detail={res.data!}
          own={own}
          provider={providerOf(options.data?.ais, chat.status.agentId)}
        />
      </div>

      <div className="sticky bottom-0 bg-bg px-4 pb-4">
        <div className="mx-auto max-w-[720px]">
          {own ? (
            <Composer
              label="Reply"
              disabled={!ais.length}
              mustStop={isBusy(chat.status)}
              onStop={isBusy(chat.status) || waiting ? stop : undefined}
              onSend={async (text) => {
                await api.sendToChat(id, { as, text, ...(chosen ? { agentId: chosen } : {}) });
                res.reload();
              }}
              note={project && readers(project, auth === 'required')}
            >
              {options.data && <AiChoice ais={ais} value={chosen} onChange={setAi} />}
            </Composer>
          ) : (
            <p className="py-3 text-center text-[13px] text-muted">
              Only {chat.ownerName} can write here.
            </p>
          )}
        </div>
      </div>
      <div ref={end} />
    </div>
  );
}

const providerOf = (ais: Array<{ id: string; provider: string }> | undefined, id: string | null) =>
  ais?.find((a) => a.id === id)?.provider;

function Entry({
  entry: e,
  entries,
  index,
  ownerId,
}: {
  entry: ChatEntry;
  entries: ChatEntry[];
  index: number;
  ownerId: string;
}) {
  if (e.type === 'message') {
    const news = newTeammates(entries, index);
    return (
      <div className="flex flex-col items-end gap-2">
        <p className="max-w-[85%] rounded-3xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap">
          {e.text}
        </p>
        {news.map((t) => (
          <p key={t.chatId} className="max-w-[85%] text-right text-[13px] text-muted">
            Knows about {t.ownerName}’s work:{' '}
            <Link href={`/chats/${t.chatId}`} className="underline hover:text-fg">
              {t.title}
            </Link>
          </p>
        ))}
      </div>
    );
  }
  if (e.type === 'switch') {
    const text = e.limit
      ? `${e.fromName} reached its limit. ${e.toName} is continuing.`
      : `${e.toName} is continuing.`;
    return (
      <div className="space-y-7">
        {e.changes && <Changes changes={e.changes} draft />}
        <Switch text={text} summary={e.summary} />
      </div>
    );
  }
  const whose = (owner: { id: string; name: string }, name: string) =>
    owner.id === ownerId ? name : `${owner.name}’s ${name}`;
  if (e.type === 'agent_message')
    return (
      <div className="border-l-2 border-line-strong pl-4">
        <p className="mb-1 text-[13px] text-muted">
          {whose(e.fromOwner, e.fromName)} to {whose(e.toOwner, e.toName)}
        </p>
        <Prose text={e.text} />
      </div>
    );
  return (
    <div>
      <p className="mb-1 text-[13px] text-muted">{e.agentName}</p>
      <Prose text={e.text} />
      {e.changes && (
        <div className="mt-4">
          <Changes changes={e.changes} />
        </div>
      )}
      {e.problem && <p className="mt-3 text-[13px] break-words text-warn">{e.problem}</p>}
    </div>
  );
}

function Changes({ changes: c, draft }: { changes: ChatChanges; draft?: boolean }) {
  return (
    <p className="flex items-center gap-3 rounded-xl border border-line px-4 py-2.5 text-[13px]">
      <span className="shrink-0 font-medium">
        {draft && 'Draft saved, '}
        {c.files} {c.files === 1 ? 'file' : 'files'} changed
      </span>
      <span className="shrink-0 tabular-nums">
        <span className="text-ok">+{c.added}</span> <span className="text-bad">−{c.removed}</span>
      </span>
      {c.branch && (
        <span
          title={`On this branch, on the computer that did the work: ${c.branch}`}
          className="ml-auto min-w-0 truncate font-mono text-xs text-muted"
        >
          {c.branch}
        </span>
      )}
    </p>
  );
}

/** The work goes from one AI to the next. What the next one was told is one click away. */
function Switch({ text, summary }: { text: string; summary: string | null }) {
  const line =
    'flex items-center gap-4 text-[13px] text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line';
  if (!summary) return <p className={line}>{text}</p>;
  return (
    <details>
      <summary
        className={`${line} cursor-pointer list-none rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-fg [&::-webkit-details-marker]:hidden`}
      >
        <span className="text-center decoration-line-strong underline-offset-4 hover:underline">
          {text}
        </span>
      </summary>
      <div className="mt-4 rounded-2xl bg-raised/60 px-5 py-4 text-[13px] leading-relaxed">
        <Prose text={summary} />
      </div>
    </details>
  );
}

const EXECUTOR: Record<string, string> = { 'claude-code': 'claude', codex: 'codex' };
const SLOW_MS = 20_000;

function State({
  detail,
  own,
  provider,
}: {
  detail: ChatDetail;
  own: boolean;
  provider?: string | undefined;
}) {
  const { status } = detail.chat;
  const since = Date.parse(detail.entries.at(-1)?.at ?? detail.chat.updatedAt);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (status.state !== 'queued') return;
    const t = setTimeout(() => setSlow(true), Math.max(0, since + SLOW_MS - Date.now()));
    return () => clearTimeout(t);
  }, [status.state, since]);
  const text = stateLine(status);
  const executor = provider && EXECUTOR[provider];
  return (
    <div role="status" className="text-[13px] text-muted empty:hidden">
      {text && (
        <p className="flex items-center gap-2.5">
          {isBusy(status) && <Dot tone="faint" pulse />}
          {text}
        </p>
      )}
      {status.state === 'failed' && status.reason && (
        <p className="mt-1 break-words">{status.reason}</p>
      )}
      {own && slow && (
        <p className="mt-2">
          Start it on your computer:{' '}
          <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs">
            pnpm ycs worker{executor ? ` --executor ${executor}` : ''}
          </code>
        </p>
      )}
    </div>
  );
}
