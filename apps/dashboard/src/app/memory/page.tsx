'use client';

import { Skeleton } from '@/components/skeleton';
import type { DecisionKind } from '@ycs/protocol';
import { useState } from 'react';
import { Actor } from '@/components/directory';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Fold,
  Input,
  List,
  PageHeader,
  Panel,
  Select,
  Textarea,
  usePending,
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
  const [adding, setAdding] = useState(false);
  const [state, run] = usePending();

  return (
    <>
      <PageHeader
        title="Decisions"
        actions={
          <Button size="sm" variant="primary" onClick={() => setAdding(!adding)}>
            {adding ? 'Cancel' : 'New'}
          </Button>
        }
      >
        <div className="mx-auto flex max-w-3xl gap-2 px-6 pb-3 max-sm:px-4">
          <Input
            aria-label="Search decisions"
            placeholder="Search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Select
            aria-label="Kind"
            className="w-auto"
            value={kind}
            onChange={(e) => setKind(e.target.value as DecisionKind)}
          >
            <option value="">Everything</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {humanize(k)}
              </option>
            ))}
          </Select>
        </div>
      </PageHeader>
      <ErrorNote error={decisions.error} />
      <div className="mx-auto max-w-3xl space-y-6 p-6 max-sm:px-4">
        {adding && (
          <Panel className="p-4">
            <form
              className="space-y-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!me || !project) return setError('Choose your identity in Settings first.');
                setError(null);
                await run(
                  async () => {
                    await api.recordDecision({
                      project: project.id,
                      as: { kind: 'human', id: me.id },
                      ...form,
                      via: 'dashboard',
                    });
                    setForm({ ...form, title: '', body: '' });
                    setAdding(false);
                  },
                  (err) => setError(err.message),
                );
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
              <Button
                type="submit"
                variant="primary"
                state={state}
                pendingLabel="Saving…"
                doneLabel="Saved"
              >
                Save
              </Button>
            </form>
          </Panel>
        )}
        {!decisions.data && !decisions.error && <Skeleton />}
        {decisions.data?.length === 0 && <Empty title="Nothing here yet" />}
        {!!decisions.data?.length && (
          <List>
            {decisions.data.map((d) => (
              <li key={d.id}>
                <details>
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-raised/50 [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1 truncate font-medium">{d.title}</span>
                    {d.status !== 'active' && <Badge>{d.status}</Badge>}
                    <span className="shrink-0 text-xs text-muted">{humanize(d.kind)}</span>
                  </summary>
                  <div className="px-4 pb-3">
                    <p className="leading-relaxed break-words whitespace-pre-wrap">{d.body}</p>
                    <p className="mt-2 text-xs text-faint">
                      <Actor actor={d.provenance.reportedBy} link={false} /> ·{' '}
                      {relTime(d.createdAt)}
                    </p>
                  </div>
                </details>
              </li>
            ))}
          </List>
        )}
        {!!handoffs.data?.length && (
          <Fold title="Handoffs" count={handoffs.data.length}>
            <ul className="space-y-3">
              {handoffs.data.map((h) => (
                <li key={h.id}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Actor actor={h.from} />
                    <span className="text-faint">→</span>
                    {h.to ? <Actor actor={h.to} /> : 'nobody'}
                  </div>
                  <p className="mt-1 text-xs text-muted">{h.nextAction}</p>
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </div>
    </>
  );
}
