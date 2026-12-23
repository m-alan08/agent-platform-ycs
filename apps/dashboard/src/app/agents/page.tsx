'use client';

import type { AgentSummary } from '@ycs/protocol';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { OriginBadge, ProviderMark, providerLabel } from '@/components/directory';
import { ConnectionBadge } from '@/components/status';
import { Badge, Empty, ErrorNote, Mono, PageHeader, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { relTime } from '@/lib/format';
import { useResource } from '@/lib/live';

type GroupBy = 'none' | 'developer' | 'project' | 'repository' | 'provider';
const GROUPS: Array<[GroupBy, string]> = [
  ['none', 'No grouping'],
  ['developer', 'By developer'],
  ['project', 'By project'],
  ['repository', 'By repository'],
  ['provider', 'By provider'],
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
  const blockedBy = new Map<string, Array<{ id: string; title: string; reason?: string }>>();
  for (const t of blocked.data ?? [])
    if (t.assignee?.kind === 'agent')
      blockedBy.set(t.assignee.id, [
        ...(blockedBy.get(t.assignee.id) ?? []),
        { id: t.id, title: t.title, ...(t.blockedReason ? { reason: t.blockedReason } : {}) },
      ]);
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
        return s ? (projectName.get(s.projectId) ?? s.projectId) : 'No session yet';
      case 'repository':
        return s?.repositoryId
          ? (repos.data?.get(s.repositoryId) ?? s.repositoryId)
          : 'No repository reported';
      case 'provider':
        return providerLabel[a.agent.provider] ?? a.agent.provider;
      default:
        return '';
    }
  };
  const groups = new Map<string, AgentSummary[]>();
  for (const a of list) groups.set(keyOf(a), [...(groups.get(keyOf(a)) ?? []), a]);
  const ordered = [...groups.entries()].sort(([x], [y]) => x.localeCompare(y));
  return (
    <>
      <PageHeader
        title="Agents"
        description="Every registered agent across providers, developers and worktrees."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={showSimulated}
                onChange={(e) => setShowSimulated(e.target.checked)}
              />
              Include test &amp; demo agents ({simulated.length})
            </label>
            <Select
              aria-label="Group by"
              className="w-auto"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as GroupBy)}
            >
              {GROUPS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Provider"
              className="w-auto"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="">All providers</option>
              <option value="claude-code">Claude Code</option>
              <option value="codex">Codex</option>
            </Select>
          </div>
        }
      />
      <ErrorNote error={agents.error} />
      <div className="p-6">
        <Panel className="overflow-x-auto">
          {list.length === 0 && !agents.loading && simulated.length > 0 && !showSimulated ? (
            <Empty title="No live agents">
              {simulated.length} test or demo agent(s) are hidden. They are not real connected
              agents; tick “Include test &amp; demo agents” to see them.
            </Empty>
          ) : list.length === 0 && !agents.loading ? (
            <Empty title="No agents registered yet">
              Agents appear after they register:{' '}
              <Mono>pnpm ycs register --provider codex --key codex:you:worktree …</Mono>
            </Empty>
          ) : (
            <table className="w-full min-w-[960px] text-left text-[13px]">
              <thead className="border-b border-line text-2xs font-medium tracking-wide text-faint uppercase">
                <tr>
                  {[
                    'Agent',
                    'Connection',
                    'Status',
                    'Branch / worktree',
                    'Current task',
                    'Blocked',
                    'Inbox',
                    'Latest test',
                    'Last heartbeat',
                  ].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              {ordered.map(([group, members]) => (
                <tbody key={group || 'all'} className="divide-y divide-line border-b border-line">
                  {groupBy !== 'none' && (
                    <tr className="bg-raised/40">
                      <th colSpan={9} className="px-3 py-1.5 text-xs font-medium">
                        {group}{' '}
                        <span className="font-normal text-faint">
                          · {members.length} agent{members.length === 1 ? '' : 's'} ·{' '}
                          {members.filter((m) => m.connection === 'online').length} online
                          {members.some((m) => m.pendingInbox)
                            ? ` · ${members.reduce((n, m) => n + m.pendingInbox, 0)} pending`
                            : ''}
                        </span>
                      </th>
                    </tr>
                  )}
                  {members.map((a) => {
                    const s = a.currentSession;
                    return (
                      <tr key={a.agent.id} className="hover:bg-raised/50">
                        <td className="px-3 py-2.5">
                          <Link
                            href={`/agents/${a.agent.id}`}
                            className="flex items-center gap-2.5"
                          >
                            <ProviderMark provider={a.agent.provider} size="md" />
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5 font-medium">
                                {a.agent.displayName} <OriginBadge origin={a.agent.origin} />
                              </span>
                              <span className="block text-xs text-muted">
                                {providerLabel[a.agent.provider]} · {a.developer.displayName}
                              </span>
                            </span>
                          </Link>
                        </td>
                        <td className="px-3">
                          <ConnectionBadge state={a.connection} />
                        </td>
                        <td className="max-w-[220px] px-3">
                          <div className="truncate text-xs">
                            {s ? s.reportedStatus : a.restricted ? 'not visible to you' : '—'}
                          </div>
                          {s?.statusNote && (
                            <div className="truncate text-xs text-muted">{s.statusNote}</div>
                          )}
                        </td>
                        <td className="px-3">
                          <Mono>{s?.branch ?? '—'}</Mono>
                          {s?.worktree && <div className="text-2xs text-faint">{s.worktree}</div>}
                        </td>
                        <td className="px-3">
                          {s?.currentTaskId ? (
                            <Link href={`/tasks?id=${s.currentTaskId}`}>
                              <Mono>{s.currentTaskId.slice(-8)}</Mono>
                            </Link>
                          ) : (
                            <span className="text-faint">—</span>
                          )}
                        </td>
                        <td className="px-3">
                          {blockedBy.get(a.agent.id)?.length ? (
                            <Link href={`/tasks?id=${blockedBy.get(a.agent.id)![0]!.id}`}>
                              <Badge
                                tone="bad"
                                title={blockedBy
                                  .get(a.agent.id)!
                                  .map((b) => `${b.title}${b.reason ? `: ${b.reason}` : ''}`)
                                  .join('\n')}
                              >
                                {blockedBy.get(a.agent.id)!.length} blocked
                              </Badge>
                            </Link>
                          ) : (
                            <span className="text-faint">—</span>
                          )}
                        </td>
                        <td className="px-3">
                          {a.pendingInbox ? (
                            <Badge tone="warn">{a.pendingInbox} pending</Badge>
                          ) : (
                            <span className="text-faint">{a.restricted ? '—' : 0}</span>
                          )}
                        </td>
                        <td className="px-3">
                          {a.latestTest ? (
                            <Badge
                              tone={
                                a.latestTest.failed === 0 && a.latestTest.exitCode === 0
                                  ? 'ok'
                                  : 'bad'
                              }
                              title={`${a.latestTest.command} (${a.latestTest.source})`}
                            >
                              {a.latestTest.passed}✓{' '}
                              {a.latestTest.failed ? `${a.latestTest.failed}✕` : ''}
                            </Badge>
                          ) : (
                            <span className="text-faint">—</span>
                          )}
                        </td>
                        <td className="px-3 text-xs text-muted tabular-nums">
                          {relTime(s?.lastHeartbeatAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}
