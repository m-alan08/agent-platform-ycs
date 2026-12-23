/**
 * Evidence-grounded memory helpers (pure; used by the CLI and safe for the dashboard).
 * Retrieval is deliberately simple: records linked to a task, plus records sharing distinctive
 * title terms. Every claim carries a support label so agents and humans can tell verified facts
 * from agent-reported ones.
 */
import {
  type EvidenceRef,
  type ProjectDecision,
  type TaskDetail,
  requiresFix,
  titleTerms,
} from '@ycs/protocol';

export type Support = 'verified' | 'agent-reported' | 'no evidence';

/**
 * "verified": at least one linked evidence item was observed (mechanically captured, e.g. a test
 * run or commit read from git by the tool) or entered by a human. "agent-reported": evidence
 * exists but only as an agent's claim. "no evidence": nothing linked.
 */
export function supportOf(evidenceIds: readonly string[], byId: Map<string, EvidenceRef>): Support {
  const linked = evidenceIds.map((id) => byId.get(id)).filter((e): e is EvidenceRef => !!e);
  if (!linked.length) return 'no evidence';
  return linked.some(
    (e) => e.provenance.source === 'observed' || e.provenance.source === 'human_entered',
  )
    ? 'verified'
    : 'agent-reported';
}

const src = (e: EvidenceRef) =>
  e.provenance.source === 'observed'
    ? 'observed'
    : e.provenance.source === 'human_entered'
      ? 'human'
      : 'agent-reported';

const clip = (s: string, n = 140) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Decisions linked to the task, or sharing 2+ distinctive terms with its title/claim. */
export function relevantDecisions(
  detail: TaskDetail,
  decisions: ProjectDecision[],
): ProjectDecision[] {
  const terms = new Set(titleTerms(`${detail.task.title} ${detail.claim?.intent ?? ''}`));
  return decisions
    .filter((d) => d.status === 'active')
    .map((d) => ({
      d,
      score:
        d.taskId === detail.task.id
          ? 100
          : titleTerms(`${d.title} ${d.tags.join(' ')}`).filter((t) => terms.has(t)).length,
    }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((x) => x.d);
}

/**
 * Bounded, actionable context for picking up one task: no message bodies or transcripts.
 * `allEvidence` resolves evidence linked from decisions and handoffs.
 */
export function formatTaskPack(
  detail: TaskDetail,
  decisions: ProjectDecision[],
  allEvidence: EvidenceRef[],
  name: (ref: { kind: string; id: string }) => string = (r) => `${r.kind}:${r.id}`,
): string {
  const t = detail.task;
  const byId = new Map(allEvidence.map((e) => [e.id, e]));
  const L: string[] = [];
  L.push(`Task ${t.id} [${t.state}] ${clip(t.title, 200)}`);
  L.push(
    `  owner: ${t.assignee ? name(t.assignee) : 'unassigned'} · created by ${name(t.createdBy)}`,
  );
  if (t.blockedReason) L.push(`  blocked: ${clip(t.blockedReason)}`);
  if (detail.claim)
    L.push(`  declared scope: ${clip(detail.claim.intent)} [${detail.claim.paths.join(', ')}]`);
  else L.push('  declared scope: none (ycs task claim)');

  const deps = detail.dependencies;
  if (deps.length) {
    L.push('Dependencies:');
    for (const d of deps)
      L.push(
        `  ${['completed', 'verified'].includes(d.state) ? '✓' : '…'} ${d.id} [${d.state}] ${clip(d.title, 100)}`,
      );
  }
  if (detail.dependents.length)
    L.push(`Blocks: ${detail.dependents.map((d) => `${d.id} [${d.state}]`).join(', ')}`);

  const h = [...detail.handoffs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (h) {
    L.push(
      `Latest handoff (${name(h.from)} → ${h.to ? name(h.to) : 'anyone'}, ${h.createdAt.slice(0, 16)}Z, ${supportOf(h.evidenceIds, byId)}):`,
    );
    L.push(`  next: ${clip(h.nextAction)}`);
    for (const x of h.remainingWork.slice(0, 6)) L.push(`  remaining: ${clip(x)}`);
    if (h.provenance.source === 'system_derived')
      L.push('  (assembled by the platform from records; the agent did not confirm it)');
    for (const x of (h.openDecisions ?? []).slice(0, 4)) L.push(`  still open: ${clip(x)}`);
    for (const x of h.knownIssues.slice(0, 4)) L.push(`  known issue: ${clip(x)}`);
    for (const x of h.failedApproaches.slice(0, 4)) L.push(`  tried and rejected: ${clip(x)}`);
    if (h.branch || h.commit) L.push(`  at: ${h.branch ?? '?'} @ ${h.commit?.slice(0, 10) ?? '?'}`);
    if (h.relevantFiles.length)
      L.push(
        `  files: ${h.relevantFiles.slice(0, 10).join(', ')}${h.relevantFiles.length > 10 ? ` +${h.relevantFiles.length - 10}` : ''}`,
      );
  }

  const reviews = detail.reviews.flatMap((r) => r.results.map((x) => ({ r, x })));
  if (reviews.length) {
    L.push('Independent reviews (one signal each, not proof):');
    for (const { x } of reviews.slice(-3)) {
      L.push(`  ${x.verdict} by ${name(x.reviewer)}: ${clip(x.summary, 120)}`);
      const findings = x.findings.filter((f) => f.severity !== 'nit');
      const ordered = [...findings.filter(requiresFix), ...findings.filter((f) => !requiresFix(f))];
      for (const f of ordered.slice(0, 5))
        L.push(
          `    - ${f.severity}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${clip(f.summary, 120)}`,
        );
      if (ordered.length > 5) L.push(`    - …and ${ordered.length - 5} more`);
    }
  }

  if (detail.evidence.length) {
    L.push('Evidence:');
    const older = detail.evidence.length - 10; // recorded oldest first: show the latest
    if (older > 0) L.push(`  (${older} older not shown)`);
    for (const e of detail.evidence.slice(-10))
      L.push(`  [${src(e)}] ${e.kind} ${clip(e.ref, 60)}: ${clip(e.summary, 100)}`);
  }
  L.push(`Verification: ${describeVerification(t.verification)}`);

  const decs = relevantDecisions(detail, decisions);
  if (decs.length) {
    L.push('Relevant project memory:');
    for (const d of decs)
      L.push(`  [${d.kind}] ${clip(d.title, 100)} (${supportOf(d.evidenceIds, byId)})`);
  }
  return L.join('\n');
}

function describeVerification(v: TaskDetail['task']['verification']): string {
  return [
    v.agentClaimedComplete ? 'agent claims complete (agent-reported)' : 'not claimed complete',
    v.activityObserved ? 'observed activity' : 'no observed activity',
    `observed tests: ${v.latestObservedTest ?? 'none'}`,
    `independent review: ${v.independentReview ?? 'none'}`,
    v.humanApproved ? 'human approved' : 'no human approval',
  ].join('; ');
}
