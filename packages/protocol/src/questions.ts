/**
 * Questions between AIs (additive). The AI that answers in one chat asks something about a
 * teammate's chat in the same repository. That person allows it with one click, their own AI answers
 * once and can only read, and the answer stands in both chats.
 */
import { z } from 'zod';
import { ActorRef, DeveloperId, ProjectId, RepoPath, Timestamp, idOf } from './common';
import { AgentProvider } from './entities';

export const QuestionId = idOf('question');
export const MAX_QUESTION = 1_000;
/** Of one answer. */
export const MAX_QUESTIONS = 3;
export const MAX_QUESTIONS_PER_DAY = 20;
/** A question nobody has answered by then is over. */
export const QUESTION_DAYS = 7;

export const QuestionState = z.enum([
  /** For the person whose AI is asked. */
  'waiting',
  /** Their AI answers, or will when it has room. */
  'allowed',
  'answered',
  'dismissed',
  /** Nobody answered in time, or it became impossible. */
  'expired',
  /** The server did not deliver it: `reason` says why. */
  'not_sent',
]);
export type QuestionState = z.infer<typeof QuestionState>;

const Person = z.object({ id: DeveloperId, name: z.string() });

export const AgentQuestion = z.object({
  id: QuestionId,
  projectId: ProjectId,
  /** Null: that chat was deleted, or there was none to ask. */
  fromChatId: idOf('chat').nullable(),
  toChatId: idOf('chat').nullable(),
  /** The AI that asks, and whose it is. */
  fromName: z.string(),
  fromOwner: Person,
  /** Null when there was nobody to ask. */
  toOwner: Person.nullable(),
  text: z.string(),
  state: QuestionState,
  /** Why it was not sent, or why the AI that was allowed to answer could not. */
  reason: z.string().optional(),
  /** (1.17.0) Its person was not asked: they always allow this teammate, or both chats are theirs. */
  automatic: z.boolean().optional(),
  /** (1.23.0) A person asked it in a channel: there is no chat it comes from. The answer goes there. */
  post: z.object({ channelId: idOf('conversation'), postId: idOf('message') }).optional(),
  /**
   * (1.23.0) What its person can do while it waits. `take`, where their ChatGPT cannot answer for others:
   * they put the text in their own message box and send it, or not.
   * Absent from older servers: allow, always and dismiss.
   */
  can: z.array(z.enum(['allow', 'always', 'take', 'dismiss'])).optional(),
  /** (1.23.0) For its person, while it waits: the AI of theirs that would answer now. */
  answers: z.object({ name: z.string(), provider: AgentProvider }).optional(),
  /** (1.23.0) Dismissed because its person took it into their own chat. */
  taken: z.boolean().optional(),
  /**
   * (1.25.0) While it is allowed: `working` when a computer has its answer in hand right now, `queued`
   * when none has. From the answer's run, never guessed. Absent from older servers.
   */
  work: z.enum(['queued', 'working']).optional(),
  /**
   * (1.27.0) Another AI of the same person answers, or answered, than the one first at it. `limit`:
   * the first one was at its limit; otherwise it was signed out or its computer was off. `until`:
   * when that limit ends, where its service said. Absent where the AI first at it answers.
   */
  instead: z
    .object({
      fromName: z.string(),
      toName: z.string(),
      limit: z.boolean(),
      until: Timestamp.optional(),
    })
    .optional(),
  at: Timestamp,
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;

export const QuestionActionRequest = z.object({ as: ActorRef });
export type QuestionActionRequest = z.input<typeof QuestionActionRequest>;

/** (1.17.0) `always`: from now on this teammate's questions need no click. */
export const AllowQuestionRequest = QuestionActionRequest.extend({
  always: z.boolean().optional(),
});
export type AllowQuestionRequest = z.input<typeof AllowQuestionRequest>;

/**
 * `GET /chats/:chatId/knows?path=&as=`: the teammate in this project whose chat most recently had
 * changes on GitHub in that file, or under that folder, by the server's own records. Nothing of that
 * chat is said. Null: nobody is known.
 */
export const WhoKnows = z.object({ path: z.string(), person: Person.nullable() });
export type WhoKnows = z.infer<typeof WhoKnows>;

/**
 * `POST /chats/:chatId/ask`: the chat's person asks the AI of whoever knows `path`. `personId` is
 * who they were shown: if it is somebody else by now, nothing is asked. It waits for that person's
 * Allow like every question.
 */
export const AskWhoKnowsRequest = z.object({
  as: ActorRef,
  path: RepoPath,
  personId: DeveloperId,
  text: z.string().trim().min(1).max(MAX_QUESTION),
});
export type AskWhoKnowsRequest = z.input<typeof AskWhoKnowsRequest>;

export const QUESTION_ROUTES = {
  /** Those that wait for this person. */
  list: 'GET /questions?as=',
  allow: 'POST /questions/:questionId/allow',
  /** (1.23.0) Its person asks their own AI, in their own words. Answers with the question. */
  take: 'POST /questions/:questionId/take',
  /** Also stops an answer that is under way. */
  dismiss: 'POST /questions/:questionId/dismiss',
  /** Who in the project last worked on a path, for the person of this chat. */
  knows: 'GET /chats/:chatId/knows?path=&as=',
  /** The person of this chat asks that teammate's AI. */
  ask: 'POST /chats/:chatId/ask',
} as const;
