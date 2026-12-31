'use client';

import { Skeleton } from '@/components/skeleton';
import type { ActorRef, Run, Task, TaskState } from '@ycs/protocol';
import { TASK_TRANSITIONS, isVerifiable } from '@ycs/protocol';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { EventRow } from '@/components/activity';
import { AcceptanceCriteria } from '@/components/criteria';
import { Actor, useDirectory } from '@/components/directory';
import { MessageThread } from '@/components/messages';
import { NewTask } from '@/components/new-task';
import {
  KindBadge,
  RequestImplementation,
  RequestReview,
  RunControls,
  RunState,
  RunWorkspaceView,
  SendBack,
  Workflow,
  useManagedAgents,
} from '@/components/runs';
import { ProvenanceBadge, VerificationLadder } from '@/components/status';
import {
  ActionButton,
  Badge,
  Button,
  Empty,
  ErrorNote,
  Fold,
  Label,
  List,
  Mono,
  PageHeader,
  Section,
  Select,
  usePending,
} from '@/components/ui';
import { api } from '@/lib/api';
import { cx, label, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useLive, useResource } from '@/lib/live';
import { optimistically, useChanged } from '@/lib/optimistic';

const ORDER: TaskState[] = [
  'blocked',
  'review_requested',
  'in_progress',
  'assigned',
  'unassigned',
  'completed',
];

function TaskDetailPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const canRun = useManagedAgents().length > 0;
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
  const [closing, close] = usePending();
  const [runError, setRunError] = useState<Error | null>(null);
  const changed = useChanged();
  const d = detail.data;
  if (!d)
    return detail.error ? (
      <ErrorNote error={detail.error} />
    ) : (
      <Skeleton shape="detail" className="p-5" />
    );
  const taskRuns = (runsRes.data ?? []).filter((r) => r.taskId === id);
  const t = changed(d.task);
  const as = me ? ({ kind: 'human', id: me.id } as const) : null;
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const overlaps = (related.data ?? []).filter((r) => r.overlapPaths.length > 0);
  const similar = (related.data ?? []).filter((r) => r.overlapPaths.length === 0);
  const needsApproval = !t.verification.humanApproved || t.verification.approvalOutdated;
  const toCheck = t.state === 'completed' || t.state === 'review_requested';
  return (
    <div className="space-y-4 p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-body font-semibold break-words">{t.title}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
            <Actor actor={t.createdBy} />
            <span>{relTime(t.updatedAt)}</span>
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close details">
          ✕
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          aria-label="Assigned to"
          value={t.assignee ? `${t.assignee.kind}:${t.assignee.id}` : ''}
          disabled={!as}
          onChange={(e) => {
            const [k, aid] = e.target.value.split(':');
            const assignee = e.target.value ? ({ kind: k, id: aid } as ActorRef) : null;
            void act(() =>
              optimistically(d.task, { assignee: assignee ?? undefined }, () =>
                api.assignTask(t.id, { as: as!, assignee, via: 'dashboard' }),
              ),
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
              {x.displayName}
            </option>
          ))}
        </Select>
        <Select
          aria-label="State"
          value=""
          disabled={!as || closing !== 'idle'}
          onChange={(e) => {
            const state = e.target.value as TaskState;
            if (!state) return;
            const save = () => api.updateTask(t.id, { as: as!, state, via: 'dashboard' });
            // Finishing a task for good waits for the server.
            if (state !== 'verified' && state !== 'cancelled')
              return void act(() => optimistically(d.task, { state }, save));
            setError(null);
            void close(save, (x) => setError(x.message));
          }}
        >
          <option value="">{label(t.state)}</option>
          {TASK_TRANSITIONS[t.state].map((s) => (
            <option key={s} value={s} disabled={s === 'verified' && !isVerifiable(t.verification)}>
              {label(s)}
              {s === 'verified' && !isVerifiable(t.verification) ? ' (approve first)' : ''}
            </option>
          ))}
        </Select>
      </div>
      {closing === 'pending' && (
        <p role="status" className="text-xs text-muted">
          Saving…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      {t.blockedReason && <p className="text-ui text-bad">Blocked: {t.blockedReason}</p>}
      {overlaps.map((r) => (
        <p key={r.task.id} className="text-ui text-warn">
          May overlap with{' '}
          <Link href={`/tasks?id=${r.task.id}`} className="underline">
            {r.task.title}
          </Link>
          : {r.overlapPaths.slice(0, 6).join(', ')}
        </p>
      ))}
      {t.description && (
        <p className="text-ui leading-relaxed break-words whitespace-pre-wrap">{t.description}</p>
      )}
      <div>
        <Label>Done when</Label>
        <AcceptanceCriteria task={t} />
      </div>

      <Fold title="Checks" open={toCheck}>
        <div className="-mt-2 space-y-3">
          <VerificationLadder v={t.verification} />
          {as && needsApproval && (
            <ActionButton
              variant={toCheck ? 'primary' : 'outline'}
              pendingLabel="Approving…"
              doneLabel="Approved"
              action={async () => {
                setError(null);
                await api.approve({
                  as,
                  taskId: t.id,
                  // Bound to what is on screen: refused if the implementation moved meanwhile.
                  ...(t.verification.latestCommit ? { commit: t.verification.latestCommit } : {}),
                  via: 'dashboard',
                });
              }}
              onFail={(e) => setError(e.message)}
            >
              Approve {t.verification.latestCommit?.slice(0, 10)}
            </ActionButton>
          )}
          <SendBack task={t} />
        </div>
      </Fold>

      {(taskRuns.length > 0 || canRun) && (
        <Fold
          title="Runs"
          count={taskRuns.length}
          open={taskRuns.some((r) => r.status === 'awaiting_approval' || r.status === 'paused')}
        >
          <div className="space-y-5">
            {taskRuns.map((r) => (
              <div key={r.id} className="space-y-3 border-b border-line pb-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Actor actor={r.agent} />
                  <RunState
                    run={r}
                    mine={r.status === 'awaiting_approval' && me?.id === r.ownerId}
                    always
                  />
                  {r.result?.provider === 'simulated' && <Badge tone="warn">simulated</Badge>}
                </div>
                {r.lastError && r.status !== 'succeeded' && (
                  <p className="text-xs text-bad">{r.lastError.message}</p>
                )}
                {r.result?.output && (
                  <p>
                    <KindBadge kind="agent" /> {r.result.output.summary}
                  </p>
                )}
                <RunWorkspaceView run={r} />
                {r.status === 'succeeded' && <RequestReview run={r} task={t} />}
                <RunControls run={r} onError={setRunError} />
              </div>
            ))}
            <ErrorNote error={runError} />
            <RequestImplementation task={t} claimPaths={d.claim?.paths ?? []} />
          </div>
        </Fold>
      )}

      {d.messages.length > 0 && (
        <Fold title="Messages" count={d.messages.length}>
          <div className="-mx-4">
            <MessageThread messages={d.messages} />
          </div>
        </Fold>
      )}

      {d.reviews.length > 0 && (
        <Fold title="Reviews" count={d.reviews.length}>
          <ul className="space-y-3">
            {d.reviews.map((r) => (
              <li key={r.id}>
                <Link href={`/reviews?id=${r.id}`} className="flex items-center gap-2">
                  <Actor actor={r.reviewer} link={false} />
                  <span className="flex-1" />
                  <Badge tone={r.results.at(-1)?.verdict === 'approve' ? 'ok' : 'warn'}>
                    {label(r.results.at(-1)?.verdict ?? r.status)}
                  </Badge>
                </Link>
                {r.results.at(-1) && (
                  <p className="mt-1 text-xs text-muted">{r.results.at(-1)!.summary}</p>
                )}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {d.handoffs.length > 0 && (
        <Fold title="Handoffs" count={d.handoffs.length}>
          <ul className="space-y-4">
            {d.handoffs.map((h) => (
              <li key={h.id}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Actor actor={h.from} />
                  <span className="text-muted">to</span>
                  {h.to ? <Actor actor={h.to} /> : 'nobody'}
                </div>
                <p className="mt-1 text-xs text-muted">{h.progress}</p>
                <p className="mt-1 text-xs">Next: {h.nextAction}</p>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {(d.claim || d.dependencies.length + d.dependents.length + similar.length > 0) && (
        <Fold title="Related work">
          <div className="space-y-3">
            {d.claim && (
              <div>
                <p>{d.claim.intent}</p>
                <p className="mt-1 text-xs text-muted">
                  Works on <Mono className="break-all">{d.claim.paths.join(', ')}</Mono>
                </p>
              </div>
            )}
            <ul className="space-y-1.5 text-xs">
              {[
                ...d.dependencies.map((x) => ['Waits for', x] as const),
                ...d.dependents.map((x) => ['Holds up', x] as const),
                ...similar.map((x) => ['Similar to', x.task] as const),
              ].map(([how, x]) => (
                <li key={how + x.id}>
                  <span className="text-muted">{how}</span>{' '}
                  <Link href={`/tasks?id=${x.id}`} className="hover:underline">
                    {x.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </Fold>
      )}

      {d.evidence.length + d.events.length > 0 && (
        <Fold title="Evidence" count={d.evidence.length + d.events.length}>
          <ul className="-mx-4 divide-y divide-line">
            {d.evidence.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3">
                <span className="min-w-0 flex-1 basis-40">{e.summary}</span>
                <ProvenanceBadge source={e.provenance.source} />
                <Mono className="basis-full truncate">{e.ref}</Mono>
              </li>
            ))}
            {d.events.map((e) => (
              <EventRow key={e.id} e={e} />
            ))}
          </ul>
        </Fold>
      )}

      <Fold title="History">
        <Workflow detail={d} runs={taskRuns} />
        <p className="mt-3">
          <Mono>{t.id}</Mono>
        </p>
      </Fold>
    </div>
  );
}

function TaskRow({
  t,
  run,
  selected,
  onOpen,
}: {
  t: Task;
  /** Its run that is not over yet, when the server has one. */
  run: Run | undefined;
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const { recent } = useLive();
  return (
    <li>
      <button
        onClick={() => onOpen(t.id)}
        aria-current={selected ? 'true' : undefined}
        className={cx(
          'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raised/50',
          selected && 'bg-raised',
          recent.has(t.id) && 'flash-in',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{t.title}</span>
        {t.verification.latestObservedTest === 'failed' ? (
          <Badge tone="bad">Tests failed</Badge>
        ) : (
          run && <RunState run={run} />
        )}
        {t.assignee && (
          <span className="flex max-w-48 min-w-0 justify-end text-xs text-muted max-sm:hidden">
            <Actor actor={t.assignee} link={false} />
          </span>
        )}
        <span className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
          {relTime(t.updatedAt)}
        </span>
      </button>
    </li>
  );
}

function TasksInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const selected = sp.get('id');
  const { projectId: stored } = useIdentity();
  const projects = useResource('projects', () => api.listProjects());
  const projectId = stored ?? projects.data?.[0]?.id ?? null;
  const tasks = useResource(projectId ? `tasks:${projectId}` : null, () =>
    api.listTasks({ projectId: projectId! }),
  );
  // Which tasks an AI is at now, or what they wait for: read off their runs, not guessed.
  const runs = useResource(projectId ? `runs:${projectId}` : null, () =>
    api.listRuns({ project: projectId! }),
  );
  const underWay = new Map<string, Run>();
  for (const r of runs.data ?? [])
    if (!['succeeded', 'failed', 'cancelled'].includes(r.status) && !underWay.has(r.taskId))
      underWay.set(r.taskId, r);
  const [creating, setCreating] = useState(false);
  const open = (id: string) => router.push(`/tasks?id=${id}`);
  const changed = useChanged();
  const rows = (states: TaskState[]) =>
    (tasks.data ?? [])
      .map(changed)
      .filter((t) => states.includes(t.state))
      .map((t) => (
        <TaskRow
          key={t.id}
          t={t}
          run={underWay.get(t.id)}
          selected={selected === t.id}
          onOpen={open}
        />
      ));
  const closed = rows(['verified', 'cancelled']);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        // Beside the details the list is at the left, and its title with it.
        wide={!!selected}
        title="Tasks"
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
        {/* Next to the details there is only room for the list on a wide screen. */}
        <div className={cx('min-h-0 overflow-y-auto', selected && 'max-xl:hidden')}>
          <div className="mx-auto max-w-3xl space-y-8 p-6 max-sm:px-4">
            {creating && projectId && (
              <div className="-mx-4 border-t border-line">
                <NewTask projectId={projectId} onDone={(t) => (setCreating(false), open(t.id))} />
              </div>
            )}
            {!tasks.data && !tasks.error && <Skeleton rows={4} />}
            {tasks.data?.length === 0 && !creating && <Empty title="No tasks yet" />}
            {ORDER.map((s) => {
              const items = rows([s]);
              return (
                items.length > 0 && (
                  <Section key={s} title={label(s)}>
                    <List>{items}</List>
                  </Section>
                )
              );
            })}
            {closed.length > 0 && (
              <Fold title="Finished" count={closed.length}>
                <ul className="-mx-4 -mt-2 divide-y divide-line">{closed}</ul>
              </Fold>
            )}
          </div>
        </div>
        {selected && (
          <aside
            className="min-h-0 overflow-y-auto border-l border-line bg-panel max-xl:border-l-0"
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
    <Suspense fallback={<Skeleton rows={4} className="p-6" />}>
      <TasksInner />
    </Suspense>
  );
}
