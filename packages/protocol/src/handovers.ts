/**
 * (1.30.0) A person gives a chat's work to a teammate: its branch and a summary, which the teammate
 * takes into a chat of their own, or not. The first chat stays its person's and stays private.
 */
import { z } from 'zod';
import { ActorRef, DeveloperId, ProjectId, Timestamp, idOf } from './common';

export const HandoverId = idOf('handover');
const Person = z.object({ id: DeveloperId, name: z.string() });

export const ChatHandover = z.object({
  id: HandoverId,
  projectId: ProjectId,
  from: Person,
  to: Person,
  /** The title of the chat it comes from. */
  title: z.string(),
  repository: z.string().nullable(),
  /** On GitHub, where the changes so far are. Null: nothing is there. */
  branch: z.string().nullable(),
  /** What its person added, in their own words. */
  note: z.string(),
  state: z.enum(['waiting', 'taken', 'dismissed']),
  /** The chat that the teammate took it into. Only they are told. */
  chatId: idOf('chat').optional(),
  at: Timestamp,
});
export type ChatHandover = z.infer<typeof ChatHandover>;

export const HandOverChatRequest = z.object({
  as: ActorRef,
  to: DeveloperId,
  note: z.string().trim().max(2000).default(''),
});
export type HandOverChatRequest = z.input<typeof HandOverChatRequest>;

export const HandoverActionRequest = z.object({ as: ActorRef });
export type HandoverActionRequest = z.input<typeof HandoverActionRequest>;

export const HANDOVER_ROUTES = {
  /** By the chat's own person, to somebody of the same organization. */
  give: 'POST /chats/:chatId/hand-over',
  /** Those that wait for this person. */
  list: 'GET /handovers?as=',
  /** Starts a chat of the taker's own. Answers with the handover, which names that chat. */
  take: 'POST /handovers/:handoverId/take',
  dismiss: 'POST /handovers/:handoverId/dismiss',
} as const;
