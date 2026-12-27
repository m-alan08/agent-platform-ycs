/**
 * Work claims (protocol 1.3.0): the owner of a task declares what it is about to implement and
 * which repository paths it expects to change, *before* working. Claims make potential overlap
 * visible early. They never lock files or block anyone, and never authorize discarding or
 * overwriting another participant's work.
 */
import { z } from 'zod';
import {
  ActorRef,
  idOf,
  ListOf,
  ProjectId,
  RepoPath,
  SchemaVersion,
  ShortText,
  TaskId,
  Timestamp,
  Title,
} from './common';
import { Task } from './entities';

export const ClaimId = idOf('claim');

/** A repository-relative file ("packages/client/src/cli.ts") or directory prefix ending in "/". */
export const ClaimPath = RepoPath.refine(
  (p) => !/[*?[\]{}]/.test(p),
  'globs are not supported; use a directory ending in "/"',
);

export const WorkClaim = z.object({
  schemaVersion: SchemaVersion,
  id: ClaimId,
  projectId: ProjectId,
  taskId: TaskId,
  owner: ActorRef,
  /** What the owner is about to implement, in one line. */
  intent: ShortText,
  paths: ListOf(RepoPath, 500),
  /** (1.20.0) The server keeps it for this chat, from the files its AI was seen to change. */
  chatId: idOf('chat').optional(),
  /** (1.20.0) Where the paths are. Absent: somewhere in the project. */
  repository: z.string().max(120).optional(),
  createdAt: Timestamp,
  releasedAt: Timestamp.optional(),
  releaseReason: ShortText.optional(),
  /**
   * Overlaps the owners talked through and recorded (1.4.0). A recorded agreement silences the
   * overlap warning for that pair of tasks; observed edits are still reported.
   */
  coordinated: ListOf(
    z.object({ taskId: TaskId, by: ActorRef, note: ShortText.min(1), at: Timestamp }),
    50,
  ).optional(),
});
export type WorkClaim = z.infer<typeof WorkClaim>;

/** Record that an overlap with another task was discussed and agreed (1.4.0). Either owner may. */
export const CoordinateClaimRequest = z.object({
  as: ActorRef,
  withTask: TaskId,
  /** What was agreed, e.g. "I own collector/, they own cli.ts; examples/ split by file". */
  note: ShortText.pipe(z.string().min(1)),
  via: z.string().max(64).optional(),
});
export type CoordinateClaimRequest = z.infer<typeof CoordinateClaimRequest>;

/**
 * Explicit ownership transfer (1.4.0). Allowed for the current assignee, the task's creator, or a
 * human. Anyone else asks the owner first (a `question` message). The new owner is notified with
 * an acknowledgement request; the previous owner is told if someone else made the transfer.
 */
export const TransferTaskRequest = z.object({
  as: ActorRef,
  to: ActorRef,
  note: ShortText.pipe(z.string().min(1)),
  /** Carry the declared scope over to the new owner (default). Otherwise they declare their own. */
  keepScope: z.boolean().default(true),
  via: z.string().max(64).optional(),
});
export type TransferTaskRequest = z.input<typeof TransferTaskRequest>;

export const ClaimRequest = z.object({
  as: ActorRef,
  intent: ShortText.pipe(z.string().min(1)),
  paths: ListOf(ClaimPath, 50).min(1),
  via: z.string().max(64).optional(),
});
export type ClaimRequest = z.infer<typeof ClaimRequest>;

export const ReleaseClaimRequest = z.object({
  as: ActorRef,
  reason: ShortText.optional(),
  via: z.string().max(64).optional(),
});
export type ReleaseClaimRequest = z.infer<typeof ReleaseClaimRequest>;

/**
 * Why another open task looks related. "scope_overlap": declared paths intersect (potential
 * overlap, nothing has collided yet). "similar_title": shared distinctive terms (a hint only).
 */
export const RelatedTask = z.object({
  task: Task,
  owner: ActorRef.nullable(),
  reasons: ListOf(z.enum(['scope_overlap', 'similar_title']), 2),
  overlapPaths: ListOf(z.string().max(400), 50),
  sharedTerms: ListOf(z.string().max(60), 20),
  claim: WorkClaim.nullable(),
  /** The owner's latest recorded activity in the project (1.4.0); old means possibly abandoned. */
  ownerLastActiveAt: Timestamp.nullable().optional(),
  /** The two owners already recorded an agreement about this overlap (1.4.0). */
  coordinated: z.boolean().optional(),
});
export type RelatedTask = z.infer<typeof RelatedTask>;

export const ClaimResponse = z.object({
  claim: WorkClaim,
  /** Open tasks of *other* owners whose claims intersect: potential overlap, not a conflict. */
  overlaps: z.array(RelatedTask),
  /** Other open tasks that look similar by title. */
  related: z.array(RelatedTask),
  /** Owners notified about the overlap (one system message each, ack requested). */
  notified: z.array(ActorRef),
  /**
   * Owners not notified again because they already know (1.4.0): their overlap was notified for
   * the claim this one replaces, or was recorded as coordinated.
   */
  suppressed: z.array(ActorRef).optional(),
});
export type ClaimResponse = z.infer<typeof ClaimResponse>;

export const RelatedTasksQuery = z.object({
  project: z.string().min(1).max(120),
  title: Title.optional(),
  paths: ListOf(ClaimPath, 50).optional(),
  excludeTaskId: TaskId.optional(),
});
export type RelatedTasksQuery = z.infer<typeof RelatedTasksQuery>;

export const CLAIM_ROUTES = {
  claim: 'POST /tasks/:taskId/claim',
  release: 'POST /tasks/:taskId/claim/release',
  list: 'GET /claims?project=&active=',
  related: 'GET /tasks/related?project=&title=&paths=a,b',
  coordinate: 'POST /tasks/:taskId/claim/coordinate',
  transfer: 'POST /tasks/:taskId/transfer',
} as const;

/** No recorded activity for this long makes a claim or in-progress task look abandoned. */
export const INACTIVE_OWNER_MS = 2 * 60 * 60_000;

// ---------------------------------------------------------------------------
// Pure helpers shared by the backend and coordination signals
// ---------------------------------------------------------------------------

/** (1.12.0) The scope of a chat: every file of the repository. */
export const WHOLE_REPOSITORY = './';

export const normalizeClaimPath = (p: string) => {
  const s = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  return s === WHOLE_REPOSITORY ? s : s.replace(/^\.\//, '');
};

/** Equal paths, or one is a directory prefix (ending in "/") of the other. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = normalizeClaimPath(a);
  const y = normalizeClaimPath(b);
  if (x === y || x === WHOLE_REPOSITORY || y === WHOLE_REPOSITORY) return true;
  if (x.endsWith('/') && y.startsWith(x)) return true;
  if (y.endsWith('/') && x.startsWith(y)) return true;
  return false;
}

/** The more specific side of each intersecting pair, de-duplicated. */
export function overlappingPaths(a: readonly string[], b: readonly string[]): string[] {
  const out = new Set<string>();
  for (const x of a)
    for (const y of b)
      if (pathsOverlap(x, y)) out.add(normalizeClaimPath(x.length >= y.length ? x : y));
  return [...out].sort();
}

/** Does any claimed path cover this concrete file path? */
export const claimCovers = (claimPaths: readonly string[], file: string) =>
  claimPaths.some((p) => pathsOverlap(p, file));

/** Do both name the same place? The same path in two repositories is not the same file. */
export const samePlace = (a: Pick<WorkClaim, 'repository'>, b: Pick<WorkClaim, 'repository'>) =>
  !a.repository || !b.repository || a.repository === b.repository;

const STOP = new Set(
  'the and for with from into onto that this then than when what which have has add adds added make makes use uses using new fix fixes support supports update updates implement task work agent agents ycs'.split(
    ' ',
  ),
);

/** Distinctive lowercase terms (4+ letters, not stopwords) for cheap similarity hints. */
export function titleTerms(text: string): string[] {
  const words = (text.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).map((t) =>
    t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t,
  );
  return [...new Set(words.filter((t) => !STOP.has(t)))];
}

/** What people write in a message to an AI whatever it is about. */
const SAID_ANYWAY = new Set(
  'please could would should can want need like let lets change changes changed code file page button create build built write show look help better little also just some more less there here their them they your our ours every each after before where while because first second next sure test tests testing issue error problem broken work working works site website project repo repository thing something small simple quick remove delete rename refactor improve clean move look looks still about again only same other another without between'.split(
    ' ',
  ),
);

/**
 * (1.20.0) Do two messages to an AI seem to ask for the same thing? Two or more words that say what
 * it is about, and at least half of those of the shorter one. A hint, never more.
 */
export function soundsAlike(a: string, b: string): boolean {
  const [x, y] = [a, b].map((t) => titleTerms(t).filter((w) => !SAID_ANYWAY.has(w))) as [
    string[],
    string[],
  ];
  const shared = x.filter((w) => y.includes(w)).length;
  return shared >= 2 && shared * 2 >= Math.min(x.length, y.length);
}
