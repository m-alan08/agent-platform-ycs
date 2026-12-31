'use client';

import { Skeleton } from '@/components/skeleton';
import Link from 'next/link';
import { useState } from 'react';
import { AttentionRow, EventRow } from '@/components/activity';
import { type FilterState, Filters } from '@/components/filters';
import { ErrorNote, Fold, List, Page, PageHeader, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { attention } from '@/lib/signals';

/** A number in the line of numbers: it leads to what it counts. */
function Stat({ label, value, href }: { label: string; value: number | string; href: string }) {
  return (
    <Link href={href} className="whitespace-nowrap hover:text-fg">
      <span className="font-medium text-fg tabular-nums">{value}</span> {label}
    </Link>
  );
}

export default function OverviewPage() {
  const { projectId, me } = useIdentity();
  const [rest, setRest] = useState<Omit<FilterState, 'projectId'>>({
    provider: '',
    developerId: '',
  });
  // The project is the shared preference, which is only known after the first render: a copy in
  // state would miss it and show every project after a reload.
  const f: FilterState = { ...rest, projectId: projectId ?? '' };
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
  // Who acts next is worked out per project. Over all projects, the signals stand alone.
  const only = projects.data?.length === 1 ? projects.data[0]!.id : null;
  const summaryProject = f.projectId || only;
  const sum = useResource(
    summaryProject ? `summary:${summaryProject}:${mine && me ? me.id : ''}` : null,
    () =>
      api.summary({
        project: summaryProject!,
        ...(mine && me ? { for: `human:${me.id}` } : {}),
      }),
  );
  const forMe = mine && !!summaryProject;
  const { now, later } = attention(
    (summaryProject && sum.data?.items) || [],
    forMe ? [] : (d?.signals ?? []),
  );

  return (
    <>
      <PageHeader title="Overview" actions={<Filters value={f} onChange={setRest} />} />
      <ErrorNote error={ov.error ?? sum.error} />
      {!d && !ov.error && <Skeleton rows={4} className="mx-auto max-w-3xl p-6 max-sm:px-4" />}
      {d && (
        <Page>
          {/* What somebody has to do comes first. The numbers are one quiet line under it. */}
          <Section
            title="Needs attention"
            action={
              me &&
              summaryProject && (
                <label className="flex items-center gap-1.5 py-1 text-xs text-muted">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={mine}
                    onChange={(e) => setMine(e.target.checked)}
                  />
                  Only mine
                </label>
              )
            }
          >
            {now.length ? (
              <List>
                {now.map((i) => (
                  <AttentionRow key={i.id} item={i} />
                ))}
              </List>
            ) : (
              <p className="text-ui text-muted">All clear</p>
            )}
            {later.length > 0 && (
              <div className="mt-2">
                <Fold title="Less urgent" count={later.length}>
                  <ul className="-mx-4 -mt-2 divide-y divide-line">
                    {later.map((i) => (
                      <AttentionRow key={i.id} item={i} />
                    ))}
                  </ul>
                </Fold>
              </div>
            )}
            <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              <Stat
                label="Agents online"
                value={`${d.counts.agentsOnline}/${d.counts.agentsTotal}`}
                href="/agents"
              />
              <Stat label="Active tasks" value={d.counts.tasksActive} href="/tasks" />
              <Stat label="Unread messages" value={d.counts.messagesPending} href="/messages" />
              <Stat label="Open reviews" value={d.counts.reviewsPending} href="/reviews" />
            </p>
          </Section>
          {d.recentEvents.length > 0 && (
            <Section title="Recent activity">
              <List>
                {d.recentEvents.slice(0, 8).map((e) => (
                  <EventRow key={e.id} e={e} />
                ))}
              </List>
            </Section>
          )}
        </Page>
      )}
    </>
  );
}
