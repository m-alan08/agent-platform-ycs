'use client';

/**
 * Managed-run views and controls shared by the Runs page and the task detail. Every control calls a
 * real backend endpoint; nothing here simulates execution or approval. Labels keep four kinds of
 * record apart: automated actions, agent assertions, observed evidence and human decisions.
 */
import { lastUsed, preselect, rememberLast } from '@/lib/last';
import { Field } from './field';
import { pathsProblem, splitPaths } from '@/lib/tidy';
import type { ActorRef, Run, Task, TaskDetail } from '@ycs/protocol';
import { useState } from 'react';
import { Actor, useDirectory } from './directory';
import { StandingMark } from './standing';
import { ActionButton, Button, Badge, Input, Label, Mono, Select, Textarea, LastUsed } from './ui';
import { api } from '@/lib/api';
import { humanize, label, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { type RecordKind, actorRecord, evidenceRecord, testVerdict } from '@/lib/records';
import { type Standing, inkOf } from '@/lib/states';

export const runTone = {
  awaiting_approval: 'warn',
  queued: 'neutral',
  running: 'accent',
  paused: 'warn',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
} as const;

/** How a run stands, in the marks of a chat. Null when it is over and nothing went wrong. */
export function runStanding(r: Run): Standing | null {
  if (r.status === 'running') return 'working';
  if (r.status === 'queued') return 'waiting';
  if (r.status === 'awaiting_approval') return 'needs';
  // With a time, it goes on by itself.
  if (r.status === 'paused') return r.pause?.until ? 'waiting' : 'needs';
  return r.status === 'failed' ? 'failed' : null;
}

/**
 * The mark and the one word of a run. A run that went well says nothing, unless `always`: in a
 * list its time stands there.
 */
export function RunState({
  run,
  mine = false,
  always = false,
}: {
  run: Run;
  /** This person is the one who has to approve it. */
  mine?: boolean;
  always?: boolean;
}) {
  const ai = useDirectory().get(run.agent);
  const standing = runStanding(run);
  if (run.status === 'succeeded' && !always) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {standing && <StandingMark standing={standing} ink={inkOf(ai)} label="" />}
      <Badge tone={runTone[run.status]}>
        {mine && run.status === 'awaiting_approval' ? 'Needs your approval' : label(run.status)}
      </Badge>
    </span>
  );
}

const KIND_LABEL: Record<RecordKind, string> = {
  automated: 'Automatic',
  worker: 'Seen by worker',
  agent: 'Agent says',
  observed: 'Observed',
  human: 'Person',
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
  const facts: Array<[string, string | undefined]> = [
    ['Repository', w.repository],
    ['From', w.baseRef],
    ['Commit', w.commit?.slice(0, 10)],
    ['May change', w.scope?.join(', ')],
    ['Tests', w.test],
  ];
  return (
    <div className="space-y-3 text-ui">
      <dl className="space-y-1 text-xs">
        {facts.map(
          ([k, v]) =>
            v && (
              <div key={k} className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">{k}</dt>
                <dd className="min-w-0 font-mono break-all">{v}</dd>
              </div>
            ),
        )}
      </dl>
      {(w.overlaps ?? []).map((o) => (
        <p key={o.taskId + (o.runId ?? '')} className="text-xs text-warn">
          May overlap with{' '}
          <a href={`/tasks?id=${o.taskId}`} className="underline">
            another task
          </a>
          : {o.paths.join(', ')}
        </p>
      ))}
      {res && (
        <div className="space-y-1.5 border-t border-line pt-3">
          <div className="flex items-center gap-2">
            <KindBadge kind="observed" />
          </div>
          <div>
            Commit{' '}
            {res.commit ? (
              <Mono>{res.commit.slice(0, 10)}</Mono>
            ) : (
              <span className="text-warn">none</span>
            )}{' '}
            on <Mono className="break-all">{res.branch ?? 'no branch'}</Mono>, not pushed
          </div>
          <div className="flex flex-wrap gap-1">
            Changed:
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
              It changed files it may not change. Nothing was committed.
            </p>
          )}
          {res.test && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={testVerdict(res.test).tone}>
                tests {res.test.name}: {testVerdict(res.test).label}
              </Badge>
              {res.test.passed !== undefined && (
                <span className="text-xs text-muted">
                  {res.test.passed} passed, {res.test.failed ?? 0} failed
                </span>
              )}
              {!res.test.sandboxed && <Badge tone="warn">not sandboxed</Badge>}
            </div>
          )}
          {!!res.test?.modifiedFiles?.length && (
            <p className="text-xs text-warn">
              The tests changed files, so they do not cover this commit:{' '}
              <Mono>{res.test.modifiedFiles.join(', ')}</Mono>
            </p>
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
              <summary className="cursor-pointer text-xs text-muted">Test output</summary>
              <pre className="mt-1 max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap">
                {res.test.outputTail}
              </pre>
            </details>
          )}
          {res.diff && (
            <details>
              <summary className="cursor-pointer text-xs text-muted">
                Changes
                {res.diffTruncated ? ' (shortened)' : ''}
              </summary>
              <pre className="mt-1 max-h-96 overflow-auto font-mono text-xs whitespace-pre">
                {res.diff}
              </pre>
            </details>
          )}
        </div>
      )}
      {review && (
        <div className="space-y-1.5 border-t border-line pt-3">
          <div className="flex items-center gap-2">
            <KindBadge kind="agent" />
            <Badge tone={review.verdict === 'approve' ? 'ok' : 'warn'}>
              {label(review.verdict)}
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
        </div>
      )}
    </div>
  );
}

/** Owner and requester controls that map one-to-one onto run endpoints. */
export function RunControls({ run, onError }: { run: Run; onError: (e: Error | null) => void }) {
  const { me } = useIdentity();
  const owner = useDirectory().developers.find((d) => d.id === run.ownerId)?.displayName;
  if (!me) return null;
  const isOwner = me.id === run.ownerId;
  const isRequester = run.requestedBy.kind === 'human' && run.requestedBy.id === me.id;
  const open = !['succeeded', 'failed', 'cancelled'].includes(run.status);
  const act = async (what: 'approve' | 'cancel' | 'resume') => {
    onError(null);
    const body = { as: { kind: 'human' as const, id: me.id }, via: 'dashboard' };
    if (what === 'approve') await api.approveRun(run.id, body);
    else if (what === 'cancel') await api.cancelRun(run.id, body);
    else await api.resumeRun(run.id, body);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {run.status === 'awaiting_approval' && !isOwner && (
        <span className="text-xs text-muted">
          Waiting for {owner ?? 'the agent’s owner'} to approve.
        </span>
      )}
      {isOwner && run.status === 'awaiting_approval' && (
        <ActionButton
          variant="primary"
          action={() => act('approve')}
          onFail={onError}
          pendingLabel="Approving…"
          doneLabel="Approved"
        >
          {run.workspace ? 'Approve run and repository access' : 'Approve run'}
        </ActionButton>
      )}
      {(isOwner || isRequester) && run.status === 'paused' && (
        <ActionButton
          size="sm"
          action={() => act('resume')}
          onFail={onError}
          pendingLabel="Resuming…"
          doneLabel="Resumed"
        >
          Resume
        </ActionButton>
      )}
      {(isOwner || isRequester) && open && !run.cancelRequested && (
        <ActionButton
          size="sm"
          variant="ghost"
          action={() => act('cancel')}
          onFail={onError}
          pendingLabel="Cancelling…"
          doneLabel="Cancelled"
        >
          Cancel run
        </ActionButton>
      )}
    </div>
  );
}

const MANAGED = 'managed_runs';

/** Agents that work through a worker on their owner's machine. */
export const useManagedAgents = () =>
  useDirectory().agents.filter((a) => a.agent.capabilities.includes(MANAGED));

/** Ask a managed agent to implement the task in an allowlisted repository. */
export function RequestImplementation({ task, claimPaths }: { task: Task; claimPaths: string[] }) {
  const { me } = useIdentity();
  const eligible = useManagedAgents();
  const ctx = useResource(`ctx:${task.projectId}`, () => api.projectContext(task.projectId));
  const repos = ctx.data?.repositories ?? [];
  // Default to the assigned managed agent. Derived on every render: the directory loads after the
  // first render, so a useState initializer would miss it and show "Choose…".
  const [chosenAgent, setAgentId] = useState('');
  const assigned =
    task.assignee?.kind === 'agent' && eligible.some((a) => a.agent.id === task.assignee!.id)
      ? task.assignee.id
      : '';
  // Only an AI of their own: another one's costs somebody else and waits for them.
  const own = preselect(
    eligible.filter((a) => a.agent.developerId === me?.id).map((a) => a.agent.id),
    lastUsed(me?.id, 'run-agent'),
  );
  const agentId = chosenAgent || assigned || own.value;
  const [repo, setRepo] = useState('');
  const [scope, setScope] = useState(claimPaths.join(', '));
  const [test, setTest] = useState('unit');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Run | null>(null);
  if (!me || ['completed', 'verified', 'cancelled'].includes(task.state)) return null;
  const before = preselect(
    repos.map((r) => r.name),
    lastUsed(me.id, `repo:${task.projectId}`),
  );
  const repository = repo || before.value || repos[0]?.name || '';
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
          scope: splitPaths(scope),
          ...(test.trim() ? { test: test.trim() } : {}),
        },
        via: 'dashboard',
      });
      setDone(r);
      rememberLast(me.id, 'run-agent', agentId);
      rememberLast(me.id, `repo:${task.projectId}`, repository);
      rememberLast(me.id, `test:${task.projectId}`, test.trim());
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };
  if (eligible.length === 0) return null;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <Label htmlFor="run-agent">Agent</Label>{' '}
          <LastUsed shown={own.last && agentId === own.value} />
          <Select id="run-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Choose…</option>
            {eligible.map((a) => (
              <option key={a.agent.id} value={a.agent.id}>
                {a.agent.displayName}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="run-repo">Repository</Label>{' '}
          <LastUsed shown={before.last && repos.length > 1 && repository === before.value} />
          <Select id="run-repo" value={repository} onChange={(e) => setRepo(e.target.value)}>
            {repos.map((r) => (
              <option key={r.id} value={r.name}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="run-scope">May change</Label>
          <Field
            value={scope}
            tidy={(v) => splitPaths(v).join(', ')}
            onTidy={setScope}
            problem={pathsProblem}
          >
            {(f) => (
              <Input
                {...f}
                id="run-scope"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                placeholder="src/pricing.js, test/"
              />
            )}
          </Field>
          {/* Files this AI touched lately, so that nobody has to remember their names. */}
          {(agent?.recentFiles ?? [])
            .filter((f) => !splitPaths(scope).includes(f))
            .slice(0, 4)
            .map((f) => (
              <Button
                key={f}
                size="sm"
                variant="ghost"
                className="max-w-full"
                aria-label={`Add ${f}`}
                onClick={() => setScope([...splitPaths(scope), f].join(', '))}
              >
                <span aria-hidden>+</span> <span className="truncate">{f}</span>
              </Button>
            ))}
        </div>
        <div>
          <Label htmlFor="run-test">Tests</Label>
          <Input
            id="run-test"
            value={test}
            onChange={(e) => setTest(e.target.value)}
            placeholder="unit"
            list="run-tests"
          />
          {/* What was run here before, to pick rather than remember. */}
          <datalist id="run-tests">
            {[...new Set(['unit', lastUsed(me.id, `test:${task.projectId}`) ?? 'unit'])].map(
              (t) => (
                <option key={t} value={t} />
              ),
            )}
          </datalist>
        </div>
      </div>
      <p className="text-xs text-muted">
        Runs on the owner&apos;s computer and never pushes.
        {agent && agent.agent.developerId !== me.id && ' Its owner has to approve first.'}
      </p>
      <div className="flex items-center gap-2">
        <ActionButton
          size="sm"
          disabled={!agentId || !repository || !!pathsProblem(scope)}
          action={submit}
          pendingLabel="Starting…"
          doneLabel="Started"
        >
          Start
        </ActionButton>
        {done && <span className="text-xs text-muted">{label(done.status)}</span>}
        {error && <span className="text-xs text-bad">{error}</span>}
      </div>
    </div>
  );
}

/** Ask someone other than the implementer to review the run's exact commit. */
/** The protocol's limit for `CreateReviewRequest.changedFiles`. */
const MAX_REVIEW_FILES = 200;

export function RequestReview({ run, task }: { run: Run; task: Task }) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const res = run.result?.workspace;
  const [chosen, setReviewer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  if (!me || run.mode !== 'implement' || !res?.commit || !run.workspace) return null;
  const candidates = dir.agents.filter((a) => a.agent.id !== run.agent.id);
  const own = preselect(
    candidates.filter((a) => a.agent.developerId === me.id).map((a) => `agent:${a.agent.id}`),
    lastUsed(me.id, 'reviewer'),
  );
  const reviewer = chosen ?? own.value;
  const total = res.changedFilesTotal ?? res.changedFiles.length;
  const submit = async () => {
    setError(null);
    try {
      const [kind, id] = reviewer.split(':') as ['agent' | 'human', string];
      await api.createReview({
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
      setSent(true);
      rememberLast(me.id, 'reviewer', reviewer);
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Reviewer"
        className="w-auto max-w-full"
        value={reviewer}
        onChange={(e) => setReviewer(e.target.value)}
      >
        <option value="">Reviewer…</option>
        {candidates.map((a) => (
          <option key={a.agent.id} value={`agent:${a.agent.id}`}>
            {a.agent.displayName}
          </option>
        ))}
        {dir.developers.map((d) => (
          <option key={d.id} value={`human:${d.id}`}>
            {d.displayName}
          </option>
        ))}
      </Select>
      <LastUsed shown={own.last && reviewer === own.value} />
      <ActionButton
        size="sm"
        variant="ghost"
        disabled={!reviewer}
        action={submit}
        pendingLabel="Asking…"
        doneLabel="Asked"
      >
        Ask for a review
      </ActionButton>
      {sent && <span className="text-xs text-muted">Asked</span>}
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
        aria-label="What is missing"
        placeholder="What is missing?"
      />
      <div className="flex items-center gap-2">
        <ActionButton
          size="sm"
          variant="ghost"
          disabled={!reason.trim()}
          pendingLabel="Sending back…"
          doneLabel="Sent back"
          onFail={(e) => setError(e.message)}
          action={async () => {
            setError(null);
            await api.updateTask(task.id, {
              as: { kind: 'human', id: me.id },
              state: 'in_progress',
              note: `Rejected by ${me.displayName}: ${reason.trim()}`.slice(0, 280),
              via: 'dashboard',
            });
            setReason('');
          }}
        >
          Send back
        </ActionButton>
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
      kind: h.workerRunId ? 'worker' : actorRecord(h.by),
      who: h.by,
      text: `${h.from ? `from ${humanize(h.from)} to ` : 'created as '}${humanize(h.to)}${h.note ? `: ${h.note}` : ''}`,
    });
  for (const r of runs)
    for (const h of r.history) {
      const human = h.by?.startsWith('human:');
      steps.push({
        at: h.at,
        kind: human ? 'human' : 'automated',
        ...(human ? { who: { kind: 'human', id: h.by!.slice(6) } as ActorRef } : {}),
        text: `Run: ${h.from ? `from ${humanize(h.from)} to ` : ''}${humanize(h.to)}${h.note ? `: ${h.note}` : ''}`,
      });
    }
  for (const e of detail.evidence)
    steps.push({
      at: e.recordedAt,
      kind: evidenceRecord(e.provenance.source),
      who: e.provenance.reportedBy,
      text: `${humanize(e.kind)}: ${e.summary}`,
    });
  for (const rv of detail.reviews) {
    steps.push({
      at: rv.createdAt,
      kind: actorRecord(rv.requestedBy),
      who: rv.requestedBy,
      text: `review requested${rv.commit ? ` of ${rv.commit.slice(0, 10)}` : ''}`,
    });
    for (const x of rv.results)
      steps.push({
        at: x.createdAt,
        kind: actorRecord(x.reviewer),
        who: x.reviewer,
        text: `review verdict: ${humanize(x.verdict)} (${x.findings.length} finding${x.findings.length === 1 ? '' : 's'})`,
      });
  }
  for (const a of detail.approvals)
    steps.push({
      at: a.createdAt,
      kind: 'human',
      who: a.approvedBy,
      text: `approved${a.note ? `: ${a.note}` : ''}`,
    });
  steps.sort((a, b) => a.at.localeCompare(b.at));
  return (
    <ol className="space-y-1.5 border-l border-line pl-4">
      {steps.map((s, i) => (
        <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="w-14 shrink-0 text-faint">{relTime(s.at)}</span>
          <KindBadge kind={s.kind} />
          {s.who && <Actor actor={s.who} link={false} />}
          <span className="text-muted">{s.text}</span>
        </li>
      ))}
    </ol>
  );
}
