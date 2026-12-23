/**
 * Coordination summary (protocol 1.4.0): deterministic answers to "what needs action, who should
 * act, why, and how", computed from structured records on every read. No inference. Agents read
 * it with `ycs summary` and reason over it in their own sessions; the dashboard inbox uses it too.
 */
import { z } from 'zod';
import { ActorRef, ListOf, ProjectId, TaskId, Timestamp } from './common';
import { DecisionKind, Task } from './entities';
import { WorkClaim } from './claims';

export const SummaryItemKind = z.enum([
  /** Waits on unfinished dependencies or an explicit external blocker. */
  'blocked',
  /** A review request has no result yet. */
  'review_pending',
  /** A reviewer requested fixes that have no response yet. */
  'changes_requested',
  /** Completed, but not verifiable from evidence: needs fresh evidence or a human decision. */
  'verification_pending',
  /** The latest approval covers older code. */
  'outdated_review',
  /** Declared scopes intersect and the owners have not recorded an agreement. */
  'overlap',
  /** Observed edits inside another owner's claim. */
  'conflict',
  /** A request that asked for acknowledgement has none. */
  'unanswered',
  /** The owner shows no recorded activity for long. */
  'inactive_owner',
  /** Open work nobody owns. */
  'unowned',
  /** A managed run waits for its agent owner's approval (1.5.0). */
  'run_approval',
  /** A managed run is paused and needs a person (login, install, or a limit with no reset time). */
  'run_paused',
  /** A managed run failed; the requester decides what next. */
  'run_failed',
]);
export type SummaryItemKind = z.infer<typeof SummaryItemKind>;

export const SummaryItem = z.object({
  id: z.string(),
  kind: SummaryItemKind,
  severity: z.enum(['action', 'warning', 'info']),
  title: z.string().max(300),
  /** Why this needs attention, from the records. */
  why: z.string().max(1000),
  /** Who is expected to act. null: nobody in particular (any human). */
  responsible: ActorRef.nullable(),
  /** What resolves it: a concrete command or step. */
  action: z.string().max(500),
  taskId: TaskId.optional(),
  otherTaskId: TaskId.optional(),
  reviewId: z.string().optional(),
  messageId: z.string().optional(),
  since: Timestamp,
});
export type SummaryItem = z.infer<typeof SummaryItem>;

export const TaskBriefing = z.object({
  task: Task,
  claim: WorkClaim.nullable(),
  /** Active decisions linked to the task or sharing 2+ distinctive terms with it. */
  decisions: ListOf(
    z.object({
      id: z.string(),
      kind: DecisionKind,
      title: z.string(),
      support: z.enum(['verified', 'agent-reported', 'no evidence']),
      linked: z.boolean(),
    }),
    20,
  ),
  /** Approaches that already failed: from handoffs on this task and rejected-approach decisions. */
  failedApproaches: ListOf(
    z.object({ text: z.string(), source: z.enum(['handoff', 'decision']), at: Timestamp }),
    50,
  ),
});
export type TaskBriefing = z.infer<typeof TaskBriefing>;

export const CoordinationSummary = z.object({
  projectId: ProjectId,
  generatedAt: Timestamp,
  /** Most urgent first. */
  items: z.array(SummaryItem),
  task: TaskBriefing.optional(),
});
export type CoordinationSummary = z.infer<typeof CoordinationSummary>;

export const SUMMARY_ROUTE = 'GET /summary?project=&for=agent:<id>|human:<id>&task=<id>' as const;
