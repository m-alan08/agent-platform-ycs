'use client';

/**
 * Managed-run views and controls shared by the Runs page and the task detail. Every control calls a
 * real backend endpoint; nothing here simulates execution or approval. Labels keep four kinds of
 * record apart: automated actions, agent assertions, observed evidence and human decisions.
 */
import type { ActorRef, Run, Task, TaskDetail } from '@ycs/protocol';
import { useState } from 'react';
import { Actor, useDirectory } from './directory';
import { Badge, Button, Input, Label, Mono, Panel, Select, Textarea } from './ui';
import { api } from '@/lib/api';
import { humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

export const runTone = {
  awaiting_approval: 'warn',
  queued: 'neutral',
  running: 'accent',
  paused: 'warn',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
} as const;

export type RecordKind = 'automated' | 'worker' | 'agent' | 'observed' | 'human';
const KIND_LABEL: Record<RecordKind, string> = {
  automated: 'Automated',
  worker: 'Worker observation',
  agent: 'Agent assertion',
  observed: 'Observed evidence',
  human: 'Human decision',
};
const KIND_TONE = {
  automated: 'neutral',
  worker: 'ok',
  agent: 'warn',
  observed: 'ok',
  human: 'accent',
} as const;

export function KindBadge({ kind }: { kind: RecordKind }) {
  return <Badge tone={KIND_TONE[kind]}>{KIND_LABEL[kind]}</Badge>;
}

/** What a repository run was asked to do and what the worker observed afterwards. */
export function RunWorkspaceView({ run }: { run: Run }) {
  const w = run.workspace;
  const res = run.result?.workspace;
  const review = run.result?.output?.review;
  if (!w) return null;
  return (
    <div className="mt-3 space-y-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{humanize(run.mode ?? 'task')}</Badge>
        <span className="text-2xs text-faint">repository</span>
        <Mono>{w.repository}</Mono>
        {w.baseRef && (
          <>
            <span className="text-2xs text-faint">from</span>
            <Mono>{w.baseRef}</Mono>
          </>
        )}
        {w.commit && (
          <>
            <span className="text-2xs text-faint">commit</span>
            <Mono>{w.commit.slice(0, 10)}</Mono>
          </>
        )}
        {w.test && (
          <>
            <span className="text-2xs text-faint">tests</span>
            <Mono>{w.test}</Mono>
          </>
        )}
      </div>
      {w.scope && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-2xs text-faint">Declared scope:</span>
          {w.scope.map((p) => (
            <Mono key={p}>{p}</Mono>
          ))}
        </div>
      )}
      {(w.overlaps ?? []).map((o) => (
        <p key={o.taskId + (o.runId ?? '')} className="text-xs text-warn">
          Potential conflict: task <Mono>{o.taskId}</Mono>
          {o.runId ? (
            <>
              {' '}
              (run <Mono>{o.runId}</Mono>)
            </>
          ) : null}{' '}
          declared {o.paths.join(', ')}. Nothing has collided yet.
        </p>
      ))}
      {res && (
        <Panel className="space-y-1.5 p-3">
          <div className="flex items-center gap-2">
            <KindBadge kind="observed" />
            <span className="text-2xs text-faint">by the worker, after the agent finished</span>
          </div>
          <div>
            Branch <Mono>{res.branch ?? '—'}</Mono> · base{' '}
            <Mono>{res.baseCommit.slice(0, 10)}</Mono> · commit{' '}
            {res.commit ? (
              <Mono>{res.commit.slice(0, 10)}</Mono>
            ) : (
              <span className="text-warn">none</span>
            )}{' '}
            <span className="text-2xs text-faint">(local, never pushed)</span>
          </div>
          <div className="flex flex-wrap gap-1">
            <span className="text-2xs text-faint">Changed files:</span>
            {res.changedFiles.length === 0 && <span className="text-muted">none</span>}
            {res.changedFiles.map((f) => (
              <Mono key={f} className={res.scopeViolations.includes(f) ? 'text-bad' : ''}>
                {f}
                {res.scopeViolations.includes(f) ? ' (out of scope)' : ''}
              </Mono>
            ))}
          </div>
          {res.scopeViolations.length > 0 && (
            <p className="text-xs text-bad">
              Changes outside the declared scope: nothing was committed.
            </p>
          )}
          {res.test && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={res.test.exitCode === 0 ? 'ok' : 'bad'}>
                tests {res.test.name}:{' '}
                {res.test.exitCode === 0 ? 'passed' : `failed (exit ${res.test.exitCode})`}
              </Badge>
              {res.test.passed !== undefined && (
                <span className="text-xs text-muted">
                  {res.test.passed} passed, {res.test.failed ?? 0} failed
                </span>
              )}
              <Badge tone={res.test.sandboxed ? 'neutral' : 'warn'}>
                {res.test.sandboxed ? 'sandboxed' : 'not sandboxed'}
              </Badge>
              <Mono>{res.test.command}</Mono>
            </div>
          )}
          {res.conflicts && (
            <p className="text-xs text-bad">
              Would conflict with <Mono>{res.conflicts.tip.slice(0, 10)}</Mono> in{' '}
              {res.conflicts.files.join(', ')}
            </p>
          )}
          {res.mainCheckoutChanged && (
            <p className="text-xs text-muted">
              The owner&apos;s own checkout changed during the run (not by the worker).
            </p>
          )}
          {res.test && (
            <details>
              <summary className="cursor-pointer text-2xs text-faint">Test output (tail)</summary>
              <pre className="mt-1 max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap">
                {res.test.outputTail}
              </pre>
            </details>
          )}
          {res.diff && (
            <details>
              <summary className="cursor-pointer text-2xs text-faint">
                Diff ({res.diffStat.trim().split('\n').at(-1)})
                {res.diffTruncated ? ' — truncated' : ''}
              </summary>
              <pre className="mt-1 max-h-96 overflow-auto font-mono text-xs whitespace-pre">
                {res.diff}
              </pre>
            </details>
          )}
        </Panel>
      )}
      {review && (
        <Panel className="space-y-1.5 p-3">
          <div className="flex items-center gap-2">
            <KindBadge kind="agent" />
            <span className="text-2xs text-faint">reviewer&apos;s verdict</span>
            <Badge tone={review.verdict === 'approve' ? 'ok' : 'warn'}>
              {humanize(review.verdict)}
            </Badge>
          </div>
          <ul className="space-y-1 text-xs">
            {review.findings.map((f, i) => (
              <li key={i}>
                <Badge
                  tone={f.severity === 'blocker' || f.severity === 'major' ? 'bad' : 'neutral'}
                >
                  {f.severity}
                </Badge>{' '}
                {f.file && (
                  <Mono>
                    {f.file}
                    {f.line ? `:${f.line}` : ''}
                  </Mono>
                )}{' '}
                {f.summary}
              </li>
            ))}
            {review.findings.length === 0 && <li className="text-muted">No findings.</li>}
          </ul>
        </Panel>
      )}
    </div>
  );
}

/** Owner and requester controls that map one-to-one onto run endpoints. */
export function RunControls({ run, onError }: { run: Run; onError: (e: Error | null) => void }) {
  const { me } = useIdentity();
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const isOwner = me.id === run.ownerId;
  const isRequester = run.requestedBy.kind === 'human' && run.requestedBy.id === me.id;
  const open = !['succeeded', 'failed', 'cancelled'].includes(run.status);
  const act = async (what: 'approve' | 'cancel' | 'resume') => {
    setBusy(true);
    onError(null);
    try {
      const body = { as: { kind: 'human' as const, id: me.id }, via: 'dashboard' };
      if (what === 'approve') await api.approveRun(run.id, body);
      else if (what === 'cancel') await api.cancelRun(run.id, body);
      else await api.resumeRun(run.id, body);
    } catch (e) {
      onError(e as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 flex items-center justify-end gap-2">
      {run.status === 'awaiting_approval' && !isOwner && (
        <span className="text-2xs text-faint">Waiting for the agent owner&apos;s approval.</span>
      )}
      {isOwner && run.status === 'awaiting_approval' && (
        <Button size="sm" disabled={busy} onClick={() => void act('approve')}>
          {run.workspace ? 'Approve repository access and run' : 'Approve run'}
        </Button>
      )}
      {(isOwner || isRequester) && run.status === 'paused' && (
        <Button size="sm" disabled={busy} onClick={() => void act('resume')}>
          Resume
        </Button>
      )}
      {(isOwner || isRequester) && open && !run.cancelRequested && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('cancel')}>
          Cancel run
        </Button>
      )}
    </div>
  );
}

const MANAGED = 'managed_runs';

/** Ask a managed agent to implement the task in an allowlisted repository. */
export function RequestImplementation({ task, claimPaths }: { task: Task; claimPaths: string[] }) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const ctx = useResource(`ctx:${task.projectId}`, () => api.projectContext(task.projectId));
  const eligible = dir.agents.filter((a) => a.agent.capabilities.includes(MANAGED));
  const repos = ctx.data?.repositories ?? [];
  // Default to the assigned managed agent. Derived on every render: the directory loads after the
  // first render, so a useState initializer would miss it and show "Choose…".
  const [chosenAgent, setAgentId] = useState('');
  const agentId =
    chosenAgent ||
    (task.assignee?.kind === 'agent' && eligible.some((a) => a.agent.id === task.assignee!.id)
      ? task.assignee.id
      : '');
  const [repo, setRepo] = useState('');
  const [scope, setScope] = useState(claimPaths.join(', '));
  const [test, setTest] = useState('unit');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Run | null>(null);
  if (!me || ['completed', 'verified', 'cancelled'].includes(task.state)) return null;
  const repository = repo || repos[0]?.name || '';
  const agent = eligible.find((a) => a.agent.id === agentId);
  const submit = async () => {
    setError(null);
    try {
      const as = { kind: 'human' as const, id: me.id };
      const ref = { kind: 'agent' as const, id: agentId };
      if (task.assignee?.kind !== 'agent' || task.assignee.id !== agentId)
        await api.assignTask(task.id, { as, assignee: ref, via: 'dashboard' });
      const r = await api.createRun({
        as,
        taskId: task.id,
        agent: ref,
        mode: 'implement',
        workspace: {
          repository,
          scope: scope
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          ...(test.trim() ? { test: test.trim() } : {}),
        },
        via: 'dashboard',
      });
      setDone(r);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (eligible.length === 0)
    return (
      <p className="text-xs text-muted">
        No managed agents. An owner registers one with <Mono>ycs register … --managed</Mono> and
        runs <Mono>ycs worker</Mono> on their machine.
      </p>
    );
  return (
    <Panel className="space-y-2 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label>Managed agent</Label>
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Choose…</option>
            {eligible.map((a) => (
              <option key={a.agent.id} value={a.agent.id}>
                {a.agent.displayName}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Repository</Label>
          <Select value={repository} onChange={(e) => setRepo(e.target.value)}>
            {repos.map((r) => (
              <option key={r.id} value={r.name}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Declared scope (files, or directories ending in /)</Label>
          <Input
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            placeholder="src/pricing.js, test/"
          />
        </div>
        <div>
          <Label>Test command name (from the owner&apos;s allowlist)</Label>
          <Input value={test} onChange={(e) => setTest(e.target.value)} placeholder="unit" />
        </div>
      </div>
      <p className="text-2xs text-faint">
        Runs on the agent owner&apos;s machine, in its own worktree of a repository the owner
        allowlisted there. Changes outside the scope are rejected; the worker commits locally and
        never pushes.{' '}
        {agent && agent.agent.developerId !== me.id
          ? 'You are not this agent’s owner: the run waits for their approval.'
          : 'You own this agent: the run starts when its worker is running.'}
        {task.assignee?.kind !== 'agent' || task.assignee.id !== agentId
          ? ' Requesting assigns the task to this agent.'
          : ''}
      </p>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={!agentId || !repository || !scope.trim()}
          onClick={() => void submit()}
        >
          Request implementation run
        </Button>
        {done && (
          <span className="text-xs text-muted">
            Requested <Mono>{done.id}</Mono> ({humanize(done.status)})
          </span>
        )}
        {error && <span className="text-xs text-bad">{error}</span>}
      </div>
    </Panel>
  );
}

/** Ask someone other than the implementer to review the run's exact commit. */
/** The protocol's limit for `CreateReviewRequest.changedFiles`. */
const MAX_REVIEW_FILES = 200;

export function RequestReview({ run, task }: { run: Run; task: Task }) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const res = run.result?.workspace;
  const [reviewer, setReviewer] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  if (!me || run.mode !== 'implement' || !res?.commit || !run.workspace) return null;
  const candidates = dir.agents.filter((a) => a.agent.id !== run.agent.id);
  const total = res.changedFilesTotal ?? res.changedFiles.length;
  const submit = async () => {
    setError(null);
    try {
      const [kind, id] = reviewer.split(':') as ['agent' | 'human', string];
      const r = await api.createReview({
        project: task.projectId,
        as: { kind: 'human', id: me.id },
        reviewer: { kind, id } as ActorRef,
        taskId: task.id,
        repository: run.workspace!.repository,
        ...(res.branch ? { branch: res.branch } : {}),
        commit: res.commit!,
        changedFiles: res.changedFiles.slice(0, MAX_REVIEW_FILES),
        requirements:
          `Independent review of run ${run.id} (commit ${res.commit!.slice(0, 10)}) for: ${task.title}.` +
          (task.acceptanceCriteria?.length
            ? ` Check each acceptance criterion: ${task.acceptanceCriteria.join('; ')}.`
            : '') +
          (total > MAX_REVIEW_FILES
            ? ` The file list names the first ${MAX_REVIEW_FILES} of ${total} changed files; review the whole commit.`
            : ''),
        via: 'dashboard',
      });
      setSent(r.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
        <option value="">Independent reviewer…</option>
        {candidates.map((a) => (
          <option key={a.agent.id} value={`agent:${a.agent.id}`}>
            {a.agent.displayName}
            {a.agent.capabilities.includes(MANAGED) ? ' (managed: runs a review)' : ''}
          </option>
        ))}
        {dir.developers.map((d) => (
          <option key={d.id} value={`human:${d.id}`}>
            {d.displayName} (human)
          </option>
        ))}
      </Select>
      <Button size="sm" variant="ghost" disabled={!reviewer} onClick={() => void submit()}>
        Request review of {res.commit.slice(0, 10)}
      </Button>
      {sent && (
        <span className="text-xs text-muted">
          Review <Mono>{sent}</Mono> requested
        </span>
      )}
      {error && <span className="text-xs text-bad">{error}</span>}
    </div>
  );
}

/** Reject completed work: a human decision that sends the task back with a reason. */
export function SendBack({ task }: { task: Task }) {
  const { me } = useIdentity();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!me || task.state !== 'completed') return null;
  return (
    <div className="mt-2 space-y-1.5">
      <Textarea
        rows={2}
        maxLength={280 - `Rejected by ${me.displayName}: `.length}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why this is not accepted (sent to the assignee as the reason)"
      />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={!reason.trim()}
          onClick={async () => {
            setError(null);
            try {
              await api.updateTask(task.id, {
                as: { kind: 'human', id: me.id },
                state: 'in_progress',
                note: `Rejected by ${me.displayName}: ${reason.trim()}`.slice(0, 280),
                via: 'dashboard',
              });
              setReason('');
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Reject and send back
        </Button>
        {error && <span className="text-xs text-bad">{error}</span>}
      </div>
    </div>
  );
}

interface Step {
  at: string;
  kind: RecordKind;
  who?: ActorRef;
  text: string;
}

/** Every record about the task in time order, each labelled by what kind of record it is. */
export function Workflow({ detail, runs }: { detail: TaskDetail; runs: Run[] }) {
  const steps: Step[] = [];
  for (const h of detail.history)
    steps.push({
      at: h.at,
      // workerRunId is set by the backend only when a managed run was running for this agent and
      // task: the worker changed state from what it observed, not the agent asserting it.
      kind: h.workerRunId
        ? 'worker'
        : h.by.kind === 'human'
          ? 'human'
          : h.by.kind === 'agent'
            ? 'agent'
            : 'automated',
      who: h.by,
      text: `${h.from ? `${humanize(h.from)} → ` : 'created as '}${humanize(h.to)}${h.note ? ` — ${h.note}` : ''}${h.workerRunId ? ` (worker of run ${h.workerRunId.slice(-6)})` : ''}`,
    });
  for (const r of runs)
    for (const h of r.history) {
      const human = h.by?.startsWith('human:');
      steps.push({
        at: h.at,
        kind: human ? 'human' : 'automated',
        ...(human ? { who: { kind: 'human', id: h.by!.slice(6) } as ActorRef } : {}),
        text: `${humanize(r.mode ?? 'task')} run ${r.id.slice(-6)}: ${h.from ? `${humanize(h.from)} → ` : ''}${humanize(h.to)}${h.note ? ` — ${h.note}` : ''}`,
      });
    }
  for (const e of detail.evidence)
    steps.push({
      at: e.recordedAt,
      kind: e.provenance.source === 'observed' ? 'observed' : 'agent',
      who: e.provenance.reportedBy,
      text: `${humanize(e.kind)}: ${e.summary}`,
    });
  for (const rv of detail.reviews) {
    steps.push({
      at: rv.createdAt,
      kind:
        rv.requestedBy.kind === 'human'
          ? 'human'
          : rv.requestedBy.kind === 'agent'
            ? 'agent'
            : 'automated',
      who: rv.requestedBy,
      text: `review requested${rv.commit ? ` of ${rv.commit.slice(0, 10)}` : ''}`,
    });
    for (const x of rv.results)
      steps.push({
        at: x.createdAt,
        kind: 'agent',
        who: x.reviewer,
        text: `review verdict: ${humanize(x.verdict)} (${x.findings.length} finding${x.findings.length === 1 ? '' : 's'})`,
      });
  }
  for (const a of detail.approvals)
    steps.push({
      at: a.createdAt,
      kind: 'human',
      who: a.approvedBy,
      text: `approved${a.note ? ` — ${a.note}` : ''}`,
    });
  steps.sort((a, b) => a.at.localeCompare(b.at));
  return (
    <ol className="space-y-1.5 border-l border-line pl-4">
      {steps.map((s, i) => (
        <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="w-16 shrink-0 text-faint">{relTime(s.at)}</span>
          <KindBadge kind={s.kind} />
          {s.who && <Actor actor={s.who} link={false} />}
          <span className="text-muted">{s.text}</span>
        </li>
      ))}
    </ol>
  );
}
