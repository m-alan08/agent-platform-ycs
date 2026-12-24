/**
 * Objectives (protocol 1.9.0): a person gives one objective; YCS has a planner agent decompose it
 * into tasks, starts them under the owner's autonomy policies as their dependencies are reviewed,
 * runs the implement → review → fix loop on each, reports progress and stops for the person when
 * blocked. The person approves the result; nothing is merged. See docs/autonomy.md.
 *
 * Limits are set by the person at creation and never raised afterwards: no route changes them,
 * and the plan an agent returns is validated against them and against the autonomy policies.
 */
import { z } from 'zod';
import { ClaimPath } from './claims';
import {
  AgentId,
  DeveloperId,
  ListOf,
  LongText,
  SchemaVersion,
  ShortText,
  TaskId,
  Timestamp,
  Title,
  idOf,
} from './common';

export const ObjectiveId = idOf('objective');

export const ObjectiveLimits = z.object({
  /** Tasks the plan may create. */
  maxTasks: z.number().int().min(1).max(20).default(8),
  /** Tasks in flight at once; each task has at most one open run, so this bounds open runs. */
  maxConcurrentRuns: z.number().int().min(1).max(4).default(2),
  /** Wall-clock budget from creation. Past it, no run is claimed and running runs are cancelled. */
  maxDurationMinutes: z.number().int().min(10).max(1440).default(240),
  /** Fix rounds per task (the lower of this and the autonomy policy's limit applies). */
  maxReviewRounds: z.number().int().min(1).max(5).default(3),
});
export type ObjectiveLimits = z.infer<typeof ObjectiveLimits>;

export const ObjectiveStatus = z.enum([
  'planning',
  'running',
  'blocked',
  'ready_for_approval',
  'completed',
  'cancelled',
]);
export type ObjectiveStatus = z.infer<typeof ObjectiveStatus>;

/** One task of a plan, as the planner returns it (untrusted until validated). */
export const PlannedTask = z.object({
  /** Short key, unique in the plan, used for dependencies. */
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
  title: Title,
  description: z.string().max(4000),
  acceptanceCriteria: ListOf(ShortText, 10).min(1),
  /** At most one dependency, on an earlier task: the dependent task builds on its branch. */
  dependsOn: ListOf(z.string().max(32), 1),
  /** The implementing agent's id; it must have an enabled autonomy policy in the project. */
  assignee: AgentId,
  /** Within that policy's scope. */
  scope: ListOf(ClaimPath, 20).min(1),
});
export type PlannedTask = z.infer<typeof PlannedTask>;
export const ObjectivePlan = z.object({ tasks: ListOf(PlannedTask, 20).min(1) });
export type ObjectivePlan = z.infer<typeof ObjectivePlan>;

export const ObjectiveTask = z.object({
  key: z.string().max(32),
  taskId: TaskId,
  assignee: z.object({ kind: z.literal('agent'), id: AgentId }),
  scope: ListOf(ClaimPath, 20),
  dependsOn: TaskId.nullable(),
});
export type ObjectiveTask = z.infer<typeof ObjectiveTask>;

export const Objective = z.object({
  schemaVersion: SchemaVersion,
  id: ObjectiveId,
  projectId: z.string().max(40),
  title: Title,
  description: LongText,
  createdBy: z.object({ kind: z.literal('human'), id: DeveloperId }),
  planner: z.object({ kind: z.literal('agent'), id: AgentId }),
  limits: ObjectiveLimits,
  status: ObjectiveStatus,
  statusReason: z.string().max(2000).optional(),
  planningTaskId: TaskId,
  tasks: ListOf(ObjectiveTask, 20),
  /** Tasks already reported to the person as independently reviewed. */
  reportedReviewed: ListOf(TaskId, 20).optional(),
  /**
   * Tasks that only the person can take further, each reported to them: the code changed after the
   * review, the task cannot start on the work it depends on or was given to another agent before it
   * began, a run of it settled nothing, or only their approval is missing. The objective waits until
   * its deadline.
   */
  awaitingOwner: ListOf(TaskId, 20).optional(),
  deadline: Timestamp,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Objective = z.infer<typeof Objective>;

export const CreateObjectiveRequest = z.object({
  as: z.object({ kind: z.literal('human'), id: DeveloperId }),
  project: z.string().min(2).max(64),
  title: Title,
  description: LongText.min(1),
  planner: z.object({ kind: z.literal('agent'), id: AgentId }),
  limits: ObjectiveLimits.partial().default({}),
});
export type CreateObjectiveRequest = z.input<typeof CreateObjectiveRequest>;

export const CancelObjectiveRequest = z.object({
  as: z.object({ kind: z.literal('human'), id: DeveloperId }),
  reason: ShortText.optional(),
});
export type CancelObjectiveRequest = z.input<typeof CancelObjectiveRequest>;

/** Per-task progress, derived on read. */
export const ObjectiveProgress = z.object({
  tasks: z.array(
    z.object({
      key: z.string(),
      taskId: TaskId,
      title: z.string(),
      state: z.string(),
      openRuns: z.number().int(),
      fixRounds: z.number().int(),
      latestCommit: z.string().nullable(),
      reviewed: z.boolean(),
      humanApproved: z.boolean(),
    }),
  ),
  reviewed: z.number().int(),
  approved: z.number().int(),
  total: z.number().int(),
  openRuns: z.number().int(),
  /**
   * (1.9.1) What the objective has used so far, derived from its runs (the planning run
   * included): runs by mode and status, attempts, the provider's running time, and the time left.
   */
  usage: z
    .object({
      runs: z.number().int(),
      byMode: z.record(z.string(), z.number().int()),
      byStatus: z.record(z.string(), z.number().int()),
      attempts: z.number().int(),
      runSeconds: z.number().int(),
      providers: z.array(z.string()),
      minutesLeft: z.number().int(),
    })
    .optional(),
});
export type ObjectiveProgress = z.infer<typeof ObjectiveProgress>;
export const ObjectiveDetail = z.object({ objective: Objective, progress: ObjectiveProgress });
export type ObjectiveDetail = z.infer<typeof ObjectiveDetail>;
