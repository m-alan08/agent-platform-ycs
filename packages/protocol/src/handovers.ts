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
  /** `withdrawn`: its giver took it back while it waited. */
  state: z.enum(['waiting', 'taken', 'dismissed', 'withdrawn']),
  /** The chat that the teammate took it into. Only they are told. */
  chatId: idOf('chat').optional(),
  /** When it was taken, dismissed or taken back. */
  decidedAt: Timestamp.optional(),
  at: Timestamp,
});
export type ChatHandover = z.infer<typeof ChatHandover>;

/** How much of the chat's end goes along, at most. */
export const MAX_HANDOVER_SAID = 6000;
export const MAX_HANDOVER_TRIED = 2000;

export const HandOverChatRequest = z.object({
  as: ActorRef,
  to: DeveloperId,
  note: z.string().trim().max(2000).default(''),
  /**
   * The end of the chat as its person wants it to go over: shortened, or empty for none of it.
   * Absent: as the preview shows it.
   */
  said: z.string().max(MAX_HANDOVER_SAID).optional(),
  /** What was tried and did not work, a line each. */
  tried: z.string().trim().max(MAX_HANDOVER_TRIED).optional(),
});
export type HandOverChatRequest = z.input<typeof HandOverChatRequest>;

/** What a teammate would get, before it is sent. Only for the chat's own person. */
export const HandoverPreview = z.object({
  title: z.string(),
  repository: z.string().nullable(),
  /** On GitHub, where the changes so far are. Null: nothing is there. */
  branch: z.string().nullable(),
  /** The end of the chat, as it goes over when nothing else is sent in its place. */
  said: z.string(),
});
export type HandoverPreview = z.infer<typeof HandoverPreview>;

export const HandoverActionRequest = z.object({ as: ActorRef });
export type HandoverActionRequest = z.input<typeof HandoverActionRequest>;

export const HANDOVER_ROUTES = {
  /** By the chat's own person, to somebody of the same organization. */
  give: 'POST /chats/:chatId/hand-over',
  /** What would go over. Only for the chat's own person. */
  preview: 'GET /chats/:chatId/hand-over?as=',
  /** What became of those given from this chat, newest first. Only for the chat's own person. */
  given: 'GET /chats/:chatId/handovers?as=',
  /** Those that wait for this person. */
  list: 'GET /handovers?as=',
  /** Starts a chat of the taker's own. Answers with the handover, which names that chat. */
  take: 'POST /handovers/:handoverId/take',
  dismiss: 'POST /handovers/:handoverId/dismiss',
  /** By its giver, while it waits. */
  takeBack: 'POST /handovers/:handoverId/take-back',
} as const;
