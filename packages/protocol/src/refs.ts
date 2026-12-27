/**
 * (1.21.0) What an AI names in its answer in a way that only its own app understands: a file on its
 * computer, or one of the marks of the ChatGPT app. The worker puts a link in its place that leads
 * nowhere (`[tea.pdf](ycs-ref:1)`), so an older screen still shows the name, and says beside the text
 * what it is.
 */
import { z } from 'zod';
import { ActorRef, AgentId, idOf } from './common';
import { ChatFile } from './files';

export const REF_SCHEME = 'ycs-ref:';
/** Of one part. More stay names. */
export const MAX_REFS = 100;

export const ChatRef = z.object({
  /** What stands after `ycs-ref:`. */
  id: z.string().regex(/^[1-9]\d{0,3}$/),
  /** `followup`: a next message that the AI proposes. `other`: a mark that is not known. */
  kind: z.enum(['file', 'git', 'comment', 'followup', 'other']),
  /** The file's name without its folder, what was done with git, or the title of a comment. */
  name: z.string().max(300),
  /** Of a comment: the name of the file that it is about. */
  about: z.string().max(300).optional(),
  /** The line that it means. */
  line: z.number().int().min(1).optional(),
  /** What a comment says, or the message that a proposal would send. */
  text: z.string().max(10_000).optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .optional(),
  /** The AI gives it to the person, and does not only mention it. */
  given: z.boolean().optional(),
  /**
   * Of a file. `coming`: on its way. `here`: see `file`. `ask`: only when the person wants it.
   * `gone`: no longer there. `changed`: a file of the repository that this answer changed.
   * `refused`: see `why`.
   */
  state: z.enum(['coming', 'here', 'ask', 'gone', 'changed', 'refused']).optional(),
  why: z.string().max(300).optional(),
  file: ChatFile.optional(),
});
export type ChatRef = z.infer<typeof ChatRef>;

/** The person whose chat it is wants a file that the AI only named (`state: 'ask'`). */
export const ShowRefRequest = z.object({
  as: ActorRef,
  runId: idOf('run'),
  partId: z.string().min(1).max(200),
  refId: ChatRef.shape.id,
});
export type ShowRefRequest = z.input<typeof ShowRefRequest>;

const PartId = z.string().min(1).max(200);
const RefPlace = z.object({ partId: PartId, refId: ChatRef.shape.id });
/** One of the files of one part: `<part>:<ref>`, as the upload of the file names them. */
export const RefKey = z.string().regex(/^.{1,200}:[1-9]\d{0,3}$/s);
export type RefKey = z.infer<typeof RefKey>;
export const RefKeys = z.array(RefKey).max(MAX_REFS);
export const refKey = (partId: string, refId: string): RefKey => `${partId}:${refId}`;
export const placeOfRef = (key: RefKey) => {
  const at = key.lastIndexOf(':');
  return { partId: key.slice(0, at), refId: key.slice(at + 1) };
};

/** From the worker: files that will not come, or only when the person asks. */
export const ReportRefsRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  /** That of the answer, also shortly after its end. Not needed for what the person asked for. */
  leaseToken: z.string().min(1).optional(),
  refs: z
    .array(
      RefPlace.extend({
        state: z.enum(['ask', 'gone', 'refused']),
        why: z.string().max(300).optional(),
      }),
    )
    .min(1)
    .max(MAX_REFS),
});
export type ReportRefsRequest = z.input<typeof ReportRefsRequest>;

/** A file that the person asked for, for the worker that knows where it is. */
export const ShowJob = RefPlace.extend({ runId: idOf('run'), chatId: z.string() });
export type ShowJob = z.infer<typeof ShowJob>;
/** For so long after the end of an answer its worker may still bring files of it. */
export const LATE_FILES_MS = 10 * 60_000;
