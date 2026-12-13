'use client';

import type { DecisionKind } from '@ycs/protocol';
import { useState } from 'react';
import { Actor } from '@/components/directory';
import { ProvenanceBadge } from '@/components/status';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Input,
  Mono,
  PageHeader,
  Panel,
  Section,
  Select,
  Textarea,
} from '@/components/ui';
import { api } from '@/lib/api';
import { humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const KINDS: DecisionKind[] = [
  'architecture',
  'implementation',
  'convention',
  'rejected_approach',
  'known_issue',
];
const kindTone = {
  architecture: 'accent',
  implementation: 'info',
  convention: 'neutral',
  rejected_approach: 'bad',
  known_issue: 'warn',
} as const;

export default function MemoryPage() {
  const { projectId: stored, me } = useIdentity();
  const projects = useResource('projects', () => api.listProjects());
  const project = projects.data?.find((p) => p.id === stored) ?? projects.data?.[0];
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'' | DecisionKind>('');
  const decisions = useResource(project ? `mem:${project.id}:${kind}:${q}` : null, () =>
    api.listDecisions({
      project: project!.id,
      ...(kind ? { kind } : {}),
      ...(q.trim() ? { q } : {}),
      includeInactive: true,
    }),
  );
  const handoffs = useResource(project ? `handoffs:${project.id}` : null, () =>
    api.listHandoffs({ project: project!.id }),
  );
  const [form, setForm] = useState({ kind: 'architecture' as DecisionKind, title: '', body: '' });
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Memory"
        description="Structured project knowledge: decisions, rejected approaches, known issues and handoffs. Plain filtering, no embeddings."
      >
        <div className="flex gap-2 px-6 pb-3">
          <Input
            aria-label="Search memory"
            placeholder="Search decisions…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="max-w-sm"
          />
          <Select
            aria-label="Kind"
            className="w-auto"
            value={kind}
            onChange={(e) => setKind(e.target.value as DecisionKind)}
          >
            <option value="">All kinds</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {humanize(k)}
              </option>
            ))}
          </Select>
        </div>
      </PageHeader>
      <ErrorNote error={decisions.error} />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Section title="Decisions & knowledge" count={decisions.data?.length}>
          <Panel>
            {(decisions.data ?? []).length === 0 ? (
              <Empty title="Nothing recorded yet">
                Record with <Mono>pnpm ycs decide</Mono> or the form on the right.
              </Empty>
            ) : (
              <ul className="divide-y divide-line">
                {decisions.data!.map((d) => (
                  <li key={d.id} className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Badge tone={kindTone[d.kind]}>{humanize(d.kind)}</Badge>
                      {d.status !== 'active' && <Badge>{d.status}</Badge>}
                      <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                        {d.title}
                      </h3>
                      <ProvenanceBadge source={d.provenance.source} />
                    </div>
                    <p className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-wrap text-fg/85">
                      {d.body}
                    </p>
                    <p className="mt-1.5 text-2xs text-faint">
                      <Actor actor={d.provenance.reportedBy} link={false} /> ·{' '}
                      {relTime(d.createdAt)}
                      {d.evidenceIds.length > 0 && ` · ${d.evidenceIds.length} evidence`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </Section>
        <div className="space-y-6">
          <Section title="Record knowledge">
            <Panel className="p-4">
              <form
                className="space-y-2.5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!me || !project) return setError('Choose your identity in Settings first.');
                  setError(null);
                  try {
                    await api.recordDecision({
                      project: project.id,
                      as: { kind: 'human', id: me.id },
                      ...form,
                      via: 'dashboard',
                    });
                    setForm({ ...form, title: '', body: '' });
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
              >
                <Select
                  aria-label="Kind"
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as DecisionKind })}
                >
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {humanize(k)}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label="Title"
                  placeholder="Title"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  required
                />
                <Textarea
                  aria-label="Body"
                  placeholder="What was decided and why"
                  value={form.body}
                  onChange={(e) => setForm({ ...form, body: e.target.value })}
                  required
                />
                {error && (
                  <p role="alert" className="text-xs text-bad">
                    {error}
                  </p>
                )}
                <Button type="submit" variant="primary" className="w-full">
                  Record
                </Button>
              </form>
            </Panel>
          </Section>
          <Section title="Handoffs" count={handoffs.data?.length}>
            <Panel>
              {(handoffs.data ?? []).length === 0 ? (
                <Empty title="No handoffs yet" />
              ) : (
                <ul className="divide-y divide-line">
                  {handoffs.data!.map((h) => (
                    <li key={h.id} className="px-3 py-2.5 text-[13px]">
                      <div className="flex items-center gap-1.5">
                        <Actor actor={h.from} />
                        <span className="text-faint">→</span>
                        {h.to ? <Actor actor={h.to} /> : '—'}
                      </div>
                      <p className="mt-1 text-xs text-muted">{h.nextAction}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </Section>
        </div>
      </div>
    </>
  );
}
