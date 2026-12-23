'use client';

import type { ActorRef, Message, MessageKind } from '@ycs/protocol';
import { findSecrets } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { clock, cx, humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useLive } from '@/lib/live';
import { Actor, useDirectory } from './directory';
import { DeliveryBadge } from './status';
import { Badge, Button, Empty, Input, Label, Mono, Select, Textarea } from './ui';

function DeliveryDetail({ m }: { m: Message }) {
  const d = m.delivery;
  const parts = [
    `sent ${clock(m.createdAt)}`,
    d.deliveredAt &&
      `retrieved ${clock(d.deliveredAt)}${d.deliveredVia ? ` via ${d.deliveredVia.replace('inbox_api:', '')}` : ''}`,
    d.acknowledgedAt && `acknowledged ${clock(d.acknowledgedAt)}`,
    d.failedAt && `failed: ${d.failedReason}`,
  ].filter(Boolean);
  return <span className="text-2xs text-faint">{parts.join(' · ')}</span>;
}

export function MessageBubble({ m, onReply }: { m: Message; onReply?: (m: Message) => void }) {
  const { me } = useIdentity();
  const { recent } = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toMe = m.to?.kind === 'human' && m.to.id === me?.id;
  const canAck = toMe && (m.delivery.state === 'queued' || m.delivery.state === 'delivered');
  return (
    <article
      className={cx('group px-5 py-3.5', recent.has(m.id) && 'flash-in')}
      aria-label={`${humanize(m.kind)} message`}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <Actor actor={m.from} />
        <span className="text-faint">→</span>
        {m.to ? <Actor actor={m.to} /> : <span className="text-muted">channel</span>}
        <Badge>{humanize(m.kind)}</Badge>
        {m.taskId && (
          <Link href={`/tasks?id=${m.taskId}`}>
            <Badge tone="accent">task {m.taskId.slice(-6)}</Badge>
          </Link>
        )}
        {m.reviewRequestId && (
          <Link href={`/reviews?id=${m.reviewRequestId}`}>
            <Badge tone="accent">review {m.reviewRequestId.slice(-6)}</Badge>
          </Link>
        )}
        <span className="flex-1" />
        <time
          dateTime={m.createdAt}
          title={m.createdAt}
          className="text-2xs text-faint tabular-nums"
        >
          {relTime(m.createdAt)}
        </time>
      </header>
      {m.subject && <h3 className="mt-1.5 text-[13px] font-semibold">{m.subject}</h3>}
      {/* Bodies are untrusted: rendered as plain text, never as HTML. */}
      <div className="mt-1 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-fg/90">
        {m.body}
      </div>
      <footer className="mt-2 flex flex-wrap items-center gap-2">
        <DeliveryBadge state={m.delivery.state} via={m.delivery.deliveredVia} />
        {m.requiresAck && m.delivery.state !== 'acknowledged' && (
          <span className="text-2xs text-warn">ack requested</span>
        )}
        {m.delivery.ackNote && <span className="text-xs text-muted">“{m.delivery.ackNote}”</span>}
        <DeliveryDetail m={m} />
        <span className="flex-1" />
        {error && (
          <span role="alert" className="text-xs text-bad">
            {error}
          </span>
        )}
        {canAck && (
          <Button
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await api.ack(m.id, { as: { kind: 'human', id: me!.id }, via: 'dashboard' });
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Acknowledge
          </Button>
        )}
        {onReply && (
          <Button
            size="sm"
            variant="ghost"
            className="opacity-0 group-hover:opacity-100 focus:opacity-100"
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
  emptyText,
  onReply,
  follow = false,
}: {
  messages: Message[];
  emptyText?: string;
  onReply?: (m: Message) => void;
  /** Keep the newest message in view. Only for a thread that has its own scroll area: elsewhere it
   * would scroll the page around it, past whatever the reader opened. */
  follow?: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (follow) end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, follow]);
  if (!messages.length) return <Empty title="No messages">{emptyText}</Empty>;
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
  onSent?: (m: Message) => void;
  lockRecipient?: boolean;
}) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const [to, setTo] = useState(defaultTo ?? '');
  const [kind, setKind] = useState<MessageKind>('chat');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setTo(defaultTo ?? '');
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
      label: `${a.agent.displayName}${a.agent.origin !== 'live' ? ` (${a.agent.origin})` : ''} — ${a.connection && a.connection !== 'ended' ? a.connection : 'no session'}`,
    })),
    ...dir.developers
      .filter((d) => d.id !== me?.id)
      .map((d) => ({ value: `human:${d.id}`, label: `${d.displayName} (human)` })),
  ];
  const target = recipients.find((r) => r.value === to);
  const targetAgent = to.startsWith('agent:')
    ? dir.agents.find((a) => `agent:${a.agent.id}` === to)
    : undefined;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!me) return setError('Choose your identity in Settings first.');
    setBusy(true);
    setError(null);
    try {
      const isChannel = to.startsWith('#');
      const [k, id] = to.split(':');
      const m = await api.sendMessage({
        project: projectId,
        as: { kind: 'human', id: me.id },
        ...(isChannel
          ? { channel: to.slice(1) }
          : { to: { kind: k as 'agent', id: id! } as ActorRef }),
        kind,
        ...(subject ? { subject } : {}),
        body,
        ...(replyTo ? { inReplyTo: replyTo.id } : {}),
        ...(replyTo?.taskId ? { taskId: replyTo.taskId } : {}),
        clientMessageId: `dash-${crypto.randomUUID()}`,
        via: 'dashboard',
      });
      setBody('');
      setSubject('');
      onSent?.(m);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={send} className="space-y-2.5 border-t border-line bg-panel p-4">
      {replyTo && (
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="min-w-0 flex-1 truncate">
            Replying to: {replyTo.subject ?? replyTo.body.slice(0, 120)}
          </span>
          {onCancelReply && (
            <Button size="sm" variant="ghost" onClick={onCancelReply}>
              Cancel reply
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-2.5 sm:grid-cols-[1fr_170px]">
        <div>
          <Label htmlFor="to">To</Label>
          {lockRecipient && target ? (
            <div className="flex h-8 items-center text-[13px]">{target.label}</div>
          ) : (
            <Select id="to" value={to} onChange={(e) => setTo(e.target.value)} required>
              <option value="">Select a recipient…</option>
              <optgroup label="Agents">
                {recipients
                  .filter((r) => r.value.startsWith('agent'))
                  .map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Humans">
                {recipients
                  .filter((r) => r.value.startsWith('human'))
                  .map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Channels">
                <option value="#general">#general</option>
                {to.startsWith('#') && to !== '#general' && <option value={to}>{to}</option>}
              </optgroup>
            </Select>
          )}
        </div>
        <div>
          <Label htmlFor="kind">Type</Label>
          <Select id="kind" value={kind} onChange={(e) => setKind(e.target.value as MessageKind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {humanize(k)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <Input
        aria-label="Subject"
        placeholder="Subject (optional)"
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
      />
      <Textarea
        aria-label="Message"
        placeholder={replyTo ? `Reply to ${replyTo.subject ?? 'message'}…` : 'Write a message…'}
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
          This looks like it contains a credential ({secret.map((s) => s.type).join(', ')}). The
          server will reject it.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3">
        <p className="flex-1 text-2xs leading-snug text-faint">
          Sending as <span className="text-muted">{me?.displayName ?? '—'} (human)</span>.{' '}
          {targetAgent
            ? `Agents are not interrupted: ${targetAgent.agent.displayName} sees this when it next checks its inbox${targetAgent.connection !== 'online' ? ' (currently not online)' : ''}.`
            : to.startsWith('#')
              ? 'Channel posts have no per-recipient delivery tracking.'
              : ''}
        </p>
        <Mono className="text-2xs text-faint max-sm:hidden">⌘↵</Mono>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !to || !body || secret.length > 0}
        >
          {busy ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </form>
  );
}
