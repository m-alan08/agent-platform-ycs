'use client';

import { useState } from 'react';
import { Actor } from '@/components/directory';
import { ConnectionBadge } from '@/components/status';
import { Button, Empty, ErrorNote, Input, Mono, PageHeader, Panel, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

function ProjectCard({ slug }: { slug: string }) {
  const ctx = useResource(`ctx:${slug}`, () => api.projectContext(slug));
  const c = ctx.data;
  if (!c) return null;
  const devs = new Map(c.activeAgents.map((a) => [a.developer.id, a.developer.displayName]));
  return (
    <Panel className="p-5">
      <div className="flex items-baseline gap-3">
        <h2 className="text-[15px] font-semibold">{c.project.name}</h2>
        <Mono>{c.project.slug}</Mono>
      </div>
      {c.project.description && <p className="mt-1 text-xs text-muted">{c.project.description}</p>}
      <div className="mt-4 grid gap-6 md:grid-cols-3">
        <Section title="Repositories" count={c.repositories.length}>
          <ul className="space-y-1 text-[13px]">
            {c.repositories.map((r) => (
              <li key={r.id}>
                <Mono>{r.name}</Mono>
              </li>
            ))}
          </ul>
        </Section>
        <Section title="Connected agents" count={c.activeAgents.length}>
          <ul className="space-y-1.5 text-[13px]">
            {c.activeAgents.map((a) => (
              <li key={a.agent.id} className="flex items-center gap-2">
                <Actor actor={{ kind: 'agent', id: a.agent.id }} />
                <span className="flex-1" />
                <ConnectionBadge state={a.currentSession?.connection} />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-2xs text-faint">
            Developers: {[...devs.values()].join(', ') || '—'}
          </p>
        </Section>
        <Section title="Activity">
          <dl className="space-y-1 text-[13px]">
            <div className="flex justify-between">
              <dt className="text-muted">Open tasks</dt>
              <dd className="tabular-nums">{c.openTasks.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Pending reviews</dt>
              <dd className="tabular-nums">{c.pendingReviews.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Decisions recorded</dt>
              <dd className="tabular-nums">
                {c.decisions.length + c.knownIssues.length + c.rejectedApproaches.length}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">Coordination signals</dt>
              <dd className="tabular-nums">{c.signals.length}</dd>
            </div>
          </dl>
        </Section>
      </div>
    </Panel>
  );
}

export default function ProjectsPage() {
  const projects = useResource('projects', () => api.listProjects());
  const { setProjectId, projectId } = useIdentity();
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="Projects"
        description="Projects are an explicit allowlist. Agents can only register into projects listed here."
      />
      <ErrorNote error={projects.error} />
      <div className="space-y-6 p-6">
        {(projects.data ?? []).length === 0 && <Empty title="No projects yet" />}
        {(projects.data ?? []).map((p) => (
          <div key={p.id} className="space-y-2">
            <div className="flex justify-end">
              <Button
                size="sm"
                variant={projectId === p.id ? 'primary' : 'outline'}
                onClick={() => setProjectId(p.id)}
              >
                {projectId === p.id ? 'Current project' : 'Use as current project'}
              </Button>
            </div>
            <ProjectCard slug={p.slug} />
          </div>
        ))}
        <Section title="Add project to allowlist">
          <Panel className="p-4">
            <form
              className="grid gap-2.5 sm:grid-cols-[160px_1fr_1fr_auto]"
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await api.createProject({
                    slug,
                    name,
                    repositories: repo ? [{ name: repo }] : [],
                  });
                  setSlug('');
                  setName('');
                  setRepo('');
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
            >
              <Input
                aria-label="Slug"
                placeholder="slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                required
              />
              <Input
                aria-label="Name"
                placeholder="Display name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              <Input
                aria-label="Repository"
                placeholder="Repository name (optional)"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
              />
              <Button type="submit" variant="primary">
                Add
              </Button>
            </form>
            {error && (
              <p role="alert" className="mt-2 text-xs text-bad">
                {error}
              </p>
            )}
          </Panel>
        </Section>
      </div>
    </>
  );
}
