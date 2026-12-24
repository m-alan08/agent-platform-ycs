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
import { ChatFile, FileId, MAX_CHAT_TEXT, MAX_FILES_PER_MESSAGE } from './files';
import { AiModel, EffortLevel, ModelId } from './models';
import { AgentUsage } from './team';

export const ChatId = idOf('chat');
/** (1.15.0) May be empty in a message that has files. */
export const ChatText = z.string().trim().max(MAX_CHAT_TEXT);

/** (1.14.0) The model a person chose for one of their AIs in a chat. */
export const ModelPick = z.object({
  model: ModelId,
  effort: EffortLevel.optional(),
  /** They agreed that it costs extra. */
  extraCostOk: z.boolean().optional(),
});
export type ModelPick = z.infer<typeof ModelPick>;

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
  /** (1.14.0) The AI its owner chose last. Absent: they leave it to the server. */
  agentId: AgentId.optional(),
  /** (1.14.0) The chosen model of each AI, by the AI's id. */
  picks: z.record(z.string(), ModelPick).optional(),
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
  /** (1.15.0) Its worker is too old for this chat's files. */
  outdated: z.boolean().optional(),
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
    /** (1.15.0) What the person attached. */
    files: z.array(ChatFile).optional(),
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
    /** (1.14.0) The model that wrote it. Absent when its worker did not say. */
    model: z.string().optional(),
    /** (1.14.0) There is thinking to read: `GET /chats/:chatId/thinking/:runId`. */
    hasThinking: z.boolean().optional(),
    thinkingSeconds: z.number().int().optional(),
    /** (1.14.0) It was stopped or cut off: `text` is what there was, maybe nothing. */
    unfinished: z.boolean().optional(),
    /** (1.15.0) What it made for the person. */
    files: z.array(ChatFile).optional(),
    at: Timestamp,
  }),
  z.object({
    /** To another AI, or (1.14.0) to another model of the same one: the names say which. */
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
    /** (1.15.0) What it passed on. */
    files: z.array(ChatFile).optional(),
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
  /** (1.14.0) Absent: its worker has not said. `limitedUntil`: that model has run out. */
  models: z.array(AiModel.extend({ limitedUntil: Timestamp.optional() })).optional(),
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

const SendFields = z.object({
  as: ActorRef,
  text: ChatText.default(''),
  /** (1.15.0) Uploaded before with `PUT /files`, by the same person. */
  fileIds: z.array(FileId).max(MAX_FILES_PER_MESSAGE).optional(),
  /** Absent: the server picks one with room under its limit. */
  agentId: AgentId.optional(),
  /** (1.14.0) One of that AI's models; needs `agentId`. Absent: the one chosen before. */
  model: ModelId.optional(),
  effort: EffortLevel.optional(),
  /** (1.14.0) Required once per chat for a model that costs extra. */
  extraCostOk: z.boolean().optional(),
});
const saysSomething = (m: { text: string; fileIds?: string[] | undefined }) =>
  !!m.text || !!m.fileIds?.length;
const EMPTY = { path: ['text'], message: 'write something or attach a file' };
export const SendToChatRequest = SendFields.refine(saysSomething, EMPTY);
export type SendToChatRequest = z.input<typeof SendToChatRequest>;

export const StartChatRequest = SendFields.extend({
  project: z.string().min(1).max(120),
  repository: z.string().min(1).max(120).optional(),
}).refine(saysSomething, EMPTY);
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
  live: 'GET /chats/:chatId/live',
  thinking: 'GET /chats/:chatId/thinking/:runId',
} as const;
