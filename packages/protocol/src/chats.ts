/**
 * Chats (protocol 1.12.0, additive): what people see. A person writes, one of their own AIs answers,
 * and another of their AIs goes on when the first reaches its limit. Underneath, a chat is one task
 * with runs, handoffs and messages, so every rule about those still applies. A chat is readable by
 * everyone who can read its project, and by the workspace's owners.
 */
import { z } from 'zod';
import {
  ActorRef,
  AgentId,
  DeveloperId,
  ProjectId,
  SchemaVersion,
  TaskId,
  Timestamp,
  Title,
  idOf,
} from './common';
import { AgentProvider, ConnectedApp, ConnectionState } from './entities';
import { AgentUsage } from './team';

export const ChatId = idOf('chat');
export const ChatText = z.string().trim().min(1).max(10_000);

export const Chat = z.object({
  schemaVersion: SchemaVersion,
  id: ChatId,
  projectId: ProjectId,
  taskId: TaskId,
  /** Who started it. Only they write in it: the answers use their own subscriptions. */
  ownerId: DeveloperId,
  title: Title,
  /** Null: a chat without code. */
  repository: z.string().max(120).nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Chat = z.infer<typeof Chat>;

export const ChatState = z.enum([
  /** Waiting for the AI's computer to pick it up. */
  'queued',
  'working',
  /** The last message has its answer. */
  'done',
  /** At its limit, and no other AI of the person has room. Goes on by itself at `until`. */
  'limited',
  /** The AI has to be signed in to, or installed, on the person's computer. */
  'unavailable',
  'failed',
  'stopped',
]);
export type ChatState = z.infer<typeof ChatState>;

export const ChatStatus = z.object({
  state: ChatState,
  agentId: AgentId.nullable(),
  agentName: z.string().nullable(),
  until: Timestamp.nullable(),
  /** Why, when it failed. */
  reason: z.string().nullable(),
});
export type ChatStatus = z.infer<typeof ChatStatus>;

export const ChatListItem = Chat.extend({ ownerName: z.string(), status: ChatStatus });
export type ChatListItem = z.infer<typeof ChatListItem>;

/** A teammate's chat in the same repository, whose latest state the AI was told. */
export const ChatTeammate = z.object({ chatId: ChatId, title: z.string(), ownerName: z.string() });
export type ChatTeammate = z.infer<typeof ChatTeammate>;

const ChatChanges = z.object({
  files: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  branch: z.string().nullable(),
});
export type ChatChanges = z.infer<typeof ChatChanges>;

export const ChatEntry = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message'),
    id: idOf('chatMessage'),
    text: z.string(),
    teammates: z.array(ChatTeammate),
    at: Timestamp,
  }),
  z.object({
    type: z.literal('answer'),
    /** The run that gave it. */
    id: idOf('run'),
    agentName: z.string(),
    text: z.string(),
    /** What the worker saw change, not what the AI says. Null when it committed nothing. */
    changes: ChatChanges.nullable(),
    /** Why the work was not kept, as the worker found it. */
    problem: z.string().nullable(),
    at: Timestamp,
  }),
  z.object({
    type: z.literal('switch'),
    id: idOf('run'),
    fromName: z.string(),
    toName: z.string(),
    /** The first one reached its limit while it was working. */
    limit: z.boolean(),
    /** What the next one was told, when the work was passed on. */
    summary: z.string().nullable(),
    /** (1.13.0) The unfinished changes of the first one, which the next one goes on from. */
    changes: ChatChanges.nullable(),
    at: Timestamp,
  }),
  z.object({
    /** One agent wrote to another about this work. */
    type: z.literal('agent_message'),
    id: idOf('message'),
    fromName: z.string(),
    /** The person whose agent wrote it. */
    fromOwner: z.object({ id: DeveloperId, name: z.string() }),
    toName: z.string(),
    /** (1.13.0) The person whose agent it is for. */
    toOwner: z.object({ id: DeveloperId, name: z.string() }),
    text: z.string(),
    at: Timestamp,
  }),
]);
export type ChatEntry = z.infer<typeof ChatEntry>;

export const ChatDetail = z.object({ chat: ChatListItem, entries: z.array(ChatEntry) });
export type ChatDetail = z.infer<typeof ChatDetail>;

/** One of the caller's own AIs. */
export const ChatAi = z.object({
  id: AgentId,
  name: z.string(),
  provider: AgentProvider,
  app: ConnectedApp.optional(),
  connection: ConnectionState,
  usage: AgentUsage.nullable(),
  /** It can answer in a chat. The others only read and write through their own app. */
  answers: z.boolean(),
  /** The projects it works in. */
  projectIds: z.array(ProjectId),
});
export type ChatAi = z.infer<typeof ChatAi>;

/** What a person can choose from when they write. */
export const ChatOptions = z.object({
  ais: z.array(ChatAi),
  places: z.array(
    z.object({ projectId: ProjectId, projectName: z.string(), repository: z.string().nullable() }),
  ),
});
export type ChatOptions = z.infer<typeof ChatOptions>;

export const SendToChatRequest = z.object({
  as: ActorRef,
  text: ChatText,
  /** Absent: the server picks one with room under its limit. */
  agentId: AgentId.optional(),
});
export type SendToChatRequest = z.input<typeof SendToChatRequest>;

export const StartChatRequest = SendToChatRequest.extend({
  project: z.string().min(1).max(120),
  repository: z.string().min(1).max(120).optional(),
});
export type StartChatRequest = z.input<typeof StartChatRequest>;

export const StopChatRequest = z.object({ as: ActorRef });
export type StopChatRequest = z.input<typeof StopChatRequest>;

export const CHAT_ROUTES = {
  list: 'GET /chats',
  options: 'GET /chats/options?as=',
  get: 'GET /chats/:chatId',
  start: 'POST /chats',
  send: 'POST /chats/:chatId/messages',
  stop: 'POST /chats/:chatId/stop',
} as const;
