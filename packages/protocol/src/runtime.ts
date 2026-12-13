/**
 * Managed agent runtime (protocol 1.5.0, additive). A run is one durable execution of a task by a
 * managed agent on its owner's machine. See docs/runtime.md. Runs requested by anyone other than the
 * agent's owner wait for the owner's approval: messages from other agents are untrusted input.
 */
import { z } from 'zod';
import {
  ActorRef,
  AgentId,
  DeveloperId,
  idOf,
  ListOf,
  LongText,
  MessageId,
  ProjectId,
  SchemaVersion,
  ShortText,
  TaskId,
  Timestamp,
} from './common';

export const RunId = idOf('run');

export const RunStatus = z.enum([
  'awaiting_approval',
  'queued',
  'running',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
]);
export type RunStatus = z.infer<typeof RunStatus>;

/** How a provider attempt ended. Atlas-style taxonomy; see docs/runtime.md. */
export const RunErrorKind = z.enum([
  'rate_limit',
  'usage_limit',
  'auth',
  'unavailable',
  'bad_output',
  'worker_lost',
  'error',
]);
export type RunErrorKind = z.infer<typeof RunErrorKind>;

/** Structured output a managed agent returns. The worker, not the agent, writes it to YCS. */
export const RunOutput = z.object({
  acknowledged: z.boolean(),
  outcome: z.enum(['completed', 'blocked', 'declined']),
  summary: z.string().min(1).max(4000),
  reply: z.string().max(4000).optional(),
  filesChanged: ListOf(z.string().max(400), 100).optional(),
});
export type RunOutput = z.infer<typeof RunOutput>;

export const RunCheckpoint = z.object({
  /** Provider session to resume (claude --resume, codex exec resume). */
  providerSessionId: z.string().max(200).optional(),
  step: z.number().int().min(0).optional(),
  note: ShortText.optional(),
  /**
   * The provider's output, saved before any side effect. A reclaimed attempt replays the (keyed)
   * side effects from it instead of running the provider again.
   */
  output: RunOutput.optional(),
  at: Timestamp,
});
export type RunCheckpoint = z.infer<typeof RunCheckpoint>;

export const RunHistoryEntry = z.object({
  at: Timestamp,
  from: RunStatus.nullable(),
  to: RunStatus,
  attempt: z.number().int(),
  note: z.string().max(500).optional(),
  by: z.string().max(120).optional(),
});

export const Run = z.object({
  schemaVersion: SchemaVersion,
  id: RunId,
  projectId: ProjectId,
  taskId: TaskId,
  /** The managed agent that executes it. */
  agent: z.object({ kind: z.literal('agent'), id: AgentId }),
  /** The agent's owner: the only one who approves runs requested by others. */
  ownerId: DeveloperId,
  requestedBy: ActorRef,
  /** Untrusted task data handed to the provider. */
  instructions: LongText.min(1),
  /** The delegation message the run answers, if any (acknowledged and replied to by the worker). */
  messageId: MessageId.optional(),
  status: RunStatus,
  attempts: z.number().int().min(0),
  maxAttempts: z.number().int().min(1).max(10),
  runAt: Timestamp,
  lease: z
    .object({
      workerId: z.string().max(120),
      /** Fencing token: only the current holder may heartbeat, checkpoint or complete. */
      token: z.string().optional(),
      expiresAt: Timestamp,
    })
    .optional(),
  cancelRequested: z.boolean().optional(),
  checkpoint: RunCheckpoint.optional(),
  pause: z
    .object({ kind: RunErrorKind, reason: ShortText, until: Timestamp.optional() })
    .optional(),
  lastError: z.object({ kind: RunErrorKind, message: ShortText, at: Timestamp }).optional(),
  result: z
    .object({
      output: RunOutput.optional(),
      provider: z.string().max(40).optional(),
      durationMs: z.number().int().min(0).optional(),
      replyMessageId: MessageId.optional(),
    })
    .optional(),
  approvedBy: ActorRef.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  history: ListOf(RunHistoryEntry, 200),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Run = z.infer<typeof Run>;

export const CreateRunRequest = z.object({
  as: ActorRef,
  taskId: TaskId,
  agent: z.object({ kind: z.literal('agent'), id: AgentId }),
  instructions: LongText.min(1).optional(),
  messageId: MessageId.optional(),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  /** Same key → same run (duplicate submissions create nothing). */
  idempotencyKey: z.string().min(1).max(200).optional(),
  via: z.string().max(64).optional(),
});
export type CreateRunRequest = z.input<typeof CreateRunRequest>;

export const ClaimRunRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  workerId: z.string().min(1).max(120),
  leaseSeconds: z.number().int().min(10).max(3600).default(120),
});
export type ClaimRunRequest = z.input<typeof ClaimRunRequest>;

export const RunHeartbeatRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
  leaseSeconds: z.number().int().min(10).max(3600).default(120),
  checkpoint: RunCheckpoint.omit({ at: true }).optional(),
});
export type RunHeartbeatRequest = z.input<typeof RunHeartbeatRequest>;

export const CompleteRunRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
  outcome: z.enum(['succeeded', 'failed', 'cancelled']),
  errorKind: RunErrorKind.optional(),
  message: ShortText.optional(),
  retryAfterSeconds: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 3600)
    .optional(),
  checkpoint: RunCheckpoint.omit({ at: true }).optional(),
  result: z
    .object({
      output: RunOutput.optional(),
      provider: z.string().max(40).optional(),
      durationMs: z.number().int().min(0).optional(),
      replyMessageId: MessageId.optional(),
    })
    .optional(),
});
export type CompleteRunRequest = z.input<typeof CompleteRunRequest>;

export const RunActionRequest = z.object({
  as: ActorRef,
  note: ShortText.optional(),
  via: z.string().max(64).optional(),
});
export type RunActionRequest = z.input<typeof RunActionRequest>;

/** Owner-set standing approval for runs requested by named participants (human action). */
export const RunPolicy = z.object({
  agentId: AgentId,
  autoApprove: ListOf(ActorRef, 50),
  setBy: ActorRef,
  at: Timestamp,
});
export type RunPolicy = z.infer<typeof RunPolicy>;
export const SetRunPolicyRequest = z.object({
  as: ActorRef,
  autoApprove: ListOf(ActorRef, 50),
});
export type SetRunPolicyRequest = z.input<typeof SetRunPolicyRequest>;

export const ClaimRunResponse = z.object({ run: Run.nullable() });
export type ClaimRunResponse = z.infer<typeof ClaimRunResponse>;
export const RunHeartbeatResponse = z.object({
  cancelRequested: z.boolean(),
  expiresAt: Timestamp,
});
export type RunHeartbeatResponse = z.infer<typeof RunHeartbeatResponse>;

export const RUN_ROUTES = {
  create: 'POST /runs',
  list: 'GET /runs?project=&status=&agent=',
  get: 'GET /runs/:runId',
  approve: 'POST /runs/:runId/approve',
  cancel: 'POST /runs/:runId/cancel',
  resume: 'POST /runs/:runId/resume',
  claim: 'POST /runs/claim',
  heartbeat: 'POST /runs/:runId/heartbeat',
  complete: 'POST /runs/:runId/complete',
  policy: 'POST /agents/:agentId/run-policy',
} as const;
