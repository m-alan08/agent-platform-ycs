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
}: {
  label: string;
  value: number | string;
  tone?: 'bad' | 'warn';
  href: string;
}) {
  return (
    <Link href={href} className="group flex-1 px-5 py-3.5 hover:bg-raised/50">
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

export default function OverviewPage() {
  const { projectId } = useIdentity();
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
  const needs = d?.signals.filter((s) => s.severity !== 'info') ?? [];
  const info = d?.signals.filter((s) => s.severity === 'info') ?? [];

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
            <Stat label="Blocked" value={d.counts.tasksBlocked} tone="bad" href="/tasks" />
            <Stat
              label="Pending messages"
              value={d.counts.messagesPending}
              tone="warn"
              href="/messages"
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
                      Unanswered requests, blockers, stalled assignments and potential file overlaps
                      appear here.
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
