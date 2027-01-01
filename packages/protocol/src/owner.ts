/**
 * (additive) What only the owner of an organization sets or reads: the rules of a project, and what
 * its AIs did in a week. Everything here comes from records; no AI is asked.
 *
 * The rules hold where Agentycs does the work: the working copies of chats, and pull requests that
 * are opened through it. What a person does in a folder of their own, or on GitHub itself, is not
 * seen here and so not held back.
 */
import { z } from 'zod';
import { ClaimPath } from './claims';
import { ActorRef, DeveloperId, ListOf, ProjectId, Timestamp, idOf } from './common';

/** Who made an AI. One word for all of a maker's programs: Claude Code and the Claude app are one. */
export const AiMaker = z.enum(['claude', 'chatgpt', 'gemini', 'grok', 'cursor', 'other']);
export type AiMaker = z.infer<typeof AiMaker>;

export const MAKER_NAME: Record<AiMaker, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  grok: 'Grok',
  cursor: 'Cursor',
  other: 'Other AIs',
};

/** The maker of an agent, from what it registered as. */
export function makerOf(a: { provider: string; app?: string | undefined }): AiMaker {
  if (a.provider === 'claude-code') return 'claude';
  if (a.provider === 'codex') return 'chatgpt';
  if (a.app === 'claude' || a.app === 'claude-code') return 'claude';
  if (a.app === 'chatgpt' || a.app === 'codex') return 'chatgpt';
  if (a.app === 'gemini' || a.app === 'grok' || a.app === 'cursor') return a.app;
  return 'other';
}

const Person = z.object({ id: DeveloperId, name: z.string() });

/** The owner's rules of one project. Without any, every AI may be used and no path waits. */
export const ProjectRules = z.object({
  /** Makers whose AIs are not used in this project. */
  blockedMakers: z.array(AiMaker),
  /**
   * Paths that the owner looks at before a pull request: entries ending in "/" are folders at any
   * depth, entries without "/" a file name at any depth, others exact paths (as `protectedMatches`).
   */
  ownerPaths: z.array(z.string()),
  setBy: Person.optional(),
  at: Timestamp.optional(),
});
export type ProjectRules = z.infer<typeof ProjectRules>;

export const SetProjectRulesRequest = z.object({
  as: ActorRef,
  blockedMakers: z.array(AiMaker).max(AiMaker.options.length).default([]),
  ownerPaths: ListOf(ClaimPath, 100).default([]),
});
export type SetProjectRulesRequest = z.input<typeof SetProjectRulesRequest>;

/** How many paths a look names; `more` counts the rest. */
export const OWNER_LOOK_PATHS = 10;

/** A chat's changes touch paths that the owner looks at. On `ChatDetail.ownerLook`. */
export const OwnerLook = z.object({
  /** What was changed there, as the worker reported it. */
  paths: z.array(z.string()),
  more: z.number().int().optional(),
  /** `approved`: an owner said yes to these changes. Newer changes there wait again. */
  state: z.enum(['waiting', 'approved']),
  by: z.string().optional(),
  at: Timestamp.optional(),
});
export type OwnerLook = z.infer<typeof OwnerLook>;

/** One chat that waits for the owner's yes, for the owner's "Needs you". */
export const OwnerLookRow = z.object({
  chatId: idOf('chat'),
  projectId: ProjectId,
  title: z.string(),
  ownerName: z.string(),
  paths: z.array(z.string()),
  more: z.number().int().optional(),
});
export type OwnerLookRow = z.infer<typeof OwnerLookRow>;

export const ApproveOwnerLookRequest = z.object({ as: ActorRef });
export type ApproveOwnerLookRequest = z.input<typeof ApproveOwnerLookRequest>;

// --- the week

const WeekChat = z.object({ chatId: idOf('chat'), title: z.string(), person: z.string() });

export const WeekPullRequest = WeekChat.extend({
  number: z.number().int(),
  url: z.string(),
  /** The AI whose changes were pushed last. */
  ai: z.string().nullable(),
  /** Merged: when it was seen merged. Open: when it was opened through Agentycs. */
  at: Timestamp,
});
export type WeekPullRequest = z.infer<typeof WeekPullRequest>;

export const WeekWaiting = WeekChat.extend({
  /**
   * `asks`: its AI asks its person. `overlap`: it stopped for a teammate's work. `sign_in`: its AI
   * has to be signed in or installed. `owner`: its changes wait for the owner's yes.
   */
  why: z.enum(['asks', 'overlap', 'sign_in', 'owner']),
  /** Who is waited for. */
  on: z.string(),
  since: Timestamp,
});
export type WeekWaiting = z.infer<typeof WeekWaiting>;

export const WeekRepository = z.object({
  projectId: ProjectId,
  name: z.string(),
  /** Pull requests of chats that were merged in the last seven days. */
  merged: z.array(WeekPullRequest),
  /** Open for more than three days. */
  openLong: z.array(WeekPullRequest),
  waiting: z.array(WeekWaiting),
  /** Work that was handed to a teammate who has not decided. `chatId`: null when that chat is gone. */
  handovers: z.array(
    z.object({
      chatId: idOf('chat').nullable(),
      title: z.string(),
      from: z.string(),
      to: z.string(),
      since: Timestamp,
    }),
  ),
  /** Questions between AIs of two people that have no answer yet. */
  questions: z.array(
    z.object({
      chatId: idOf('chat').nullable(),
      from: z.string(),
      to: z.string().nullable(),
      since: Timestamp,
    }),
  ),
  /** Changes that are on one computer only, in a chat that nobody wrote in for three days. */
  local: z.array(WeekChat.extend({ since: Timestamp })),
  /** The last four weeks, of the repository as a whole. */
  fourWeeks: z.object({
    opened: z.number().int(),
    merged: z.number().int(),
    /** Of those merged whose opening is on record. Null: none. */
    medianHoursToMerge: z.number().nullable(),
  }),
});
export type WeekRepository = z.infer<typeof WeekRepository>;

export const TeamWeek = z.object({
  from: Timestamp,
  to: Timestamp,
  repositories: z.array(WeekRepository),
});
export type TeamWeek = z.infer<typeof TeamWeek>;

export const OWNER_ROUTES = {
  /** Anybody of the project reads them. */
  rules: 'GET /projects/:project/rules',
  /** Only an owner of the organization. */
  setRules: 'PUT /projects/:project/rules',
  /** Only an owner: chats whose changes wait for their yes. */
  looks: 'GET /owner/looks',
  /** Only an owner, and never the person whose chat it is unless they are an owner. */
  approve: 'POST /chats/:chatId/owner-look',
  /** Only an owner. */
  week: 'GET /team/week',
} as const;
