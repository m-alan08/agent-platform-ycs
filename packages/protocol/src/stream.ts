import { z } from 'zod';
import { ProjectId, Timestamp } from './common';

/** Server-sent event types on GET /v1/stream. */
export const StreamEventType = z.enum([
  'hello',
  'agent.registered',
  'session.updated',
  'activity.recorded',
  'message.created',
  'message.updated',
  'task.created',
  'task.updated',
  'handoff.created',
  'review.created',
  'review.updated',
  'evidence.recorded',
  'decision.recorded',
  'project.created',
  'run.updated',
  'objective.updated',
  /** (1.14.0) An answer grew. `entityId` is the chat. Several a second: refetch only its live text. */
  'chat.live',
  /**
   * (1.19.0) More of an answer, in `data` (`ChatPartsEvent`), so that nobody has to ask for it. For
   * people only, and not repeated after a reconnect: read the parts anew then.
   */
  'chat.parts',
  /** (1.23.0) Something in a channel, or what a person has read of it. `entityId` is the channel. */
  'channel.updated',
]);
export type StreamEventType = z.infer<typeof StreamEventType>;

/**
 * SSE payload (the `data:` line, JSON). `seq` is a monotonically increasing per-process cursor,
 * also sent as the SSE `id`. Payloads carry ids, not full records: clients re-fetch what they
 * display, so the stream never becomes a second source of truth.
 */
export const StreamEvent = z.object({
  seq: z.number().int(),
  type: StreamEventType,
  projectId: ProjectId.nullable(),
  entityId: z.string().nullable(),
  at: Timestamp,
  /** Only with `chat.parts`. */
  data: z.unknown().optional(),
});
export type StreamEvent = z.infer<typeof StreamEvent>;
