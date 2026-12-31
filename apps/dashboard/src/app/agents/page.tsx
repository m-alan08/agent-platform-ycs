'use client';

import { Skeleton } from '@/components/skeleton';
import type { AgentSummary } from '@ycs/protocol';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { OriginBadge, ProviderMark, providerName } from '@/components/directory';
import { ConnectionBadge } from '@/components/status';
import {
  Button,
  Empty,
  ErrorNote,
  List,
  Menu,
  Page,
  PageHeader,
  Section,
  Select,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useResource } from '@/lib/live';

type GroupBy = 'none' | 'developer' | 'project' | 'repository' | 'provider';
const GROUPS: Array<[GroupBy, string]> = [
  ['developer', 'By person'],
  ['project', 'By project'],
  ['repository', 'By repository'],
  ['provider', 'By AI'],
  ['none', 'No groups'],
];

/** The session that best describes where the agent works now (current, else most recent). */
const whereNow = (a: AgentSummary) => a.currentSession ?? a.sessions[0] ?? null;

export default function AgentsPage() {
  const [provider, setProvider] = useState('');
  const [groupBy, setGroupBy] = useState<GroupBy>('developer');
  const [showSimulated, setShowSimulated] = useState(false);
  const agents = useResource(`agents:${provider}`, () =>
    api.listAgents(provider ? { provider } : {}),
  );
  const projects = useResource('projects', () => api.listProjects());
  const blocked = useResource('tasks:blocked', () =>
    api.listTasks({ state: 'blocked', limit: 200 }),
  );
  const blockedAgents = new Set(
    (blocked.data ?? []).flatMap((t) => (t.assignee?.kind === 'agent' ? [t.assignee.id] : [])),
  );
  const projectIds = useMemo(
    () =>
      [
        ...new Set((agents.data ?? []).map((a) => whereNow(a)?.projectId).filter(Boolean)),
      ].sort() as string[],
    [agents.data],
  );
  // Repository names come from project context; fetched only when grouping by repository.
  const repos = useResource(
    groupBy === 'repository' ? `repos:${projectIds.join(',')}` : 'repos:off',
    async () => {
      if (groupBy !== 'repository') return new Map<string, string>();
      const ctxs = await Promise.all(projectIds.map((id) => api.projectContext(id)));
      return new Map(
        ctxs.flatMap((c) =>
          c.repositories.map((r) => [r.id, `${c.project.slug}/${r.name}`] as const),
        ),
      );
    },
  );
  const all = agents.data ?? [];
  const simulated = all.filter((a) => a.agent.origin !== 'live');
  const list = showSimulated ? all : all.filter((a) => a.agent.origin === 'live');
  const projectName = new Map((projects.data ?? []).map((p) => [p.id, p.name]));
  const keyOf = (a: AgentSummary): string => {
    const s = whereNow(a);
    switch (groupBy) {
      case 'developer':
        return a.developer.displayName;
      case 'project':
        return s ? (projectName.get(s.projectId) ?? s.projectId) : 'No project yet';
      case 'repository':
        return s?.repositoryId ? (repos.data?.get(s.repositoryId) ?? s.repositoryId) : 'Unknown';
      case 'provider':
        return providerName(a.agent);
      default:
        return 'All';
    }
  };
  const groups = new Map<string, AgentSummary[]>();
  for (const a of list) groups.set(keyOf(a), [...(groups.get(keyOf(a)) ?? []), a]);
  const ordered = [...groups.entries()].sort(([x], [y]) => x.localeCompare(y));
  return (
    <>
      <PageHeader
        title="Agents"
        actions={
          <Menu label="Filter" active={!!provider || showSimulated}>
            <Select
              aria-label="Group by"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as GroupBy)}
            >
              {GROUPS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
            <Select aria-label="AI" value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="">All AIs</option>
              <option value="claude-code">Claude Code</option>
              <option value="codex">Codex</option>
              <option value="other">Other AIs</option>
            </Select>
            {simulated.length > 0 && (
              <label className="flex items-center gap-1.5 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={showSimulated}
                  onChange={(e) => setShowSimulated(e.target.checked)}
                />
                Test and demo agents ({simulated.length})
              </label>
            )}
          </Menu>
        }
      />
      <ErrorNote error={agents.error} />
      <Page>
        {!agents.data && !agents.error && <Skeleton rows={4} />}
        {list.length === 0 && !agents.loading && (
          <Empty title="No agents yet">
            {simulated.length > 0 ? (
              <Button size="sm" onClick={() => setShowSimulated(true)}>
                Show {simulated.length} test or demo
              </Button>
            ) : (
              <Link href="/connect" className="underline">
                Connect an AI
              </Link>
            )}
          </Empty>
        )}
        {ordered.map(([group, members]) => (
          <Section key={group} title={group}>
            <List>
              {members.map((a) => (
                <li key={a.agent.id}>
                  <Link
                    href={`/agents/${a.agent.id}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-raised/50"
                  >
                    <ProviderMark provider={a.agent.provider} app={a.agent.app} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">{a.agent.displayName}</span>
                        <OriginBadge origin={a.agent.origin} />
                      </span>
                      {/* One line under the name: what holds it up, else what it says it does. */}
                      {blockedAgents.has(a.agent.id) ? (
                        <span className="block truncate text-xs text-bad">Blocked</span>
                      ) : (
                        (a.pendingInbox > 0 || a.currentSession?.statusNote) && (
                          <span className="block truncate text-xs text-muted">
                            {[
                              a.pendingInbox > 0 && `${a.pendingInbox} unread`,
                              a.currentSession?.statusNote,
                            ]
                              .filter(Boolean)
                              .join(', ')}
                          </span>
                        )
                      )}
                    </span>
                    <ConnectionBadge state={a.connection} />
                  </Link>
                </li>
              ))}
            </List>
          </Section>
        ))}
      </Page>
    </>
  );
}
