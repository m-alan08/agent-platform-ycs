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
import { ChatPause } from './clash';
import {
  AgentProvider,
  ConnectedApp,
  ConnectionState,
  ReviewFinding,
  ReviewVerdict,
} from './entities';
import { ChatFile, FileId, MAX_CHAT_TEXT, MAX_FILES_PER_MESSAGE } from './files';
import { Remembered } from './person';
import { ChatGuest } from './shared';
import { AgentQuestion, QuestionId } from './questions';
import { ChatFrom, FollowedApp } from './followed';
import { AgentMode, ModeId } from './mirror';
import { OwnerLook } from './owner';
import { AiModel, EffortLevel, ModelId } from './models';
import { PushProblem } from './runtime';
import { AgentUsage, UsagePace } from './team';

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

/**
 * The issue on GitHub that a chat was started from. Its title is other people's text. Two chats of
 * one project on the same issue are an overlap, whatever files they change.
 */
export const ChatIssue = z.object({
  number: z.number().int().positive(),
  title: z.string().max(300),
  url: z.string().url().max(500),
});
export type ChatIssue = z.infer<typeof ChatIssue>;

/**
 * `GET /projects/:project/issues?q=`: open issues of the project's repository on GitHub, by a part of
 * the title, a number, `#12` or the issue's address. `needs`: the GitHub App was not given that
 * right ("Issues: read"), so there are none to choose from.
 */
export const IssueList = z.object({
  issues: z.array(ChatIssue),
  needs: z.literal('issues').optional(),
});
export type IssueList = z.infer<typeof IssueList>;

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
  /** (1.15.0) Its owner keeps it at the top. */
  pinned: z.boolean().optional(),
  /**
   * "Keep this pull request green": while it is set, the server itself asks the chat's AI to fix
   * failing checks, review comments and conflicts of the chat's pull request, at most
   * `KEEP_GREEN_TRIES` times for one pull request. Absent: only when its owner clicks "Fix".
   */
  keepGreen: z.boolean().optional(),
  /** (1.14.0) The chosen model of each AI, by the AI's id. */
  picks: z.record(z.string(), ModelPick).optional(),
  /** (1.19.0) The chosen mode of each AI, by the AI's id. */
  modes: z.record(z.string(), ModeId).optional(),
  /** (1.19.0) It began in the AI's own app, and what is written there comes here. */
  from: ChatFrom.optional(),
  /**
   * Its owner went back to the answer of this message: until they write again, the newest version of
   * the chat ends there. What came after it stays, as another version. `POST /chats/:id/back`.
   */
  backTo: idOf('chatMessage').optional(),
  /** It was started from this issue. Its pull request says that it closes it. */
  issue: ChatIssue.optional(),
  /**
   * The same first message went to several of its person's AIs, each in a chat of its own: the id of
   * the first of those chats, in all of them. See `ChatDetail.set`.
   */
  setId: ChatId.optional(),
  /** Of a set: its person kept this one (true), or another one of the set (false). */
  kept: z.boolean().optional(),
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
  /** When it goes on by itself: at a limit, and (1.31.0) while `queued` after too many requests. */
  until: Timestamp.nullable(),
  /** Why, when it failed. */
  reason: z.string().nullable(),
  /** (1.15.0) Its worker is too old for this chat's files. */
  outdated: z.boolean().optional(),
  /** (1.16.0) It waits for an AI whose computer is off. */
  offline: z.boolean().optional(),
  /** (1.16.0) It waits for the AI's cloud computer: that starts, did not start, or needs a sign-in. */
  computer: z.enum(['starting', 'failed', 'signed_out']).optional(),
  /** (1.19.0) The AI has asked its person something and waits. */
  asks: z.boolean().optional(),
  /** (1.20.0) It waits for its person because a teammate's AI changed the same lines. */
  paused: z.boolean().optional(),
  /** (1.19.0) It answers in its own app, where it was asked. Only there can it be stopped. */
  elsewhere: z.boolean().optional(),
  /**
   * While `limited`, and every AI of the person that could answer is at its limit: the one that is
   * back first, and when. `at` is null when no reset is known: nothing is guessed. `tries`: how often
   * the answer to this message went on by itself after such a wait, of `MAX_CONTINUES`.
   */
  continues: z
    .object({
      agentId: AgentId,
      agentName: z.string(),
      at: Timestamp.nullable(),
      tries: z.number().int().min(0),
    })
    .optional(),
  /** While `stopped`: it went on by itself `MAX_CONTINUES` times and reached a limit again. */
  gaveUp: z.boolean().optional(),
});
/** How often the answer to one message goes on by itself after all AIs were at their limits. */
export const MAX_CONTINUES = 3;
export type ChatStatus = z.infer<typeof ChatStatus>;

/** (1.16.0) The pull request of a chat, as GitHub last said. */
export const ChatPullRequest = z.object({
  number: z.number().int(),
  url: z.string(),
  state: z.enum(['open', 'merged', 'closed']),
  /** (1.23.0) Lines, as GitHub counts them. */
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  /**
   * The checks of its newest commit, as GitHub reports them. Absent: it has none, or the GitHub App
   * may not read checks. `failing`: the names of those that failed, the first few.
   */
  checks: z
    .object({
      state: z.enum(['passing', 'failing', 'running']),
      failing: z.array(z.string().max(200)).max(20),
    })
    .optional(),
  /** Review comments that nobody of the chat has answered. Absent: none, or not known. */
  comments: z.number().int().min(0).optional(),
  /** It cannot be merged into its base as it is. */
  conflicts: z.boolean().optional(),
  /**
   * "Keep this pull request green" asked the chat's AI about this commit, and its answer changed
   * nothing: that answer waits for its person, and the AI is not asked again for this commit. Gone
   * once its person writes in the chat, and with the next commit. As the server saw it, not as the
   * AI says.
   */
  asksYou: z.boolean().optional(),
});
export type ChatPullRequest = z.infer<typeof ChatPullRequest>;

export const ChatListItem = Chat.extend({
  ownerName: z.string(),
  status: ChatStatus,
  /** (1.17.0) A teammate's AI wrote or answered here since its owner last opened it. Only for them. */
  unread: z.boolean().optional(),
  /**
   * (1.30.0) Its newest changes are in a pull request that is merged or closed: the work is over,
   * so a list may put it away. Absent while the pull request is open, or there is newer work.
   */
  landed: z.enum(['merged', 'closed']).optional(),
  /**
   * It waits for another person: they have not decided on its handover, or on what its AI asked
   * theirs. The one it has waited for longest. Only for its owner.
   */
  waitsFor: z.object({ name: z.string(), why: z.enum(['handover', 'question']) }).optional(),
  /**
   * Its newest changes are in a pull request that is open and needs something: checks fail, a review
   * comment has no answer, or it conflicts with the base. Absent when nothing is known to be wrong.
   */
  pullRequest: ChatPullRequest.optional(),
  /**
   * The caller is not its owner: the owner let them in, to read it, or to read it and write in it.
   * They can do nothing else with it.
   */
  guest: z.enum(['read', 'write']).optional(),
  /** Whom its owner let in. Only for its owner. */
  letIn: ChatGuest.optional(),
});
export type ChatListItem = z.infer<typeof ChatListItem>;

/** A teammate's chat in the same repository, whose latest state the AI was told. */
export const ChatTeammate = z.object({ chatId: ChatId, title: z.string(), ownerName: z.string() });
export type ChatTeammate = z.infer<typeof ChatTeammate>;

/**
 * (1.20.0) A teammate's work that meets this chat's before either has a pull request. `files`: both
 * change them. None: the two only sound alike.
 */
export const ChatOverlap = z.object({
  /** Null: a task of an AI that is connected with its own app. */
  chatId: ChatId.nullable(),
  title: z.string(),
  ownerName: z.string(),
  files: z.array(z.string()),
  /** It is at work on it now. */
  working: z.boolean(),
  /** Those of `files` in which git cannot merge the two. */
  clashes: z.array(z.string()).optional(),
  /** Both were started from this issue of the repository. */
  issue: z.number().int().positive().optional(),
});
export type ChatOverlap = z.infer<typeof ChatOverlap>;

const ChatChanges = z.object({
  files: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  /** (1.21.0) So many of `files` were deleted. Absent when it is not known. */
  deleted: z.number().int().optional(),
  branch: z.string().nullable(),
});
export type ChatChanges = z.infer<typeof ChatChanges>;

/** (1.15.0) Versions side by side, oldest first. `ids` are messages, `index` is the one shown. */
export const ChatVersions = z.object({
  ids: z.array(idOf('chatMessage')),
  index: z.number().int(),
});
export type ChatVersions = z.infer<typeof ChatVersions>;

export const ChatEntry = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message'),
    id: idOf('chatMessage'),
    text: z.string(),
    teammates: z.array(ChatTeammate),
    /** Not the chat's owner wrote it but a teammate whom the owner let in. */
    by: z.object({ id: DeveloperId, name: z.string() }).optional(),
    /** (1.15.0) What the person attached. */
    files: z.array(ChatFile).optional(),
    /** (1.15.0) It was edited: every version of it. */
    versions: ChatVersions.optional(),
    /** (1.15.0) It was asked again: every time it was. */
    answers: ChatVersions.optional(),
    /** Its person went back to the answer before it, and wrote this from there. */
    wentBack: z.boolean().optional(),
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
    /** (1.19.0) It has parts to show in place of `text`: `GET /chats/:chatId/parts`. */
    hasParts: z.boolean().optional(),
    /** (1.22.0) What its person wrote while it was given, and the AI read. */
    said: z.array(z.string()).optional(),
    /** (1.14.0) It was stopped or cut off: `text` is what there was, maybe nothing. */
    unfinished: z.boolean().optional(),
    /** (1.15.0) What it made for the person. */
    files: z.array(ChatFile).optional(),
    /** (1.15.0) The person wants a picture, and this AI cannot make one. */
    needsPicture: z.boolean().optional(),
    /** (1.15.0) What it added to the person's memory. Only for those who may read that. */
    remembered: z.array(Remembered).optional(),
    /**
     * A line its AI proposes for the project's guide, which nobody decided on yet. Only for the
     * chat's own person: see `SHARED_ROUTES.addProposal`.
     */
    proposal: z.string().optional(),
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
    /** (1.17.0) The first one was signed out, or its program is missing. */
    unavailable: z.boolean().optional(),
    /** (1.17.0) Files of the first one that could not come along. */
    leftBehind: z.array(z.string()).optional(),
    /** What the next one was given is kept: see `ChatBrief`. */
    brief: z.boolean().optional(),
    /** The AI that a limit took this chat from has room again, and answers the next message. */
    back: z.boolean().optional(),
    /**
     * The first one was nearly used up when the message came, so the other one answers it. Nothing
     * was cut off. `limit` is false; in a new chat the first one never answered here.
     */
    nearly: z.boolean().optional(),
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
    /** (1.23.0) The person in `fromOwner` wrote it themselves, in this channel, for the AIs of a clash. */
    channelId: idOf('conversation').optional(),
    /** (1.15.0) What it passed on. */
    files: z.array(ChatFile).optional(),
    at: Timestamp,
  }),
  /** One AI asks another. It stands in both chats, and its state changes in both. */
  AgentQuestion.extend({ type: z.literal('question') }),
  z.object({
    /** The answer to a question, in both chats. */
    type: z.literal('reply'),
    id: QuestionId,
    /** This chat asked. Else its own AI gave the answer. */
    received: z.boolean(),
    agentName: z.string(),
    owner: z.object({ id: DeveloperId, name: z.string() }),
    text: z.string(),
    at: Timestamp,
  }),
]);
export type ChatEntry = z.infer<typeof ChatEntry>;

/** (1.16.0) The changes of the shown version on GitHub. */
export const ChatBranch = z.object({
  name: z.string(),
  /** `ask`: everyone can see the repository, and the person has not agreed to that yet. */
  state: z.enum(['waiting', 'ask', 'pushed', 'failed']),
  problem: PushProblem.optional(),
  pullRequest: ChatPullRequest.optional(),
  /** There is something that no pull request has yet. */
  canOpen: z.boolean(),
});
export type ChatBranch = z.infer<typeof ChatBranch>;

/**
 * A chat's changes, read by another AI of the same person before a pull request. Its person asked
 * for it. `summary` and `findings` are what that AI says: claims, which nobody has checked.
 */
export const ChatReview = z.object({
  id: idOf('review'),
  /** The answer whose changes it read. It stands below that one. */
  after: idOf('run'),
  reviewerName: z.string(),
  provider: AgentProvider,
  /** The AI that wrote the changes. */
  writerName: z.string(),
  /** `waiting`: nothing reads yet. `limited`: its AI reached its limit, and goes on after `until`. */
  state: z.enum(['waiting', 'reading', 'done', 'failed', 'stopped', 'limited']),
  /** Its computer is off, so nothing happens until it is on. */
  offline: z.boolean().optional(),
  until: Timestamp.nullable().optional(),
  /** Why it failed, as the worker found it. */
  reason: z.string().optional(),
  verdict: ReviewVerdict.optional(),
  summary: z.string().optional(),
  findings: z.array(ReviewFinding).optional(),
  /** The changes are newer than what it read. */
  outdated: z.boolean().optional(),
  /** Its findings were sent to the chat's AI. */
  sent: z.boolean().optional(),
  at: Timestamp,
});
export type ChatReview = z.infer<typeof ChatReview>;

/** One of the person's own AIs that could read the changes of a chat. */
export const ChatReviewer = z.object({
  id: AgentId,
  name: z.string(),
  provider: AgentProvider,
  /** Made by another company than the AI that wrote the changes. These come first. */
  otherMaker: z.boolean(),
  /** Its computer is on. */
  ready: z.boolean(),
  /** It is at its limit. */
  limited: z.boolean(),
  until: Timestamp.nullable(),
});
export type ChatReviewer = z.infer<typeof ChatReviewer>;

/** `GET /chats/:chatId/reviewers`. Only for the chat's owner. */
export const ChatReviewers = z.object({
  /** The AI that wrote the changes. Null: the chat has no changes to read. */
  writer: z.object({ id: AgentId, name: z.string(), provider: AgentProvider }).nullable(),
  ais: z.array(ChatReviewer),
});
export type ChatReviewers = z.infer<typeof ChatReviewers>;

/** `POST /chats/:chatId/reviews`. Only the chat's owner, and only with an AI of their own. */
export const StartChatReviewRequest = z.object({ as: ActorRef, agentId: AgentId });
export type StartChatReviewRequest = z.input<typeof StartChatReviewRequest>;

/** `POST /chats/:chatId/reviews/:reviewId/fix` and `/stop`. */
export const ChatReviewActionRequest = z.object({ as: ActorRef });
export type ChatReviewActionRequest = z.input<typeof ChatReviewActionRequest>;

/** (1.19.0) What its owner wrote during an answer. It is sent when that has ended. */
export const NextMessage = z.object({
  text: z.string(),
  files: z.array(ChatFile),
  /** (1.22.0) On its way to the AI that answers, and not to be taken back. */
  given: z.array(z.string()).optional(),
});
export type NextMessage = z.infer<typeof NextMessage>;

/** One chat of a set: the same first message, answered by another of the person's AIs. */
export const ChatSetMember = z.object({
  chatId: ChatId,
  /** The AI that was asked in it. */
  agentName: z.string(),
  provider: AgentProvider.optional(),
  state: ChatState,
  kept: z.boolean().optional(),
});
export type ChatSetMember = z.infer<typeof ChatSetMember>;

/** So many AIs at most answer the same first message. */
export const MAX_SET = 3;

export const ChatDetail = z.object({
  chat: ChatListItem,
  entries: z.array(ChatEntry),
  branch: ChatBranch.optional(),
  /** Its changes touch paths that the owner of the organization looks at before a pull request. */
  ownerLook: OwnerLook.optional(),
  /** (1.20.0) Teammates who change the same files, or seem to do the same. */
  overlaps: z.array(ChatOverlap).optional(),
  /** (1.20.0) Its AI waits: `POST /chats/:id/overlap`. */
  pause: ChatPause.optional(),
  /** (1.19.0) Only for its owner: the newest answer's session in the AI's own app. */
  session: z.object({ app: FollowedApp, id: z.string() }).optional(),
  /** (1.19.0) Only for its owner. `DELETE /chats/:id/next` takes it back. */
  next: NextMessage.optional(),
  /** Its changes as another AI of its person read them, oldest first. Absent when nobody asked. */
  reviews: z.array(ChatReview).optional(),
  /** The chats that the same first message went to, this one too, in the order they were asked. */
  set: z.array(ChatSetMember).optional(),
});
export type ChatDetail = z.infer<typeof ChatDetail>;

/** One of the caller's own AIs. */
export const ChatAi = z.object({
  id: AgentId,
  name: z.string(),
  provider: AgentProvider,
  app: ConnectedApp.optional(),
  connection: ConnectionState,
  usage: AgentUsage.nullable(),
  /** When its limits are used up at the pace of now. Only those that can be told. */
  pace: z.array(UsagePace).optional(),
  /** It can answer in a chat. The others only read and write through their own app. */
  answers: z.boolean(),
  /** The projects it works in. */
  projectIds: z.array(ProjectId),
  /** (1.16.0) Its worker asked for work a moment ago. */
  ready: z.boolean().optional(),
  /** (1.17.0) It could not start: its person signs in again on their computer. */
  out: z.boolean().optional(),
  /** (1.15.0) It can make pictures. */
  draws: z.boolean().optional(),
  /** (1.19.0) It answers with its person's own setup. Its commands: `GET /agents/:id/setup`. */
  own: z.object({ modes: z.array(AgentMode), mode: ModeId.optional() }).optional(),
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
const saysSomething = (m: {
  text: string;
  fileIds?: string[] | undefined;
  editOf?: string | undefined;
  retryOf?: string | undefined;
}) => !!m.text || !!m.fileIds?.length || !!m.editOf || !!m.retryOf;
const EMPTY = { path: ['text'], message: 'write something or attach a file' };
const MessageId = idOf('chatMessage');
export const SendToChatRequest = SendFields.extend({
  /** (1.15.0) The message it follows, in the version the person sees. Absent: the newest. */
  after: MessageId.optional(),
  /** (1.15.0) A new version of this message. Its files stay. */
  editOf: MessageId.optional(),
  /** (1.15.0) Answer this message again. Its text and files stay. */
  retryOf: MessageId.optional(),
  /** (1.15.0) `agentId` answers this message only: what the person chose before stays. */
  once: z.boolean().optional(),
  /** (1.19.0) During an answer: keep it, and send it when that has ended. */
  wait: z.boolean().optional(),
})
  .refine((m) => !m.wait || !(m.editOf || m.retryOf || m.once), {
    path: ['wait'],
    message: 'only a new message can wait',
  })
  .refine((m) => !m.once || (m.agentId && !m.model), {
    path: ['once'],
    message: 'once needs an agentId, without a model',
  })
  .refine(saysSomething, EMPTY)
  .refine((m) => [m.after, m.editOf, m.retryOf].filter(Boolean).length < 2, {
    path: ['after'],
    message: 'give only one of after, editOf and retryOf',
  })
  .refine((m) => !(m.editOf || m.retryOf) || !m.fileIds?.length, {
    path: ['fileIds'],
    message: 'an edited or repeated message keeps the files it has',
  });
export type SendToChatRequest = z.input<typeof SendToChatRequest>;

export const StartChatRequest = SendFields.extend({
  project: z.string().min(1).max(120),
  repository: z.string().min(1).max(120).optional(),
  /** (1.19.0) One of the modes of `agentId`. */
  mode: ModeId.optional(),
  /**
   * The number of an open issue of `repository` on GitHub. Its title and text go into the first
   * message as a quote. Without a text, the chat is about the issue alone.
   */
  issue: z.number().int().positive().optional(),
  /**
   * More of the person's own AIs that answer the same message, each in a chat of its own with its
   * own branch: a set. Needs `agentId` and `repository`, and no files. Each uses its own plan.
   */
  alsoAgentIds: z
    .array(AgentId)
    .min(1)
    .max(MAX_SET - 1)
    .optional(),
})
  .refine((m) => saysSomething(m) || !!m.issue, EMPTY)
  .refine((m) => !m.alsoAgentIds || (!!m.agentId && !!m.repository && !m.fileIds?.length), {
    path: ['alsoAgentIds'],
    message: 'several AIs need agentId and a repository, and no files',
  })
  .refine(
    (m) =>
      !m.alsoAgentIds || new Set([m.agentId, ...m.alsoAgentIds]).size === m.alsoAgentIds.length + 1,
    {
      path: ['alsoAgentIds'],
      message: 'name each AI once',
    },
  );

/** Its person keeps this chat of a set. The others stay readable, and so do their branches. */
export const KeepChatRequest = z.object({ as: ActorRef });
export type KeepChatRequest = z.input<typeof KeepChatRequest>;
export type StartChatRequest = z.input<typeof StartChatRequest>;

/** (1.17.0) Its owner has seen what is in it now. */
export const SeenChatRequest = z.object({ as: ActorRef });
export type SeenChatRequest = z.input<typeof SeenChatRequest>;

/**
 * Its owner goes back to an earlier answer of their chat: the chat goes on from there, with the files
 * as that answer left them, as another version. Nothing is deleted. `answer` null: not after all.
 */
export const GoBackRequest = z.object({ as: ActorRef, answer: idOf('run').nullable() });
export type GoBackRequest = z.input<typeof GoBackRequest>;

export const StopChatRequest = z.object({ as: ActorRef });
export type StopChatRequest = z.input<typeof StopChatRequest>;

/** (1.15.0) Its owner renames or pins a chat. A longer title is cut. */
export const UpdateChatRequest = z.object({
  as: ActorRef,
  title: z.string().trim().min(1).max(20_000).optional(),
  pinned: z.boolean().optional(),
  /** "Keep this pull request green": see `Chat.keepGreen`. */
  keepGreen: z.boolean().optional(),
});
export type UpdateChatRequest = z.input<typeof UpdateChatRequest>;

/** (1.15.0) How long the founder can read a deleted chat. Then it is erased. */
export const DELETED_CHAT_DAYS = 30;
export const DeletedChat = ChatListItem.extend({ deletedAt: Timestamp, erasesAt: Timestamp });
export type DeletedChat = z.infer<typeof DeletedChat>;
export const DeletedChatDetail = z.object({ chat: DeletedChat, entries: z.array(ChatEntry) });
export type DeletedChatDetail = z.infer<typeof DeletedChatDetail>;

/** (1.15.0) A chat that a search found, with the place in its text. Null: found by its title. */
export const ChatHit = z.object({
  id: ChatId,
  projectId: ProjectId,
  title: Title,
  ownerId: DeveloperId,
  ownerName: z.string(),
  excerpt: z.string().nullable(),
});
export type ChatHit = z.infer<typeof ChatHit>;

/** (1.27.0) A message of a channel that a search found. `threadId`: the post its thread begins with. */
export const ChannelHit = z.object({
  channelId: idOf('conversation'),
  channelName: z.string(),
  projectId: ProjectId,
  postId: idOf('message'),
  threadId: idOf('message'),
  excerpt: z.string(),
});
export type ChannelHit = z.infer<typeof ChannelHit>;

export const PushChatRequest = z.object({
  as: ActorRef,
  /** Agreed: everyone can see a public repository. */
  everyone: z.literal(true).optional(),
  /** Agreed: their own commits, which are not on GitHub, go with the chat's. */
  unpublished: z.literal(true).optional(),
});
export type PushChatRequest = z.input<typeof PushChatRequest>;
export const OpenPullRequestRequest = z.object({ as: ActorRef });
export type OpenPullRequestRequest = z.input<typeof OpenPullRequestRequest>;
/** Its owner has the chat's AI fix what the pull request needs: `POST /chats/:chatId/pull-request/fix`. */
export const FixPullRequestRequest = z.object({ as: ActorRef });
export type FixPullRequestRequest = z.input<typeof FixPullRequestRequest>;
/** How often the server asks a chat's AI by itself to fix one pull request. Then its person does. */
export const KEEP_GREEN_TRIES = 2;

export const ChatPerson = z.object({ id: DeveloperId, name: z.string() });
export type ChatPerson = z.infer<typeof ChatPerson>;
/** How many chats of one person come at a time. */
export const CHATS_PAGE = 50;

export const CHAT_ROUTES = {
  update: 'PATCH /chats/:chatId',
  remove: 'DELETE /chats/:chatId?as=',
  /** `owner`: only that person's, for the founder and for oneself. */
  search: 'GET /chats/search?q=&owner=',
  deleted: 'GET /chats/deleted',
  deletedChat: 'GET /chats/deleted/:id',
  deletedThinking: 'GET /chats/deleted/:id/thinking/:runId',
  erase: 'DELETE /chats/deleted/:id?as=',
  /** With `owner`, 50 at a time: `before` is `<updatedAt>,<id>` of the last one. */
  list: 'GET /chats?owner=&before=',
  /** Whose chats the founder can choose from. For others: not found. */
  people: 'GET /chats/people',
  options: 'GET /chats/options?as=',
  /** (1.15.0) `version`: any message; the newest version that contains it is shown. */
  get: 'GET /chats/:chatId?version=',
  start: 'POST /chats',
  send: 'POST /chats/:chatId/messages',
  stop: 'POST /chats/:chatId/stop',
  /** (1.17.0) Its owner has seen it. */
  seen: 'POST /chats/:chatId/seen',
  live: 'GET /chats/:chatId/live',
  /** (1.16.0) Push again. `everyone`: agreed that everyone can see it. */
  push: 'POST /chats/:chatId/push',
  openPullRequest: 'POST /chats/:chatId/pull-request',
  /** Asks GitHub how it is now. */
  pullRequest: 'GET /chats/:chatId/pull-request',
  fixPullRequest: 'POST /chats/:chatId/pull-request/fix',
  thinking: 'GET /chats/:chatId/thinking/:runId',
  /** Its owner's own AIs that can read its changes. */
  reviewers: 'GET /chats/:chatId/reviewers?as=',
  /** Its owner has another of their AIs read its changes. */
  review: 'POST /chats/:chatId/reviews',
  /** The findings become one message to the chat's AI. */
  fixReview: 'POST /chats/:chatId/reviews/:reviewId/fix',
  stopReview: 'POST /chats/:chatId/reviews/:reviewId/stop',
  /** Open issues of the project's repository on GitHub, to start a chat from. */
  issues: 'GET /projects/:project/issues?q=',
} as const;

/** One thing of a brief: a step of a plan, a command, a test. At most this long. */
const BriefLine = z.string().max(300);

/**
 * What the next AI was given when it took over a chat at a limit, besides the chat itself. `text` is
 * that, word for word. The rest is the same in parts: all of it from records of this chat, none of it
 * written by a model for the purpose. `plan`, `next` and `notes` are what the AI before said; `files`,
 * `draft`, `commands`, `test` and `failed` are what its worker saw.
 */
export const ChatBrief = z.object({
  runId: idOf('run'),
  fromName: z.string(),
  toName: z.string(),
  at: Timestamp,
  text: z.string().max(12_000),
  /** The message of the person that was being answered. */
  request: z.string().max(2_000),
  plan: z
    .array(z.object({ text: BriefLine, state: z.enum(['open', 'now', 'done']) }))
    .max(30)
    .optional(),
  /** Files changed in this chat so far. */
  files: z.array(z.string()).max(50),
  filesTotal: z.number().int().min(0),
  /** The unfinished changes of the answer that was cut off were saved, and the next AI has them. */
  draft: z.boolean().optional(),
  /** What the AI before ran while it answered this message, and how each ended. */
  commands: z
    .array(
      z.object({
        text: BriefLine,
        result: z.enum(['running', 'done', 'failed', 'denied', 'stopped']),
      }),
    )
    .max(20),
  /** The test that the worker ran itself on the newest saved changes. */
  test: z
    .object({
      command: BriefLine,
      exitCode: z.number().int(),
      passed: z.number().int().min(0).optional(),
      failed: z.number().int().min(0).optional(),
    })
    .optional(),
  failed: z.array(BriefLine).max(10),
  /** The next step as the AI before last stated it. Null: it stated none. */
  next: BriefLine.nullable(),
  /** The notes the AI before wrote itself when it was warned. Null: it wrote none. */
  notes: z.string().max(8_000).nullable(),
});
export type ChatBrief = z.infer<typeof ChatBrief>;
