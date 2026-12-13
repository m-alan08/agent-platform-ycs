'use client';

import Link from 'next/link';
import { useState } from 'react';
import { OriginBadge, ProviderMark, providerLabel } from '@/components/directory';
import { ConnectionBadge } from '@/components/status';
import { Badge, Empty, ErrorNote, Mono, PageHeader, Panel, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { relTime } from '@/lib/format';
import { useResource } from '@/lib/live';

export default function AgentsPage() {
  const [provider, setProvider] = useState('');
  const agents = useResource(`agents:${provider}`, () =>
    api.listAgents(provider ? { provider } : {}),
  );
  const list = agents.data ?? [];
  return (
    <>
      <PageHeader
        title="Agents"
        description="Every registered agent across providers, developers and worktrees."
        actions={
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
        }
      />
      <ErrorNote error={agents.error} />
      <div className="p-6">
        <Panel className="overflow-x-auto">
          {list.length === 0 && !agents.loading ? (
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
              <tbody className="divide-y divide-line">
                {list.map((a) => {
                  const s = a.currentSession;
                  return (
                    <tr key={a.agent.id} className="hover:bg-raised/50">
                      <td className="px-3 py-2.5">
                        <Link href={`/agents/${a.agent.id}`} className="flex items-center gap-2.5">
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
                        <ConnectionBadge state={s?.connection} />
                      </td>
                      <td className="max-w-[220px] px-3">
                        <div className="truncate text-xs">{s ? s.reportedStatus : '—'}</div>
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
                        {a.pendingInbox ? (
                          <Badge tone="warn">{a.pendingInbox} pending</Badge>
                        ) : (
                          <span className="text-faint">0</span>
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
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}
