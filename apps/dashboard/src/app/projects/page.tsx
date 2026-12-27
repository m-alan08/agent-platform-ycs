'use client';

import { Field } from '@/components/field';
import { slugProblem, tidyRepository, tidySlug } from '@/lib/tidy';
import { Skeleton } from '@/components/skeleton';
import type { Project } from '@ycs/protocol';
import { useState } from 'react';
import { Actor } from '@/components/directory';
import { Guide } from '@/components/knowledge';
import { WithPreview } from '@/components/preview';
import {
  Button,
  Empty,
  ErrorNote,
  Input,
  List,
  PageHeader,
  Panel,
  usePending,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

function Details({ slug }: { slug: string }) {
  const c = useResource(`ctx:${slug}`, () => api.projectContext(slug));
  if (!c.data) return c.error ? <ErrorNote error={c.error} /> : <Skeleton shape="lines" rows={4} />;
  const d = c.data;
  const facts: Array<[string, React.ReactNode]> = [
    ['Repositories', d.repositories.map((r) => r.name).join(', ') || 'None'],
    [
      'Agents',
      d.activeAgents.length ? (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {d.activeAgents.map((a) => (
            <Actor key={a.agent.id} actor={{ kind: 'agent', id: a.agent.id }} />
          ))}
        </span>
      ) : (
        'None'
      ),
    ],
    ['Open tasks', d.openTasks.length],
    ['Open reviews', d.pendingReviews.length],
    ['Decisions', d.decisions.length + d.knownIssues.length + d.rejectedApproaches.length],
  ];
  return (
    <>
      {d.project.description && <p className="mb-2 text-muted">{d.project.description}</p>}
      <dl className="space-y-1.5">
        {facts.map(([k, v]) => (
          <div key={k} className="flex gap-3">
            <dt className="w-24 shrink-0 text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Row({ p }: { p: Project }) {
  const { setProjectId, projectId, me } = useIdentity();
  const [open, setOpen] = useState(false);
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="min-w-0 flex-1 truncate py-1 text-left font-medium hover:underline"
        >
          {p.name}
        </button>
        {projectId === p.id ? (
          <span className="text-xs text-muted">Current</span>
        ) : (
          <Button size="sm" aria-label={`Use ${p.name}`} onClick={() => setProjectId(p.id)}>
            Use
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-3 space-y-4 text-xs">
          <Guide projectId={p.id} me={me?.id} />
          <Details slug={p.slug} />
        </div>
      )}
    </li>
  );
}

function NewProject({ onDone }: { onDone: () => void }) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  // Offered where GitHub is linked, so that a repository is picked rather than remembered.
  const { auth } = useIdentity();
  const known = useResource(auth === 'required' ? 'github-repos' : null, () => api.githubRepos());
  const [repo, setRepo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  return (
    <Panel className="p-4">
      <form
        className="space-y-2.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          await run(
            async () => {
              const repository = tidyRepository(repo);
              await api.createProject({
                slug: tidySlug(slug),
                name: name.trim(),
                repositories: repository ? [{ name: repository }] : [],
              });
              onDone();
            },
            (err) => setError(err.message),
          );
        }}
      >
        <Field value={name} problem={(v) => (v.trim() ? null : 'Give it a name')}>
          {(f) => (
            <Input
              {...f}
              aria-label="Name"
              placeholder="Name"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          )}
        </Field>
        <Field
          value={slug}
          tidy={tidySlug}
          onTidy={setSlug}
          problem={(v) => slugProblem(tidySlug(v))}
        >
          {(f) => (
            <Input
              {...f}
              aria-label="Short name"
              placeholder="Short name, e.g. web-shop"
              autoCapitalize="none"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              required
            />
          )}
        </Field>
        <datalist id="known-repositories">
          {known.data?.repos.map((r) => (
            <option key={r.id} value={r.fullName} />
          ))}
        </datalist>
        <Field
          value={repo}
          tidy={tidyRepository}
          onTidy={setRepo}
          problem={(v) =>
            tidyRepository(v).length > 120
              ? 'At most 120 characters'
              : /:\/\//.test(tidyRepository(v))
                ? 'Use a GitHub address or owner/name'
                : null
          }
        >
          {(f) => (
            <Input
              {...f}
              aria-label="Repository"
              list="known-repositories"
              placeholder="Repository (optional)"
              autoCapitalize="none"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-xs text-bad">
            {error}
          </p>
        )}
        <Button
          type="submit"
          variant="primary"
          state={state}
          pendingLabel="Creating…"
          doneLabel="Created"
        >
          Create
        </Button>
      </form>
    </Panel>
  );
}

export default function ProjectsPage() {
  const projects = useResource('projects', () => api.listProjects());
  const [creating, setCreating] = useState(false);
  return (
    <WithPreview>
      <PageHeader
        title="Projects"
        actions={
          <Button size="sm" variant="primary" onClick={() => setCreating(!creating)}>
            {creating ? 'Cancel' : 'New project'}
          </Button>
        }
      />
      <ErrorNote error={projects.error} />
      <div className="mx-auto w-full max-w-3xl space-y-6 p-6 max-sm:px-4">
        {creating && <NewProject onDone={() => setCreating(false)} />}
        {!projects.data && !projects.error && <Skeleton rows={2} />}
        {projects.data?.length === 0 && <Empty title="No projects yet" />}
        {!!projects.data?.length && (
          <List>
            {projects.data.map((p) => (
              <Row key={p.id} p={p} />
            ))}
          </List>
        )}
      </div>
    </WithPreview>
  );
}
