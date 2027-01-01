/**
 * Managed agent runtime (protocol 1.5.0, additive). A run is one durable execution of a task by a
 * managed agent on its owner's machine. See docs/runtime.md. Runs requested by anyone other than the
 * agent's owner wait for the owner's approval: messages from other agents are untrusted input.
 */
import { z } from 'zod';
import { ClaimPath, normalizeClaimPath } from './claims';
import {
  ActorRef,
  AgentId,
  BranchName,
  DeveloperId,
  EvidenceId,
  GitSha,
  RepoPath,
  ReviewRequestId,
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
import { ReviewFinding, ReviewVerdict, Task } from './entities';
import { FolderHead, RunFiles } from './files';
import { Followed } from './followed';
import { OwnTurn } from './mirror';
import { ShowJob } from './refs';
import { AnswerTrace, EffortLevel, MAX_ANSWER, ModelId } from './models';
import { ObjectivePlan } from './objectives';
import { MAX_MEMORY_TEXT, MAX_REMEMBER } from './person';
import { MAX_QUESTION, MAX_QUESTIONS, QuestionId } from './questions';
import { MAX_GUIDE_LINE } from './shared';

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
  /** The worker refused: e.g. the repository is not on its owner's local allowlist (1.6.0). Not retried. */
  'forbidden',
  /** (1.20.0) A teammate's AI changed the same lines: its person is asked. It goes on by itself later. */
  'overlap',
  /** Per-run wall-clock timeout exceeded. Not retried. */
  'timeout',
  /** Per-run resource or spending budget exceeded. Not retried. */
  'budget_exceeded',
]);
export type RunErrorKind = z.infer<typeof RunErrorKind>;

/** Optional per-run resource and spending caps enforced by the server on heartbeat/complete. */
export const RunBudget = z.object({
  maxTokens: z.number().int().positive().max(100_000_000).optional(),
  maxCostUsd: z.number().positive().max(100_000).optional(),
  maxSteps: z.number().int().positive().max(100_000).optional(),
});
export type RunBudget = z.infer<typeof RunBudget>;

/** Observed per-run resource consumption reported by the worker. */
export const RunUsage = z.object({
  tokens: z.number().int().min(0).optional(),
  costUsd: z.number().min(0).optional(),
  steps: z.number().int().min(0).optional(),
});
export type RunUsage = z.infer<typeof RunUsage>;

/** Structured, append-only execution log entry for a run. */
export const RunEventLevel = z.enum(['debug', 'info', 'warn', 'error']);
export type RunEventLevel = z.infer<typeof RunEventLevel>;

export const RunEvent = z.object({
  seq: z.number().int().positive(),
  runId: RunId,
  projectId: ProjectId,
  at: Timestamp,
  level: RunEventLevel,
  event: z.string().min(1).max(80),
  attempt: z.number().int().min(0),
  workerId: z.string().max(120).optional(),
  message: z.string().max(500).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type RunEvent = z.infer<typeof RunEvent>;

/** Observed health status of a managed-run worker process. */
export const WorkerHealthStatus = z.enum(['healthy', 'degraded', 'offline']);
export type WorkerHealthStatus = z.infer<typeof WorkerHealthStatus>;

export const WorkerHealth = z.object({
  agentId: AgentId,
  workerId: z.string().min(1).max(120),
  status: WorkerHealthStatus,
  lastSeenAt: Timestamp,
  activeRuns: z.number().int().min(0),
  lastError: z.string().max(300).optional(),
  lastErrorAt: Timestamp.optional(),
});
export type WorkerHealth = z.infer<typeof WorkerHealth>;

/** Structured output a managed agent returns. The worker, not the agent, writes it to YCS. */
export const RunOutput = z.object({
  acknowledged: z.boolean(),
  outcome: z.enum(['completed', 'blocked', 'declined']),
  summary: z.string().min(1).max(4000),
  /** (1.14.0) Up to 20,000 characters; before, 4,000. */
  reply: z.string().max(MAX_ANSWER).optional(),
  filesChanged: ListOf(z.string().max(400), 100).optional(),
  /** Review runs (1.6.0): the reviewer's verdict and findings, submitted by the worker. */
  review: z
    .object({
      verdict: ReviewVerdict,
      findings: ListOf(ReviewFinding, 100),
      /**
       * (1.26.0) The acceptance criteria one by one, by their number in the requirements: whether
       * the change meets each, and where the reviewer saw that. An approval that names one as not
       * met is no approval: see `settledReview`.
       */
      criteria: ListOf(
        z.object({
          index: z.number().int().min(1).max(10),
          met: z.boolean(),
          evidence: z.string().max(600),
        }),
        10,
      ).optional(),
    })
    .optional(),
  /**
   * (1.13.0) Runs that answer in a chat: what teammates' AIs should know, addressed by their chat.
   * The server delivers it; an address the run was not given is ignored.
   */
  teamMessages: ListOf(
    z.object({
      chatId: z.string().min(1).max(60),
      text: z.string().min(1).max(1000),
      /** (1.15.0) Files of this chat to pass on: names from the AI, ids once its worker sends them. */
      files: ListOf(z.string().min(1).max(200), 5).optional(),
    }),
    3,
  ).optional(),
  /** (1.15.0) In a chat: the person wants a picture, and this AI cannot make one. */
  needsPicture: z.boolean().optional(),
  /**
   * (1.15.0) Runs that answer in a chat: what the person said that all their AIs should know from now
   * on. The server moves it into the person's memory; a run never shows it.
   */
  remember: ListOf(z.string().min(1).max(MAX_MEMORY_TEXT), MAX_REMEMBER).optional(),
  /**
   * Runs that answer in a chat: what to ask a teammate's AI, addressed by its chat. The server checks
   * every address, and the teammate decides whether it is answered.
   */
  questions: ListOf(
    z.object({ chatId: z.string().min(1).max(60), text: z.string().min(1).max(MAX_QUESTION) }),
    MAX_QUESTIONS,
  ).optional(),
  /**
   * Runs that answer in a chat: one line that every teammate's AI in this project should know from
   * now on. The server keeps it for the chat's person, who adds it to the project's guide or not; a
   * run never shows it, and nothing enters the guide without that person.
   */
  proposal: z.string().min(1).max(MAX_GUIDE_LINE).optional(),
  /** Plan runs (1.9.0): the planner's decomposition, validated by the server before use. */
  plan: ObjectivePlan.optional(),
});
export type RunOutput = z.infer<typeof RunOutput>;

/**
 * What a run does (1.6.0). "task" (default when absent): work in a scratch directory.
 * "implement": change code in a dedicated worktree of an allowlisted repository, within a declared
 * scope. "review": read a commit in a detached worktree and return findings.
 */
/** (1.9.0) "plan": like "task" (scratch directory), returning an objective plan. Server-created only. */
export const RunMode = z.enum(['task', 'implement', 'review', 'plan']);
export type RunMode = z.infer<typeof RunMode>;

/** Short lowercase name, e.g. "unit". */
const LocalName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, 'expected a short lowercase name');

/**
 * Where an implement or review run works (1.6.0). The repository is named, never located: its path
 * and the commands that may run in it exist only on the owner's machine (`ycs repo allow`).
 */
export const RunWorkspace = z.object({
  /** A repository registered in the project; the owner's local allowlist maps it to a path. */
  repository: z.string().min(1).max(120),
  /** Branch or ref to start from (default: the allowlist entry's base branch). */
  baseRef: BranchName.optional(),
  /** Declared implementation scope: repo files, or directories ending in "/". Implement runs only. */
  scope: ListOf(ClaimPath, 50).optional(),
  /** A test command name from the owner's allowlist. The worker runs it, not the agent. */
  test: LocalName.optional(),
  /**
   * (1.8.1) Paths this run may not change, set by the server from the owner's autonomy policy.
   * The worker checks the complete change set against them before committing and commits nothing
   * on a hit; the result's `protectedCheck` proves the check covered every changed path.
   */
  protectedPaths: ListOf(ClaimPath, 100).optional(),
  /** Review runs: the commit to review and the review request it answers. */
  commit: GitSha.optional(),
  reviewRequestId: ReviewRequestId.optional(),
  /**
   * Open work whose declared scope intersects this run's, found when the run was requested
   * (potential conflicts, shown to the approver; never a lock).
   */
  overlaps: ListOf(
    z.object({
      taskId: TaskId,
      runId: z.string().max(40).optional(),
      paths: ListOf(RepoPath, 50),
    }),
    20,
  ).optional(),
});
export type RunWorkspace = z.infer<typeof RunWorkspace>;

/** A test command the worker ran in the worktree (observed, not reported by the agent). */
export const RunTestResult = z.object({
  name: LocalName,
  /** Display form of the allowlisted argv. */
  command: z.string().max(300),
  exitCode: z.number().int(),
  timedOut: z.boolean().optional(),
  /** (1.9.4) Tracked files the test command changed: the result does not cover the commit. */
  modifiedFiles: ListOf(RepoPath, 100).optional(),
  /** Ran under an OS sandbox (no network, writes only in the worktree). */
  sandboxed: z.boolean().optional(),
  durationMs: z.number().int().min(0),
  passed: z.number().int().min(0).optional(),
  failed: z.number().int().min(0).optional(),
  /** Last part of stdout+stderr. */
  outputTail: z.string().max(8000),
});
export type RunTestResult = z.infer<typeof RunTestResult>;

/** What the worker observed in the worktree after the provider finished (1.6.0). */
export const RunWorkspaceResult = z.object({
  branch: BranchName.optional(),
  baseCommit: GitSha,
  /**
   * The worker's commit on the run branch. Absent when nothing was committed. (1.16.0) A chat's is
   * pushed to the chat's own branch when its project is a GitHub repository, others never are.
   */
  commit: GitSha.optional(),
  changedFiles: ListOf(RepoPath, 500),
  diffStat: z.string().max(8000),
  diff: z.string().max(100_000).optional(),
  diffTruncated: z.boolean().optional(),
  /** Changed files outside the declared scope. Any violation means nothing was committed. */
  scopeViolations: ListOf(RepoPath, 500),
  /** (1.6.1) Total changed paths when `changedFiles` lists only the first 500. */
  changedFilesTotal: z.number().int().nonnegative().optional(),
  /** (1.6.1) Total out-of-scope paths when `scopeViolations` lists only the first 500. */
  scopeViolationsTotal: z.number().int().nonnegative().optional(),
  /** (1.6.1) Too many changed paths to accept: nothing was committed, whatever the scope. */
  changeLimitExceeded: z.boolean().optional(),
  test: RunTestResult.optional(),
  /**
   * (1.26.0) How often the failing test went back, with its output, to the session that made the
   * change, before this result. `test` and `commit` are of the last change.
   */
  repairs: z.number().int().min(0).max(5).optional(),
  /** (1.26.0) The last of them left the test failing in the same way, or changed nothing. */
  repairStalled: z.boolean().optional(),
  /** Files that would conflict when merging the branch into the current tip of the base ref. */
  conflicts: z.object({ tip: GitSha, files: ListOf(RepoPath, 500) }).optional(),
  /** The owner's own checkout changed while the run worked (likely the owner; nothing was touched). */
  mainCheckoutChanged: z.boolean().optional(),
  evidenceIds: ListOf(EvidenceId, 20).optional(),
  /**
   * (1.8.1) The worker's protected-path check over the complete change set (not the capped
   * `changedFiles` list): how many paths it checked, the first hits, and how many there were.
   */
  protectedCheck: z
    .object({
      checked: z.number().int().nonnegative(),
      hits: ListOf(RepoPath, 100),
      hitsTotal: z.number().int().nonnegative(),
    })
    .optional(),
  /** (1.16.0) The branch with the chat's earlier changes is gone, so it began at the base again. */
  startedOver: z.boolean().optional(),
});
export type RunWorkspaceResult = z.infer<typeof RunWorkspaceResult>;

export const RunCheckpoint = z.object({
  /** Provider session to resume (claude --resume, codex exec resume). */
  providerSessionId: z.string().max(200).optional(),
  /**
   * (1.7.0) Version of the repository-instruction isolation the provider session started under.
   * A worker resumes a repository run's provider session only when it matches its own, so a
   * session that may have read repository instructions is never continued.
   */
  isolation: z.number().int().min(0).max(1000).optional(),
  /** (1.19.0) That session has the person's own setup. No other kind of answer goes on in it. */
  own: z.boolean().optional(),
  step: z.number().int().min(0).optional(),
  note: ShortText.optional(),
  /** (1.9.4) The provider that produced `output`; a replay by another executor keeps it. */
  provider: z.string().max(64).optional(),
  /**
   * The provider's output, saved before any side effect. A reclaimed attempt replays the (keyed)
   * side effects from it instead of running the provider again.
   */
  output: RunOutput.optional(),
  /**
   * Implement runs: the observed workspace result, saved with the output before side effects.
   * (1.13.0) Without an output: a draft, the changes of an answer that was cut off.
   */
  workspace: RunWorkspaceResult.optional(),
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
  /** Absent means "task" (1.5.0 behaviour). */
  mode: RunMode.optional(),
  workspace: RunWorkspace.optional(),
  /** (1.12.0) The chat this run answers. Set by the server only. */
  chatId: idOf('chat').optional(),
  /**
   * This run answers a teammate's question about the chat `chatId` of its owner. It may only read: no
   * web, no code, no changes, no memory. Set by the server only; the worker must know `questions`.
   * (1.23.0) Asked in a channel, `text` is a whole post and what stands before it in its thread.
   */
  question: z
    .object({ id: QuestionId, chatId: idOf('chat'), text: z.string().max(20_000) })
    .optional(),
  /**
   * (1.16.0) This run answers a message that comes right after the answer `after`, by the same AI.
   * `text` is what is new since then, for an AI that still has the chat in mind. Set by the server.
   */
  followUp: z.object({ after: idOf('run'), text: z.string().max(20_000) }).optional(),
  /**
   * (1.19.0) For a worker that can answer with its person's own setup (`own`). It is absent from what
   * another worker claims. Set by the server only.
   */
  own: OwnTurn.optional(),
  /** (1.19.0) An answer in the AI's own app, which its worker only reads. Set by the server only. */
  followed: Followed.optional(),
  /** (1.14.0) The model and effort to use. Absent: the app's own. Set by the server only. */
  model: ModelId.optional(),
  effort: EffortLevel.optional(),
  /**
   * (1.14.0) How the answer was made. `text` is what there was of one that did not finish. The
   * thinking itself is not here: it is read through its chat, by people.
   */
  trace: AnswerTrace.omit({ thinking: true, steps: true })
    .extend({ hasThinking: z.boolean() })
    .optional(),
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
  /**
   * (1.13.0) Its agent reached its limit: save the changes and stop. Another one goes on with a chat; a
   * run of an objective goes on itself, after the reset.
   */
  limitReached: z.object({ until: Timestamp.nullable() }).optional(),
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
      workspace: RunWorkspaceResult.optional(),
    })
    .optional(),
  /** Owner-configured per-run wall-clock timeout in seconds (checked on heartbeat and reaper). */
  timeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 3600)
    .optional(),
  /** Computed deadline for the current run execution once claimed/started. */
  deadlineAt: Timestamp.optional(),
  /** Optional resource/spending limits enforced by the server. */
  budget: RunBudget.optional(),
  /** Observed resource consumption accumulated across heartbeats/completion. */
  usage: RunUsage.optional(),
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
  mode: RunMode.optional(),
  /** Required for implement and review runs. `overlaps` is computed by the server. */
  workspace: RunWorkspace.omit({ overlaps: true }).optional(),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  /** Optional per-run wall-clock execution timeout in seconds. */
  timeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 3600)
    .optional(),
  /** Optional per-run resource/spending limits. */
  budget: RunBudget.optional(),
  /** Same key → same run (duplicate submissions create nothing). */
  idempotencyKey: z.string().min(1).max(200).optional(),
  via: z.string().max(64).optional(),
});
export type CreateRunRequest = z.input<typeof CreateRunRequest>;

export const ClaimRunRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  workerId: z.string().min(1).max(120),
  leaseSeconds: z.number().int().min(10).max(3600).default(120),
  /** Optional per-agent concurrency cap enforced atomically at claim time. */
  maxConcurrent: z.number().int().min(1).max(100).optional(),
  /** (1.15.0) What this worker can do. One that cannot fetch files gets no chat that has some. */
  can: z.array(z.string().max(20)).max(20).optional(),
  /** (1.16.0) How long the server may hold this request until there is a run. */
  waitSeconds: z.number().int().min(0).max(25).optional(),
});
export type ClaimRunRequest = z.input<typeof ClaimRunRequest>;

export const RunHeartbeatRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
  leaseSeconds: z.number().int().min(10).max(3600).default(120),
  checkpoint: RunCheckpoint.omit({ at: true }).optional(),
  /** Observed cumulative usage reported during execution. */
  usage: RunUsage.optional(),
});
export type RunHeartbeatRequest = z.input<typeof RunHeartbeatRequest>;

/**
 * (1.33.0) What an attempt at a run had used, from a worker that could not say so while it had the run. The run may
 * have ended since. Nothing but `usage` changes, and that only goes up.
 */
export const ReportSpentRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  /** SHA-256 (hex) of that attempt's lease token: it shows who had the run, and gives no right to it. */
  lease: z.string().regex(/^[0-9a-f]{64}$/),
  /** Of the whole run up to then, as in a sign of life. */
  usage: RunUsage,
});
export type ReportSpentRequest = z.infer<typeof ReportSpentRequest>;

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
  /** Observed final usage reported on completion. */
  usage: RunUsage.optional(),
  result: z
    .object({
      output: RunOutput.optional(),
      provider: z.string().max(40).optional(),
      durationMs: z.number().int().min(0).optional(),
      replyMessageId: MessageId.optional(),
      workspace: RunWorkspaceResult.optional(),
    })
    .optional(),
  /** (1.14.0) Chats only: the model, the thinking, and the text of an answer that was cut off. */
  trace: AnswerTrace.optional(),
  /** (1.14.0) With `usage_limit`: only this model ran out, the plan has room for others. */
  modelLimit: z.boolean().optional(),
  /** (1.19.0) Only for a followed answer: when it ended there. */
  endedAt: Timestamp.optional(),
  /**
   * (1.21.0) An answer in a chat, to a server that sent a `brief` with it: the server takes the
   * messages about the task as read, moves the task on and records the evidence, all with the answer.
   */
  settle: z.literal(true).optional(),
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

/**
 * (1.8.0) Standing autonomy policy, set by the owner of both agents, in person. Inside it, the
 * implement → review → fix loop runs without per-run approval: implement runs of `implementer`
 * in `repository` within `scope` with the allowlisted `test`, and review runs of `reviewer` that
 * the implementer requests. It never verifies anything (verification still needs a current human
 * approval) and never merges. A change touching a protected path, failing work that has used its
 * rounds, or a disagreement past `maxReviewRounds` stops the loop and notifies the owner.
 */
export const DEFAULT_PROTECTED_PATHS = [
  '.github/',
  '.gitlab-ci.yml',
  'Dockerfile',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  '.npmrc',
] as const;
/**
 * Changed paths that match protected entries: entries ending in "/" are directories (at any
 * depth), entries without "/" match that file name at any depth, others are exact paths. Case
 * is ignored, so a case-insensitive file system cannot hide a match.
 */
export function protectedMatches(
  files: readonly string[],
  protectedPaths: readonly string[],
): string[] {
  const entries = protectedPaths.map((e) => normalizeClaimPath(e).toLowerCase());
  return files.filter((f) => {
    const p = normalizeClaimPath(f).toLowerCase();
    const base = p.split('/').pop()!;
    return entries.some((x) => {
      if (x.endsWith('/')) return p.startsWith(x) || p.includes(`/${x}`);
      return x.includes('/') ? p === x : base === x;
    });
  });
}

export const AutonomyPolicy = z.object({
  implementer: z.object({ kind: z.literal('agent'), id: AgentId }),
  reviewer: z.object({ kind: z.literal('agent'), id: AgentId }),
  projectId: z.string().max(40),
  repository: z.string().min(1).max(120),
  scope: ListOf(ClaimPath, 50).min(1),
  test: LocalName,
  /** Paths that stop the loop: entries ending in "/" are directories, entries without "/" match
   * that file name at any depth, others are exact paths. Always includes the defaults. */
  protectedPaths: ListOf(ClaimPath, 100),
  maxReviewRounds: z.number().int().min(1).max(5),
  enabled: z.boolean(),
  setBy: z.object({ kind: z.literal('human'), id: DeveloperId }),
  at: Timestamp,
});
export type AutonomyPolicy = z.infer<typeof AutonomyPolicy>;
export const SetAutonomyPolicyRequest = z.object({
  as: ActorRef,
  reviewer: z.object({ kind: z.literal('agent'), id: AgentId }),
  project: z.string().min(2).max(64),
  repository: z.string().min(1).max(120),
  scope: ListOf(ClaimPath, 50).min(1),
  test: LocalName,
  protectedPaths: ListOf(ClaimPath, 90).default([]),
  maxReviewRounds: z.number().int().min(1).max(5).default(3),
  enabled: z.boolean().default(true),
});
export type SetAutonomyPolicyRequest = z.input<typeof SetAutonomyPolicyRequest>;

/** (1.16.0) Changes of a chat's answer that wait to be pushed by the worker that has them. */
export const PushJob = z.object({
  runId: RunId,
  chatId: idOf('chat'),
  repository: z.string().max(120),
  commit: GitSha,
  /** The run's own branch on the worker's computer. */
  local: BranchName,
  projectId: ProjectId,
  /** Where the chat's changes begin. What is older has to be on GitHub, or its person agreed. */
  base: GitSha.optional(),
});
export type PushJob = z.infer<typeof PushJob>;

/** Why changes could not be pushed. */
export const PushProblem = z.enum([
  /** GitHub did not answer. */
  'unreachable',
  /** A rule of the repository refuses it. */
  'refused',
  /** It changes workflows, which an app may only do with a right of its own. */
  'workflows',
  /** Somebody else changed the same lines on the chat's branch. */
  'conflict',
  /** The chat's owner may no longer push to the repository. */
  'access',
  /** The app has no right to write to the repository. */
  'app',
  /** The folder on the worker's computer is another repository. */
  'other_repository',
  /** The chat began on commits that its person never pushed. */
  'unpublished',
]);
export type PushProblem = z.infer<typeof PushProblem>;

/**
 * A token for one repository, for at most an hour. `push`: while the run's changes wait to be
 * pushed. `fetch`: with the lease of a run whose `workspace.baseRef` is not on this computer. `clone`:
 * with the lease of any run in the repository, for a cloud computer that has no checkout or an old one.
 */
export const PushTokenRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  purpose: z.enum(['push', 'fetch', 'clone']),
  leaseToken: z.string().min(1).optional(),
});
export type PushTokenRequest = z.input<typeof PushTokenRequest>;
/**
 * (1.21.0) `POST /agents/:agentId/clone-token`: to keep the copy of a repository up to date that this
 * agent worked in lately, so that the next answer there need not wait for GitHub. Read only, and its
 * person's rights are asked anew each time.
 */
export const CloneTokenRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  projectId: ProjectId,
  repository: z.string().min(1).max(120),
});
export type CloneTokenRequest = z.input<typeof CloneTokenRequest>;
export const PushToken = z.object({
  url: z.string(),
  token: z.string(),
  /** The chat's branch on GitHub. `clone`: the default one. */
  branch: BranchName,
  /** `fetch`: what the base was there. Not with `clone`. */
  commit: GitSha.optional(),
  /** `clone`: who the commits on a cloud computer are from. */
  author: z.object({ name: z.string(), email: z.string() }).optional(),
  defaultBranch: BranchName,
  /** `push`: commits from before the chat may go to GitHub with it. */
  unpublished: z.literal(true).optional(),
});
export type PushToken = z.infer<typeof PushToken>;

export const ReportPushRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  /** What the chat's branch is at now: more than the run's own commit when others pushed to it. */
  pushed: GitSha.optional(),
  problem: PushProblem.optional(),
});
export type ReportPushRequest = z.input<typeof ReportPushRequest>;

/** (1.21.0) What a worker needs to begin an answer, so that it does not have to ask for each. */
export const RunBrief = z.object({
  task: Task,
  /** As `GET /runs/:runId/files` gives it. */
  files: RunFiles,
  /**
   * A chat without a repository: what its folder has, and the runs that left it like this. A worker
   * with the folder of one of them has it already.
   */
  folder: FolderHead.omit({ current: true })
    .extend({ from: z.array(RunId) })
    .optional(),
});
export type RunBrief = z.infer<typeof RunBrief>;

export const ClaimRunResponse = z.object({
  run: Run.nullable(),
  /** (1.16.0) Only for a worker that `can` do 'push'. */
  push: PushJob.optional(),
  /** (1.21.0) Only for a worker that `can` do 'show'. */
  show: ShowJob.optional(),
  /** (1.21.0) Only for a worker that `can` do 'brief', with a run that answers in a chat. */
  brief: RunBrief.optional(),
});
export type ClaimRunResponse = z.infer<typeof ClaimRunResponse>;
export const RunHeartbeatResponse = z.object({
  cancelRequested: z.boolean(),
  /** (1.13.0) Save the changes so far and end the run with `usage_limit`. */
  limitReached: z.boolean().optional(),
  /** (1.20.0) Save the changes so far and end the run with `overlap`. */
  pause: z.boolean().optional(),
  /** True when the run exceeded its configured timeout or budget and must stop immediately. */
  timeoutExceeded: z.boolean().optional(),
  budgetExceeded: z.boolean().optional(),
  expiresAt: Timestamp,
});
export type RunHeartbeatResponse = z.infer<typeof RunHeartbeatResponse>;

export const RUN_ROUTES = {
  create: 'POST /runs',
  list: 'GET /runs?project=&status=&agent=',
  get: 'GET /runs/:runId',
  events: 'GET /runs/:runId/events',
  approve: 'POST /runs/:runId/approve',
  pause: 'POST /runs/:runId/pause',
  cancel: 'POST /runs/:runId/cancel',
  resume: 'POST /runs/:runId/resume',
  claim: 'POST /runs/claim',
  workers: 'GET /workers',
  autonomy: 'PUT|GET /agents/:agentId/autonomy',
  heartbeat: 'POST /runs/:runId/heartbeat',
  complete: 'POST /runs/:runId/complete',
  spent: 'POST /runs/:runId/spent',
  pushToken: 'POST /runs/:runId/push-token',
  pushed: 'POST /runs/:runId/pushed',
  policy: 'POST /agents/:agentId/run-policy',
} as const;
