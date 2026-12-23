import type { CoordinationSignal, SummaryItem } from '@ycs/protocol';

const SEVERITY = { action: 0, warning: 1, info: 2 } as const;

/** Within one severity: how directly the signal blocks someone, most direct first. */
const RANK: Record<CoordinationSignal['kind'], number> = {
  scope_conflict: 0,
  blocked_by_dependency: 1,
  unanswered_message: 2,
  awaiting_review: 3,
  outdated_review: 4,
  inactive_owner: 5,
  scope_overlap: 6,
  file_overlap: 7,
  stale_assignment: 8,
  context_gap: 9,
  unclaimed_work: 10,
};
export const KIND_ORDER = Object.keys(RANK) as Array<CoordinationSignal['kind']>;

/** A newer server may send a kind this dashboard does not know: it sorts last, not first. */
const rank = (s: CoordinationSignal) => RANK[s.kind] ?? KIND_ORDER.length;

export const mostUrgentFirst = (signals: CoordinationSignal[]) =>
  [...signals].sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || rank(a) - rank(b));

/** The summary item that says the same as a signal. Kinds without one are never left out. */
const SAME: Partial<Record<CoordinationSignal['kind'], SummaryItem['kind']>> = {
  scope_conflict: 'conflict',
  scope_overlap: 'overlap',
  blocked_by_dependency: 'blocked',
  unanswered_message: 'unanswered',
  awaiting_review: 'review_pending',
  outdated_review: 'outdated_review',
  inactive_owner: 'inactive_owner',
};

/**
 * One list of what needs somebody, most urgent first. A signal is left out only when a summary
 * item says the same about the same record: that one also names who acts.
 */
export function attention(items: SummaryItem[], signals: CoordinationSignal[]) {
  const covered = new Set(
    items.flatMap((i) =>
      [i.taskId, i.otherTaskId, i.reviewId, i.messageId]
        .filter(Boolean)
        .map((id) => `${i.kind}:${id}`),
    ),
  );
  const rows = [
    ...items.map((i) => ({
      id: i.id,
      severity: i.severity,
      title: i.title,
      why: i.why,
      who: i.responsible,
      href: i.kind.startsWith('run_')
        ? '/runs'
        : i.reviewId
          ? `/reviews?id=${i.reviewId}`
          : i.taskId
            ? `/tasks?id=${i.taskId}`
            : i.messageId
              ? '/messages'
              : undefined,
    })),
    ...mostUrgentFirst(signals)
      .filter((s) => !s.subjects.some((x) => covered.has(`${SAME[s.kind]}:${x.id}`)))
      .map((s) => {
        const of = (type: string) => s.subjects.find((x) => x.type === type)?.id;
        return {
          id: s.id,
          severity: s.severity,
          title: s.title,
          why: s.detail,
          who: null,
          href: of('task')
            ? `/tasks?id=${of('task')}`
            : of('message')
              ? '/messages'
              : of('agent')
                ? `/agents/${of('agent')}`
                : undefined,
        };
      }),
  ].sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  const row = ({ severity, href, ...r }: (typeof rows)[number]) => ({
    ...r,
    ...(href ? { href } : {}),
    urgent: severity === 'action',
  });
  return {
    now: rows.filter((r) => r.severity !== 'info').map(row),
    later: rows.filter((r) => r.severity === 'info').map(row),
  };
}
