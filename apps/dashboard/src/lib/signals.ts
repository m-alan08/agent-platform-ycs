import type { CoordinationSignal } from '@ycs/protocol';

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
