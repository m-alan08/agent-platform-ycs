'use client';

import Link from 'next/link';
import { useState } from 'react';
import { EventRow, MessageRow, SignalRow } from '@/components/activity';
import { Actor } from '@/components/directory';
import { type FilterState, Filters } from '@/components/filters';
import { ConnectionBadge } from '@/components/status';
import { Empty, ErrorNote, Mono, PageHeader, Panel, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

function Stat({
  label,
  value,
  tone,
  href,
  title,
}: {
  label: string;
  value: number | string;
  tone?: 'bad' | 'warn';
  href: string;
  title?: string;
}) {
  return (
    <Link href={href} title={title} className="group flex-1 px-5 py-3.5 hover:bg-raised/50">
      <div className="text-2xs font-medium tracking-wide text-faint uppercase">{label}</div>
      <div
        className={cx(
          'mt-1 text-2xl font-semibold tracking-tight tabular-nums',
          tone === 'bad' && value !== 0 && 'text-bad',
          tone === 'warn' && value !== 0 && 'text-warn',
        )}
      >
        {value}
      </div>
    </Link>
  );
}

const SEVERITY = { action: 0, warning: 1, info: 2 } as const;
const KIND_ORDER = [
  'scope_conflict',
  'blocked_by_dependency',
  'unanswered_message',
  'awaiting_review',
  'scope_overlap',
  'file_overlap',
  'stale_assignment',
  'context_gap',
  'unclaimed_work',
];

export default function OverviewPage() {
  const { projectId, me } = useIdentity();
  const [f, setF] = useState<FilterState>({
    projectId: projectId ?? '',
    provider: '',
    developerId: '',
  });
  const key = `overview:${f.projectId}:${f.provider}:${f.developerId}`;
  const ov = useResource(key, () =>
    api.overview({
      ...(f.projectId ? { project: f.projectId } : {}),
      ...(f.provider ? { provider: f.provider } : {}),
      ...(f.developerId ? { developerId: f.developerId } : {}),
    }),
  );
  const d = ov.data;
  const [mine, setMine] = useState(false);
  const projects = useResource('projects', () => api.listProjects());
  const summaryProject = f.projectId || projectId || projects.data?.[0]?.id || null;
  const sum = useResource(
    summaryProject ? `summary:${summaryProject}:${mine && me ? me.id : ''}` : null,
    () =>
      api.summary({
        project: summaryProject!,
        ...(mine && me ? { for: `human:${me.id}` } : {}),
      }),
  );
  // Most urgent first: severity, then how directly the item blocks someone.
  const sorted = [...(d?.signals ?? [])].sort(
    (a, b) =>
      SEVERITY[a.severity] - SEVERITY[b.severity] ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
  const needs = sorted.filter((s) => s.severity !== 'info');
  const info = sorted.filter((s) => s.severity === 'info');
  const confirmed = sorted.filter((s) => s.kind === 'scope_conflict').length;
  const potential = sorted.filter(
    (s) => s.kind === 'scope_overlap' || s.kind === 'file_overlap',
  ).length;

  return (
    <>
      <PageHeader
        title="Overview"
        description="What needs attention across agents, tasks, messages and reviews."
      >
        <Filters value={f} onChange={setF} />
      </PageHeader>
      <ErrorNote error={ov.error} />
      {d && (
        <div className="space-y-6 p-6">
          <Panel className="flex divide-x divide-line overflow-hidden">
            <Stat
              label="Agents online"
              value={`${d.counts.agentsOnline}/${d.counts.agentsTotal}`}
              href="/agents"
            />
            <Stat label="Active tasks" value={d.counts.tasksActive} href="/tasks" />
            <Stat
              label="Blocked"
              value={sorted.filter((s) => s.kind === 'blocked_by_dependency').length}
              title="Tasks marked blocked or waiting on unfinished dependencies"
              tone="bad"
              href="/tasks"
            />
            <Stat
              label="Pending messages"
              value={d.counts.messagesPending}
              tone="warn"
              href="/messages"
            />
            <Stat
              label="Overlaps"
              value={confirmed || potential ? `${confirmed} / ${potential}` : 0}
              title="Confirmed conflicts (observed edits inside another owner's claim) / potential overlaps (declared scopes or edited files intersect)"
              tone={confirmed ? 'bad' : 'warn'}
              href="/"
            />
            <Stat
              label="Pending reviews"
              value={d.counts.reviewsPending}
              tone="warn"
              href="/reviews"
            />
          </Panel>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-6">
              <Section title="Who acts next" count={sum.data?.items.length ?? 0}>
                {me && (
                  <label className="mb-2 flex items-center gap-2 text-2xs text-faint">
                    <input
                      type="checkbox"
                      checked={mine}
                      onChange={(e) => setMine(e.target.checked)}
                    />
                    Only what I am expected to do
                  </label>
                )}
                <Panel>
                  {sum.data?.items.length ? (
                    <ul className="divide-y divide-line">
                      {sum.data.items.slice(0, 15).map((it) => (
                        <li key={it.id} className="px-4 py-3 text-[13px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cx(
                                'text-2xs font-semibold uppercase',
                                it.severity === 'action'
                                  ? 'text-bad'
                                  : it.severity === 'warning'
                                    ? 'text-warn'
                                    : 'text-faint',
                              )}
                            >
                              {it.kind.replace(/_/g, ' ')}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{it.title}</span>
                            {it.responsible ? (
                              <Actor actor={it.responsible} />
                            ) : (
                              <span className="text-2xs text-faint">any human</span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-muted">{it.why}</p>
                          <p className="mt-1">
                            <Mono>{it.action}</Mono>
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty title="Nobody is waiting on anybody">
                      Items appear here with the participant expected to act and the step that
                      resolves them, derived from records only.
                    </Empty>
                  )}
                </Panel>
              </Section>
              <Section title="Needs attention" count={needs.length}>
                <Panel>
                  {needs.length ? (
                    <ul className="divide-y divide-line">
                      {needs.map((s) => (
                        <SignalRow key={s.id} s={s} />
                      ))}
                    </ul>
                  ) : (
                    <Empty title="Nothing needs action right now">
                      Confirmed conflicts, blockers, unanswered requests, pending reviews and
                      potential overlaps appear here, most urgent first.
                    </Empty>
                  )}
                </Panel>
                {info.length > 0 && (
                  <Panel className="mt-2">
                    <ul className="divide-y divide-line">
                      {info.map((s) => (
                        <SignalRow key={s.id} s={s} />
                      ))}
                    </ul>
                  </Panel>
                )}
              </Section>
              <Section title="Recent activity" count={d.recentEvents.length}>
                <Panel>
                  {d.recentEvents.length ? (
                    <ul className="divide-y divide-line">
                      {d.recentEvents.slice(0, 25).map((e) => (
                        <EventRow key={e.id} e={e} />
                      ))}
                    </ul>
                  ) : (
                    <Empty title="No activity recorded">
                      Activity appears when agents register, run tests through <Mono>ycs test</Mono>
                      , or when a collector reports file changes.
                    </Empty>
                  )}
                </Panel>
              </Section>
            </div>
            <div className="min-w-0 space-y-6">
              <Section
                title="Agents"
                count={d.agents.length}
                action={
                  <Link href="/agents" className="text-2xs text-faint hover:text-fg">
                    View all
                  </Link>
                }
              >
                <Panel>
                  {d.agents.length ? (
                    <ul className="divide-y divide-line">
                      {d.agents.map((a) => (
                        <li key={a.agent.id} className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <Actor actor={{ kind: 'agent', id: a.agent.id }} />
                            <span className="flex-1" />
                            <ConnectionBadge state={a.currentSession?.connection} />
                          </div>
                          <div className="mt-1 flex items-center gap-3 pl-5.5 text-xs text-muted">
                            <span className="truncate">
                              {a.currentSession?.statusNote ??
                                a.currentSession?.reportedStatus ??
                                '—'}
                            </span>
                            <span className="flex-1" />
                            {a.pendingInbox > 0 && (
                              <span className="text-warn">{a.pendingInbox} unacked</span>
                            )}
                            <span className="text-2xs text-faint">
                              {relTime(a.currentSession?.lastHeartbeatAt)}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty title="No agents registered">
                      Register a session with <Mono>pnpm ycs register</Mono>. See Settings for
                      provider setup.
                    </Empty>
                  )}
                </Panel>
              </Section>
              <Section
                title="Recent messages"
                count={d.recentMessages.length}
                action={
                  <Link href="/messages" className="text-2xs text-faint hover:text-fg">
                    Open
                  </Link>
                }
              >
                <Panel>
                  {d.recentMessages.length ? (
                    <ul className="divide-y divide-line">
                      {d.recentMessages.slice(0, 8).map((m) => (
                        <MessageRow key={m.id} m={m} />
                      ))}
                    </ul>
                  ) : (
                    <Empty title="No messages yet" />
                  )}
                </Panel>
              </Section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
