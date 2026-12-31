'use client';

import { lastUsed, preselect, rememberLast } from '@/lib/last';
import { Field } from './field';
import type { ActorRef, Message, MessageKind } from '@ycs/protocol';
import { findSecrets } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { clock, cx, humanize, label, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useLive } from '@/lib/live';
import { Actor, useDirectory } from './directory';
import { Prose } from './prose';
import { useChannels } from './channels/data';
import { DeliveryBadge } from './status';
import { ActionButton, Button, Empty, usePending, Input, Select, Textarea, LastUsed } from './ui';

/** When each step happened: on the state itself, for who points at it. */
const deliverySteps = (m: Message) =>
  [
    `Sent ${clock(m.createdAt)}`,
    m.delivery.deliveredAt && `received ${clock(m.delivery.deliveredAt)}`,
    m.delivery.acknowledgedAt && `confirmed ${clock(m.delivery.acknowledgedAt)}`,
  ]
    .filter(Boolean)
    .join(', ');

export function MessageBubble({ m, onReply }: { m: Message; onReply?: (m: Message) => void }) {
  const { me } = useIdentity();
  const { recent } = useLive();
  const [error, setError] = useState<string | null>(null);
  const toMe = m.to?.kind === 'human' && m.to.id === me?.id;
  const canAck = toMe && (m.delivery.state === 'queued' || m.delivery.state === 'delivered');
  return (
    <article
      className={cx('group px-4 py-3', recent.has(m.id) && 'flash-in')}
      aria-label={`${humanize(m.kind)} message`}
    >
      <header className="flex items-start gap-x-2 text-ui">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
          <Actor actor={m.from} />
          <span className="text-muted">to</span>
          {m.to ? <Actor actor={m.to} /> : <span className="text-muted">channel</span>}
        </div>
        <time
          dateTime={m.createdAt}
          title={m.createdAt}
          className="shrink-0 py-0.5 text-xs text-faint tabular-nums"
        >
          {relTime(m.createdAt)}
        </time>
      </header>
      {m.subject && <h3 className="mt-1.5 text-ui font-semibold">{m.subject}</h3>}
      {/* Bodies are untrusted: rendered as plain text, never as HTML. */}
      <div className="mt-1 text-ui leading-relaxed break-words text-fg/90">
        <Prose text={m.body} />
      </div>
      {/* What it is and how far it got, in one quiet line. Only the state has a colour. */}
      <footer className="mt-2 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {m.kind !== 'chat' && <span>{label(m.kind)}</span>}
        {m.taskId && (
          <Link href={`/tasks?id=${m.taskId}`} className="underline">
            Task
          </Link>
        )}
        {m.reviewRequestId && (
          <Link href={`/reviews?id=${m.reviewRequestId}`} className="underline">
            Review
          </Link>
        )}
        <DeliveryBadge state={m.delivery.state} detail={deliverySteps(m)} />
        {m.delivery.failedReason && (
          <span className="text-xs text-bad">{m.delivery.failedReason}</span>
        )}
        {m.delivery.ackNote && <span className="text-xs text-muted">“{m.delivery.ackNote}”</span>}
        <span className="flex-1" />
        {error && (
          <span role="alert" className="text-xs text-bad">
            {error}
          </span>
        )}
        {canAck && (
          <ActionButton
            size="sm"
            pendingLabel="Confirming…"
            doneLabel="Confirmed"
            onFail={(e) => setError(e.message)}
            action={async () => {
              setError(null);
              await api.ack(m.id, { as: { kind: 'human', id: me!.id }, via: 'dashboard' });
            }}
          >
            Confirm
          </ActionButton>
        )}
        {onReply && (
          <Button
            size="sm"
            variant="ghost"
            className="opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
            onClick={() => onReply(m)}
          >
            Reply
          </Button>
        )}
      </footer>
    </article>
  );
}

export function MessageThread({
  messages,
  onReply,
  follow = false,
}: {
  messages: Message[];
  onReply?: (m: Message) => void;
  /** Keep the newest message in view. Only for a thread that has its own scroll area: elsewhere it
   * would scroll the page around it, past whatever the reader opened. */
  follow?: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (follow) end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, follow]);
  if (!messages.length) return <Empty title="No messages yet" />;
  return (
    <div className="divide-y divide-line">
      {messages.map((m) => (
        <MessageBubble key={m.id} m={m} {...(onReply ? { onReply } : {})} />
      ))}
      <div ref={end} />
    </div>
  );
}

const KINDS: MessageKind[] = [
  'chat',
  'question',
  'assistance_request',
  'delegation',
  'dependency',
  'review_request',
  'handoff',
  'status_update',
];

export function Composer({
  projectId,
  defaultTo,
  replyTo,
  onCancelReply,
  onSent,
  lockRecipient,
}: {
  projectId: string;
  defaultTo?: string;
  replyTo?: Message | null;
  onCancelReply?: () => void;
  onSent?: (m: Pick<Message, 'conversationId'>) => void;
  lockRecipient?: boolean;
}) {
  const { me } = useIdentity();
  const dir = useDirectory();
  // By id: by its name a channel could be another one, or a new one. Not on a server without them.
  const { state: known, view } = useChannels();
  const channels = view?.projects.find((p) => p.id === projectId)?.channels ?? [];
  const [chosen, setTo] = useState<string | null>(defaultTo ?? null);
  const [kind, setKind] = useState<MessageKind>('chat');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [state, run] = usePending();
  // Only an AI of their own is preselected: nothing goes to another person unasked.
  const own = preselect(
    dir.agents.filter((a) => a.agent.developerId === me?.id).map((a) => `agent:${a.agent.id}`),
    lastUsed(me?.id, 'to'),
  );
  const to = chosen ?? own.value;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setTo(defaultTo ?? null);
  }, [defaultTo]);
  useEffect(() => {
    if (replyTo) {
      const other =
        replyTo.from.kind === 'human' && replyTo.from.id === me?.id ? replyTo.to : replyTo.from;
      if (other) setTo(`${other.kind}:${other.id}`);
    }
  }, [replyTo, me?.id]);

  const secret = useMemo(() => findSecrets(body + ' ' + subject), [body, subject]);
  const recipients = [
    ...dir.agents.map((a) => ({
      value: `agent:${a.agent.id}`,
      label:
        a.agent.origin === 'live'
          ? a.agent.displayName
          : `${a.agent.displayName} (${a.agent.origin})`,
    })),
    ...dir.developers
      .filter((d) => d.id !== me?.id)
      .map((d) => ({ value: `human:${d.id}`, label: d.displayName })),
  ];
  const target = recipients.find((r) => r.value === to);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!me) return setError('Choose your identity in Settings first.');
    setError(null);
    await run(deliver, (err) => setError(err.message));
  }

  async function deliver() {
    const isChannel = to.startsWith('#');
    const [k, id] = to.split(':');
    const clientMessageId = `dash-${crypto.randomUUID()}`;
    if (isChannel && known !== 'off') {
      if (!view) throw new Error('The channels are not loaded yet. Try again.');
      const channel = channels.find((c) => `#${c.name}` === to);
      if (!channel) throw new Error('This channel is not there.');
      const post = await api.post(channel.id, {
        as: { kind: 'human', id: me!.id },
        body: subject ? `**${subject}**\n\n${body}` : body,
        ...(replyTo?.conversationId === channel.id ? { inReplyTo: replyTo.id } : {}),
        clientMessageId,
      });
      return sent(post.channelId);
    }
    const m = await api.sendMessage({
      project: projectId,
      as: { kind: 'human', id: me!.id },
      ...(isChannel
        ? { channel: to.slice(1) }
        : { to: { kind: k as 'agent', id: id! } as ActorRef }),
      kind,
      ...(subject ? { subject } : {}),
      body,
      ...(replyTo ? { inReplyTo: replyTo.id } : {}),
      ...(replyTo?.taskId ? { taskId: replyTo.taskId } : {}),
      clientMessageId,
      via: 'dashboard',
    });
    sent(m.conversationId);
  }

  function sent(conversationId: string) {
    rememberLast(me!.id, 'to', to);
    setBody('');
    setSubject('');
    onSent?.({ conversationId });
  }

  return (
    <form onSubmit={send} className="space-y-2.5 border-t border-line bg-panel p-4">
      {replyTo && (
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="min-w-0 flex-1 truncate">
            Reply to: {replyTo.subject ?? replyTo.body.slice(0, 120)}
          </span>
          {onCancelReply && (
            <Button size="sm" variant="ghost" onClick={onCancelReply}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {lockRecipient && target ? null : (
        <div>
          <Field value={to} check={false} problem={(v) => (v ? null : 'Choose who gets this')}>
            {(f) => (
              <Select
                {...f}
                aria-label="To"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                required
              >
                <option value="">To…</option>
                <optgroup label="Agents">
                  {recipients
                    .filter((r) => r.value.startsWith('agent'))
                    .map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="People">
                  {recipients
                    .filter((r) => r.value.startsWith('human'))
                    .map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Channels">
                  {(known === 'on' ? channels.map((c) => `#${c.name}`) : ['#general', to])
                    .filter((name, i, all) => name.startsWith('#') && all.indexOf(name) === i)
                    .map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                </optgroup>
              </Select>
            )}
          </Field>
          <LastUsed shown={own.last && to === own.value} />
        </div>
      )}
      <Textarea
        aria-label="Message"
        placeholder={replyTo ? 'Reply…' : 'Message…'}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        required
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey))
            (e.currentTarget.form as HTMLFormElement).requestSubmit();
        }}
      />
      {secret.length > 0 && (
        <p role="alert" className="text-xs text-bad">
          This looks like it contains a password or key. Remove it to send.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      <details className="text-xs">
        <summary className="w-fit cursor-pointer text-muted hover:text-fg">Options</summary>
        <div className="mt-2 grid gap-2.5 sm:grid-cols-[1fr_170px]">
          <Input
            aria-label="Subject"
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
          <Select
            aria-label="Type"
            value={kind}
            onChange={(e) => setKind(e.target.value as MessageKind)}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </Select>
        </div>
      </details>
      <div className="flex items-center gap-3">
        <p className="flex-1 text-xs text-faint">
          {to.startsWith('agent:') && 'Seen when the agent next checks its inbox.'}
        </p>
        <Button
          type="submit"
          variant="primary"
          disabled={!to || !body || secret.length > 0}
          state={state}
          pendingLabel="Sending…"
          doneLabel="Sent"
        >
          Send
        </Button>
      </div>
    </form>
  );
}
