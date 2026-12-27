/**
 * What an answer means for its task, and what is on record about it. Until 1.21.0 every worker did
 * this with requests of its own; for an answer in a chat the server now does it with the answer.
 */
import type { TestOutcome } from './entities';
import type { RunOutput, RunWorkspaceResult } from './runtime';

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
