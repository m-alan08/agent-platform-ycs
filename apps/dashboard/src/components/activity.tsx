'use client';

import type { ActivityEvent, ActorRef, Message } from '@ycs/protocol';
import Link from 'next/link';
import { cx, label, relTime } from '@/lib/format';
import { useLive } from '@/lib/live';
import { Actor } from './directory';
import { DeliveryBadge, ProvenanceBadge } from './status';
import { Badge, Dot, Mono } from './ui';

export function describeEvent(e: ActivityEvent): {
  verb: string;
  detail: React.ReactNode;
  tone?: 'ok' | 'bad';
} {
  const d = e.data;
  switch (d.type) {
    case 'session_started':
      return { verb: 'started a session', detail: null };
    case 'session_ended':
      return { verb: 'ended its session', detail: null };
    case 'files_changed':
      return {
        verb: `changed ${d.files.length} file${d.files.length > 1 ? 's' : ''}`,
        detail: (
          <Mono>
            {d.files.slice(0, 3).join(', ')}
            {d.files.length > 3 ? ` +${d.files.length - 3}` : ''}
          </Mono>
        ),
      };
    case 'command_run':
      return {
        verb: 'ran',
        detail: <Mono>{d.command}</Mono>,
        ...(d.exitCode !== undefined && d.exitCode !== 0 ? { tone: 'bad' as const } : {}),
      };
    case 'test_run': {
      const ok = d.test.failed === 0 && d.test.exitCode === 0;
      return {
        verb: ok ? 'ran tests — passed' : 'ran tests — failed',
        detail: (
          <Mono>
            {d.test.command}: {d.test.passed} passed
            {d.test.failed ? `, ${d.test.failed} failed` : ''}, exit {d.test.exitCode}
          </Mono>
        ),
        tone: ok ? 'ok' : 'bad',
      };
    }
    case 'commit_created':
      return {
        verb: 'committed',
        detail: (
          <Mono>
            {d.sha.slice(0, 8)} {d.subject ?? ''}
          </Mono>
        ),
      };
    case 'status_changed':
      return { verb: `is ${d.status}`, detail: null };
    case 'note':
      return { verb: 'noted', detail: <span className="text-muted">{d.text}</span> };
  }
}

export function EventRow({ e, showAgent = true }: { e: ActivityEvent; showAgent?: boolean }) {
  const { recent } = useLive();
  const x = describeEvent(e);
  return (
    <li className={cx('flex items-start gap-3 px-4 py-3', recent.has(e.id) && 'flash-in')}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui">
          {showAgent && <Actor actor={{ kind: 'agent', id: e.agentId }} />}
          <span className={x.tone === 'bad' ? 'text-bad' : 'text-muted'}>{x.verb}</span>
        </div>
        {x.detail && <div className="mt-0.5 truncate">{x.detail}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {e.provenance.source === 'agent_reported' && (
          <ProvenanceBadge source={e.provenance.source} />
        )}
        {e.redacted && (
          <Badge tone="warn" title="Suspected secrets were redacted by the server">
            redacted
          </Badge>
        )}
        <time
          dateTime={e.occurredAt}
          title={e.occurredAt}
          className="w-14 text-right text-xs text-faint tabular-nums"
        >
          {relTime(e.occurredAt)}
        </time>
      </div>
    </li>
  );
}

export function MessageRow({ m }: { m: Message }) {
  const { recent } = useLive();
  return (
    <li className={cx(recent.has(m.id) && 'flash-in')}>
      <Link href={`/messages?c=${m.conversationId}`} className="block px-4 py-3 hover:bg-raised/50">
        <div className="flex items-center gap-x-1.5 text-ui">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <Actor actor={m.from} link={false} />
            <span className="text-muted">to</span>
            {m.to ? (
              <Actor actor={m.to} link={false} />
            ) : (
              <span className="text-muted">channel</span>
            )}
          </span>
          {/* Only what went wrong. How far it got otherwise is on the message itself. */}
          {(m.delivery.state === 'failed' || m.delivery.state === 'expired') && (
            <DeliveryBadge state={m.delivery.state} />
          )}
          <time className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
            {relTime(m.createdAt)}
          </time>
        </div>
        <p className="mt-0.5 truncate text-xs text-muted">
          {m.kind !== 'chat' && `${label(m.kind)}: `}
          {m.subject ?? m.body.slice(0, 120)}
        </p>
      </Link>
    </li>
  );
}

export interface AttentionItem {
  id: string;
  title: string;
  why: string;
  /** Who is expected to act. Left out when nobody in particular is. */
  who?: ActorRef | null;
  href?: string;
  urgent: boolean;
}

/** What is wrong and who acts. Why, and where, when it is opened. */
export function AttentionRow({ item: i }: { item: AttentionItem }) {
  return (
    <li>
      <details>
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-raised/50 [&::-webkit-details-marker]:hidden">
          <Dot tone={i.urgent ? 'bad' : 'warn'} label={i.urgent ? 'Urgent' : 'Soon'} />
          <span className={cx('min-w-0 flex-1 break-words', /^["“]/.test(i.title) && 'hang')}>
            {i.title}
          </span>
          {i.who && (
            <Actor actor={i.who} link={false} className="max-w-48 text-xs max-sm:max-w-32" />
          )}
        </summary>
        <p className="px-4 pb-3 pl-9 text-xs text-muted">
          {i.why}{' '}
          {i.href && (
            <Link href={i.href} className="text-fg underline">
              Open
            </Link>
          )}
        </p>
      </details>
    </li>
  );
}
