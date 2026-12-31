/**
 * What an answer means for its task, and what is on record about it. Until 1.21.0 every worker did
 * this with requests of its own; for an answer in a chat the server now does it with the answer.
 */
import type { ReviewFinding, ReviewVerdict, TestOutcome } from './entities';
import type { RunOutput, RunTestResult, RunWorkspaceResult } from './runtime';

/** Where the command says how many: with failures, or without any test, 0 is no pass either. */
export const testPassed = (t: RunTestResult | undefined): boolean =>
  !!t && t.exitCode === 0 && !t.failed && t.passed !== 0 && !t.timedOut && !t.modifiedFiles?.length;

/**
 * What a failing test said, without what differs from one run of it to the next: how long it took,
 * when it ran and where. Counts and values stay: three failures that became one is progress.
 */
const failure = (t: RunTestResult) =>
  [
    t.exitCode,
    !!t.timedOut,
    t.outputTail
      .replace(/run_[0-9A-Za-z]+/g, 'run')
      .replace(/ycs-test-\d+-\d+/g, 'tmp')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, 'time')
      .replace(/(duration(_ms)?\D{0,3})[\d.]+/gi, '$1#')
      .replace(/[\d.]+(?=\s*(ms|s|sec|seconds)\b)/g, '#')
      .replace(/\s+/g, ' ')
      .trim(),
  ].join('|');

/**
 * (1.26.0) Two failing runs of a test that say the same: the change between them did not move it.
 * More rounds of the same telling are not expected to either.
 */
export const sameTestFailure = (a: RunTestResult | undefined, b: RunTestResult | undefined) =>
  !!a && !!b && !testPassed(a) && !testPassed(b) && a.name === b.name && failure(a) === failure(b);

/**
 * (1.26.0) The verdict a review comes to when it is held to what it says itself. A reviewer that
 * approves while naming an acceptance criterion as not met has found a fault and called it none:
 * what counts is the fault, so the approval becomes a request for changes, with each such
 * criterion as a finding. Nothing else is changed.
 */
export function settledReview(review: NonNullable<RunOutput['review']>): {
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
} {
  const unmet = (review.criteria ?? []).filter((c) => !c.met);
  if (review.verdict !== 'approve' || !unmet.length)
    return { verdict: review.verdict, findings: review.findings };
  return {
    verdict: 'request_changes',
    findings: [
      ...unmet.map((c) => ({
        severity: 'major' as const,
        summary:
          `Acceptance criterion ${c.index} is not met${c.evidence.trim() ? `: ${c.evidence.trim()}` : ''}`.slice(
            0,
            2000,
          ),
      })),
      ...review.findings,
    ].slice(0, 100),
  };
}

export function workspaceProblem(w: RunWorkspaceResult, mayBeEmpty = false): string | undefined {
  if (w.scopeViolations.length)
    return `changes outside the declared scope (nothing committed): ${w.scopeViolations.slice(0, 5).join(', ')}${(w.scopeViolationsTotal ?? w.scopeViolations.length) > 5 ? ` and ${(w.scopeViolationsTotal ?? w.scopeViolations.length) - 5} more` : ''}`;
  if (w.changeLimitExceeded)
    return `too many changed files to accept (${w.changedFilesTotal ?? w.changedFiles.length}; nothing committed)`;
  if (!w.commit || w.commit === w.baseCommit)
    return mayBeEmpty ? undefined : 'no changes were made';
  if (w.test && w.test.exitCode !== 0)
    return `tests "${w.test.name}" failed (exit ${w.test.exitCode}${w.test.timedOut ? ', timed out' : ''})`;
  if (w.test?.failed)
    return `tests "${w.test.name}" failed (${w.test.failed} failed, although it ended with exit 0)`;
  if (w.test?.passed === 0) return `tests "${w.test.name}" ran no test`;
  if (w.test?.modifiedFiles?.length)
    return `tests "${w.test.name}" changed tracked files, so they did not test the commit: ${w.test.modifiedFiles.slice(0, 5).join(', ')}`;
  if (w.conflicts)
    return `conflicts with the current base in: ${w.conflicts.files.slice(0, 5).join(', ')}`;
  return undefined;
}

/** For implement runs the worker's observations decide, not the agent's claim of completion. */
export function taskAfter(
  output: RunOutput,
  workspace: RunWorkspaceResult | undefined,
  inChat: boolean,
): { target: 'completed' | 'blocked' | null; reason: string; problem?: string } {
  const problem = workspace ? workspaceProblem(workspace, inChat) : undefined;
  const target =
    problem || output.outcome === 'blocked'
      ? 'blocked'
      : output.outcome === 'completed'
        ? 'completed'
        : null;
  return { target, reason: problem ?? output.summary, ...(problem ? { problem } : {}) };
}

export interface RunEvidence {
  ref: string;
  kind: 'note' | 'commit' | 'test_run';
  summary: string;
  test?: TestOutcome;
}

/** Observed: the worker saw the provider run and exit. What the agent says it did is in the reply. */
export function evidenceAfter(
  runId: string,
  output: RunOutput,
  provider: string,
  workspace: RunWorkspaceResult | undefined,
): RunEvidence[] {
  const sim = provider === 'simulated' ? ' (SIMULATED, no model called)' : '';
  const files = output.filesChanged?.length
    ? `; files: ${output.filesChanged.slice(0, 5).join(', ')}`
    : '';
  const all: RunEvidence[] = [
    {
      ref: `run:${runId}`,
      kind: 'note',
      summary: `Managed run by ${provider}${sim}: ${output.outcome}${files}`,
    },
  ];
  if (workspace?.commit && workspace.commit !== workspace.baseCommit)
    all.push({
      ref: workspace.commit,
      kind: 'commit',
      summary: `Run ${runId}${sim} committed ${workspace.changedFiles.length} file(s) on ${workspace.branch}: ${workspace.changedFiles.slice(0, 4).join(', ')}`,
    });
  const t = workspace?.test;
  if (workspace && t)
    all.push({
      ref: `run:${runId}:test:${t.name}`,
      kind: 'test_run',
      summary: `"${t.name}" ${t.modifiedFiles?.length ? `is not valid evidence (exit ${t.exitCode}): it changed tracked files,` : t.exitCode === 0 ? 'passed' : `failed (exit ${t.exitCode}${t.timedOut ? ', timed out' : ''})`} on ${workspace.commit?.slice(0, 10)}${t.sandboxed ? ' (sandboxed)' : ' (NOT sandboxed)'}${t.passed === undefined ? '; counts not reported' : ''}${sim}`,
      test: {
        command: t.command,
        passed: t.passed ?? 0,
        failed: t.failed ?? (t.exitCode === 0 ? 0 : 1),
        skipped: 0,
        ...(t.passed === undefined && t.failed === undefined ? { uncounted: true as const } : {}),
        exitCode: t.exitCode,
        durationMs: t.durationMs,
        ...(workspace.commit ? { commit: workspace.commit } : {}),
        dirty: !!t.modifiedFiles?.length,
      },
    });
  return all.map((e) => ({ ...e, summary: e.summary.slice(0, 200) }));
}
