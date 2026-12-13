'use client';

import { useState } from 'react';
import type { Run } from '@ycs/protocol';
import { Actor } from '@/components/directory';
import { Badge, Button, Empty, ErrorNote, Mono, PageHeader, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const tone = {
  awaiting_approval: 'warn',
  queued: 'neutral',
  running: 'accent',
  paused: 'warn',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
} as const;

/** Managed runs: tasks a worker executes with a provider on its owner's machine (docs/runtime.md). */
export default function RunsPage() {
  const { me, projectId: stored } = useIdentity();
  const projects = useResource('projects', () => api.listProjects());
  const projectId = stored ?? projects.data?.[0]?.id ?? null;
  const runs = useResource(projectId ? `runs:${projectId}` : null, () =>
    api.listRuns({ project: projectId! }),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const act = async (r: Run, what: 'approve' | 'cancel' | 'resume') => {
    if (!me) return;
    setBusy(r.id + what);
    setError(null);
    try {
      const body = { as: { kind: 'human' as const, id: me.id }, via: 'dashboard' };
      if (what === 'approve') await api.approveRun(r.id, body);
      else if (what === 'cancel') await api.cancelRun(r.id, body);
      else await api.resumeRun(r.id, body);
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(null);
    }
  };
  const list = runs.data ?? [];
  const waiting = list.filter((r) => r.status === 'awaiting_approval' && me?.id === r.ownerId);
  return (
    <>
      <PageHeader
        title="Runs"
        description="Tasks executed by managed agents on their owners' machines. Runs requested by anyone else wait for the owner's approval; task text is untrusted."
      />
      <ErrorNote error={runs.error ?? error} />
      <div className="space-y-4 p-6">
        {waiting.length > 0 && (
          <p className="text-[13px] text-warn">
            {waiting.length} run{waiting.length > 1 ? 's' : ''} waiting for your approval.
          </p>
        )}
        {list.length === 0 && (
          <Empty title="No managed runs yet">
            Request one with <Mono>pnpm ycs run create --task tsk_… --agent claude-code:…</Mono>,
            then start a worker with <Mono>pnpm ycs worker --executor claude</Mono>.
          </Empty>
        )}
        {list.map((r) => {
          const isOwner = me?.id === r.ownerId;
          const out = r.result?.output;
          return (
            <Panel key={r.id} className="p-5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={tone[r.status]}>{humanize(r.status)}</Badge>
                {r.result?.provider && (
                  <Badge tone={r.result.provider === 'simulated' ? 'warn' : 'neutral'}>
                    {r.result.provider === 'simulated' ? 'simulated provider' : r.result.provider}
                  </Badge>
                )}
                {r.cancelRequested && <Badge tone="warn">cancel requested</Badge>}
                <span className="text-2xs text-faint">
                  attempt {r.attempts}/{r.maxAttempts}
                </span>
                <span className="flex-1" />
                <Mono>{r.id}</Mono>
                <span className="text-2xs text-faint">{relTime(r.updatedAt)}</span>
              </div>
              <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-2xs text-faint">Agent</dt>
                  <dd>
                    <Actor actor={r.agent} />
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Requested by</dt>
                  <dd>
                    <Actor actor={r.requestedBy} />
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Task</dt>
                  <dd>
                    <a className="hover:underline" href={`/tasks?id=${r.taskId}`}>
                      <Mono>{r.taskId}</Mono>
                    </a>
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Provider session</dt>
                  <dd>
                    <Mono>{r.checkpoint?.providerSessionId?.slice(0, 18) ?? '—'}</Mono>
                  </dd>
                </div>
              </dl>
              {r.pause && (
                <p className="mt-3 text-[13px] text-warn">
                  Paused ({humanize(r.pause.kind)})
                  {r.pause.until
                    ? `, resumes after ${new Date(r.pause.until).toLocaleString()}`
                    : ', needs a person to resume'}
                  : {r.pause.reason}
                </p>
              )}
              {r.lastError && r.status !== 'paused' && r.status !== 'succeeded' && (
                <p className="mt-3 text-[13px] text-bad">
                  Last error ({humanize(r.lastError.kind)}): {r.lastError.message}
                </p>
              )}
              {out && (
                <div className="mt-3 rounded-md border border-line bg-raised/40 p-3 text-[13px]">
                  <span className="text-2xs text-faint">Agent-reported result: </span>
                  {humanize(out.outcome)} — {out.summary}
                </div>
              )}
              <details className="mt-3 text-[13px]">
                <summary className="cursor-pointer text-2xs text-faint">
                  Instructions (untrusted task text) and history
                </summary>
                <pre className="mt-2 font-mono text-xs whitespace-pre-wrap">{r.instructions}</pre>
                <ul className="mt-2 space-y-0.5 text-xs text-faint">
                  {r.history.map((h, i) => (
                    <li key={i}>
                      {relTime(h.at)} · {h.from ? humanize(h.from) : '—'} → {humanize(h.to)}{' '}
                      (attempt {h.attempt}){h.note ? ` · ${h.note}` : ''}
                    </li>
                  ))}
                </ul>
              </details>
              {isOwner && (
                <div className="mt-4 flex items-center justify-end gap-2">
                  {r.status === 'awaiting_approval' && (
                    <Button size="sm" disabled={!!busy} onClick={() => void act(r, 'approve')}>
                      Approve run
                    </Button>
                  )}
                  {r.status === 'paused' && (
                    <Button size="sm" disabled={!!busy} onClick={() => void act(r, 'resume')}>
                      Resume
                    </Button>
                  )}
                  {!['succeeded', 'failed', 'cancelled'].includes(r.status) &&
                    !r.cancelRequested && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => void act(r, 'cancel')}
                      >
                        Cancel
                      </Button>
                    )}
                </div>
              )}
            </Panel>
          );
        })}
      </div>
    </>
  );
}
