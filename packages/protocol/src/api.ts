import { z } from 'zod';
import { WorkClaim } from './claims';
import {
  ActorRef,
  AgentId,
  BranchName,
  ConversationId,
  CorrelationId,
  DataOrigin,
  DecisionId,
  EvidenceId,
  GitSha,
  IdempotencyKey,
  ListOf,
  LongText,
  MessageId,
  ProjectId,
  ProvenanceSource,
  QueryBool,
  RepoPath,
  ReviewRequestId,
  ReviewResultId,
  SessionId,
  ShortText,
  Slug,
  TaskId,
  Timestamp,
  Title,
} from './common';
import {
  ConnectionState,
  ActivityData,
  ActivityEvent,
  Agent,
  AgentProvider,
  AgentSession,
  AgentStatus,
  CoordinationSignal,
  Conversation,
  DecisionKind,
  DecisionStatus,
  Developer,
  EvidenceKind,
  EvidenceRef,
  FindingResolutionStatus,
  Handoff,
  HumanApproval,
  Message,
  MessageKind,
  Project,
  ProjectDecision,
  Repository,
  ReviewFinding,
  ReviewRequest,
  ReviewResult,
  ReviewVerdict,
  Task,
  TaskHistoryEntry,
  TaskPriority,
  TaskState,
  TestOutcome,
  ConnectedApp,
} from './entities';

// ---------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------

export const ErrorCode = z.enum([
  'validation_error',
  'not_found',
  'conflict',
  'invalid_transition',
  'project_not_allowed',
  'forbidden',
  'forbidden_origin',
  'secret_detected',
  'payload_too_large',
  'internal_error',
  'unauthorized',
  'rate_limited',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiError = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

/** All successful responses are `{ data: T }`. */
export type ApiOk<T> = { data: T };

/**
 * Who is making a request. v1 has no authentication: the backend binds to localhost and trusts
 * local callers. `as` is still required on state-changing calls so records carry truthful actors,
 * and so delivery is only recorded when the *recipient* retrieves its own inbox.
 */
export const AsActor = ActorRef;

/** Client component label recorded in provenance, e.g. "cli", "mcp:codex", "dashboard". */
export const Via = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.:-]+$/);

// ---------------------------------------------------------------------------
// Projects / developers
// ---------------------------------------------------------------------------

export const CreateProjectRequest = z.object({
  slug: Slug,
  name: Title,
  description: ShortText.optional(),
  repositories: ListOf(
    z.object({
      name: z.string().min(1).max(120),
      remoteUrl: z.string().url().optional(),
      defaultBranch: BranchName.optional(),
    }),
    20,
  ).default([]),
});
export type CreateProjectRequest = z.input<typeof CreateProjectRequest>;

export const UpsertDeveloperRequest = z.object({ handle: Slug, displayName: Title.optional() });
export type UpsertDeveloperRequest = z.input<typeof UpsertDeveloperRequest>;

// ---------------------------------------------------------------------------
// Agent registration, sessions, heartbeats
// ---------------------------------------------------------------------------

export const RegisterAgentRequest = z.object({
  agent: z.object({
    agentKey: Agent.shape.agentKey,
    provider: AgentProvider,
    /** (1.17.0) Which AI it is, when `provider` is `other`. */
    app: ConnectedApp.optional(),
    displayName: Title,
    origin: DataOrigin.default('live'),
    machine: z.string().max(64).optional(),
    capabilities: ListOf(z.string().max(32), 32).default([]),
  }),
  developer: UpsertDeveloperRequest,
  session: z.object({
    /** Project slug or id. Must already exist (explicit allowlist). */
    project: z.string().min(2).max(64),
    repository: z.string().min(1).max(120).optional(),
    branch: BranchName.optional(),
    worktree: z.string().max(200).optional(),
    providerSessionRef: z.string().max(200).optional(),
    status: AgentStatus.default('idle'),
    note: ShortText.optional(),
  }),
  via: Via.default('api'),
});
export type RegisterAgentRequest = z.input<typeof RegisterAgentRequest>;

export const RegisterAgentResponse = z.object({
  agent: Agent,
  developer: Developer,
  session: AgentSession,
  project: Project,
  /** True if an existing session was resumed (same agentKey + providerSessionRef). */
  resumed: z.boolean(),
  /**
   * Shared servers only (auth required), when registered with a developer token: a new agent
   * credential, returned exactly once. Store it in the worktree session file, never in git.
   */
  credential: z
    .object({ id: z.string(), token: z.string(), projectScope: z.array(z.string()) })
    .optional(),
});
export type RegisterAgentResponse = z.infer<typeof RegisterAgentResponse>;

export const HeartbeatRequest = z.object({
  status: AgentStatus,
  note: ShortText.optional(),
  currentTaskId: TaskId.nullable().optional(),
  branch: BranchName.optional(),
});
export type HeartbeatRequest = z.input<typeof HeartbeatRequest>;

export const SessionQuery = z.object({
  projectId: ProjectId.optional(),
  agentId: AgentId.optional(),
  /** Exclude ended sessions. */
  active: QueryBool.optional(),
});

/** Agent with its sessions and derived counters, for discovery and the Agents workspace. */
export const AgentSummary = z.object({
  agent: Agent,
  developer: Developer,
  sessions: z.array(AgentSession),
  /** Most recent non-ended session, if any. */
  currentSession: AgentSession.nullable(),
  pendingInbox: z.number().int(),
  openTasks: z.number().int(),
  lastActivityAt: Timestamp.nullable(),
  recentFiles: z.array(z.string()),
  latestTest: TestOutcome.extend({ at: Timestamp, source: ProvenanceSource }).nullable(),
  /** (1.10.0) Best connection of the agent's sessions, also when `restricted`. */
  connection: ConnectionState.optional(),
  /**
   * (1.10.0) Another person's agent, outside the caller's view: only name and connection are
   * given. Sessions, counters and activity are withheld (empty, zero or null), not absent.
   */
  restricted: z.boolean().optional(),
});
export type AgentSummary = z.infer<typeof AgentSummary>;

// ---------------------------------------------------------------------------
// Activity ingestion
// ---------------------------------------------------------------------------

export const IngestEvent = z.object({
  eventKey: IdempotencyKey,
  sessionId: SessionId,
  occurredAt: Timestamp,
  data: ActivityData,
  /** Default agent_reported. Only collectors that mechanically captured the event send "observed". Notes are always agent_reported. */
  source: z.enum(['observed', 'agent_reported']).optional(),
  taskId: TaskId.optional(),
  correlationId: CorrelationId.optional(),
});
export type IngestEvent = z.input<typeof IngestEvent>;

export const IngestEventsRequest = z.object({
  events: z.array(IngestEvent).min(1).max(500),
  via: Via.default('api'),
});
export type IngestEventsRequest = z.input<typeof IngestEventsRequest>;

export const IngestResult = z.object({
  eventKey: z.string(),
  status: z.enum(['created', 'duplicate', 'rejected']),
  id: z.string().optional(),
  error: z.string().optional(),
});
export const IngestEventsResponse = z.object({ results: z.array(IngestResult) });
export type IngestEventsResponse = z.infer<typeof IngestEventsResponse>;

export const EventQuery = z.object({
  projectId: ProjectId.optional(),
  agentId: AgentId.optional(),
  sessionId: SessionId.optional(),
  taskId: TaskId.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

export const SendMessageRequest = z
  .object({
    project: z.string().min(2).max(64),
    as: AsActor,
    /** Direct recipient. Provide exactly one of `to` or `channel`. */
    to: ActorRef.optional(),
    channel: Slug.optional(),
    kind: MessageKind.default('chat'),
    subject: z.string().max(200).optional(),
    body: LongText.min(1),
    taskId: TaskId.optional(),
    reviewRequestId: ReviewRequestId.optional(),
    inReplyTo: MessageId.optional(),
    correlationId: CorrelationId.optional(),
    requiresAck: z.boolean().optional(),
    expiresAt: Timestamp.optional(),
    clientMessageId: IdempotencyKey.optional(),
    via: Via.default('api'),
    /** (Unreleased) As in `UpdateTaskRequest`, with `taskId`. Also refused once the run was asked to stop. */
    leaseToken: z.string().min(1).optional(),
  })
  .refine((r) => !!r.to !== !!r.channel, { message: 'provide exactly one of "to" or "channel"' });
export type SendMessageRequest = z.input<typeof SendMessageRequest>;

/**
 * Inbox retrieval. When `as` equals the recipient and `peek` is false, queued messages are marked
 * delivered (deliveredVia = "inbox_api:<via>"). Observers (dashboard) MUST use peek=true.
 */
export const InboxQuery = z.object({
  recipient: z
    .string()
    .regex(/^(agent|human):[a-z]{3}_[0-9A-Z]{26}$/, 'expected "agent:<id>" or "human:<id>"'),
  as: z.string().optional(),
  peek: QueryBool.default(false),
  include: z.enum(['pending', 'all']).default('pending'),
  via: Via.default('api'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const InboxResponse = z.object({
  messages: z.array(Message),
  /** Number of messages this call transitioned queued -> delivered. */
  markedDelivered: z.number().int(),
  notice: z.string(),
});
export type InboxResponse = z.infer<typeof InboxResponse>;

export const AckMessageRequest = z.object({
  as: AsActor,
  note: ShortText.optional(),
  via: Via.default('api'),
});
export type AckMessageRequest = z.input<typeof AckMessageRequest>;

export const FailMessageRequest = z.object({
  as: AsActor,
  reason: ShortText.min(1),
  via: Via.default('api'),
});
export type FailMessageRequest = z.input<typeof FailMessageRequest>;

export const MessageQuery = z.object({
  projectId: ProjectId.optional(),
  conversationId: ConversationId.optional(),
  /** "agent:<id>" — messages sent by or to this participant. */
  participant: z.string().optional(),
  taskId: TaskId.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const ConversationSummary = Conversation.extend({
  messageCount: z.number().int(),
  pendingCount: z.number().int(),
  lastMessage: Message.nullable(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export const CreateTaskRequest = z.object({
  project: z.string().min(2).max(64),
  as: AsActor,
  title: Title,
  description: LongText.optional(),
  assignee: ActorRef.optional(),
  dependsOn: ListOf(TaskId, 50).default([]),
  priority: TaskPriority.default('normal'),
  acceptanceCriteria: ListOf(ShortText, 20).optional(),
  correlationId: CorrelationId.optional(),
  /** Also send a `delegation` message to the assignee containing the task. Default true. */
  notifyAssignee: z.boolean().default(true),
  via: Via.default('api'),
});
export type CreateTaskRequest = z.input<typeof CreateTaskRequest>;

export const UpdateTaskRequest = z.object({
  as: AsActor,
  state: TaskState.optional(),
  title: Title.optional(),
  description: LongText.optional(),
  dependsOn: ListOf(TaskId, 50).optional(),
  blockedReason: ShortText.nullable().optional(),
  priority: TaskPriority.optional(),
  acceptanceCriteria: ListOf(ShortText, 20).optional(),
  note: ShortText.optional(),
  via: Via.default('api'),
  /** (Unreleased) From the worker of a managed run: refused (`lease_lost`) once that is not its any more. */
  leaseToken: z.string().min(1).optional(),
});
export type UpdateTaskRequest = z.input<typeof UpdateTaskRequest>;

export const AssignTaskRequest = z.object({
  as: AsActor,
  assignee: ActorRef.nullable(),
  note: ShortText.optional(),
  notifyAssignee: z.boolean().default(true),
  via: Via.default('api'),
});
export type AssignTaskRequest = z.input<typeof AssignTaskRequest>;

export const TaskQuery = z.object({
  projectId: ProjectId.optional(),
  state: TaskState.optional(),
  assignee: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const TaskDetail = z.object({
  task: Task,
  history: z.array(TaskHistoryEntry),
  dependencies: z.array(Task),
  dependents: z.array(Task),
  messages: z.array(Message),
  evidence: z.array(EvidenceRef),
  handoffs: z.array(Handoff),
  reviews: z.array(ReviewRequest.extend({ results: z.array(ReviewResult) })),
  approvals: z.array(HumanApproval),
  events: z.array(ActivityEvent),
  /** Active work claim, if the owner declared scope (protocol 1.3.0). */
  claim: WorkClaim.nullable().optional(),
});
export type TaskDetail = z.infer<typeof TaskDetail>;

// ---------------------------------------------------------------------------
// Evidence, handoffs, reviews, decisions
// ---------------------------------------------------------------------------

export const RecordEvidenceRequest = z.object({
  project: z.string().min(2).max(64),
  as: AsActor,
  taskId: TaskId.optional(),
  kind: EvidenceKind,
  ref: z.string().min(1).max(400),
  summary: ShortText,
  test: TestOutcome.optional(),
  /** "observed" only from collectors that mechanically captured the fact. Default agent_reported. */
  source: z.enum(['observed', 'agent_reported', 'human_entered']).optional(),
  via: Via.default('api'),
  /** (Unreleased) As in `UpdateTaskRequest`. */
  leaseToken: z.string().min(1).optional(),
});
export type RecordEvidenceRequest = z.input<typeof RecordEvidenceRequest>;

export const CreateHandoffRequest = z.object({
  as: AsActor,
  taskId: TaskId,
  to: ActorRef.optional(),
  progress: LongText.min(1),
  relevantFiles: ListOf(RepoPath).default([]),
  branch: BranchName.optional(),
  commit: GitSha.optional(),
  completedSteps: ListOf(ShortText, 50).default([]),
  remainingWork: ListOf(ShortText, 50).default([]),
  knownIssues: ListOf(ShortText, 50).default([]),
  failedApproaches: ListOf(ShortText, 50).default([]),
  openDecisions: ListOf(ShortText, 50).default([]),
  evidenceIds: ListOf(EvidenceId, 50).default([]),
  nextAction: ShortText.min(1),
  /** Reassign the task to `to` and notify them. Default true when `to` is set. */
  reassign: z.boolean().default(true),
  via: Via.default('api'),
});
export type CreateHandoffRequest = z.input<typeof CreateHandoffRequest>;

export const CreateReviewRequest = z.object({
  project: z.string().min(2).max(64),
  as: AsActor,
  taskId: TaskId.optional(),
  implementer: ActorRef.optional(),
  reviewer: ActorRef,
  repository: z.string().max(120).optional(),
  branch: BranchName.optional(),
  commit: GitSha.optional(),
  changedFiles: ListOf(RepoPath).default([]),
  requirements: LongText.min(1),
  correlationId: CorrelationId.optional(),
  via: Via.default('api'),
});
export type CreateReviewRequest = z.input<typeof CreateReviewRequest>;

export const SubmitReviewResultRequest = z.object({
  as: AsActor,
  verdict: ReviewVerdict,
  summary: LongText.min(1),
  findings: ListOf(ReviewFinding, 100).default([]),
  evidenceIds: ListOf(EvidenceId, 50).default([]),
  via: Via.default('api'),
  /** (Unreleased) As in `UpdateTaskRequest`, of a review run. */
  leaseToken: z.string().min(1).optional(),
});
export type SubmitReviewResultRequest = z.input<typeof SubmitReviewResultRequest>;

/** Only the requester may cancel an open review request. Added in 1.1.0. */
export const CancelReviewRequest = z.object({
  as: AsActor,
  reason: ShortText.optional(),
  via: Via.default('api'),
});
export type CancelReviewRequest = z.input<typeof CancelReviewRequest>;

export const HumanApprovalRequest = z.object({
  as: z.object({ kind: z.literal('human'), id: ActorRef.options[1].shape.id }),
  taskId: TaskId.optional(),
  reviewRequestId: ReviewRequestId.optional(),
  note: ShortText.optional(),
  /**
   * (1.7.0) The implementation commit the person looked at. When given, it must equal the task's
   * current implementation commit, so an approval cannot land on code the person did not see.
   */
  commit: GitSha.optional(),
  via: Via.default('dashboard'),
});
export type HumanApprovalRequest = z.input<typeof HumanApprovalRequest>;

export const ReviewDetail = ReviewRequest.extend({
  results: z.array(ReviewResult),
  approvals: z.array(HumanApproval),
  /**
   * Computed on read (1.4.0). "outdated": the task recorded a different commit, or observed
   * changes by others than the reviewer, after this review was requested; a result here does not
   * verify the newer changes. "unpinned": no commit was named, so freshness is by time only.
   */
  freshness: z
    .object({
      status: z.enum(['current', 'outdated', 'unpinned']),
      latestCommit: GitSha.nullable(),
      reason: z.string().max(300).optional(),
    })
    .optional(),
  /** Requested fixes (blocker/major findings) still without a resolution (1.4.0). */
  openFixes: z.number().int().optional(),
});

/** The implementer responds to one finding (1.4.0). */
export const ResolveFindingRequest = z.object({
  as: AsActor,
  resultId: ReviewResultId,
  index: z.number().int().min(0).max(99),
  status: FindingResolutionStatus,
  commit: GitSha.optional(),
  note: ShortText.pipe(z.string().min(1)),
  via: Via.default('api'),
});
export type ResolveFindingRequest = z.input<typeof ResolveFindingRequest>;
export type ReviewDetail = z.infer<typeof ReviewDetail>;

export const RecordDecisionRequest = z.object({
  project: z.string().min(2).max(64),
  as: AsActor,
  kind: DecisionKind,
  title: Title,
  body: LongText.min(1),
  status: DecisionStatus.default('active'),
  tags: ListOf(z.string().max(32), 16).default([]),
  taskId: TaskId.optional(),
  evidenceIds: ListOf(EvidenceId, 50).default([]),
  supersedes: DecisionId.optional(),
  via: Via.default('api'),
});
export type RecordDecisionRequest = z.input<typeof RecordDecisionRequest>;

export const MemoryQuery = z.object({
  projectId: ProjectId,
  kind: DecisionKind.optional(),
  q: z.string().max(200).optional(),
  includeInactive: QueryBool.default(false),
});

// ---------------------------------------------------------------------------
// Project context (what a newly connected agent should read first)
// ---------------------------------------------------------------------------

export const ProjectContext = z.object({
  project: Project,
  repositories: z.array(Repository),
  /** Active work claims in the project (protocol 1.3.0). */
  claims: z.array(WorkClaim).optional(),
  activeAgents: z.array(AgentSummary),
  openTasks: z.array(Task),
  decisions: z.array(ProjectDecision),
  knownIssues: z.array(ProjectDecision),
  rejectedApproaches: z.array(ProjectDecision),
  recentHandoffs: z.array(Handoff),
  pendingReviews: z.array(ReviewRequest),
  signals: z.array(CoordinationSignal),
  /** Present when `for` is given: that participant's pending inbox (peeked, not delivered). */
  yourPendingMessages: z.array(Message).optional(),
  yourTasks: z.array(Task).optional(),
  generatedAt: Timestamp,
});
export type ProjectContext = z.infer<typeof ProjectContext>;

export const Overview = z.object({
  projects: z.array(Project),
  agents: z.array(AgentSummary),
  counts: z.object({
    agentsOnline: z.number().int(),
    agentsTotal: z.number().int(),
    tasksActive: z.number().int(),
    tasksBlocked: z.number().int(),
    messagesPending: z.number().int(),
    reviewsPending: z.number().int(),
  }),
  signals: z.array(CoordinationSignal),
  recentEvents: z.array(ActivityEvent),
  recentMessages: z.array(Message),
  dataMode: z.enum(['live', 'demo']),
  generatedAt: Timestamp,
});
export type Overview = z.infer<typeof Overview>;

export const Health = z.object({
  ok: z.literal(true),
  protocolVersion: z.string(),
  dataMode: z.enum(['live', 'demo']),
  startedAt: Timestamp,
  /** Present only in local (auth off) mode. Never exposed by a shared server. */
  dbPath: z.string().optional(),
  /** 'required' on a shared server: every call except health/accept needs a bearer token. */
  auth: z.enum(['off', 'required']).default('off'),
  /** (1.7.0) Whether this server accepts managed runs. Off by default on shared servers. */
  managedRuns: z.enum(['on', 'off']).optional(),
  /** (1.11.0) Sign-in with GitHub, and AI apps connecting through OAuth, are set up here. */
  connect: z.object({ mcpUrl: z.string() }).optional(),
  /** (1.18.0) The oldest version of the Agentycs app that works with this server. */
  app: z.object({ minimum: z.string() }).optional(),
});
export type Health = z.infer<typeof Health>;

// ---------------------------------------------------------------------------
// Route catalog (documentation + client generation). Paths are relative to API_PREFIX.
// ---------------------------------------------------------------------------

export const ROUTES = {
  health: { method: 'GET', path: '/health' },
  overview: { method: 'GET', path: '/overview' },
  listProjects: { method: 'GET', path: '/projects' },
  createProject: { method: 'POST', path: '/projects' },
  projectContext: { method: 'GET', path: '/projects/:project/context' },
  listDevelopers: { method: 'GET', path: '/developers' },
  upsertDeveloper: { method: 'POST', path: '/developers' },
  registerAgent: { method: 'POST', path: '/agents/register' },
  listAgents: { method: 'GET', path: '/agents' },
  getAgent: { method: 'GET', path: '/agents/:agentId' },
  listSessions: { method: 'GET', path: '/sessions' },
  heartbeat: { method: 'POST', path: '/sessions/:sessionId/heartbeat' },
  endSession: { method: 'POST', path: '/sessions/:sessionId/end' },
  ingestEvents: { method: 'POST', path: '/events' },
  listEvents: { method: 'GET', path: '/events' },
  sendMessage: { method: 'POST', path: '/messages' },
  listMessages: { method: 'GET', path: '/messages' },
  inbox: { method: 'GET', path: '/inbox' },
  ackMessage: { method: 'POST', path: '/messages/:messageId/ack' },
  failMessage: { method: 'POST', path: '/messages/:messageId/fail' },
  listConversations: { method: 'GET', path: '/conversations' },
  createTask: { method: 'POST', path: '/tasks' },
  listTasks: { method: 'GET', path: '/tasks' },
  getTask: { method: 'GET', path: '/tasks/:taskId' },
  updateTask: { method: 'PATCH', path: '/tasks/:taskId' },
  assignTask: { method: 'POST', path: '/tasks/:taskId/assign' },
  createHandoff: { method: 'POST', path: '/handoffs' },
  listHandoffs: { method: 'GET', path: '/handoffs' },
  recordEvidence: { method: 'POST', path: '/evidence' },
  listEvidence: { method: 'GET', path: '/evidence' },
  createReview: { method: 'POST', path: '/reviews' },
  listReviews: { method: 'GET', path: '/reviews' },
  getReview: { method: 'GET', path: '/reviews/:reviewId' },
  submitReviewResult: { method: 'POST', path: '/reviews/:reviewId/results' },
  cancelReview: { method: 'POST', path: '/reviews/:reviewId/cancel' },
  approve: { method: 'POST', path: '/approvals' },
  recordDecision: { method: 'POST', path: '/decisions' },
  listDecisions: { method: 'GET', path: '/decisions' },
  coordination: { method: 'GET', path: '/coordination' },
  stream: { method: 'GET', path: '/stream' },
} as const;
export type RouteName = keyof typeof ROUTES;
