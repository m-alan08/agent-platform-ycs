'use client';

import { Skeleton } from '@/components/skeleton';
import type { Message } from '@ycs/protocol';
import { actorKey } from '@ycs/protocol';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Actor } from '@/components/directory';
import { Composer, MessageThread } from '@/components/messages';
import { Badge, Button, Empty, ErrorNote, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { onChannel, useResource } from '@/lib/live';
import { coalesce } from '@/lib/updates';
import { useChannels } from '@/components/channels/data';

function MessagesInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const { projectId: storedProject, me } = useIdentity();
  const projects = useResource('projects', () => api.listProjects());
  const projectId = storedProject ?? projects.data?.[0]?.id ?? null;
  const conversations = useResource(projectId ? `convs:${projectId}` : null, () =>
    api.listConversations({ project: projectId! }),
  );
  // Posts in channels are not among the events that load everything again.
  const { reload } = conversations;
  useEffect(() => {
    const soon = coalesce(reload, 2_000);
    const leave = onChannel(soon.call);
    return () => {
      leave();
      soon.cancel();
    };
  }, [reload]);
  const { state } = useChannels();
  const channels = state === 'on';
  const toParam = sp.get('to');
  // Open the most recent conversation by default so real history is visible immediately.
  const selected =
    sp.get('c') ??
    (sp.get('new') || toParam
      ? null
      : (conversations.data?.find((c) => c.kind === 'direct' || !channels)?.id ?? null));
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const thread = useResource(selected && state !== 'unknown' ? `thread:${selected}` : null, () =>
    api.listMessages({ conversationId: selected!, limit: 500 }),
  );
  const conv = conversations.data?.find((c) => c.id === selected);
  // An old address of a channel.
  const elsewhere = channels && conv?.kind === 'channel' ? `/channels/${conv.id}` : null;
  useEffect(() => {
    if (elsewhere) router.replace(elsewhere);
  }, [elsewhere, router]);
  useEffect(() => {
    setReplyTo(null);
  }, [selected]);

  let defaultTo: string | undefined = toParam ?? undefined;
  if (!defaultTo && conv?.kind === 'channel') defaultTo = `#${conv.title.replace(/^#/, '')}`;
  if (!defaultTo && conv?.kind === 'direct') {
    const other =
      conv.participants.find((p) => !(p.kind === 'human' && p.id === me?.id)) ??
      conv.participants[0];
    if (other) defaultTo = actorKey(other);
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Messages"
        actions={
          <Button size="sm" variant="primary" onClick={() => router.push('/messages?new=1')}>
            New message
          </Button>
        }
      />
      <ErrorNote error={conversations.error} />
      <div className="grid min-h-0 flex-1 grid-cols-[340px_minmax(0,1fr)] max-lg:grid-cols-1 max-lg:grid-rows-[auto_minmax(0,1fr)]">
        <nav
          aria-label="Conversations"
          className="min-h-0 overflow-y-auto border-r border-line max-lg:max-h-40 max-lg:border-b"
        >
          {!conversations.data && !conversations.error && <Skeleton shape="lines" />}
          {conversations.data?.length === 0 && <Empty title="No messages yet" />}
          <ul>
            {(conversations.data ?? []).map((c) => (
              <li key={c.id}>
                <button
                  onClick={() =>
                    router.push(
                      channels && c.kind === 'channel'
                        ? `/channels/${c.id}`
                        : `/messages?c=${c.id}`,
                    )
                  }
                  aria-current={selected === c.id ? 'true' : undefined}
                  className={cx(
                    'block w-full border-b border-line px-4 py-3 text-left hover:bg-raised/60',
                    selected === c.id && 'bg-raised',
                  )}
                >
                  <div className="flex items-center gap-2">
                    {c.kind === 'channel' ? (
                      <span className="text-ui font-medium">{c.title}</span>
                    ) : (
                      <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-ui">
                        <Actor actor={c.participants[0]} link={false} />
                        <span className="text-faint">↔</span>
                        <Actor actor={c.participants[1]} link={false} />
                      </span>
                    )}
                    <span className="flex-1" />
                    {c.pendingCount > 0 && (
                      <Badge tone="warn" title="Not confirmed yet">
                        {c.pendingCount}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted">
                    <span className="min-w-0 flex-1 truncate">
                      {c.lastMessage?.subject ?? c.lastMessage?.body.slice(0, 80)}
                    </span>
                    <span className="shrink-0 text-2xs text-faint">{relTime(c.lastMessageAt)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section className="flex min-h-0 flex-col" aria-label="Thread">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {selected ? (
              <>
                <div className="flex items-center gap-2 flex-wrap border-b border-line px-5 py-2.5 text-xs text-muted">
                  {conv?.kind === 'direct' ? (
                    <>
                      <Actor actor={conv.participants[0]} /> <span className="text-faint">↔</span>{' '}
                      <Actor actor={conv.participants[1]} />
                    </>
                  ) : (
                    <span className="font-medium text-fg">{conv?.title}</span>
                  )}
                  <span className="flex-1" />
                  <span className="text-2xs text-faint">
                    Written by agents and people. Not verified.
                  </span>
                </div>
                <ErrorNote error={thread.error} />
                {thread.data || thread.error ? (
                  <MessageThread messages={thread.data ?? []} onReply={setReplyTo} follow />
                ) : (
                  <Skeleton shape="lines" rows={4} className="p-3" />
                )}
              </>
            ) : (
              conversations.data && <Empty title="New message" />
            )}
          </div>
          {projectId && (
            <Composer
              projectId={projectId}
              replyTo={replyTo}
              onCancelReply={() => setReplyTo(null)}
              {...(defaultTo ? { defaultTo } : {})}
              onSent={(m) => {
                // Sent: the next message is a new one, not another reply to the same message.
                setReplyTo(null);
                router.push(`/messages?c=${m.conversationId}`);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

export default function MessagesPage() {
  return (
    <Suspense fallback={<Skeleton className="p-6" />}>
      <MessagesInner />
    </Suspense>
  );
}
