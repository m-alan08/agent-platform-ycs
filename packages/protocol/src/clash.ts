/**
 * (1.20.0) Which lines of which files an AI has changed so far, without the lines themselves: enough to
 * say for certain that two people's work cannot be merged, while both still work.
 */
import { z } from 'zod';
import { ActorRef, AgentId, RepoPath, Timestamp, idOf } from './common';

/** Where it was in the file before, how many lines were there, and what stands for the new ones. */
const Hunk = z.tuple([
  z.number().int().min(0),
  z.number().int().min(0),
  z.string().regex(/^[0-9a-f]{0,16}$/),
]);
export const WorkFile = z.object({
  path: RepoPath,
  /** The contents that both have to start from to be compared, as git names them. Null: a new file. */
  from: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .nullable(),
  gone: z.boolean().optional(),
  /** Absent: it is no text, or too long. */
  hunks: z.array(Hunk).max(200).optional(),
  /** Lines added and taken away. */
  lines: z.number().int().min(0),
});
export type WorkFile = z.infer<typeof WorkFile>;

/** As git merges: changes that touch each other clash, also when no line is between them. */
const touch = (a: [number, number, string], b: [number, number, string]) =>
  a[0] <= b[0] + b[1] && b[0] <= a[0] + a[1] && (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]);

/** The files that git cannot merge. Where that is not certain, a file is left out. */
export function certainClashes(a: readonly WorkFile[], b: readonly WorkFile[]): string[] {
  const theirs = new Map(b.map((f) => [f.path, f]));
  return a.flatMap((x) => {
    const y = theirs.get(x.path);
    // From two states of the file: only a merge could tell.
    if (!y || x.from !== y.from || (x.gone && y.gone)) return [];
    if (x.gone || y.gone) {
      // Maybe it was only moved, and git follows it to its new place.
      const [gone, kept] = x.gone ? [a, y] : [b, x];
      return kept.lines && !gone.some((f) => f.from === null) ? [x.path] : [];
    }
    if (!x.hunks || !y.hunks) return [];
    if (x.from === null) return JSON.stringify(x.hunks) === JSON.stringify(y.hunks) ? [] : [x.path];
    return x.hunks.some((h) => y.hunks!.some((o) => touch(h, o))) ? [x.path] : [];
  });
}

export const ReportWorkRequest = z.object({
  as: z.object({ kind: z.literal('agent'), id: AgentId }),
  leaseToken: z.string().min(1),
  /** Everything that this chat has changed since it left the main branch. */
  files: z.array(WorkFile).max(500),
});
export type ReportWorkRequest = z.input<typeof ReportWorkRequest>;
export interface ReportWorkResponse {
  /** Save what there is, and end the run with `overlap`. Its person is asked. */
  pause: boolean;
}

export const OverlapChoice = z.enum(['go_on', 'leave', 'split']);
export type OverlapChoice = z.infer<typeof OverlapChoice>;
export const AnswerOverlapRequest = z.object({ as: ActorRef, choice: OverlapChoice });
export type AnswerOverlapRequest = z.input<typeof AnswerOverlapRequest>;

/** An AI waits for its person, because a teammate's AI changed the same lines, and more of them. */
export const ChatPause = z.object({
  chatId: idOf('chat'),
  title: z.string(),
  ownerName: z.string(),
  files: z.array(z.string()),
  /** Then it goes on by itself. */
  until: Timestamp,
});
export type ChatPause = z.infer<typeof ChatPause>;
export const OVERLAP_WAIT_MS = 10 * 60_000;
