/**
 * (1.14.0) The models of a person's AI, and what an answer reports about how it was made. The list
 * comes from the provider's own app on the person's computer: no model is named anywhere here.
 */
import { z } from 'zod';
import { AgentId, Timestamp } from './common';

/** As the provider's app takes it. Never starts with "-", so it cannot pass for an option. */
export const ModelId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/, 'expected a model id');
export const EffortLevel = z.string().regex(/^[a-z]{1,20}$/, 'expected an effort level');

export const AiModel = z.object({
  id: ModelId,
  /** The model that `id` stands for today, when `id` is a short name. */
  resolved: ModelId.optional(),
  name: z.string().min(1).max(80),
  description: z.string().max(280),
  /** From the least to the most. Empty: it cannot be chosen. */
  efforts: z.array(EffortLevel).max(10),
  defaultEffort: EffortLevel.optional(),
  /** What the app uses when nothing is chosen. */
  isDefault: z.boolean(),
  /** Costs money on top of the plan. Never chosen for a person, only by them. */
  extraCost: z.boolean(),
});
export type AiModel = z.infer<typeof AiModel>;

/** Sent by the agent's worker: the whole list, replacing the one before. */
export const ReportModelsRequest = z.object({ models: z.array(AiModel).max(50) });
export type ReportModelsRequest = z.input<typeof ReportModelsRequest>;

/** How much of an answer and of the thinking behind it is kept. */
export const MAX_ANSWER = 20_000;
export const MAX_THINKING = 40_000;

/** (1.15.0) One thing an AI did on the way to its answer, for a person to read. */
export const AnswerStep = z.object({
  /** Searched the web, opened a page, ran code, wrote a file. */
  kind: z.enum(['search', 'page', 'code', 'file']),
  text: z.string().max(200),
});
export type AnswerStep = z.infer<typeof AnswerStep>;
export const MAX_STEPS = 100;

/** The step as a sentence without its end, for the chat and the team page alike. */
export function stepText({ kind, text }: AnswerStep): string {
  switch (kind) {
    case 'search':
      return `Searched the web for “${text}”`;
    case 'page':
      return `Opened ${text.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}`;
    case 'code':
      return `Ran code: ${text}`;
    case 'file':
      return `Wrote ${text}`;
  }
}

/**
 * An answer while it is written: always everything so far, so one that is lost or repeated does no
 * harm. Thinking is the provider's own summary of it.
 */
export const LiveAnswer = z.object({
  text: z.string().max(MAX_ANSWER),
  thinking: z.string().max(MAX_THINKING),
  /** How long it has been thinking, or thought before it began to answer. */
  thinkingSeconds: z.number().int().min(0).max(86_400),
  steps: z.array(AnswerStep).max(MAX_STEPS).optional(),
  /** (1.17.0) The newest step, when there were more than `steps` can hold. */
  now: AnswerStep.optional(),
});
export type LiveAnswer = z.infer<typeof LiveAnswer>;

export const ReportLiveRequest = LiveAnswer.extend({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
  /** Rises with each report of one attempt. An older one that arrives late is ignored. */
  seq: z.number().int().min(0),
});
export type ReportLiveRequest = z.input<typeof ReportLiveRequest>;

/** What a worker says about an answer when it ends, however it ended. */
export const AnswerTrace = LiveAnswer.partial().extend({
  /** The model that wrote it, as the provider reported it. */
  model: ModelId.optional(),
  /** (1.15.0) Files it made that could not be kept, each with the reason. */
  notKept: z.array(z.string().max(300)).max(20).optional(),
});
export type AnswerTrace = z.infer<typeof AnswerTrace>;

export const ChatLive = LiveAnswer.extend({ runId: z.string(), at: Timestamp });
export type ChatLive = z.infer<typeof ChatLive>;
export const ChatThinking = z.object({
  text: z.string(),
  /** (1.15.0) */
  steps: z.array(AnswerStep).optional(),
});
export type ChatThinking = z.infer<typeof ChatThinking>;
