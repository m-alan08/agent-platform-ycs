/**
 * (1.15.0) What every AI of a person knows: their instructions and a memory, and what every chat of a
 * project knows. The memory is for the person, their own AIs and the owner of the organization.
 */
import { z } from 'zod';
import { ChatFile } from './files';
import { ActorRef, DeveloperId, Timestamp, idOf } from './common';
import { LearnedLine } from './shared';

export const MAX_PERSON_INSTRUCTIONS = 5_000;
export const MAX_PROJECT_INSTRUCTIONS = 10_000;
export const MAX_MEMORY_TEXT = 300;
export const MAX_MEMORIES = 200;
/** What an answer is given of the memory, in characters. The newest comes first. */
export const MAX_MEMORY_GIVEN = 20_000;
/** What one answer may add to the memory. */
export const MAX_REMEMBER = 3;
/** All files of one project together. */
export const MAX_PROJECT_FILE_BYTES = 200_000_000;

export const Remembered = z.object({ id: idOf('memory'), text: z.string() });
export type Remembered = z.infer<typeof Remembered>;

export const PersonMemory = z.object({
  personId: DeveloperId,
  instructions: z.string(),
  /** Off: nothing is added by an AI, and none is given it. */
  on: z.boolean(),
  /** Teammates' AIs may ask theirs. Off: none is offered to them. Absent: the server is older. */
  questions: z.boolean().optional(),
  /** (1.17.0) Teammates whose questions need no click. Null for everybody but the person. */
  always: z
    .array(z.object({ id: DeveloperId, name: z.string() }))
    .nullable()
    .optional(),
  /** Newest first. */
  items: z.array(
    Remembered.extend({
      /** An AI added it. Else the person did. */
      byAi: z.boolean(),
      at: Timestamp,
    }),
  ),
});
export type PersonMemory = z.infer<typeof PersonMemory>;

export const UpdatePersonMemoryRequest = z.object({
  as: ActorRef,
  instructions: z.string().trim().max(MAX_PERSON_INSTRUCTIONS).optional(),
  on: z.boolean().optional(),
  questions: z.boolean().optional(),
  /** (1.17.0) This teammate's questions need a click again. */
  askAgain: DeveloperId.optional(),
});
export type UpdatePersonMemoryRequest = z.input<typeof UpdatePersonMemoryRequest>;

export const AddMemoryRequest = z.object({
  as: ActorRef,
  text: z.string().trim().min(1).max(MAX_MEMORY_TEXT),
});
export type AddMemoryRequest = z.input<typeof AddMemoryRequest>;

export const ProjectGuide = z.object({
  instructions: z.string(),
  /** Counts the changes of the instructions; 0 while there were none. */
  version: z.number().int(),
  files: z.array(ChatFile),
  /** What AIs proposed and people added, newest first. Kept apart from what people wrote. */
  learned: z.array(LearnedLine).optional(),
});
export type ProjectGuide = z.infer<typeof ProjectGuide>;

export const UpdateProjectGuideRequest = z.object({
  as: ActorRef,
  instructions: z.string().trim().max(MAX_PROJECT_INSTRUCTIONS),
  /** The version that was changed. Refused when somebody else was faster. */
  version: z.number().int().min(0),
});
export type UpdateProjectGuideRequest = z.input<typeof UpdateProjectGuideRequest>;

export const PERSON_ROUTES = {
  memory: 'GET /people/:personId/memory',
  update: 'PATCH /people/:personId/memory',
  add: 'POST /people/:personId/memory',
  forget: 'DELETE /people/:personId/memory/:memoryId?as=',
  guide: 'GET /projects/:project/guide',
  updateGuide: 'PUT /projects/:project/guide',
  addFile: 'PUT /projects/:project/files?as=&name=',
} as const;
