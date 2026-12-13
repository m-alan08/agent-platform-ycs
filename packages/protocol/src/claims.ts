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
  paths: ListOf(ClaimPath, 50),
  createdAt: Timestamp,
  releasedAt: Timestamp.optional(),
  releaseReason: ShortText.optional(),
});
export type WorkClaim = z.infer<typeof WorkClaim>;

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
} as const;

// ---------------------------------------------------------------------------
// Pure helpers shared by the backend and coordination signals
// ---------------------------------------------------------------------------

export const normalizeClaimPath = (p: string) =>
  p
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/');

/** Equal paths, or one is a directory prefix (ending in "/") of the other. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = normalizeClaimPath(a);
  const y = normalizeClaimPath(b);
  if (x === y) return true;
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
