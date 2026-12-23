'use client';

import type {
  ConnectionState,
  DeliveryState,
  ProvenanceSource,
  TaskState,
  VerificationSummary,
} from '@ycs/protocol';
import { humanize } from '@/lib/format';
import { Badge, Dot } from './ui';

export function ConnectionBadge({ state }: { state: ConnectionState | undefined }) {
  const s = state ?? 'ended';
  const map = {
    online: { tone: 'ok', text: 'Online', title: 'Heartbeat within the last 90s' },
    stale: { tone: 'warn', text: 'Stale', title: 'No heartbeat for 90s–10m' },
    offline: { tone: 'faint', text: 'Offline', title: 'No heartbeat for over 10 minutes' },
    ended: { tone: 'faint', text: 'No session', title: 'No active session' },
  } as const;
  const m = map[s];
  return (
    <span title={m.title} className="inline-flex items-center gap-1.5 text-xs text-muted">
      <Dot tone={m.tone} pulse={s === 'online'} />
      {m.text}
    </span>
  );
}

export const deliveryMeta: Record<
  DeliveryState,
  { tone: 'neutral' | 'info' | 'ok' | 'bad' | 'warn'; label: string; title: string }
> = {
  queued: {
    tone: 'neutral',
    label: 'Queued',
    title:
      'Stored. The recipient has not checked its inbox yet. Agents are not notified automatically.',
  },
  delivered: {
    tone: 'info',
    label: 'Retrieved',
    title:
      'The recipient retrieved it through the inbox API. This does not mean it was read or acted on.',
  },
  acknowledged: {
    tone: 'ok',
    label: 'Acknowledged',
    title: 'The recipient explicitly acknowledged it.',
  },
  failed: { tone: 'bad', label: 'Failed', title: 'An adapter reported delivery failure.' },
  expired: { tone: 'warn', label: 'Expired', title: 'Expired before acknowledgment.' },
  posted: {
    tone: 'neutral',
    label: 'Posted',
    title: 'Channel post. No per-recipient delivery tracking.',
  },
};

export function DeliveryBadge({ state, via }: { state: DeliveryState; via?: string | undefined }) {
  const m = deliveryMeta[state];
  return (
    <Badge tone={m.tone} title={m.title + (via ? ` (via ${via})` : '')}>
      {m.label}
    </Badge>
  );
}

const taskTone: Record<TaskState, 'neutral' | 'info' | 'accent' | 'warn' | 'ok' | 'bad'> = {
  unassigned: 'neutral',
  assigned: 'info',
  in_progress: 'accent',
  blocked: 'bad',
  review_requested: 'warn',
  completed: 'ok',
  verified: 'ok',
  cancelled: 'neutral',
};
export function TaskStateBadge({ state }: { state: TaskState }) {
  return (
    <Badge tone={taskTone[state]}>{state === 'verified' ? '✓ verified' : humanize(state)}</Badge>
  );
}

export function ProvenanceBadge({ source }: { source: ProvenanceSource }) {
  const m = {
    observed: {
      tone: 'ok',
      label: 'observed',
      title: 'Captured mechanically by a collector/tool, not composed by a model',
    },
    agent_reported: {
      tone: 'neutral',
      label: 'agent-reported',
      title: 'An agent asserted this. Unverified.',
    },
    human_entered: { tone: 'accent', label: 'human', title: 'Entered by a human' },
    system_derived: { tone: 'neutral', label: 'system', title: 'Computed by the server' },
  } as const;
  const x = m[source];
  return (
    <Badge tone={x.tone} title={x.title}>
      {x.label}
    </Badge>
  );
}

/** The verification ladder: each signal shown separately, never collapsed into "done". */
export function VerificationLadder({ v }: { v: VerificationSummary }) {
  const short = (c?: string | null) => (c ? c.slice(0, 10) : 'none');
  // (1.7.0) A signal that does not speak for the current implementation carries no weight.
  const testStale = v.testOutdated
    ? ` (outdated: the implementation is now ${short(v.latestCommit)})`
    : v.testUnpinned
      ? ' (not pinned to an implementation commit)'
      : '';
  const reviewStale = v.reviewOutdated
    ? ` of ${short(v.reviewedCommit)} (outdated: the implementation is now ${short(v.latestCommit)})`
    : v.reviewUnpinned
      ? ' (not pinned to the implementation commit and repository)'
      : '';
  const rows: Array<{ label: string; state: 'yes' | 'no' | 'bad'; detail: string }> = [
    {
      label: 'Agent-reported completion',
      state: v.agentClaimedComplete ? 'yes' : 'no',
      detail: v.agentClaimedComplete ? 'An agent moved this to completed' : 'No completion claim',
    },
    {
      label: 'Observed implementation activity',
      state: v.activityObserved ? 'yes' : 'no',
      detail: v.activityObserved ? 'Observed file/commit activity linked' : 'None linked',
    },
    {
      label: 'Executed tests (observed)',
      state:
        v.latestObservedTest === 'failed'
          ? 'bad'
          : v.latestObservedTest === 'passed' && !testStale
            ? 'yes'
            : 'no',
      detail: v.latestObservedTest
        ? `Latest observed run ${v.latestObservedTest}${testStale}`
        : 'No observed test run linked',
    },
    {
      label: 'Independent agent review',
      state:
        v.independentReview === 'request_changes'
          ? 'bad'
          : v.independentReview === 'approve' && !reviewStale
            ? 'yes'
            : 'no',
      detail: v.independentReview
        ? `${humanize(v.independentReview)}${reviewStale}`
        : 'Not reviewed',
    },
    {
      label: 'Human approval',
      state: v.humanApproved && !v.approvalOutdated ? 'yes' : 'no',
      detail: !v.humanApproved
        ? 'Not approved'
        : v.approvalOutdated
          ? `Approved ${short(v.approvedCommit)}; outdated: the implementation is now ${short(v.latestCommit)}`
          : `Approved by a human${v.approvedCommit ? ` (${short(v.approvedCommit)})` : ''}`,
    },
  ];
  return (
    <ol className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.label} className="flex items-center gap-3 py-2 text-[13px]">
          <span
            aria-label={r.state === 'yes' ? 'yes' : r.state === 'bad' ? 'negative' : 'no'}
            className={
              r.state === 'yes'
                ? 'flex size-4 items-center justify-center rounded-full bg-ok/15 text-[10px] text-ok'
                : r.state === 'bad'
                  ? 'flex size-4 items-center justify-center rounded-full bg-bad/15 text-[10px] text-bad'
                  : 'size-4 rounded-full border border-dashed border-line-strong'
            }
          >
            {r.state === 'yes' ? '✓' : r.state === 'bad' ? '✕' : ''}
          </span>
          <span className="flex-1">{r.label}</span>
          <span className="text-xs text-muted">{r.detail}</span>
        </li>
      ))}
    </ol>
  );
}
