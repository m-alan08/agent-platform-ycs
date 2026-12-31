'use client';

import { Skeleton } from '@/components/skeleton';
import type { Run } from '@ycs/protocol';
import Link from 'next/link';
import { useState } from 'react';
import { Actor } from '@/components/directory';
import { Elapsed, StepList } from '@/components/live-steps';
import { KindBadge, RunControls, RunState, RunWorkspaceView } from '@/components/runs';
import { Badge, Empty, ErrorNote, List, Mono, Page, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

function RunRow({
  r,
  title,
  waitsForMe,
  onError,
}: {
  r: Run;
  title: string;
  waitsForMe: boolean;
  onError: (e: Error | null) => void;
}) {
  // What someone has to decide on is open from the start, and stays open after the decision.
  const [open] = useState(waitsForMe);
  const out = r.result?.output;
  const underWay = r.status === 'queued' || r.status === 'running';
  const since = Date.parse(r.history.at(-1)?.at ?? r.updatedAt);
  // A run that went well has no word of its own, so this one stands in its place.
  const simulated = r.result?.provider === 'simulated';
  const inRow = simulated && r.status === 'succeeded';
  const isQuestion = !!r.question;
  return (
    <li>
      <details open={open}>
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-raised/50 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
          <RunState run={r} mine={waitsForMe} />
          {inRow && <Badge tone="warn">simulated</Badge>}
          {/* Under way: how long the step it is at has lasted. Over: when. */}
          <span className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
            {underWay ? <Elapsed since={since} /> : relTime(r.updatedAt)}
          </span>
        </summary>
        <div className="space-y-4 px-4 pb-4">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <Actor actor={r.agent} />
            {/* A question is asked by who its title names, not by the person whose AI answers. */}
            {!isQuestion && (
              <>
                {' '}
                asked by <Actor actor={r.requestedBy} />
              </>
            )}
            {simulated && !inRow && <Badge tone="warn">simulated</Badge>}
          </div>
          {r.pause && (
            <p className="text-warn">
              {r.pause.reason}
              {r.pause.until && ` Continues after ${new Date(r.pause.until).toLocaleString()}.`}
            </p>
          )}
          {r.lastError && r.status !== 'paused' && r.status !== 'succeeded' && (
            <p className="text-bad">{r.lastError.message}</p>
          )}
          {underWay && (
            <div>
              <StepList steps={r.history.map((h) => humanize(h.to))} active />
              <p className="ps-5.5 text-xs text-muted">
                <Elapsed since={since} />
              </p>
            </div>
          )}
          <RunWorkspaceView run={r} />
          {out && (
            <p>
              <KindBadge kind="agent" /> {out.summary}
            </p>
          )}
          <details open={open}>
            <summary className="cursor-pointer text-xs text-muted">
              Instructions, not verified
            </summary>
            <pre className="mt-2 font-mono text-xs break-words whitespace-pre-wrap">
              {r.instructions}
            </pre>
          </details>
          <details>
            <summary className="cursor-pointer text-xs text-muted">History</summary>
            <ul className="mt-2 space-y-0.5 text-xs text-muted">
              {r.history.map((h, i) => (
                <li key={i} className="flex gap-3">
                  <span className="w-14 shrink-0 text-faint">{relTime(h.at)}</span>
                  <span className="min-w-0 break-words">
                    {humanize(h.to)}
                    {h.note ? `: ${h.note}` : ''}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
              <Link href={`/tasks?id=${r.taskId}`} className="underline">
                Open task
              </Link>
              <span>
                attempt {r.attempts} of {r.maxAttempts}
              </span>
              <Mono className="break-all">{r.id}</Mono>
            </p>
          </details>
          {r.cancelRequested && <p className="text-xs text-muted">Stopping…</p>}
          <RunControls run={r} onError={onError} />
        </div>
      </details>
    </li>
  );
}

/** Managed runs: tasks a worker executes with a provider on its owner's machine (docs/runtime.md). */
export default function RunsPage() {
  const { me, projectId: stored } = useIdentity();
  const projects = useResource('projects', () => api.listProjects());
  const projectId = stored ?? projects.data?.[0]?.id ?? null;
  const runs = useResource(projectId ? `runs:${projectId}` : null, () =>
    api.listRuns({ project: projectId! }),
  );
  const tasks = useResource(projectId ? `tasks:${projectId}` : null, () =>
    api.listTasks({ projectId: projectId! }),
  );
  const [error, setError] = useState<Error | null>(null);
  const titles = new Map((tasks.data ?? []).map((t) => [t.id, t.title]));
  return (
    <>
      <PageHeader title="Runs" />
      <ErrorNote error={runs.error ?? error} />
      <Page>
        {(!runs.data || !me) && !runs.error && <Skeleton />}
        {runs.data?.length === 0 && <Empty title="No runs yet" />}
        {!!runs.data?.length && me && (
          <List>
            {runs.data.map((r) => (
              <RunRow
                key={r.id}
                r={r}
                title={titles.get(r.taskId) ?? 'Task'}
                waitsForMe={r.status === 'awaiting_approval' && me.id === r.ownerId}
                onError={setError}
              />
            ))}
          </List>
        )}
      </Page>
    </>
  );
}
