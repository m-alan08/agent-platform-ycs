'use client';

import type { TeamAgent, TeamAgentStatus, TeamHandoff, TeamPerson } from '@ycs/protocol';
import Link from 'next/link';
import { OriginBadge, ProviderMark } from '@/components/directory';
import { ConnectionBadge } from '@/components/status';
import { Badge, Empty, ErrorNote, PageHeader, Panel, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { APP_NAME } from '@/lib/apps';
import { relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const STATUS: Record<
  TeamAgentStatus,
  { tone: 'bad' | 'warn' | 'accent' | 'neutral'; label: string }
> = {
  limited: { tone: 'bad', label: 'At its limit' },
  near_limit: { tone: 'warn', label: 'Near its limit' },
  blocked: { tone: 'bad', label: 'Blocked' },
  working: { tone: 'accent', label: 'Working' },
  idle: { tone: 'neutral', label: 'Idle' },
};

const DESCRIPTION = {
  owner: 'Everyone in the workspace and what their agents are doing.',
  manager: 'You, the people who report to you, and what their agents are doing.',
  member: 'Your agents and what they are doing.',
};

export default function TeamPage() {
  const { auth, session } = useIdentity();
  const team = useResource(`team:${auth}`, async () => (auth === 'required' ? api.team() : null));
  const people = team.data?.people ?? [];
  return (
    <>
      <PageHeader
        title="Team"
        description={session?.role ? DESCRIPTION[session.role] : 'People, their agents and limits.'}
      />
      <ErrorNote error={team.error} />
      <div className="space-y-6 p-6">
        {auth === 'off' ? (
          <Panel>
            <Empty title="Needs a shared server">
              Without sign-in the platform cannot tell who is asking, so it cannot decide whose
              agents to show. Connect to your team server in{' '}
              <Link href="/settings" className="underline">
                Settings
              </Link>
              .
            </Empty>
          </Panel>
        ) : (
          people.map((p) => <Person key={p.developerId} person={p} people={people} />)
        )}
      </div>
    </>
  );
}

function Person({ person, people }: { person: TeamPerson; people: TeamPerson[] }) {
  const manager = people.find((p) => p.developerId === person.managerId);
  return (
    <Section
      title={person.displayName}
      count={person.agents.length}
      action={
        <span className="flex items-center gap-2 text-xs text-muted">
          {manager && `reports to ${manager.displayName}`}
          {person.role !== 'member' && <Badge>{person.role}</Badge>}
        </span>
      }
    >
      <Panel className="overflow-x-auto">
        {person.agents.length ? (
          <table className="w-full min-w-[720px] table-fixed text-left text-[13px]">
            <thead className="border-b border-line text-2xs font-medium tracking-wide text-faint uppercase">
              <tr>
                <th className="w-[26%] px-3 py-2 font-medium">Agent</th>
                <th className="w-[16%] px-3 py-2 font-medium">Status</th>
                <th className="w-[32%] px-3 py-2 font-medium">Current task</th>
                <th className="w-[14%] px-3 py-2 font-medium">Limit used</th>
                <th className="w-[12%] px-3 py-2 font-medium">Connection</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {person.agents.map((a) => (
                <AgentRow key={a.id} a={a} />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="px-3 py-3 text-xs text-muted">No agents registered.</p>
        )}
        {person.recentHandoffs.length > 0 && (
          <div className="border-t border-line px-3 py-2.5">
            <h3 className="mb-1.5 text-2xs font-medium tracking-wide text-faint uppercase">
              Recent handoffs
            </h3>
            <ul className="space-y-1.5">
              {person.recentHandoffs.map((h) => (
                <HandoffRow key={h.id} h={h} />
              ))}
            </ul>
          </div>
        )}
      </Panel>
    </Section>
  );
}

function AgentRow({ a }: { a: TeamAgent }) {
  const status = STATUS[a.status];
  const used = a.usage?.usedPercent;
  return (
    <tr>
      <td className="px-3 py-2.5">
        <Link href={`/agents/${a.id}`} className="flex items-center gap-2 font-medium">
          <ProviderMark provider={a.provider} />
          <span className="truncate">{a.displayName}</span>
          {a.app && <span className="text-2xs text-faint">{APP_NAME[a.app]}</span>}
          <OriginBadge origin={a.origin} />
        </Link>
      </td>
      <td className="px-3">
        <Badge tone={status.tone}>{status.label}</Badge>
      </td>
      <td className="truncate px-3">
        {!a.currentTask ? (
          <span className="text-faint">—</span>
        ) : a.currentTask.private ? (
          <span className="text-muted" title="This project is not shared with you">
            Private project
          </span>
        ) : (
          <Link
            href={`/tasks?id=${a.currentTask.id}`}
            title={`${a.currentTask.title} (${a.currentTask.projectName})`}
            className="hover:underline"
          >
            {a.currentTask.title}
          </Link>
        )}
      </td>
      <td className="px-3 text-xs tabular-nums">
        {typeof used === 'number' ? (
          `${Math.floor(used)}%`
        ) : (
          <span className="text-faint">{a.usage ? '—' : 'not reported'}</span>
        )}
        {a.usage?.resetsAt && (
          <div className="text-2xs text-faint">
            resets{' '}
            {new Date(a.usage.resetsAt).toLocaleString([], {
              weekday: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
        )}
      </td>
      <td className="px-3">
        <ConnectionBadge state={a.connection} />
      </td>
    </tr>
  );
}

function HandoffRow({ h }: { h: TeamHandoff }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-xs">
      <span className="w-20 shrink-0 text-faint tabular-nums">{relTime(h.createdAt)}</span>
      {h.private ? (
        <span className="text-muted">Private project</span>
      ) : (
        <span className="min-w-0 flex-1 truncate max-sm:basis-full" title={h.nextAction}>
          <Link href={`/tasks?id=${h.taskId}`} className="hover:underline">
            {h.taskTitle}
          </Link>
          <span className="text-muted">
            {' '}
            · {h.fromName} → {h.toName ?? 'nobody available'}
          </span>
        </span>
      )}
      {!h.private && h.automatic && <Badge title="Passed on at a usage limit">automatic</Badge>}
      {!h.private && h.source === 'system_derived' && (
        <Badge title="Assembled from records; the agent did not write it">written by system</Badge>
      )}
    </li>
  );
}
