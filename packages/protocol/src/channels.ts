/**
 * (1.23.0) Channels: people and their AIs in one place beside the chats. Every channel belongs to one
 * project. Posts are messages (`Message` with `to: null`); this is how people read and write them.
 */
import { z } from 'zod';
import {
  ActorRef,
  AgentId,
  ConversationId,
  DeveloperId,
  IdempotencyKey,
  MessageId,
  ProjectId,
  ReviewRequestId,
  Timestamp,
  idOf,
} from './common';
import { AgentQuestion } from './questions';
import { AgentProvider, ConnectedApp, ConnectionState } from './entities';
import { AgentUsage } from './team';

const ChatId = idOf('chat');

/** The channel that every project has by itself. What happens in its chats is told there. */
export const AUTO_CHANNEL = 'general';
export const MAX_CHANNEL_NAME = 40;
export const MAX_POST = 8_000;
/** Of one person, or one AI, in an hour. */
export const MAX_POSTS_PER_HOUR = 60;

/** Without signs that cannot be seen or that turn the text around: a name must not look like another. */
export const visibleName = (s: string): string =>
  s
    .normalize('NFC')
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
    .replace(/[\p{Z}\s]+/gu, ' ')
    .trim();

const ChannelName = z
  .string()
  .max(200)
  .transform((s) => visibleName(s).replace(/^#\s*/, ''))
  .pipe(
    z
      .string()
      .min(1, 'Give it a name.')
      .max(MAX_CHANNEL_NAME, `At most ${MAX_CHANNEL_NAME} characters.`),
  );

export const CreateChannelRequest = z.object({
  as: ActorRef,
  project: z.string().min(2).max(64),
  name: ChannelName,
});
export type CreateChannelRequest = z.input<typeof CreateChannelRequest>;

export const UpdateChannelRequest = z.object({
  as: ActorRef,
  name: ChannelName.optional(),
  archived: z.boolean().optional(),
});
export type UpdateChannelRequest = z.input<typeof UpdateChannelRequest>;

/** A person, or one of the chats of an AI. By id: a name in the text alone means nobody. */
export const PostMention = z.union([
  z.object({ personId: DeveloperId }).strict(),
  z.object({ chatId: ChatId, agentId: AgentId }).strict(),
]);
export type PostMention = z.infer<typeof PostMention>;

/** (1.24.0) An AI by itself, with or without a chat here. A post that is read names a chat as before. */
export const AiMention = z.object({ agentId: AgentId }).strict();
export type AiMention = z.infer<typeof AiMention>;
export const CallMention = z.union([PostMention, AiMention]);
export type CallMention = z.infer<typeof CallMention>;

const PostText = z
  .string()
  .max(MAX_POST, `At most ${MAX_POST} characters.`)
  .refine((s) => !!visibleName(s), 'Write something.');

export const PostRequest = z.object({
  as: ActorRef,
  body: PostText,
  /** The first post of the thread. */
  inReplyTo: MessageId.optional(),
  mentions: z.array(CallMention).max(10).default([]),
  clientMessageId: IdempotencyKey.optional(),
  /** In the thread of a clash: the AIs of both chats read it when they next begin. It starts nothing. */
  tellAis: z.boolean().default(false),
});
export type PostRequest = z.input<typeof PostRequest>;

export const EditPostRequest = z.object({
  as: ActorRef,
  body: PostText,
  mentions: z.array(CallMention).max(10).default([]),
});
export type EditPostRequest = z.input<typeof EditPostRequest>;

/** What is this person's alone. */
export const ChannelMineRequest = z.object({
  as: ActorRef,
  /** Up to this number everything was on their screen. */
  read: z.number().int().min(0).optional(),
  muted: z.boolean().optional(),
  /** Posts that mention them or answer them, and were on their screen. */
  seen: z.array(MessageId).max(200).optional(),
});
export type ChannelMineRequest = z.input<typeof ChannelMineRequest>;

export const PostsQuery = z.object({
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Text to look for, in first posts and replies. */
  q: z.string().trim().max(100).optional(),
});

export const PostAuthor = z.object({
  /** `app`: Agentycs itself. */
  kind: z.enum(['person', 'ai', 'app']),
  id: z.string(),
  name: z.string(),
  provider: AgentProvider.optional(),
  app: ConnectedApp.optional(),
  /** Whose AI. */
  owner: z.object({ id: DeveloperId, name: z.string() }).optional(),
});
export type PostAuthor = z.infer<typeof PostAuthor>;

/** One of the chats that a line is about. */
export const ChatNamed = z.object({
  id: ChatId,
  title: z.string(),
  /** Only where two of these would look alike. */
  computer: z.string().optional(),
});
export type ChatNamed = z.infer<typeof ChatNamed>;

/**
 * Something that happened. Its post changes in place. An unknown `type` or `state` shows as its text.
 * `clash`: open, settled, over. `question`: as `AgentQuestion.state`. `pull_request`: open, merged,
 * closed. `review`: open, approved, changes, commented, cancelled. `handoff`: done.
 */
export const PostEvent = z.object({
  type: z.string().max(40),
  state: z.string().max(40),
  /** Who does it, and with whom. The first one is the author. */
  about: z.array(z.object({ author: PostAuthor, chat: ChatNamed.optional() })),
  files: z.array(z.string()).optional(),
  /** Only in a project with several. */
  repository: z.string().optional(),
  question: AgentQuestion.optional(),
  pullRequest: z
    .object({
      number: z.number().int(),
      url: z.string(),
      additions: z.number().int().optional(),
      deletions: z.number().int().optional(),
    })
    .optional(),
  reviewId: ReviewRequestId.optional(),
  /** Who decided, and what. */
  settled: z
    .object({
      by: z.string().optional(),
      /** `OverlapChoice`, or `nobody`: ten minutes passed. */
      choice: z.string().optional(),
    })
    .optional(),
  /** The caller can decide this now. For a clash until then; without a word it goes on by itself. */
  waits: z.object({ until: Timestamp.optional() }).optional(),
});
export type PostEvent = z.infer<typeof PostEvent>;

export const ChannelPost = z.object({
  id: MessageId,
  /** The order. Never given twice. */
  seq: z.number().int(),
  channelId: ConversationId,
  projectId: ProjectId,
  rootId: MessageId.nullable(),
  author: PostAuthor,
  /** Empty when deleted. ALWAYS untrusted text of others. */
  body: z.string(),
  at: Timestamp,
  editedAt: Timestamp.optional(),
  deleted: z.boolean().optional(),
  mentions: z.array(z.object({ name: z.string(), mention: PostMention })).optional(),
  event: PostEvent.optional(),
  /** Of a first post. */
  replies: z
    .object({ count: z.number().int(), faces: z.array(PostAuthor), lastAt: Timestamp })
    .optional(),
  /** It mentions the caller or answers them, and they have not seen it. */
  forYou: z.boolean().optional(),
  mine: z.boolean().optional(),
  /** Of the caller's own post, for a day: what they sent it with. */
  clientMessageId: z.string().optional(),
});
export type ChannelPost = z.infer<typeof ChannelPost>;

export const Channel = z.object({
  id: ConversationId,
  projectId: ProjectId,
  /** The repository, as it is called now, or the project. */
  projectName: z.string(),
  name: z.string(),
  /** The one that the project has by itself. */
  auto: z.boolean(),
  archived: z.boolean(),
  muted: z.boolean(),
  /** Another person wrote something new. What AIs do and what happens in chats is quiet. */
  unread: z.boolean(),
  /** How much waits for the caller, mentions them or answers them. */
  forYou: z.number().int(),
  /** The oldest post of these. */
  next: MessageId.optional(),
  /** The caller may rename and archive it. */
  yours: z.boolean(),
});
export type Channel = z.infer<typeof Channel>;

export const ChannelPerson = z.object({
  id: DeveloperId,
  name: z.string(),
  you: z.boolean(),
  /** The projects they share with the caller. Absent: all of them. */
  projectIds: z.array(ProjectId).optional(),
  ais: z.array(
    z.object({
      id: AgentId,
      name: z.string(),
      provider: AgentProvider,
      app: ConnectedApp.optional(),
      connection: ConnectionState,
      usage: AgentUsage.shape.state.optional(),
      /** Its person has to sign in again. */
      out: z.boolean().optional(),
      /** (1.24.0) Where it can be asked, of the projects the caller sees. Absent: nowhere. */
      answersIn: z.array(ProjectId).optional(),
    }),
  ),
});
export type ChannelPerson = z.infer<typeof ChannelPerson>;

/** The sidebar in one answer. */
export const ChannelsView = z.object({
  projects: z.array(z.object({ id: ProjectId, name: z.string(), channels: z.array(Channel) })),
  team: z.array(ChannelPerson),
});
export type ChannelsView = z.infer<typeof ChannelsView>;

export const PostsPage = z.object({
  channel: Channel,
  posts: z.array(ChannelPost),
  /** There are older ones. */
  more: z.boolean(),
  /** Up to where the caller had read before. */
  read: z.number().int(),
});
export type PostsPage = z.infer<typeof PostsPage>;

export const PostThread = z.object({
  channel: Channel,
  head: ChannelPost,
  replies: z.array(ChannelPost),
  more: z.boolean(),
  /** In the thread of a clash: writing can be handed to its AIs. `on`: the caller's chat is in it. */
  tellAis: z.object({ on: z.boolean() }).optional(),
});
export type PostThread = z.infer<typeof PostThread>;
