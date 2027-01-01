/**
 * Scheduled chats (additive): a person has one of their own messages sent later, once or again and
 * again, in one of their chats or as a new chat. It is their own decision to use their plan at that
 * time, and the message is sent as any other of theirs: limits, the owner's rules and a computer that
 * is off all hold for it. Only they see and change their schedules.
 */
import { z } from 'zod';
import { ActorRef, AgentId, DeveloperId, ProjectId, Timestamp, idOf } from './common';
import { ChatId, ChatText } from './chats';

export const ScheduleId = idOf('schedule');

/** So many schedules that still run can one person have. */
export const MAX_SCHEDULES = 20;
/** A repeating one stops after so many sends in a row that failed or found no AI with room. */
export const SCHEDULE_FAILURES = 3;

export const ScheduleRepeat = z.enum([
  'once',
  /** Every day at the time of day of `at`, in `timeZone`. */
  'daily',
  /** Monday to Friday. */
  'weekdays',
  /** On the day of the week of `at`. */
  'weekly',
]);
export type ScheduleRepeat = z.infer<typeof ScheduleRepeat>;

/** An IANA name, such as `Europe/Vienna`. */
export const TimeZone = z.string().min(1).max(64);

export const ChatSchedule = z.object({
  id: ScheduleId,
  ownerId: DeveloperId,
  projectId: ProjectId,
  /** The chat it is sent in. Absent: each send starts a new chat. */
  chatId: ChatId.optional(),
  /** Of that chat, as it was when the schedule was read. */
  chatTitle: z.string().optional(),
  /** For a new chat. Null: one without code. */
  repository: z.string().nullable(),
  text: z.string(),
  /** Absent: the server picks, as for any message. */
  agentId: AgentId.optional(),
  repeat: ScheduleRepeat,
  /** The first time, which also gives the time of day and the day of the week. */
  at: Timestamp,
  timeZone: TimeZone,
  /** When it is sent next. Null: never again. */
  nextAt: Timestamp.nullable(),
  paused: z.boolean().optional(),
  /** It stopped by itself after `SCHEDULE_FAILURES` failures in a row. Its person starts it again. */
  stopped: z.boolean().optional(),
  /** Sends in a row that failed or found no AI with room. */
  failures: z.number().int(),
  /** The newest send, or try. `reason`: why nothing was sent, in the server's words. */
  last: z
    .object({
      at: Timestamp,
      chatId: ChatId.optional(),
      reason: z.string().optional(),
    })
    .optional(),
  /**
   * Its newest send has no answer yet: nothing more is sent before it has one. `offline`: it waits
   * for its person's computer.
   */
  pending: z.object({ chatId: ChatId, offline: z.boolean().optional() }).optional(),
  createdAt: Timestamp,
});
export type ChatSchedule = z.infer<typeof ChatSchedule>;

export const CreateScheduleRequest = z
  .object({
    as: ActorRef,
    /** One of the caller's own chats. Without it: `project`, and `repository` for a chat with code. */
    chatId: ChatId.optional(),
    project: z.string().min(1).max(120).optional(),
    repository: z.string().min(1).max(120).optional(),
    text: ChatText.min(1),
    agentId: AgentId.optional(),
    repeat: ScheduleRepeat.default('once'),
    at: Timestamp,
    timeZone: TimeZone.default('UTC'),
  })
  .refine((m) => !!m.chatId !== !!m.project, {
    path: ['chatId'],
    message: 'give a chat, or a project for a new one',
  })
  .refine((m) => !m.chatId || !m.repository, {
    path: ['repository'],
    message: 'a chat has its repository already',
  });
export type CreateScheduleRequest = z.input<typeof CreateScheduleRequest>;

/** Pause it, or let it run again. Running again also ends `stopped` and counts anew. */
export const UpdateScheduleRequest = z.object({ as: ActorRef, paused: z.boolean() });
export type UpdateScheduleRequest = z.input<typeof UpdateScheduleRequest>;

export const ScheduleList = z.object({ schedules: z.array(ChatSchedule) });
export type ScheduleList = z.infer<typeof ScheduleList>;
