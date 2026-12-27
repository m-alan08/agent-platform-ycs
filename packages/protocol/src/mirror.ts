/**
 * (1.19.0) A chat as the AI's own program has it. The program that the maker made answers with the
 * person's own setup, and everything that it reports becomes a part: what it says and thinks, each
 * tool with what went in and came out, changes, lists and questions. Parts keep the order in which
 * they began and grow in place.
 */
import { z } from 'zod';
import { ActorRef, AgentId, RepoPath, Timestamp, idOf } from './common';
import type { AnswerStep } from './models';
import { ChatRef, MAX_REFS } from './refs';
import { redactSecrets } from './secrets';

/** The end of an output is kept, the beginning of everything else. */
export const MAX_PART_TEXT = 100_000;
/** More of one answer than this is not kept. */
export const MAX_PARTS = 5_000;

/** (1.22.0) The part of a message that the AI read during its answer. */
export const SAID = 'said:';

export const PartId = z.string().min(1).max(200);
const Text = z.string().max(MAX_PART_TEXT);
const Name = z.string().max(300);
const Base = {
  id: PartId,
  /** The tool under which a helper does this. */
  parent: PartId.optional(),
  at: Timestamp,
};

export const AskOption = z.object({
  id: z.string().min(1).max(200),
  label: Name,
  hint: z.string().max(1000).optional(),
  kind: z.enum(['yes', 'always', 'no']),
});
export type AskOption = z.infer<typeof AskOption>;

/** One question of a choice, or one field of a form. */
export const AskQuestion = z.object({
  id: z.string().min(1).max(1000),
  text: z.string().max(4000),
  header: Name.optional(),
  /** Absent: text of one's own. */
  choices: z
    .array(
      z.object({ id: z.string().max(1000), label: Name, hint: z.string().max(2000).optional() }),
    )
    .max(100)
    .optional(),
  /** More than one of the choices. */
  many: z.boolean().optional(),
  /** Text of one's own is an answer too. */
  other: z.boolean().optional(),
  type: z.enum(['text', 'number', 'yes_no']).optional(),
  optional: z.boolean().optional(),
});
export type AskQuestion = z.infer<typeof AskQuestion>;

export const AskAnswer = z.object({
  /** One of `options`. */
  option: z.string().max(200).optional(),
  /** By the id of the question. */
  answers: z.record(z.string().max(1000), z.array(z.string().max(4000)).max(100)).optional(),
  /** What the person adds, such as why not. */
  note: z.string().max(4000).optional(),
});
export type AskAnswer = z.infer<typeof AskAnswer>;

export const PartFile = z.object({
  path: z.string().max(1000),
  /** A unified diff without its head. */
  diff: Text,
  added: z.number().int().min(0),
  removed: z.number().int().min(0),
});
export type PartFile = z.infer<typeof PartFile>;

export const ChatPart = z.discriminatedUnion('kind', [
  z.object({
    ...Base,
    kind: z.literal('text'),
    text: Text,
    /** (1.21.0) What its `ycs-ref:` links are. */
    refs: z.array(ChatRef).max(MAX_REFS).optional(),
  }),
  z.object({
    ...Base,
    kind: z.literal('thinking'),
    text: Text,
    seconds: z.number().int().min(0).optional(),
  }),
  z.object({
    ...Base,
    kind: z.literal('tool'),
    /** As the program calls it. */
    name: Name,
    /** What kind of thing it does, for a word or a sign before the title. */
    act: z.enum(['read', 'search', 'page', 'code', 'file', 'helper', 'other']),
    /** What it is about, in one line: a command, a file, a search. */
    title: z.string().max(1000),
    input: Text.optional(),
    output: Text.optional(),
    /** Not all of the output is kept, or (in a list) sent. */
    cut: z.boolean().optional(),
    state: z.enum(['running', 'done', 'failed', 'denied', 'stopped']),
    files: z.array(PartFile).max(100).optional(),
  }),
  z.object({
    ...Base,
    kind: z.literal('todo'),
    items: z
      .array(z.object({ text: z.string().max(1000), state: z.enum(['open', 'now', 'done']) }))
      .max(200),
  }),
  z.object({
    ...Base,
    kind: z.literal('ask'),
    about: z.enum(['tool', 'choice', 'form', 'plan']),
    title: z.string().max(4000),
    detail: Text.optional(),
    options: z.array(AskOption).max(20).optional(),
    questions: z.array(AskQuestion).max(50).optional(),
    state: z.enum(['open', 'answered', 'closed']),
    answer: AskAnswer.optional(),
  }),
  z.object({
    ...Base,
    kind: z.literal('notice'),
    text: z.string().max(4000),
    /** `detail`: only for who wants to see everything. */
    level: z.enum(['info', 'error', 'detail']),
    data: Text.optional(),
  }),
  /** (1.22.0) What its person wrote during the answer, where the AI read it. */
  z.object({ ...Base, kind: z.literal('said'), text: Text }),
]);
export type ChatPart = z.infer<typeof ChatPart>;
export type PartOf<K extends ChatPart['kind']> = Extract<ChatPart, { kind: K }>;

export const PartChange = z.union([
  /** A new one goes to the end. One that is there is replaced where it is. */
  z.object({ set: ChatPart }),
  z.object({ append: z.object({ id: PartId, field: z.enum(['text', 'output']), text: Text }) }),
]);
export type PartChange = z.infer<typeof PartChange>;

/** What it does as `AnswerStep`, for the places that show only that. */
export function stepOfPart(p: ChatPart): AnswerStep | undefined {
  if (p.kind !== 'tool' || !p.title) return undefined;
  const { act } = p;
  return act === 'search' || act === 'page' || act === 'code' || act === 'file'
    ? { kind: act, text: p.title.replace(/\s+/g, ' ').slice(0, 200) }
    : undefined;
}

/** The files that a tool changes, or is about to. */
export const filesOfPart = (p: ChatPart): string[] =>
  p.kind !== 'tool' || p.state === 'failed' || p.state === 'denied'
    ? []
    : p.files?.length
      ? p.files.map((f) => f.path)
      : p.act === 'file' && p.title
        ? [p.title]
        : [];

/** The end of a text, from the start of a line where one is near, and never half of an emoji. */
const endOf = (s: string) => {
  const end = s.slice(-MAX_PART_TEXT).replace(/^[\uDC00-\uDFFF]/, '');
  const line = end.indexOf('\n');
  return line >= 0 && line < 2_000 ? end.slice(line + 1) : end;
};

/**
 * The part after this change. Undefined: it is about a part that is not there, or not such a one.
 * The worker, the server and the page all use this, so that they have the same.
 */
export function changePart(before: ChatPart | undefined, c: PartChange): ChatPart | undefined {
  if ('set' in c) return c.set;
  const { field, text } = c.append;
  if (before?.kind === 'tool' && field === 'output') {
    const all = (before.output ?? '') + text;
    return all.length > MAX_PART_TEXT
      ? { ...before, output: endOf(all), cut: true }
      : { ...before, output: all };
  }
  if ((before?.kind === 'text' || before?.kind === 'thinking') && field === 'text')
    return { ...before, text: (before.text + text).slice(0, MAX_PART_TEXT) };
  return undefined;
}

export const lastPart = (text: string): { text: string; cut: boolean } =>
  text.length > MAX_PART_TEXT ? { text: endOf(text), cut: true } : { text, cut: false };

/** Without credentials, wherever a person or a program could have put one. */
export function cleanPart(p: ChatPart): ChatPart {
  const clean = <T>(v: T): T =>
    typeof v === 'string'
      ? (redactSecrets(v).text as T)
      : Array.isArray(v)
        ? (v.map(clean) as T)
        : v && typeof v === 'object'
          ? (Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) as T)
          : v;
  const { id, kind, at, parent, ...rest } = p;
  return { id, kind, at, ...(parent ? { parent } : {}), ...clean(rest) } as ChatPart;
}

const Worker = {
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
};

export const ReportPartsRequest = z.object({
  ...Worker,
  /** One more than the report before it. */
  seq: z.number().int().min(1),
  /** Everything there is, because the server missed something. Any `seq` is right then. */
  whole: z.boolean().optional(),
  changes: z.array(PartChange).max(MAX_PARTS),
});
export type ReportPartsRequest = z.input<typeof ReportPartsRequest>;
export interface ReportPartsResponse {
  ok: true;
  /** False: something before it is missing. Send everything. */
  took: boolean;
  cancelRequested?: true;
}

/** What the person wants from an answer under way. */
export const RunOrder = z.discriminatedUnion('kind', [
  z.object({ n: z.number().int(), kind: z.literal('answer'), askId: PartId, answer: AskAnswer }),
  z.object({ n: z.number().int(), kind: z.literal('mode'), mode: z.string().max(100) }),
  /** (1.22.0) For the AI in the middle of its answer. It was read once a part `said:<id>` is there. */
  z.object({ n: z.number().int(), kind: z.literal('say'), id: z.string().max(100), text: Text }),
]);
export type RunOrder = z.infer<typeof RunOrder>;

export const RunOrdersRequest = z.object({
  ...Worker,
  /** The number of the last one that it has. */
  after: z.number().int().min(0).default(0),
  waitSeconds: z.number().int().min(0).max(25).default(0),
  /** (1.22.0) Its program can be told more during an answer: only then there is an order `say`. */
  takesMore: z.boolean().optional(),
});
export type RunOrdersRequest = z.input<typeof RunOrdersRequest>;
export interface RunOrdersResponse {
  orders: RunOrder[];
  cancelRequested: boolean;
}

/** `data` of the event `chat.parts`. `rev` rises by one with each: after a gap, read them anew. */
export interface ChatPartsEvent {
  runId: string;
  rev: number;
  changes: PartChange[];
}

/** The parts of one version of a chat, by the run that made them. */
export const ChatParts = z.object({
  runs: z.record(z.string(), z.object({ rev: z.number().int(), parts: z.array(ChatPart) })),
});
export type ChatParts = z.infer<typeof ChatParts>;

export const AnswerAskRequest = AskAnswer.extend({ as: ActorRef, runId: idOf('run') });
export type AnswerAskRequest = z.input<typeof AnswerAskRequest>;

export const ModeId = z.string().regex(/^[A-Za-z0-9][\w.:/-]{0,99}$/, 'expected a mode');
export const AgentMode = z.object({
  id: ModeId,
  name: Name,
  hint: z.string().max(1000).optional(),
  /** It asks nothing any more. The person agrees to that on their computer. */
  unasked: z.boolean().optional(),
});
export type AgentMode = z.infer<typeof AgentMode>;

export const AgentCommand = z.object({
  /** Without the "/". */
  name: z.string().min(1).max(200),
  hint: z.string().max(1000).optional(),
  /** What can follow it. */
  input: Name.optional(),
});
export type AgentCommand = z.infer<typeof AgentCommand>;

/** What the program of an AI offers with its person's setup, as it says itself. */
export const AgentSetup = z.object({
  /** False: the person has not agreed to their own setup here, and it works as before 1.19.0. */
  own: z.boolean(),
  modes: z.array(AgentMode).max(30).default([]),
  /** The one that it starts in. */
  mode: ModeId.optional(),
  commands: z.array(AgentCommand).max(2_000).default([]),
});
export type AgentSetup = z.infer<typeof AgentSetup>;
export type ReportSetupRequest = z.input<typeof AgentSetup>;

export const SetChatModeRequest = z.object({ as: ActorRef, agentId: AgentId, mode: ModeId });
export type SetChatModeRequest = z.input<typeof SetChatModeRequest>;

/**
 * What the program is given when it answers with its person's own setup: their words as they are, and
 * apart from them what they cannot know that it does not know.
 */
export const OwnTurn = z.object({
  /** What the person wrote. Empty: a teammate's AI has answered, see `news`. */
  text: z.string().max(100_000),
  /** The session of the same program that this follows. */
  session: z.string().max(200).optional(),
  /** What happened in the chat that this session has not seen. */
  news: z.string().max(100_000).optional(),
  /** Everything before `text`, for when there is no session, or it is gone. */
  before: z.string().max(200_000).optional(),
  /** It holds words of somebody else's AI: then nothing runs unasked. */
  others: z.boolean().optional(),
  /** The mode that the person chose. */
  mode: ModeId.optional(),
  /** Other chats in the same place, for the tools of Agentycs. */
  beside: z.string().max(20_000).optional(),
  /** (1.20.0) Which of them change the same files as this chat, or seem to do the same. */
  overlaps: z.string().max(5_000).optional(),
  /** (1.20.0) What was decided when this answer waited for its person. */
  decided: z.string().max(5_000).optional(),
});
export type OwnTurn = z.infer<typeof OwnTurn>;

/**
 * (1.20.0) Asked during an answer: what the other chats in the same place do now. `files`: what this
 * one is about to change, so that they are told as well.
 */
export const BesideRequest = z.object({ ...Worker, files: z.array(RepoPath).max(100).default([]) });
export type BesideRequest = z.input<typeof BesideRequest>;
export interface BesideResponse {
  beside: string;
  /** Empty: nobody else changes the same. */
  overlaps: string;
}
