'use client';

import type { ActorRef, TaskState } from '@ycs/protocol';
import { TASK_TRANSITIONS, isVerifiable } from '@ycs/protocol';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { EventRow } from '@/components/activity';
import { AcceptanceCriteria } from '@/components/criteria';
import { Actor, useDirectory } from '@/components/directory';
import { MessageThread } from '@/components/messages';
import { NewTask } from '@/components/new-task';
import {
  RequestImplementation,
  RequestReview,
  RunControls,
  RunWorkspaceView,
  SendBack,
  Workflow,
  runTone,
} from '@/components/runs';
import { ProvenanceBadge, TaskStateBadge, VerificationLadder } from '@/components/status';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Label,
  Mono,
  PageHeader,
  Panel,
  Section,
  Select,
} from '@/components/ui';
import { api } from '@/lib/api';
import { cx, humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useLive, useResource } from '@/lib/live';

const ORDER: TaskState[] = [
  'blocked',
  'review_requested',
  'in_progress',
  'assigned',
  'unassigned',
  'completed',
  'verified',
  'cancelled',
];

function TaskDetailPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const detail = useResource(`task:${id}`, () => api.getTask(id));
  const claimPaths = detail.data?.claim?.paths.join(',') ?? '';
  // Open tasks that overlap this one's declared scope or look similar by title.
  const related = useResource(
    detail.data ? `task-related:${id}:${claimPaths}` : 'task-related:none',
    async () =>
      detail.data
        ? api.relatedTasks({
            project: detail.data.task.projectId,
            title: detail.data.task.title,
            ...(claimPaths ? { paths: claimPaths.split(',') } : {}),
            excludeTaskId: id,
          })
        : [],
  );
  const runsRes = useResource(
    detail.data ? `runs:${detail.data.task.projectId}` : 'runs:none',
    async () => (detail.data ? api.listRuns({ project: detail.data.task.projectId }) : []),
  );
  const [error, setError] = useState<string | null>(null);
  const [runError, setRunError] = useState<Error | null>(null);
  const d = detail.data;
  if (!d) return <ErrorNote error={detail.error} />;
  const taskRuns = (runsRes.data ?? []).filter((r) => r.taskId === id);
  const t = d.task;
  const as = me ? ({ kind: 'human', id: me.id } as const) : null;
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="space-y-5 p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <TaskStateBadge state={t.state} />
            <Mono>{t.id}</Mono>
          </div>
          <h2 className="mt-1.5 text-[15px] font-semibold">{t.title}</h2>
          <p className="mt-1 text-xs text-muted">
            Created by <Actor actor={t.createdBy} /> · updated {relTime(t.updatedAt)}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close details">
          ✕
        </Button>
      </div>
      {t.description && (
        <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-fg/90">
          {t.description}
        </p>
      )}
      <div>
        <Label>Acceptance criteria</Label>
        <AcceptanceCriteria task={t} />
      </div>
      {t.blockedReason && (
        <p className="rounded border border-bad/30 bg-bad/5 px-3 py-2 text-xs text-bad">
          Blocked: {t.blockedReason}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label>Assignee</Label>
          <Select
            value={t.assignee ? `${t.assignee.kind}:${t.assignee.id}` : ''}
            disabled={!as}
            onChange={(e) => {
              const [k, aid] = e.target.value.split(':');
              void act(() =>
                api.assignTask(t.id, {
                  as: as!,
                  assignee: e.target.value ? ({ kind: k, id: aid } as ActorRef) : null,
                  via: 'dashboard',
                }),
              );
            }}
          >
            <option value="">Unassigned</option>
            {dir.agents.map((a) => (
              <option key={a.agent.id} value={`agent:${a.agent.id}`}>
                {a.agent.displayName}
              </option>
            ))}
            {dir.developers.map((x) => (
              <option key={x.id} value={`human:${x.id}`}>
                {x.displayName} (human)
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Move to</Label>
          <Select
            value=""
            disabled={!as}
            onChange={(e) =>
              e.target.value &&
              void act(() =>
                api.updateTask(t.id, {
                  as: as!,
                  state: e.target.value as TaskState,
                  via: 'dashboard',
                }),
              )
            }
          >
            <option value="">Change state…</option>
            {TASK_TRANSITIONS[t.state].map((s) => (
              <option
                key={s}
                value={s}
                disabled={s === 'verified' && !isVerifiable(t.verification)}
              >
                {humanize(s)}
                {s === 'verified' && !isVerifiable(t.verification)
                  ? ' (needs your current approval)'
                  : ''}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}

      <Section title="Ownership and scope">
        <Panel className="space-y-1.5 px-3 py-2.5 text-[13px]">
          <div className="flex items-center gap-2">
            <span className="w-24 text-2xs text-faint">Owner</span>
            {t.assignee ? (
              <Actor actor={t.assignee} />
            ) : (
              <span className="text-muted">Unassigned</span>
            )}
          </div>
          {d.claim ? (
            <>
              <div className="flex items-start gap-2">
                <span className="w-24 shrink-0 text-2xs text-faint">Declared intent</span>
                <span>{d.claim.intent}</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="w-24 shrink-0 text-2xs text-faint">Claimed paths</span>
                <span className="flex flex-wrap gap-1">
                  {d.claim.paths.map((p) => (
                    <Mono key={p}>{p}</Mono>
                  ))}
                </span>
              </div>
              <p className="text-2xs text-faint">
                Claimed {relTime(d.claim.createdAt)}. A claim makes overlap visible early; it does
                not lock files or block anyone.
              </p>
            </>
          ) : (
            <p className="text-xs text-muted">
              No declared scope.{' '}
              {t.state === 'in_progress'
                ? 'Work has started without one: '
                : 'The owner can declare it with '}
              <Mono>ycs task claim {t.id.slice(-6)}… --intent … --paths …</Mono>
            </p>
          )}
        </Panel>
        {(related.data ?? []).length > 0 && (
          <Panel className="mt-2">
            <div className="border-b border-line px-3 py-1.5 text-2xs font-medium text-faint uppercase">
              Related open work
            </div>
            <ul className="divide-y divide-line">
              {related.data!.map((r) => (
                <li key={r.task.id} className="px-3 py-2 text-[13px]">
                  <div className="flex items-center gap-2">
                    {r.reasons.includes('scope_overlap') ? (
                      <Badge
                        tone="warn"
                        title="Declared scopes intersect. Nothing has collided yet."
                      >
                        Potential overlap
                      </Badge>
                    ) : (
                      <Badge title="Shares distinctive title terms">Similar</Badge>
                    )}
                    <TaskStateBadge state={r.task.state} />
                    <span className="flex-1 truncate">{r.task.title}</span>
                    {r.owner && <Actor actor={r.owner} />}
                  </div>
                  {r.overlapPaths.length > 0 && (
                    <div className="mt-1 text-xs text-muted">
                      Overlapping paths: {r.overlapPaths.slice(0, 6).join(', ')}
                    </div>
                  )}
                  {r.claim && (
                    <div className="mt-0.5 text-xs text-muted">Their intent: {r.claim.intent}</div>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section title="Managed runs" count={taskRuns.length}>
        <div className="space-y-2">
          {taskRuns.map((r) => (
            <Panel key={r.id} className="p-3">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <Badge tone={runTone[r.status]}>{humanize(r.status)}</Badge>
                {r.result?.provider && (
                  <Badge tone={r.result.provider === 'simulated' ? 'warn' : 'neutral'}>
                    {r.result.provider === 'simulated' ? 'simulated provider' : r.result.provider}
                  </Badge>
                )}
                <Actor actor={r.agent} />
                <span className="flex-1" />
                <Mono>{r.id}</Mono>
              </div>
              {r.result?.output && (
                <p className="mt-2 text-xs text-muted">
                  <Badge tone="warn">Agent assertion</Badge> {humanize(r.result.output.outcome)} —{' '}
                  {r.result.output.summary}
                </p>
              )}
              {r.lastError && r.status !== 'succeeded' && (
                <p className="mt-2 text-xs text-bad">
                  {humanize(r.lastError.kind)}: {r.lastError.message}
                </p>
              )}
              <RunWorkspaceView run={r} />
              {r.status === 'succeeded' && <RequestReview run={r} task={t} />}
              <RunControls run={r} onError={setRunError} />
            </Panel>
          ))}
          <ErrorNote error={runError} />
          <RequestImplementation task={t} claimPaths={d.claim?.paths ?? []} />
        </div>
      </Section>

      <Section title="Verification">
        <Panel className="px-3">
          <VerificationLadder v={t.verification} />
        </Panel>
        <div className="mt-2 flex items-center gap-2">
          <p className="flex-1 text-2xs text-faint">
            Verified requires your approval of the current implementation. Reviews and observed
            tests inform it; they never replace it.
          </p>
          {as && (!t.verification.humanApproved || t.verification.approvalOutdated) && (
            <Button
              size="sm"
              onClick={() =>
                act(() =>
                  api.approve({
                    as,
                    taskId: t.id,
                    // Bound to what is on screen: refused if the implementation moved meanwhile.
                    ...(t.verification.latestCommit ? { commit: t.verification.latestCommit } : {}),
                    via: 'dashboard',
                  }),
                )
              }
            >
              Approve
              {t.verification.latestCommit
                ? ` ${t.verification.latestCommit.slice(0, 10)}`
                : ''} as {me!.displayName}
            </Button>
          )}
        </div>
        <SendBack task={t} />
      </Section>

      {(d.dependencies.length > 0 || d.dependents.length > 0) && (
        <Section title="Dependencies">
          <Panel>
            <ul className="divide-y divide-line">
              {d.dependencies.map((x) => (
                <li key={x.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                  <span className="text-2xs text-faint w-16">waits on</span>
                  <TaskStateBadge state={x.state} />
                  <span className="truncate">{x.title}</span>
                </li>
              ))}
              {d.dependents.map((x) => (
                <li key={x.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                  <span className="text-2xs text-faint w-16">blocks</span>
                  <TaskStateBadge state={x.state} />
                  <span className="truncate">{x.title}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      <Section title="Evidence" count={d.evidence.length + d.events.length}>
        <Panel>
          {d.evidence.length + d.events.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted">
              No evidence linked. Agents can link test runs with{' '}
              <Mono>ycs test --task {t.id.slice(-6)}…</Mono>
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {d.evidence.map((e) => (
                <li key={e.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                  <Badge>{humanize(e.kind)}</Badge>
                  <Mono className="truncate">{e.ref}</Mono>
                  <span className="flex-1 truncate text-muted">{e.summary}</span>
                  <ProvenanceBadge source={e.provenance.source} />
                </li>
              ))}
              {d.events.map((e) => (
                <EventRow key={e.id} e={e} />
              ))}
            </ul>
          )}
        </Panel>
      </Section>

      {d.reviews.length > 0 && (
        <Section title="Reviews" count={d.reviews.length}>
          <Panel>
            <ul className="divide-y divide-line">
              {d.reviews.map((r) => (
                <li key={r.id} className="px-3 py-2 text-[13px]">
                  <div className="flex items-center gap-2">
                    <Actor actor={r.reviewer} />
                    <span className="text-xs text-muted">reviewing</span>
                    <Actor actor={r.implementer} />
                    <span className="flex-1" />
                    <Badge tone={r.status === 'completed' ? 'ok' : 'warn'}>
                      {humanize(r.status)}
                    </Badge>
                  </div>
                  {r.results.map((x) => (
                    <p key={x.id} className="mt-1 text-xs text-muted">
                      <Badge tone={x.verdict === 'approve' ? 'ok' : 'warn'}>
                        {humanize(x.verdict)}
                      </Badge>{' '}
                      {x.summary}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      {d.handoffs.length > 0 && (
        <Section title="Handoffs" count={d.handoffs.length}>
          <Panel>
            <ul className="divide-y divide-line">
              {d.handoffs.map((h) => (
                <li key={h.id} className="px-3 py-2 text-[13px]">
                  <div className="flex items-center gap-2">
                    <Actor actor={h.from} />
                    <span className="text-faint">→</span>
                    {h.to ? <Actor actor={h.to} /> : '—'}
                    <span className="flex-1" />
                    <span className="text-2xs text-faint">{relTime(h.createdAt)}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{h.progress}</p>
                  <p className="mt-1 text-xs">
                    <span className="text-faint">Next:</span> {h.nextAction}
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      <Section title="Related messages" count={d.messages.length}>
        <Panel>
          <MessageThread messages={d.messages} emptyText="No messages linked to this task." />
        </Panel>
      </Section>

      <Section title="Workflow">
        <p className="mb-2 text-2xs text-faint">
          Everything recorded about this task, labelled: automated actions, what agents asserted,
          what was observed, and what people decided.
        </p>
        <Workflow detail={d} runs={taskRuns} />
      </Section>

      <Section title="History" count={d.history.length}>
        <ol className="space-y-1.5 border-l border-line pl-4">
          {d.history.map((h, i) => (
            <li key={i} className="text-xs text-muted">
              <span className="text-faint">{relTime(h.at)}</span> ·{' '}
              <Actor actor={h.by} link={false} />{' '}
              {h.from ? `${humanize(h.from)} → ` : 'created as '}
              <span className="text-fg">{humanize(h.to)}</span>
              {h.note ? ` — ${h.note}` : ''}
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

function TasksInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const selected = sp.get('id');
  const { projectId: stored } = useIdentity();
  const { recent } = useLive();
  const projects = useResource('projects', () => api.listProjects());
  const projectId = stored ?? projects.data?.[0]?.id ?? null;
  const tasks = useResource(projectId ? `tasks:${projectId}` : null, () =>
    api.listTasks({ projectId: projectId! }),
  );
  const [creating, setCreating] = useState(false);
  const groups = ORDER.map((s) => ({
    s,
    items: (tasks.data ?? []).filter((t) => t.state === s),
  })).filter((g) => g.items.length);

  return (
    <div className="flex h-dvh flex-col">
      <PageHeader
        title="Tasks"
        description="Structured delegation between humans and agents, with evidence-based verification."
        actions={
          <Button size="sm" variant="primary" onClick={() => setCreating((c) => !c)}>
            {creating ? 'Cancel' : 'New task'}
          </Button>
        }
      />
      <ErrorNote error={tasks.error} />
      <div
        className={cx(
          'grid min-h-0 flex-1',
          selected ? 'grid-cols-[minmax(0,1fr)_minmax(0,520px)] max-xl:grid-cols-1' : 'grid-cols-1',
        )}
      >
        <div className="min-h-0 overflow-y-auto">
          {creating && projectId && (
            <NewTask
              projectId={projectId}
              onDone={(t) => (setCreating(false), router.push(`/tasks?id=${t.id}`))}
            />
          )}
          {tasks.data && groups.length === 0 && (
            <Empty title="No tasks yet">
              Create one here or with <Mono>pnpm ycs task create</Mono>.
            </Empty>
          )}
          {groups.map((g) => (
            <section key={g.s} aria-label={humanize(g.s)}>
              <h2 className="sticky top-0 flex items-center gap-2 border-b border-line bg-bg/90 px-6 py-1.5 text-2xs font-semibold tracking-wide text-muted uppercase backdrop-blur">
                {humanize(g.s)} <span className="font-mono text-faint">{g.items.length}</span>
              </h2>
              <ul className="divide-y divide-line">
                {g.items.map((t) => (
                  <li key={t.id}>
                    <button
                      onClick={() => router.push(`/tasks?id=${t.id}`)}
                      className={cx(
                        'flex w-full items-center gap-3 px-6 py-2.5 text-left hover:bg-raised/50',
                        selected === t.id && 'bg-raised',
                        recent.has(t.id) && 'flash-in',
                      )}
                    >
                      <TaskStateBadge state={t.state} />
                      <span className="min-w-0 flex-1 truncate text-[13px]">{t.title}</span>
                      {t.dependsOn.length > 0 && (
                        <Badge title="Has dependencies">⛓ {t.dependsOn.length}</Badge>
                      )}
                      {t.verification.latestObservedTest && (
                        <Badge
                          tone={
                            t.verification.latestObservedTest === 'failed'
                              ? 'bad'
                              : t.verification.testOutdated || t.verification.testUnpinned
                                ? 'neutral'
                                : 'ok'
                          }
                          title={
                            t.verification.testOutdated || t.verification.testUnpinned
                              ? 'Does not cover the current commit'
                              : undefined
                          }
                        >
                          tests {t.verification.latestObservedTest}
                        </Badge>
                      )}
                      {t.verification.independentReview && (
                        <Badge
                          tone={t.verification.independentReview === 'approve' ? 'ok' : 'warn'}
                        >
                          review
                        </Badge>
                      )}
                      <span className="w-44 truncate text-right text-xs">
                        {t.assignee ? (
                          <Actor actor={t.assignee} link={false} />
                        ) : (
                          <span className="text-faint">unassigned</span>
                        )}
                      </span>
                      <span className="w-14 text-right text-2xs text-faint">
                        {relTime(t.updatedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        {selected && (
          <aside
            className="min-h-0 overflow-y-auto border-l border-line bg-panel"
            aria-label="Task details"
          >
            <TaskDetailPanel key={selected} id={selected} onClose={() => router.push('/tasks')} />
          </aside>
        )}
      </div>
    </div>
  );
}

export default function TasksPage() {
  return (
    <Suspense>
      <TasksInner />
    </Suspense>
  );
}
