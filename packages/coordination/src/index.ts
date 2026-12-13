/**
 * Coordination signals: *potential* issues derived from records. Pure functions over a snapshot,
 * recomputed on every read, never persisted as facts. File overlaps are warnings only: touching
 * the same path is not proof of a semantic conflict.
 */
import type {
  ActivityEvent,
  Agent,
  AgentSession,
  CoordinationSignal,
  Message,
  ReviewRequest,
  Task,
} from '@ycs/protocol';
import { actorKey } from '@ycs/protocol';

export interface CoordinationInput {
  projectId: string;
  now: Date;
  agents: Agent[];
  sessions: AgentSession[];
  /** Recent file-bearing events (files_changed, commit_created) for the project. */
  fileEvents: ActivityEvent[];
  tasks: Task[];
  /** Direct messages still awaiting acknowledgment. */
  pendingMessages: Message[];
  reviews: ReviewRequest[];
  /** agentId -> last time it fetched project context. */
  contextReads: Map<string, string>;
}

export const THRESHOLDS = {
  overlapWindowMs: 4 * 60 * 60_000,
  unansweredMs: 10 * 60_000,
  reviewWaitingMs: 30 * 60_000,
  staleAssignmentMs: 30 * 60_000,
};

const DONE = new Set(['completed', 'verified', 'cancelled']);

const sigId = (kind: string, parts: string[]) => `sig_${kind}_${[...parts].sort().join('+')}`;

const ago = (now: Date, at: string) => now.getTime() - Date.parse(at);

const fmtAge = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

function filesOf(e: ActivityEvent): string[] {
  if (e.data.type === 'files_changed') return e.data.files;
  if (e.data.type === 'commit_created') return e.data.files ?? [];
  return [];
}

export function computeSignals(input: CoordinationInput): CoordinationSignal[] {
  const { now, projectId } = input;
  const at = now.toISOString();
  const out: CoordinationSignal[] = [];
  const agentName = new Map(input.agents.map((a) => [a.id, a.displayName]));
  const liveSessions = input.sessions.filter(
    (s) => s.connection === 'online' || s.connection === 'stale',
  );
  const liveAgentIds = new Set(liveSessions.map((s) => s.agentId));

  // 1. Potential file overlaps between different agents with live sessions.
  const touched = new Map<string, Map<string, string>>(); // agentId -> file -> last at
  for (const e of input.fileEvents) {
    if (!liveAgentIds.has(e.agentId) || ago(now, e.occurredAt) > THRESHOLDS.overlapWindowMs)
      continue;
    const m = touched.get(e.agentId) ?? new Map<string, string>();
    for (const f of filesOf(e)) m.set(f, e.occurredAt);
    touched.set(e.agentId, m);
  }
  const ids = [...touched.keys()].sort();
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      const shared = [...touched.get(a)!.keys()].filter((f) => touched.get(b)!.has(f)).sort();
      if (!shared.length) continue;
      out.push({
        id: sigId('file_overlap', [a, b]),
        projectId,
        kind: 'file_overlap',
        severity: 'warning',
        title: `${agentName.get(a) ?? a} and ${agentName.get(b) ?? b} touched ${shared.length} of the same file${shared.length > 1 ? 's' : ''}`,
        detail:
          `Potential overlap (not a confirmed conflict) within the last ${fmtAge(THRESHOLDS.overlapWindowMs)}: ` +
          shared.slice(0, 8).join(', ') +
          (shared.length > 8 ? ` and ${shared.length - 8} more` : '') +
          '. Consider confirming ownership before both continue.',
        subjects: [
          { type: 'agent', id: a },
          { type: 'agent', id: b },
          ...shared.slice(0, 40).map((f) => ({ type: 'file' as const, id: f })),
        ],
        detectedAt: at,
      });
    }
  }

  // 2. Unanswered direct messages that expect an acknowledgment.
  const taskState = new Map(input.tasks.map((t) => [t.id, t.state]));
  for (const m of input.pendingMessages) {
    if (!m.requiresAck || !m.to) continue;
    // A message about work that is already closed no longer needs anyone's attention.
    const st = m.taskId ? taskState.get(m.taskId) : undefined;
    if (st === 'cancelled' || st === 'completed' || st === 'verified') continue;
    const age = ago(now, m.createdAt);
    if (age < THRESHOLDS.unansweredMs) continue;
    const recipientLive = m.to.kind === 'agent' ? liveAgentIds.has(m.to.id) : true;
    const who = m.to.kind === 'agent' ? (agentName.get(m.to.id) ?? m.to.id) : 'a human';
    out.push({
      id: sigId('unanswered_message', [m.id]),
      projectId,
      kind: 'unanswered_message',
      severity: 'action',
      title: `${m.kind.replace(/_/g, ' ')} to ${who} unacknowledged for ${fmtAge(age)}`,
      detail:
        `"${m.subject ?? m.body.slice(0, 80)}" is ${m.delivery.state}. ` +
        (m.delivery.state === 'queued'
          ? recipientLive
            ? 'The recipient has not checked its inbox yet. Agents are not interrupted automatically.'
            : 'The recipient has no live session; it will see this when it next checks its inbox.'
          : 'Retrieved by the recipient but not acknowledged.'),
      subjects: [
        { type: 'message', id: m.id },
        ...(m.to.kind === 'agent' ? [{ type: 'agent' as const, id: m.to.id }] : []),
      ],
      detectedAt: at,
    });
  }

  // 3. Work awaiting independent review.
  for (const r of input.reviews) {
    if (r.status !== 'requested' && r.status !== 'in_review') continue;
    const age = ago(now, r.createdAt);
    out.push({
      id: sigId('awaiting_review', [r.id]),
      projectId,
      kind: 'awaiting_review',
      severity: age > THRESHOLDS.reviewWaitingMs ? 'action' : 'info',
      title: `Review requested from ${r.reviewer.kind === 'agent' ? (agentName.get(r.reviewer.id) ?? r.reviewer.id) : 'a human'} ${fmtAge(age)} ago`,
      detail: `${r.changedFiles.length} changed file(s)${r.branch ? ` on ${r.branch}` : ''}${r.commit ? ` @ ${r.commit.slice(0, 8)}` : ''}.`,
      subjects: [
        { type: 'review', id: r.id },
        ...(r.taskId ? [{ type: 'task' as const, id: r.taskId }] : []),
      ],
      detectedAt: at,
    });
  }

  // 4. Tasks blocked by unfinished dependencies or explicitly blocked.
  const byId = new Map(input.tasks.map((t) => [t.id, t]));
  for (const t of input.tasks) {
    if (DONE.has(t.state)) continue;
    const waiting = t.dependsOn
      .map((d) => byId.get(d))
      .filter((d): d is Task => !!d && !DONE.has(d.state));
    if (waiting.length) {
      out.push({
        id: sigId('blocked_by_dependency', [t.id]),
        projectId,
        kind: 'blocked_by_dependency',
        severity: t.state === 'in_progress' || t.state === 'blocked' ? 'action' : 'warning',
        title: `"${t.title}" waits on ${waiting.length} unfinished task${waiting.length > 1 ? 's' : ''}`,
        detail: waiting.map((w) => `"${w.title}" (${w.state.replace(/_/g, ' ')})`).join(', '),
        subjects: [
          { type: 'task', id: t.id },
          ...waiting.map((w) => ({ type: 'task' as const, id: w.id })),
        ],
        detectedAt: at,
      });
    } else if (t.state === 'blocked') {
      out.push({
        id: sigId('blocked_by_dependency', [t.id]),
        projectId,
        kind: 'blocked_by_dependency',
        severity: 'action',
        title: `"${t.title}" is blocked`,
        detail: t.blockedReason ?? 'No reason recorded.',
        subjects: [{ type: 'task', id: t.id }],
        detectedAt: at,
      });
    }
  }

  // 5. Assignments not started, or assigned to an agent with no live session.
  for (const t of input.tasks) {
    if (t.state !== 'assigned' || !t.assignee || t.assignee.kind !== 'agent') continue;
    const age = ago(now, t.updatedAt);
    const live = liveAgentIds.has(t.assignee.id);
    if (live && age < THRESHOLDS.staleAssignmentMs) continue;
    out.push({
      id: sigId('stale_assignment', [t.id]),
      projectId,
      kind: 'stale_assignment',
      severity: 'warning',
      title: `"${t.title}" assigned to ${agentName.get(t.assignee.id) ?? t.assignee.id} but not started`,
      detail: live
        ? `Assigned ${fmtAge(age)} ago and still not in progress.`
        : 'The assignee has no live session. It will only see the delegation when it next checks its inbox.',
      subjects: [
        { type: 'task', id: t.id },
        { type: 'agent', id: t.assignee.id },
      ],
      detectedAt: at,
    });
  }

  // 6. Live agents that never loaded project context.
  for (const s of liveSessions) {
    if (input.contextReads.has(s.agentId)) continue;
    out.push({
      id: sigId('context_gap', [s.agentId]),
      projectId,
      kind: 'context_gap',
      severity: 'info',
      title: `${agentName.get(s.agentId) ?? s.agentId} has not loaded project context`,
      detail:
        'It joined without reading decisions, known issues and handoffs (GET /v1/projects/:project/context).',
      subjects: [
        { type: 'agent', id: s.agentId },
        { type: 'session', id: s.id },
      ],
      detectedAt: at,
    });
  }

  const rank = { action: 0, warning: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.title.localeCompare(b.title));
}

/** True if adding `deps` to `taskId` would create a cycle. `edges` maps task -> dependsOn. */
export function wouldCycle(taskId: string, deps: string[], edges: Map<string, string[]>): boolean {
  const stack = [...deps];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(edges.get(cur) ?? []));
  }
  return false;
}

export { actorKey };
