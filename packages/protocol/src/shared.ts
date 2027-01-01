/**
 * Two ways in which something of one person reaches teammates, each by that person's own choice.
 *
 * A line for the project's guide: a chat's AI proposes one at the end of an answer, its person adds it
 * or not. Only what a person added is given to the AIs of the project, as information from the guide.
 *
 * A teammate let into one chat: teammates do not read each other's chats. Its owner can let one
 * teammate of the project into one chat, to read it, or to read it and write in it. What that
 * teammate writes is answered by the owner's AI, on the owner's plan. Nothing else of the chat, and
 * nothing else of its owner, opens with it.
 */
import { z } from 'zod';
import { ActorRef, DeveloperId, Timestamp, idOf } from './common';

/** One line, as an AI proposes it and as a person adds it. */
export const MAX_GUIDE_LINE = 200;
/** How many lines a project's guide has learned at most. Then one has to go before another comes. */
export const MAX_LEARNED = 40;
/** From this many on, the oldest are marked for the organisation's owner. */
export const LEARNED_OLD_FROM = 30;

const Person = z.object({ id: DeveloperId, name: z.string() });

export const LearnedLine = z.object({
  id: idOf('guideLine'),
  text: z.string(),
  /** The person who added it. An AI proposed it; nobody else decided. */
  by: Person,
  at: Timestamp,
  /** The caller may remove it: who added it, and an owner of the organisation. */
  removable: z.boolean().optional(),
  /** One of the oldest of a list that is nearly full. Only an owner of the organisation is told. */
  old: z.boolean().optional(),
});
export type LearnedLine = z.infer<typeof LearnedLine>;

/** One line without a line break in it. */
export const GuideLineText = z
  .string()
  .trim()
  .min(1)
  .max(MAX_GUIDE_LINE)
  .refine((s) => !/[\r\n\u2028\u2029]/.test(s), 'one line');

export const AddProposalRequest = z.object({
  as: ActorRef,
  /** As its person changed it. Absent: as the AI wrote it. */
  text: GuideLineText.optional(),
});
export type AddProposalRequest = z.input<typeof AddProposalRequest>;

export const DismissProposalRequest = z.object({ as: ActorRef });
export type DismissProposalRequest = z.input<typeof DismissProposalRequest>;

/** Who is let into a chat, as its owner sees it. */
export const ChatGuest = z.object({
  id: DeveloperId,
  name: z.string(),
  /** They may also write. Their messages are answered by the owner's AI, on the owner's plan. */
  write: z.boolean(),
  at: Timestamp,
});
export type ChatGuest = z.infer<typeof ChatGuest>;

export const LetInRequest = z.object({
  as: ActorRef,
  to: DeveloperId,
  write: z.boolean().default(false),
});
export type LetInRequest = z.input<typeof LetInRequest>;

/** Whom the owner could let in, and who is in now. */
export const ChatGuests = z.object({
  guest: ChatGuest.nullable(),
  /** The other people of the chat's project. */
  teammates: z.array(Person),
});
export type ChatGuests = z.infer<typeof ChatGuests>;

export const SHARED_ROUTES = {
  /** By the chat's own person: the line enters the project's guide, as written or as they changed it. */
  addProposal: 'POST /chats/:chatId/proposals/:runId/add',
  dismissProposal: 'POST /chats/:chatId/proposals/:runId/dismiss',
  /** By who added the line, or an owner of the organisation. Answers with the guide. */
  removeLearned: 'DELETE /projects/:project/guide/learned/:lineId?as=',
  /** Only for the chat's own person. */
  guests: 'GET /chats/:chatId/guest?as=',
  /** One teammate of the project at a time; again to change what they may do. */
  letIn: 'PUT /chats/:chatId/guest',
  /** The owner ends it, or the teammate leaves by themselves. */
  endGuest: 'DELETE /chats/:chatId/guest?as=',
  /** The chats the caller was let into, newest first. */
  sharedWithMe: 'GET /chats/shared',
} as const;
