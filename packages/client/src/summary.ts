/** Plain-text rendering of a coordination summary, for agents and terminals. */
import type { ActorRef, CoordinationSummary } from '@ycs/protocol';

const LABEL: Record<string, string> = {
  conflict: 'Confirmed conflict',
  blocked: 'Blocked',
  changes_requested: 'Fixes requested',
  unanswered: 'Unanswered',
  review_pending: 'Review pending',
  overlap: 'Potential overlap',
  verification_pending: 'Not verified',
  outdated_review: 'Outdated review',
  inactive_owner: 'Owner inactive',
  unowned: 'No owner',
  run_approval: 'Run needs approval',
  run_paused: 'Run paused',
  run_failed: 'Run failed',
};

export function formatSummary(
  s: CoordinationSummary,
  names: Map<string, string>,
  opts: { me?: ActorRef; limit?: number } = {},
): string {
  const who = (a: ActorRef | null) =>
    !a
      ? 'any human'
      : (names.get(a.id) ?? `${a.kind}:${a.id}`) + (opts.me && a.id === opts.me.id ? ' (you)' : '');
  const lines: string[] = [];
  const items = s.items.slice(0, opts.limit ?? 50);
  if (!items.length) lines.push('Nothing needs action.');
  for (const it of items) {
    lines.push(`- [${LABEL[it.kind] ?? it.kind}] ${it.title}`);
    lines.push(`    why: ${it.why}`);
    lines.push(`    who: ${who(it.responsible)}`);
    lines.push(`    do:  ${it.action}`);
  }
  if (s.items.length > items.length)
    lines.push(`… and ${s.items.length - items.length} more (--json for all)`);
  if (s.task) {
    const t = s.task;
    lines.push('', `Task ${t.task.id}: ${t.task.title} [${t.task.state}]`);
    if (t.claim) lines.push(`  scope: ${t.claim.intent} (${t.claim.paths.join(', ')})`);
    if (t.task.acceptanceCriteria?.length)
      lines.push(
        '  acceptance criteria:',
        ...t.task.acceptanceCriteria.map((c, i) => `    ${i + 1}. ${c}`),
      );
    lines.push(
      t.decisions.length
        ? '  decisions that affect it:'
        : '  no recorded decisions match this task',
    );
    for (const d of t.decisions)
      lines.push(`    - (${d.kind}, ${d.support}${d.linked ? ', linked' : ''}) ${d.title}`);
    if (t.failedApproaches.length) {
      lines.push('  already failed (do not repeat without a new reason):');
      for (const f of t.failedApproaches) lines.push(`    - ${f.text} [${f.source}]`);
    }
  }
  return lines.join('\n');
}
