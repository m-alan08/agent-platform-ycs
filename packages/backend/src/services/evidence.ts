/**
 * Consistency of a worker's workspace evidence (1.9.2, server-side only).
 *
 * The worker reports what it checked: the changed paths (listed up to 500), their total, the
 * scope violations and the protected-path check over the complete change set. A worker holding a
 * lease could report numbers that do not agree with each other (500 listed paths and a total of 1,
 * say) so that a partial check looks complete. The server refuses any report whose parts
 * contradict each other, and rechecks scope and protected paths on every path it can see.
 *
 * This cannot detect a self-consistent lie: the server never sees the repository. That residual
 * risk is closed by the person approving the exact reviewed commit (docs/autonomy.md).
 */
import {
  WHOLE_REPOSITORY,
  normalizeClaimPath,
  protectedMatches,
  type RunWorkspaceResult,
} from '@ycs/protocol';

/** The protocol's bound on listed paths (`ListOf(RepoPath, 500)`). */
export const REPORT_MAX_FILES = 500;
/** The worker refuses to commit above this many changed paths (`MAX_CHANGED_FILES`). */
export const MAX_COMMITTED_FILES = 2000;
/** The protocol's bound on listed protected hits. */
const HITS_MAX = 100;

/** Same rule as the worker's `inScope` (client runtime/repo.ts); a test keeps the two in step. */
export function pathInScope(file: string, scope: readonly string[]): boolean {
  const f = normalizeClaimPath(file);
  return scope.some((s) => {
    const p = normalizeClaimPath(s);
    return p === WHOLE_REPOSITORY || (p.endsWith('/') ? f.startsWith(p) : f === p);
  });
}

const dupes = (xs: readonly string[]) => new Set(xs).size !== xs.length;

/**
 * Why this evidence cannot be trusted, or null when its parts agree. `scope` and `protectedPaths`
 * are the server's own copies from the run, never the worker's.
 */
export function workspaceEvidenceProblem(
  ws: RunWorkspaceResult,
  run: { scope?: readonly string[]; protectedPaths?: readonly string[] },
): string | null {
  const listed = ws.changedFiles.length;
  if (dupes(ws.changedFiles)) return 'changedFiles lists a path twice';
  if (ws.changedFilesTotal !== undefined) {
    if (ws.changedFilesTotal <= listed)
      return `changedFilesTotal (${ws.changedFilesTotal}) must exceed the ${listed} listed paths`;
    if (listed !== REPORT_MAX_FILES)
      return `a partial changedFiles list must hold exactly ${REPORT_MAX_FILES} paths, not ${listed}`;
  }
  const total = ws.changedFilesTotal ?? listed;
  const complete = ws.changedFilesTotal === undefined;

  // Scope violations: a subset of the changed paths, counted the same way.
  const vListed = ws.scopeViolations.length;
  if (dupes(ws.scopeViolations)) return 'scopeViolations lists a path twice';
  if (ws.scopeViolationsTotal !== undefined) {
    if (ws.scopeViolationsTotal <= vListed)
      return `scopeViolationsTotal (${ws.scopeViolationsTotal}) must exceed the ${vListed} listed violations`;
    if (vListed !== REPORT_MAX_FILES)
      return `a partial scopeViolations list must hold exactly ${REPORT_MAX_FILES} paths`;
  }
  const vTotal = ws.scopeViolationsTotal ?? vListed;
  if (vTotal > total) return `${vTotal} scope violations among ${total} changed paths`;
  if (complete) {
    const changed = new Set(ws.changedFiles);
    if (ws.scopeViolations.some((f) => !changed.has(f)))
      return 'a scope violation is not among the changed paths';
  }

  // The protected-path check covers exactly the changed paths, and its hits are real hits.
  const check = ws.protectedCheck;
  if (check) {
    if (check.checked !== total)
      return `the protected-path check covered ${check.checked} of ${total} changed paths`;
    if (check.hitsTotal > check.checked)
      return `${check.hitsTotal} protected hits among ${check.checked} checked paths`;
    if (check.hits.length !== Math.min(check.hitsTotal, HITS_MAX))
      return `the protected-path check lists ${check.hits.length} of ${check.hitsTotal} hits`;
    if (dupes(check.hits)) return 'the protected-path check lists a hit twice';
    if (run.protectedPaths) {
      if (protectedMatches(check.hits, run.protectedPaths).length !== check.hits.length)
        return 'the protected-path check lists a path that is not protected';
      // The listed paths are the first of the complete list, so their hits are the first hits.
      const seen = protectedMatches(ws.changedFiles, run.protectedPaths);
      if (seen.length > check.hitsTotal)
        return `the listed paths hold ${seen.length} protected hits; the check counted ${check.hitsTotal}`;
      const hits = new Set(check.hits);
      if (seen.slice(0, HITS_MAX).some((f) => !hits.has(f)))
        return 'a protected path among the listed changes is missing from the check';
    }
    if (complete && check.hits.some((f) => !ws.changedFiles.includes(f)))
      return 'a protected hit is not among the changed paths';
  }

  // A commit means the worker found nothing to refuse; the server checks what it can see.
  if (ws.commit) {
    // Nothing is left of what was saved before. Then there is nothing to show either.
    if (total === 0 && (ws.diffStat || ws.diff)) return 'a commit with no changed paths';
    if (total > MAX_COMMITTED_FILES || ws.changeLimitExceeded)
      return `a commit of ${total} changed paths (the limit is ${MAX_COMMITTED_FILES})`;
    if (vTotal > 0) return 'a commit despite scope violations';
    if (run.protectedPaths?.length) {
      if (!check) return 'a commit without the protected-path check';
      if (check.hitsTotal > 0) return 'a commit despite protected-path hits';
    }
    if (run.scope) {
      const out = ws.changedFiles.filter((f) => !pathInScope(f, run.scope!));
      if (out.length)
        return `a commit with changes outside the run's scope: ${out.slice(0, 5).join(', ')}`;
    }
  }
  return null;
}
