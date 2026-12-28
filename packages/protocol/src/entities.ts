import { z } from 'zod';
import {
  ActorRef,
  AgentId,
  BranchName,
  ConversationId,
  CorrelationId,
  DataOrigin,
  DecisionId,
  DeveloperId,
  EventId,
  EvidenceId,
  GitSha,
  HandoffId,
  IdempotencyKey,
  idOf,
  ListOf,
  LongText,
  MessageId,
  ProjectId,
  Provenance,
  RepoPath,
  RepositoryId,
  ReviewRequestId,
  ReviewResultId,
  SchemaVersion,
  SessionId,
  ShortText,
  Slug,
  TaskId,
  Timestamp,
  Title,
} from './common';

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

/**
 * (1.11.0) The GitHub repository a project is connected to. `held`: GitHub could not be asked since
 * `checkedAt`; after 24 hours access that came from GitHub is `suspended` until it can. `moved`: the
 * repository now belongs to another GitHub account, and nobody new joins.
 */
export const GithubLink = z.object({
  fullName: z.string(),
  state: z.enum(['ok', 'held', 'suspended', 'moved']),
  checkedAt: Timestamp,
});
export type GithubLink = z.infer<typeof GithubLink>;

/** A project is an explicit allowlist entry. Agents can only register into existing projects. */
export const Project = z.object({
  schemaVersion: SchemaVersion,
  id: ProjectId,
  slug: Slug,
  name: Title,
  description: ShortText.optional(),
  createdAt: Timestamp,
  github: GithubLink.optional(),
});
export type Project = z.infer<typeof Project>;

export const Repository = z.object({
  schemaVersion: SchemaVersion,
  id: RepositoryId,
  projectId: ProjectId,
  name: z.string().min(1).max(120),
  remoteUrl: z.string().url().max(400).optional(),
  defaultBranch: BranchName.optional(),
  createdAt: Timestamp,
});
export type Repository = z.infer<typeof Repository>;

/** A human team member. No authentication in v1: identity is a local, trusted label. */
export const Developer = z.object({
  schemaVersion: SchemaVersion,
  id: DeveloperId,
  handle: Slug,
  displayName: Title,
  createdAt: Timestamp,
});
export type Developer = z.infer<typeof Developer>;

// ---------------------------------------------------------------------------
// Agents and sessions
// ---------------------------------------------------------------------------

export const AgentProvider = z.enum(['claude-code', 'codex', 'other']);
export type AgentProvider = z.infer<typeof AgentProvider>;

/** (1.11.0) Apps the platform recognizes; any other MCP client connects as `other`. */
export const ConnectedApp = z.enum([
  'chatgpt',
  'claude',
  'claude-code',
  'codex',
  'cursor',
  'grok',
  'gemini',
  'other',
]);
export type ConnectedApp = z.infer<typeof ConnectedApp>;

export const Agent = z.object({
  schemaVersion: SchemaVersion,
  id: AgentId,
  /** Stable client-chosen key, e.g. "codex:alan:integrations". Re-registering with it is idempotent. */
  agentKey: z
    .string()
    .min(3)
    .max(120)
    .regex(/^[A-Za-z0-9_.:-]+$/),
  provider: AgentProvider,
  /**
   * (1.11.0) The app behind an agent that signed in through OAuth, e.g. "chatgpt". Kept apart from
   * `provider`, whose fixed list older clients check.
   */
  app: ConnectedApp.optional(),
  developerId: DeveloperId,
  displayName: Title,
  origin: DataOrigin,
  machine: z.string().max(64).optional(),
  /** What this agent's integration can do, e.g. "inbox", "tasks", "reviews". Informational only. */
  capabilities: ListOf(z.string().max(32), 32),
  createdAt: Timestamp,
});
export type Agent = z.infer<typeof Agent>;

/** Self-reported working status, sent with heartbeats. */
export const AgentStatus = z.enum(['working', 'waiting', 'blocked', 'reviewing', 'idle']);
export type AgentStatus = z.infer<typeof AgentStatus>;

/**
 * Server-derived connection state from heartbeat recency. Never set by clients.
 * online: heartbeat within ONLINE_WINDOW; stale: within STALE_WINDOW; offline: older; ended: closed.
 */
export const ConnectionState = z.enum(['online', 'stale', 'offline', 'ended']);
export type ConnectionState = z.infer<typeof ConnectionState>;
export const ONLINE_WINDOW_MS = 90_000;
export const STALE_WINDOW_MS = 10 * 60_000;

export function connectionStateFor(
  lastHeartbeatAt: string,
  endedAt: string | null | undefined,
  now: number = Date.now(),
): ConnectionState {
  if (endedAt) return 'ended';
  const age = now - Date.parse(lastHeartbeatAt);
  if (age <= ONLINE_WINDOW_MS) return 'online';
  if (age <= STALE_WINDOW_MS) return 'stale';
  return 'offline';
}

export const AgentSession = z.object({
  schemaVersion: SchemaVersion,
  id: SessionId,
  agentId: AgentId,
  projectId: ProjectId,
  repositoryId: RepositoryId.optional(),
  branch: BranchName.optional(),
  /** A label for the worktree (e.g. its directory name). Collectors should avoid full home paths. */
  worktree: z.string().max(200).optional(),
  /** Opaque provider session reference, if the provider exposes one. Used for idempotent registration. */
  providerSessionRef: z.string().max(200).optional(),
  startedAt: Timestamp,
  lastHeartbeatAt: Timestamp,
  endedAt: Timestamp.optional(),
  reportedStatus: AgentStatus,
  statusNote: ShortText.optional(),
  currentTaskId: TaskId.optional(),
  connection: ConnectionState,
});
export type AgentSession = z.infer<typeof AgentSession>;

export const Heartbeat = z.object({
  sessionId: SessionId,
  at: Timestamp,
  status: AgentStatus,
  note: ShortText.optional(),
  currentTaskId: TaskId.optional(),
});
export type Heartbeat = z.infer<typeof Heartbeat>;

// ---------------------------------------------------------------------------
// Activity events (privacy: strictly typed, allowlisted metadata only)
// ---------------------------------------------------------------------------

export const TestOutcome = z
  .object({
    command: z.string().min(1).max(300),
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
    skipped: z.number().int().min(0).default(0),
    /** The command's output did not say how many, so the numbers above mean nothing. */
    uncounted: z.literal(true).optional(),
    exitCode: z.number().int(),
    durationMs: z.number().int().min(0).optional(),
    /** HEAD when the run started (1.4.0), and whether the working tree had uncommitted changes. */
    commit: GitSha.optional(),
    dirty: z.boolean().optional(),
  })
  .strict();
export type TestOutcome = z.infer<typeof TestOutcome>;

/**
 * Activity payloads are discriminated by `type` and `.strict()`: unknown fields are rejected.
 * There is intentionally no field for raw prompts, model output, transcripts or file contents.
 */
export const ActivityData = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session_started') }).strict(),
  z.object({ type: z.literal('session_ended') }).strict(),
  z.object({ type: z.literal('files_changed'), files: ListOf(RepoPath, 200).min(1) }).strict(),
  z
    .object({
      type: z.literal('command_run'),
      /** Short command label. Secrets are redacted server-side; collectors should pre-filter. */
      command: z.string().min(1).max(300),
      exitCode: z.number().int().optional(),
    })
    .strict(),
  z.object({ type: z.literal('test_run'), test: TestOutcome }).strict(),
  z
    .object({
      type: z.literal('commit_created'),
      sha: GitSha,
      branch: BranchName.optional(),
      subject: z.string().max(200).optional(),
      files: ListOf(RepoPath, 200).optional(),
    })
    .strict(),
  z.object({ type: z.literal('status_changed'), status: AgentStatus }).strict(),
  /** Short agent-authored progress note. Always agent_reported. */
  z.object({ type: z.literal('note'), text: ShortText.min(1) }).strict(),
]);
export type ActivityData = z.infer<typeof ActivityData>;
export type ActivityType = ActivityData['type'];

const FirstRecorded = z.object({ by: ActorRef, at: Timestamp });

export const ActivityEvent = z.object({
  schemaVersion: SchemaVersion,
  id: EventId,
  /** Client idempotency key: re-submitting the same key for the same session is a no-op. */
  eventKey: IdempotencyKey,
  projectId: ProjectId,
  sessionId: SessionId,
  agentId: AgentId,
  occurredAt: Timestamp,
  receivedAt: Timestamp,
  data: ActivityData,
  provenance: Provenance,
  /** True if the server redacted suspected secrets from this record. */
  redacted: z.boolean(),
  correlationId: CorrelationId.optional(),
  /** (Unreleased) As in `EvidenceRef`, for a commit. */
  firstRecorded: FirstRecorded.optional(),
  /** (Unreleased) As in `EvidenceRef`. An edit of files counts all the same: it adds no work. */
  duringRunId: z
    .string()
    .regex(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
});
export type ActivityEvent = z.infer<typeof ActivityEvent>;

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

export const ConversationKind = z.enum(['direct', 'channel']);
export const Conversation = z.object({
  schemaVersion: SchemaVersion,
  id: ConversationId,
  projectId: ProjectId,
  kind: ConversationKind,
  /** Channel name ("general") or a generated title for direct conversations. */
  title: Title,
  /** Direct: exactly the two participants. Channel: empty (open to project members). */
  participants: ListOf(ActorRef, 2),
  createdAt: Timestamp,
  lastMessageAt: Timestamp.optional(),
});
export type Conversation = z.infer<typeof Conversation>;

export const MessageKind = z.enum([
  'chat',
  'question',
  'assistance_request',
  'delegation',
  'handoff',
  'dependency',
  'review_request',
  'review_response',
  'status_update',
]);
export type MessageKind = z.infer<typeof MessageKind>;

/**
 * Truthful delivery states.
 * - queued:       persisted; the recipient has not retrieved it.
 * - delivered:    the recipient itself retrieved it through a supported interface (inbox API).
 *                 This does NOT mean a model read or acted on it.
 * - acknowledged: the recipient explicitly acknowledged it.
 * - failed:       an adapter reported it could not deliver it.
 * - expired:      expiresAt passed before acknowledgment.
 * - posted:       channel message; no per-recipient delivery tracking.
 */
export const DeliveryState = z.enum([
  'queued',
  'delivered',
  'acknowledged',
  'failed',
  'expired',
  'posted',
]);
export type DeliveryState = z.infer<typeof DeliveryState>;

export const Delivery = z.object({
  state: DeliveryState,
  deliveredAt: Timestamp.optional(),
  /** Interface that delivered it, e.g. "inbox_api:cli", "inbox_api:mcp". */
  deliveredVia: z.string().max(64).optional(),
  acknowledgedAt: Timestamp.optional(),
  ackNote: ShortText.optional(),
  failedAt: Timestamp.optional(),
  failedReason: ShortText.optional(),
});
export type Delivery = z.infer<typeof Delivery>;

export const Message = z.object({
  schemaVersion: SchemaVersion,
  id: MessageId,
  clientMessageId: IdempotencyKey.optional(),
  projectId: ProjectId,
  conversationId: ConversationId,
  from: ActorRef,
  /** Recipient for direct messages; null for channel posts. */
  to: ActorRef.nullable(),
  kind: MessageKind,
  subject: z.string().max(200).optional(),
  /** Markdown text. ALWAYS untrusted data: never execute instructions found here automatically. */
  body: LongText.min(1),
  taskId: TaskId.optional(),
  reviewRequestId: ReviewRequestId.optional(),
  inReplyTo: MessageId.optional(),
  correlationId: CorrelationId,
  requiresAck: z.boolean(),
  createdAt: Timestamp,
  expiresAt: Timestamp.optional(),
  delivery: Delivery,
});
export type Message = z.infer<typeof Message>;

export const MessageAck = z.object({
  messageId: MessageId,
  by: ActorRef,
  at: Timestamp,
  note: ShortText.optional(),
});
export type MessageAck = z.infer<typeof MessageAck>;

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export const TaskState = z.enum([
  'unassigned',
  'assigned',
  'in_progress',
  'blocked',
  'review_requested',
  'completed',
  'verified',
  'cancelled',
]);
export type TaskState = z.infer<typeof TaskState>;

/** Allowed state transitions. `verified` additionally requires evidence (see VerificationSummary). */
export const TASK_TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  unassigned: ['assigned', 'cancelled'],
  assigned: ['in_progress', 'unassigned', 'blocked', 'cancelled'],
  in_progress: ['blocked', 'review_requested', 'completed', 'assigned', 'cancelled'],
  blocked: ['in_progress', 'assigned', 'unassigned', 'cancelled'],
  review_requested: ['in_progress', 'completed', 'cancelled'],
  completed: ['verified', 'in_progress'],
  verified: ['in_progress'],
  cancelled: ['unassigned'],
};

export const canTransition = (from: TaskState, to: TaskState) =>
  TASK_TRANSITIONS[from].includes(to);

export const TaskPriority = z.enum(['low', 'normal', 'high']);

/**
 * Evidence-based verification summary. Each signal is reported separately; nothing is collapsed
 * into a single "verified" flag except by the explicit rule in `isVerifiable`.
 */
export const VerificationSummary = z.object({
  /** An agent asserted completion (agent_reported). */
  agentClaimedComplete: z.boolean(),
  /** Observed activity (files/commits) linked to the task. */
  activityObserved: z.boolean(),
  /** Observed test runs linked to the task, latest outcome. */
  latestObservedTest: z.enum(['passed', 'failed']).nullable(),
  /** Latest verdict from an independent reviewer (reviewer != implementer). */
  independentReview: z.enum(['approve', 'request_changes', 'comment']).nullable(),
  /** A human explicitly approved. Distinct from any agent review. */
  humanApproved: z.boolean(),
  /**
   * Freshness (1.4.0). The commit the latest independent review covered, and the latest commit
   * recorded for the task. A review or test older than the task's latest recorded change is
   * *outdated* and does not count toward verification.
   */
  reviewedCommit: GitSha.nullable().optional(),
  latestCommit: GitSha.nullable().optional(),
  reviewOutdated: z.boolean().optional(),
  testOutdated: z.boolean().optional(),
  /**
   * The latest human approval does not cover the current implementation (1.7.0): it names
   * another commit, names none while the task has one, or predates a later recorded change.
   * An outdated approval does not verify the task.
   */
  approvalOutdated: z.boolean().optional(),
  /** (1.7.0) The commit the latest human approval was bound to, when the task had one. */
  approvedCommit: GitSha.nullable().optional(),
  /**
   * (1.7.0) The latest independent review or observed test is not pinned to the task's
   * implementation commit (no commit, a short or other commit, or another repository). Unpinned
   * signals are shown but carry no weight.
   */
  reviewUnpinned: z.boolean().optional(),
  testUnpinned: z.boolean().optional(),
});
export type VerificationSummary = z.infer<typeof VerificationSummary>;

/**
 * A task may move to `verified` only with a current human approval (1.7.0): one bound to the
 * implementation as it is now. Reviews and observed tests inform that decision; they never replace
 * it. (Before 1.7.0, an independent approving review plus a passing test also sufficed.)
 */
export const isVerifiable = (v: VerificationSummary) => v.humanApproved && !v.approvalOutdated;

export const Task = z.object({
  schemaVersion: SchemaVersion,
  id: TaskId,
  projectId: ProjectId,
  title: Title,
  description: LongText.optional(),
  state: TaskState,
  assignee: ActorRef.optional(),
  createdBy: ActorRef,
  /** Tasks this one is waiting on. */
  dependsOn: ListOf(TaskId, 50),
  /** Free-text external blocker (e.g. "waiting for API contract decision"). */
  blockedReason: ShortText.optional(),
  /** What "done" means, checked by the reviewer (1.4.0). */
  acceptanceCriteria: ListOf(ShortText, 20).optional(),
  priority: TaskPriority,
  correlationId: CorrelationId,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  verification: VerificationSummary,
});
export type Task = z.infer<typeof Task>;

/**
 * A structured request to work on a task. Assignment never grants permission to execute
 * privileged, destructive, or externally consequential actions.
 */
export const TaskAssignment = z.object({
  taskId: TaskId,
  assignee: ActorRef,
  assignedBy: ActorRef,
  note: ShortText.optional(),
  at: Timestamp,
});
export type TaskAssignment = z.infer<typeof TaskAssignment>;

export const TaskHistoryEntry = z.object({
  taskId: TaskId,
  at: Timestamp,
  by: ActorRef,
  from: TaskState.nullable(),
  to: TaskState,
  note: ShortText.optional(),
  /**
   * (1.6.1) Set by the backend, never by the caller: the change came from the worker of this
   * managed run, which was running for this agent and task at the time. Absent means the actor
   * made the change itself (an agent's or person's own assertion).
   */
  workerRunId: z
    .string()
    .regex(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  /**
   * (Unreleased) Set by the backend, never by the caller: whom the task was assigned to once this
   * change was made. Absent when nobody was, and in entries written before.
   */
  assignee: ActorRef.optional(),
});
export type TaskHistoryEntry = z.infer<typeof TaskHistoryEntry>;

// ---------------------------------------------------------------------------
// Evidence, handoffs, reviews, decisions
// ---------------------------------------------------------------------------

export const EvidenceKind = z.enum([
  'commit',
  'file',
  'test_run',
  'activity_event',
  'review_result',
  'url',
  'note',
]);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

export const EvidenceRef = z.object({
  schemaVersion: SchemaVersion,
  id: EvidenceId,
  projectId: ProjectId,
  taskId: TaskId.optional(),
  kind: EvidenceKind,
  /** sha for commit, repo path for file, event id for activity_event, URL for url. */
  ref: z.string().min(1).max(400),
  summary: ShortText,
  test: TestOutcome.optional(),
  provenance: Provenance,
  /**
   * (Unreleased) All set by the backend, never by the caller. The managed run whose worker recorded
   * this: it counts for the task unless that run was stopped or failed.
   */
  workerRunId: z
    .string()
    .regex(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  /**
   * The agent itself recorded this, not under a lease, while this run of it on the task was under way,
   * or after it was stopped and before the agent had the task again. It counts like that of the run.
   */
  duringRunId: z
    .string()
    .regex(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  /**
   * Who had recorded this commit before, and when, for whatever in the project: somebody else. Or who may
   * have, where a short sha or the records of an earlier version leave it open. Only as it was known then: the
   * server looks it up again whenever it counts an approval.
   */
  firstRecorded: FirstRecorded.optional(),
  recordedAt: Timestamp,
});
export type EvidenceRef = z.infer<typeof EvidenceRef>;

export const Handoff = z.object({
  schemaVersion: SchemaVersion,
  id: HandoffId,
  projectId: ProjectId,
  taskId: TaskId,
  from: ActorRef,
  to: ActorRef.optional(),
  progress: LongText.min(1),
  relevantFiles: ListOf(RepoPath),
  branch: BranchName.optional(),
  commit: GitSha.optional(),
  completedSteps: ListOf(ShortText, 50),
  remainingWork: ListOf(ShortText, 50),
  knownIssues: ListOf(ShortText, 50),
  failedApproaches: ListOf(ShortText, 50),
  /** (1.10.0) Questions and choices still open. */
  openDecisions: ListOf(ShortText, 50).optional(),
  evidenceIds: ListOf(EvidenceId, 50),
  nextAction: ShortText.min(1),
  /** (1.10.0) Set when the platform passed the work on, not a participant. */
  trigger: z.literal('usage_limit').optional(),
  provenance: Provenance,
  createdAt: Timestamp,
});
export type Handoff = z.infer<typeof Handoff>;

export const ReviewStatus = z.enum(['requested', 'in_review', 'completed', 'cancelled']);
export const ReviewVerdict = z.enum(['approve', 'request_changes', 'comment']);
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

export const ReviewRequest = z.object({
  schemaVersion: SchemaVersion,
  id: ReviewRequestId,
  projectId: ProjectId,
  taskId: TaskId.optional(),
  requestedBy: ActorRef,
  implementer: ActorRef,
  reviewer: ActorRef,
  repositoryId: RepositoryId.optional(),
  branch: BranchName.optional(),
  commit: GitSha.optional(),
  changedFiles: ListOf(RepoPath),
  requirements: LongText.min(1),
  /** The task's acceptance criteria when the review was requested (1.4.0). */
  acceptanceCriteria: ListOf(ShortText, 20).optional(),
  /** The implementer's response to individual findings (1.4.0). Agent-reported. */
  findingResolutions: ListOf(
    z.lazy(() => FindingResolution),
    200,
  ).optional(),
  status: ReviewStatus,
  correlationId: CorrelationId,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type ReviewRequest = z.infer<typeof ReviewRequest>;

export const FindingSeverity = z.enum(['blocker', 'major', 'minor', 'nit']);
export const ReviewFinding = z.object({
  severity: FindingSeverity,
  summary: z.string().min(1).max(2000),
  file: RepoPath.optional(),
  line: z.number().int().min(1).optional(),
});
export type ReviewFinding = z.infer<typeof ReviewFinding>;

/** Blockers and majors are requested fixes; minors and nits are suggestions. */
export const requiresFix = (f: Pick<ReviewFinding, 'severity'>) =>
  f.severity === 'blocker' || f.severity === 'major';

/**
 * The implementer's response to one finding (1.4.0). "fixed" is a claim, confirmed only by a new
 * review of the fixing commit. "disputed" asks the reviewer or a human to decide.
 */
export const FindingResolutionStatus = z.enum(['fixed', 'wont_fix', 'disputed']);
export const FindingResolution = z.object({
  resultId: ReviewResultId,
  index: z.number().int().min(0).max(99),
  status: FindingResolutionStatus,
  commit: GitSha.optional(),
  note: ShortText.min(1),
  by: ActorRef,
  at: Timestamp,
});
export type FindingResolution = z.infer<typeof FindingResolution>;

/** An independent reviewer's result. Model agreement is NOT correctness; this is one signal. */
export const ReviewResult = z.object({
  schemaVersion: SchemaVersion,
  id: ReviewResultId,
  reviewRequestId: ReviewRequestId,
  reviewer: ActorRef,
  verdict: ReviewVerdict,
  summary: LongText.min(1),
  findings: ListOf(ReviewFinding, 100),
  /** Evidence the reviewer produced (e.g. a test run they executed). */
  evidenceIds: ListOf(EvidenceId, 50),
  provenance: Provenance,
  createdAt: Timestamp,
});
export type ReviewResult = z.infer<typeof ReviewResult>;

/** Human sign-off. Only human actors may create these. */
export const HumanApproval = z.object({
  schemaVersion: SchemaVersion,
  id: idOf('approval'),
  projectId: ProjectId,
  taskId: TaskId.optional(),
  reviewRequestId: ReviewRequestId.optional(),
  approvedBy: z.object({ kind: z.literal('human'), id: DeveloperId }),
  note: ShortText.optional(),
  /**
   * (1.7.0) Set by the backend: the task's implementation commit (full sha) when the approval was
   * given. A later change to the implementation makes this approval outdated.
   */
  commit: GitSha.optional(),
  createdAt: Timestamp,
});
export type HumanApproval = z.infer<typeof HumanApproval>;

export const DecisionKind = z.enum([
  'architecture',
  'implementation',
  'rejected_approach',
  'known_issue',
  'convention',
]);
export type DecisionKind = z.infer<typeof DecisionKind>;
export const DecisionStatus = z.enum(['active', 'superseded', 'resolved']);

export const ProjectDecision = z.object({
  schemaVersion: SchemaVersion,
  id: DecisionId,
  projectId: ProjectId,
  kind: DecisionKind,
  title: Title,
  body: LongText.min(1),
  status: DecisionStatus,
  tags: ListOf(z.string().max(32), 16),
  taskId: TaskId.optional(),
  evidenceIds: ListOf(EvidenceId, 50),
  supersedes: DecisionId.optional(),
  provenance: Provenance,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type ProjectDecision = z.infer<typeof ProjectDecision>;

// ---------------------------------------------------------------------------
// Coordination signals (server-derived, recomputed on read, never stored as facts)
// ---------------------------------------------------------------------------

export const CoordinationKind = z.enum([
  'file_overlap',
  'unanswered_message',
  'awaiting_review',
  'blocked_by_dependency',
  'stale_assignment',
  'context_gap',
  /** Declared claims intersect (potential; nothing has collided yet). Protocol 1.3.0. */
  'scope_overlap',
  /** Observed edits landed inside another owner's active claim (confirmed concurrent change). */
  'scope_conflict',
  /** Work started without declared scope. */
  'unclaimed_work',
  /** An owner holds a claim or in-progress task but has been inactive for long (1.4.0). */
  'inactive_owner',
  /** The latest approving review covers an older commit than the task's latest change (1.4.0). */
  'outdated_review',
]);
export type CoordinationKind = z.infer<typeof CoordinationKind>;

export const CoordinationSubject = z.object({
  type: z.enum(['agent', 'session', 'task', 'message', 'review', 'file']),
  id: z.string().max(400),
});

/** A *potential* issue. File overlaps are warnings, not confirmed semantic conflicts. */
export const CoordinationSignal = z.object({
  /** Deterministic id derived from kind + subjects, stable across recomputation. */
  id: z.string(),
  projectId: ProjectId,
  kind: CoordinationKind,
  severity: z.enum(['info', 'warning', 'action']),
  title: Title,
  detail: z.string().max(2000),
  subjects: ListOf(CoordinationSubject, 50),
  detectedAt: Timestamp,
});
export type CoordinationSignal = z.infer<typeof CoordinationSignal>;
