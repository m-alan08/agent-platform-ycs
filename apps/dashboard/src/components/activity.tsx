'use client';

import type { ActivityEvent, CoordinationSignal, Message } from '@ycs/protocol';
import Link from 'next/link';
import { cx, humanize, relTime } from '@/lib/format';
import { useLive } from '@/lib/live';
import { Actor } from './directory';
import { DeliveryBadge, ProvenanceBadge } from './status';
import { Badge, Mono } from './ui';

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
            {d.test.command} · {d.test.passed} passed
            {d.test.failed ? `, ${d.test.failed} failed` : ''} · exit {d.test.exitCode}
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
    <li className={cx('flex items-start gap-3 px-3 py-2', recent.has(e.id) && 'flash-in')}>
      <span
        className={cx(
          'mt-1.5 size-1.5 shrink-0 rounded-full',
          x.tone === 'ok' ? 'bg-ok' : x.tone === 'bad' ? 'bg-bad' : 'bg-line-strong',
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px]">
          {showAgent && <Actor actor={{ kind: 'agent', id: e.agentId }} />}
          <span className="text-muted">{x.verb}</span>
        </div>
        {x.detail && <div className="mt-0.5 truncate">{x.detail}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {e.provenance.source !== 'system_derived' && (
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
          className="w-14 text-right text-2xs text-faint tabular-nums"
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
    <li className={cx('px-3 py-2', recent.has(m.id) && 'flash-in')}>
      <Link href={`/messages?c=${m.conversationId}`} className="block">
        <div className="flex items-center gap-1.5 text-[13px]">
          <Actor actor={m.from} link={false} />
          <span className="text-faint">→</span>
          {m.to ? <Actor actor={m.to} link={false} /> : <span className="text-muted">channel</span>}
          <span className="flex-1" />
          <DeliveryBadge state={m.delivery.state} via={m.delivery.deliveredVia} />
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <Badge>{humanize(m.kind)}</Badge>
          <span className="min-w-0 flex-1 truncate text-xs text-muted">
            {m.subject ?? m.body.slice(0, 120)}
          </span>
          <time className="text-2xs text-faint">{relTime(m.createdAt)}</time>
        </div>
      </Link>
    </li>
  );
}

const sigTone = { action: 'bad', warning: 'warn', info: 'info' } as const;
const sigLabel: Record<CoordinationSignal['kind'], string> = {
  file_overlap: 'Same files edited',
  scope_overlap: 'Potential overlap',
  scope_conflict: 'Confirmed conflict',
  unclaimed_work: 'No declared scope',
  inactive_owner: 'Owner inactive',
  outdated_review: 'Outdated review',
  unanswered_message: 'Unanswered',
  awaiting_review: 'Awaiting review',
  blocked_by_dependency: 'Blocked',
  stale_assignment: 'Not started',
  context_gap: 'Missing context',
};

export function SignalRow({ s }: { s: CoordinationSignal }) {
  const task = s.subjects.find((x) => x.type === 'task');
  const msg = s.subjects.find((x) => x.type === 'message');
  const href = task
    ? `/tasks?id=${task.id}`
    : msg
      ? `/messages`
      : s.subjects.find((x) => x.type === 'agent')
        ? `/agents/${s.subjects.find((x) => x.type === 'agent')!.id}`
        : undefined;
  const body = (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <Badge tone={sigTone[s.severity]} className="mt-px w-[108px] justify-center">
        {sigLabel[s.kind]}
      </Badge>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">{s.title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{s.detail}</p>
      </div>
    </div>
  );
  return <li className="hover:bg-raised/50">{href ? <Link href={href}>{body}</Link> : body}</li>;
}
