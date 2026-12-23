import { z } from 'zod';
import { WorkspaceRole } from './auth';
import {
  ActorRef,
  AgentId,
  DataOrigin,
  DeveloperId,
  HandoffId,
  ProvenanceSource,
  ShortText,
  TaskId,
  Timestamp,
} from './common';
import { AgentProvider, ConnectedApp, ConnectionState, Handoff, TaskState } from './entities';

/** Plan and rate limits per agent, automatic handoffs, and the team overview (protocol 1.10.0). */

/** From this share of a limit on, the agent is asked to write its own handoff. */
export const USAGE_NEAR_PERCENT = 80;
/** From this share on, or on a limit error, the platform hands the agent's open tasks over. */
export const USAGE_LIMITED_PERCENT = 95;
/** How long a report without a reset time counts: Claude's shorter limit window. */
export const USAGE_ASSUMED_WINDOW_MS = 5 * 3_600_000;

export const UsageState = z.enum(['ok', 'near', 'limited']);
export type UsageState = z.infer<typeof UsageState>;

export const AgentUsage = z.object({
  agentId: AgentId,
  state: UsageState,
  /** Share of the tightest limit used, 0 to 100. Null when only a limit error is known. */
  usedPercent: z.number().min(0).max(100).nullable(),
  resetsAt: Timestamp.nullable(),
  note: ShortText.optional(),
  source: ProvenanceSource,
  reportedAt: Timestamp,
  /** When the agent last left `ok`. One such episode hands a task over at most once. */
  since: Timestamp.nullable(),
});
export type AgentUsage = z.infer<typeof AgentUsage>;

export const ReportUsageRequest = z
  .object({
    usedPercent: z.number().min(0).max(100).optional(),
    /** A usage or rate limit error was hit. */
    limited: z.boolean().default(false),
    resetsAt: Timestamp.optional(),
    note: ShortText.optional(),
    /** Collectors that read the provider's own number send "observed". */
    source: z.enum(['observed', 'agent_reported']).default('agent_reported'),
  })
  .refine((r) => r.limited || r.usedPercent !== undefined, 'give usedPercent, limited, or both');
export type ReportUsageRequest = z.input<typeof ReportUsageRequest>;

export const ReportUsageResponse = z.object({
  usage: AgentUsage,
  /** Open tasks the agent was just asked to write a handoff for. */
  warnedTaskIds: z.array(TaskId),
  /** Handoffs this report caused. Without `to`, no other agent of the person was available. */
  handoffs: z.array(Handoff),
});
export type ReportUsageResponse = z.infer<typeof ReportUsageResponse>;

/** One status per agent; the most urgent wins. */
export const TeamAgentStatus = z.enum(['limited', 'near_limit', 'blocked', 'working', 'idle']);
export type TeamAgentStatus = z.infer<typeof TeamAgentStatus>;

/** Work in a project that is not shared with the viewer: that it exists, nothing else. */
const PrivateWork = z.object({ private: z.literal(true) });

export const TeamAgent = z.object({
  id: AgentId,
  displayName: z.string(),
  provider: AgentProvider,
  /** (1.11.0) See `Agent.app`. */
  app: ConnectedApp.optional(),
  origin: DataOrigin,
  status: TeamAgentStatus,
  connection: ConnectionState,
  lastSeenAt: Timestamp.nullable(),
  usage: AgentUsage.nullable(),
  currentTask: z
    .union([
      z.object({
        private: z.literal(false),
        id: TaskId,
        title: z.string(),
        state: TaskState,
        projectName: z.string(),
      }),
      PrivateWork,
    ])
    .nullable(),
});
export type TeamAgent = z.infer<typeof TeamAgent>;

export const TeamHandoff = z.union([
  z.object({
    private: z.literal(false),
    id: HandoffId,
    taskId: TaskId,
    taskTitle: z.string(),
    from: ActorRef,
    fromName: z.string(),
    to: ActorRef.nullable(),
    toName: z.string().nullable(),
    automatic: z.boolean(),
    source: ProvenanceSource,
    nextAction: z.string(),
    createdAt: Timestamp,
  }),
  PrivateWork.extend({ id: HandoffId, createdAt: Timestamp }),
]);
export type TeamHandoff = z.infer<typeof TeamHandoff>;

export const TeamMember = z.object({
  developerId: DeveloperId,
  handle: z.string(),
  displayName: z.string(),
  role: WorkspaceRole,
  managerId: DeveloperId.nullable(),
});
export type TeamMember = z.infer<typeof TeamMember>;

export const TeamPerson = TeamMember.extend({
  agents: z.array(TeamAgent),
  recentHandoffs: z.array(TeamHandoff),
});
export type TeamPerson = z.infer<typeof TeamPerson>;

export const TeamOverview = z.object({
  /** Exactly the people the caller may see: owners everyone, managers their reports, others self. */
  people: z.array(TeamPerson),
  generatedAt: Timestamp,
});
export type TeamOverview = z.infer<typeof TeamOverview>;

export const SetMemberRequest = z
  .object({
    /** Handle or id of a member of the workspace. */
    developer: z.string().min(1).max(64),
    role: WorkspaceRole.optional(),
    /** Handle or id of the manager they report to; null for nobody. */
    manager: z.string().min(1).max(64).nullable().optional(),
  })
  .refine((r) => r.role !== undefined || r.manager !== undefined, 'give role, manager, or both');
export type SetMemberRequest = z.input<typeof SetMemberRequest>;

export const TEAM_ROUTES = {
  team: { method: 'GET', path: '/team' },
  listMembers: { method: 'GET', path: '/members' },
  setMember: { method: 'POST', path: '/members' },
  reportUsage: { method: 'POST', path: '/agents/:agentId/usage' },
  listUsage: { method: 'GET', path: '/agents/:agentId/usage' },
} as const;
