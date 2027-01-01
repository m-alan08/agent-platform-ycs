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
  idOf,
} from './common';
import { AgentProvider, ConnectedApp, ConnectionState, Handoff, TaskState } from './entities';
import { QuestionState } from './questions';

/** Plan and rate limits per agent, automatic handoffs, and the team overview (protocol 1.10.0). */

/** From this share of a limit on, the agent is asked to write its own handoff. */
export const USAGE_NEAR_PERCENT = 80;
/** From this share of the 5-hour window on, or on a limit error, its open tasks are handed over. */
export const USAGE_LIMITED_PERCENT = 98;
/** How long a report without a reset time counts: Claude's shorter limit window. */
export const USAGE_ASSUMED_WINDOW_MS = 5 * 3_600_000;

export const UsageState = z.enum(['ok', 'near', 'limited']);
export type UsageState = z.infer<typeof UsageState>;

/** (1.16.0) One limit of a plan. A plan can have several, and each ends work in its own way. */
export const UsageWindow = z.object({
  kind: z.enum(['five_hour', 'week', 'other']),
  usedPercent: z.number().min(0).max(100),
  resetsAt: Timestamp.nullable(),
  /** (1.29.0) What an `other` window spans, where its service says so. */
  span: z.enum(['day', 'month']).optional(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;

/**
 * (1.29.0) A limit of one model alone, beside those of the whole plan: it is shown, and it ends work
 * with that model only, so it never decides the state or a handoff.
 */
export const ModelLimit = UsageWindow.extend({
  /** As its service names it, such as "opus" or "Gemini Pro". */
  model: z.string().trim().min(1).max(40),
});
export type ModelLimit = z.infer<typeof ModelLimit>;

export const AgentUsage = z.object({
  agentId: AgentId,
  state: UsageState,
  /** Share used of the window that ends first, 0 to 100. Null when only a limit error is known. */
  usedPercent: z.number().min(0).max(100).nullable(),
  resetsAt: Timestamp.nullable(),
  /** (1.16.0) Every window that was reported. */
  windows: z.array(UsageWindow).optional(),
  /** (1.29.0) The limits of single models, as last read. */
  models: z.array(ModelLimit).optional(),
  note: ShortText.optional(),
  /**
   * (1.27.0) Its service refused work. A later reading of its windows that shows room does not end
   * that: the limit that was hit need not be one of them. It ends when its time is over, when an
   * answer comes, or when a reading says outright that work is allowed.
   */
  refused: z.boolean().optional(),
  source: ProvenanceSource,
  reportedAt: Timestamp,
  /** When the agent last left `ok`. One such episode hands a task over at most once. */
  since: Timestamp.nullable(),
});
export type AgentUsage = z.infer<typeof AgentUsage>;

/**
 * When a limit is used up if its use goes on as it went inside the window that runs now. Worked out
 * by the server from the readings it keeps, and only given where those carry it and the time is
 * before the reset. An estimate, never a reading.
 */
export const UsagePace = z.object({
  kind: UsageWindow.shape.kind,
  span: UsageWindow.shape.span,
  usedUpAt: Timestamp,
});
export type UsagePace = z.infer<typeof UsagePace>;

export const ReportUsageRequest = z
  .object({
    usedPercent: z.number().min(0).max(100).optional(),
    /** A usage or rate limit error was hit. */
    limited: z.boolean().default(false),
    resetsAt: Timestamp.optional(),
    /** (1.16.0) Every window known. They decide, not `usedPercent`. */
    windows: z.array(UsageWindow).max(10).optional(),
    /** (1.29.0) The limits of single models. They are kept and shown; they decide nothing. */
    models: z.array(ModelLimit).max(20).optional(),
    /** (1.16.0) The provider's own word on whether the plan can still be used. Null: not known. */
    allowed: z.boolean().nullable().optional(),
    note: ShortText.optional(),
    /** Collectors that read the provider's own number send "observed". */
    source: z.enum(['observed', 'agent_reported']).default('agent_reported'),
  })
  .refine(
    (r) => r.limited || r.usedPercent !== undefined || !!r.windows?.length || r.allowed === false,
    'give usedPercent, windows, limited, or several',
  );
export type ReportUsageRequest = z.input<typeof ReportUsageRequest>;

/**
 * (1.16.0) What the numbers mean. The 5-hour window is used to 98 %. A week is used until it is
 * gone, and never ends earlier than its provider says: 98 % of a week is still hours of work. Any
 * other window counts only when the provider refuses.
 */
export function usageStateOf(r: {
  limited?: boolean | undefined;
  allowed?: boolean | null | undefined;
  usedPercent?: number | null | undefined;
  resetsAt?: string | null | undefined;
  windows?: UsageWindow[] | undefined;
}): Pick<AgentUsage, 'state' | 'usedPercent' | 'resetsAt'> {
  const refused = !!r.limited || r.allowed === false;
  if (!r.windows?.length) {
    const pct = r.usedPercent ?? null;
    return {
      state:
        refused || (pct ?? 0) >= USAGE_LIMITED_PERCENT
          ? 'limited'
          : (pct ?? 0) >= USAGE_NEAR_PERCENT
            ? 'near'
            : 'ok',
      usedPercent: pct,
      resetsAt: r.resetsAt ?? null,
    };
  }
  const tightest = r.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const full = r.windows.filter((w) =>
    w.kind === 'five_hour'
      ? w.usedPercent >= USAGE_LIMITED_PERCENT
      : w.kind === 'week' && w.usedPercent >= 100 && r.allowed !== true,
  );
  if (!refused && !full.length)
    return {
      state: tightest.usedPercent >= USAGE_NEAR_PERCENT ? 'near' : 'ok',
      usedPercent: tightest.usedPercent,
      resetsAt: tightest.resetsAt,
    };
  // Work goes on when the last full one resets. A refusal without a full one: the fullest, if it
  // can be the reason at all.
  const last = full.length
    ? full.reduce((a, b) => ((b.resetsAt ?? '') > (a.resetsAt ?? '') ? b : a))
    : tightest.usedPercent >= USAGE_NEAR_PERCENT
      ? tightest
      : null;
  return {
    state: 'limited',
    usedPercent: last?.usedPercent ?? null,
    resetsAt: r.resetsAt ?? last?.resetsAt ?? null,
  };
}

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

/** (1.17.0) One thing that an AI does now, or that waits. Only what the caller may read. */
export const TeamWork = z.object({
  id: z.string(),
  personId: DeveloperId,
  personName: z.string(),
  /** Null: nobody's AI has it yet. */
  agentId: AgentId.nullable(),
  agentName: z.string().nullable(),
  app: ConnectedApp.optional(),
  /** Null: not from a chat. */
  chatId: idOf('chat').nullable(),
  title: z.string(),
  projectName: z.string(),
  state: z.enum([
    'working',
    /** Its worker takes it in a moment. */
    'queued',
    /** A person has to allow it: `waitsFor`. */
    'waiting',
    'limited',
    'offline',
    'signed_out',
  ]),
  /** What it does right now, such as "Reads config.json". */
  step: z.string().nullable(),
  waitsFor: z.string().optional(),
  /** When a limit ends. */
  until: Timestamp.optional(),
  since: Timestamp,
});
export type TeamWork = z.infer<typeof TeamWork>;

/** (1.17.0) What one person's AI said to another's. */
export const TeamExchange = z.object({
  id: z.string(),
  kind: z.enum(['question', 'news']),
  fromName: z.string(),
  fromOwner: z.object({ id: DeveloperId, name: z.string() }),
  toOwner: z.object({ id: DeveloperId, name: z.string() }).nullable(),
  /** The chat it was said in, and the one it was for. */
  fromChatId: idOf('chat').nullable(),
  toChatId: idOf('chat').nullable(),
  text: z.string(),
  /** Of a question. */
  state: QuestionState.optional(),
  answer: z.string().optional(),
  at: Timestamp,
});
export type TeamExchange = z.infer<typeof TeamExchange>;

export const TeamOverview = z.object({
  /** Exactly the people the caller may see: owners everyone, managers their reports, others self. */
  people: z.array(TeamPerson),
  /** (1.17.0) Now, and what waits: working first, then the newest. */
  work: z.array(TeamWork).optional(),
  /** (1.17.0) Between AIs, newest first. */
  exchanges: z.array(TeamExchange).optional(),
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

/** How far back the founder's board counts. */
export const LIMIT_BOARD_DAYS = 7;

/** One AI on the founder's board of limits. The times are of the last `LIMIT_BOARD_DAYS` days. */
export const LimitBoardAi = z.object({
  id: AgentId,
  name: z.string(),
  provider: AgentProvider,
  app: ConnectedApp.optional(),
  /** Null: nothing was ever read from it. */
  usage: AgentUsage.nullable(),
  pace: z.array(UsagePace).optional(),
  /** Each time it reached its limit. */
  reached: z.array(Timestamp),
  /** Each time another AI took over its work at a limit. */
  takeovers: z.array(Timestamp),
  /**
   * When a reading of it changed: the first of each quarter of an hour, so that whoever shows it can
   * count the days it was used in their own time zone.
   */
  usedAt: z.array(Timestamp),
});
export type LimitBoardAi = z.infer<typeof LimitBoardAi>;

/** `GET /team/limits`: for the organisation's owner alone. */
export const LimitBoard = z.object({
  people: z.array(
    z.object({
      developerId: DeveloperId,
      displayName: z.string(),
      ais: z.array(LimitBoardAi),
    }),
  ),
  generatedAt: Timestamp,
});
export type LimitBoard = z.infer<typeof LimitBoard>;
