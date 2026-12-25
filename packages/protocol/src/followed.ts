/**
 * (1.19.0) Chats that a person has in their AI's own app on their computer. The worker of that AI reads
 * them there, only those about a connected repository and only once its person has said so, and each
 * thing they write becomes a message here, with the parts of its answer like any other.
 */
import { z } from 'zod';
import { AgentId, ProjectId, Timestamp } from './common';

export const FollowedApp = z.enum(['claude', 'codex', 'gemini', 'grok']);
export type FollowedApp = z.infer<typeof FollowedApp>;

const Turn = z.string().min(1).max(200);

export const FollowTurnRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  app: FollowedApp,
  /** The app's own id of the chat. */
  session: z.string().min(1).max(200),
  project: ProjectId,
  /** Absent only for a chat that is here already. */
  repository: z.string().min(1).max(120).optional(),
  turn: z.object({
    id: Turn,
    /** The one that it follows; null: it begins the chat. Absent: whatever is the newest. */
    after: Turn.nullable().optional(),
    text: z.string().max(100_000),
    /** When it was written there. */
    at: Timestamp,
    /** Its answer was over and went on by itself, because something in the background was done. */
    more: z.boolean().optional(),
  }),
  workerId: z.string().min(1).max(120),
  leaseSeconds: z.number().int().min(10).max(3600).default(60),
});
export type FollowTurnRequest = z.input<typeof FollowTurnRequest>;

export type FollowTurnResponse =
  /** Its person removed the chat from Agentycs. It does not come back. */
  | { state: 'removed' }
  /** It is here already, with its answer. */
  | { state: 'done'; chatId: string; runId: string }
  /** Report the parts and complete the run, as with every other. */
  | { state: 'go'; chatId: string; runId: string; leaseToken: string };

/** A repository that chats can belong to. */
export interface Followable {
  project: string;
  repository: string;
  /** Of its remote. */
  address?: string;
}

/** One in the AI's own app that is not here, for its person to pick. It never goes to a server. */
export interface EarlierChat {
  id: string;
  title: string;
  at?: string;
  repository: string;
}

/** On a run: it was not asked for here. */
export const Followed = z.object({ app: FollowedApp, session: z.string(), turn: Turn });
export type Followed = z.infer<typeof Followed>;

/** On a chat: where it began. */
export const ChatFrom = z.object({ app: FollowedApp });
