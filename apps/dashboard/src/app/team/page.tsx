'use client';

import { Skeleton } from '@/components/skeleton';
import type { TeamAgent, TeamAgentStatus, TeamHandoff, TeamPerson } from '@ycs/protocol';
import Link from 'next/link';
import { useState } from 'react';
import { OriginBadge, ProviderMark } from '@/components/directory';
import { KnownAbout } from '@/components/knowledge';
import { Badge, Empty, ErrorNote, Fold, List, PageHeader, Panel, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { APP_NAME } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { usePaced } from '@/lib/live';
import { Exchanges, Work } from './work';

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

export default function TeamPage() {
  const { auth, session } = useIdentity();
  const team = usePaced(auth === 'required' ? 'team' : null, async () => ({
    ...(await api.team()),
    read: Date.now(),
  }));
  const people = team.data?.people ?? [];
  return (
    <>
      <PageHeader title="Team" />
      <ErrorNote error={team.error} />
      <div className="mx-auto max-w-3xl space-y-8 p-6 max-sm:px-4">
        {!team.data && !team.error && auth !== 'off' && <Skeleton />}
        {auth === 'off' ? (
          <Panel>
            <Empty title="Needs a shared server">
              <Link href="/settings" className="underline">
                Connect to one
              </Link>
            </Empty>
          </Panel>
        ) : (
          <>
            {team.data?.work && (
              <Work work={team.data.work} now={team.data.generatedAt} read={team.data.read} />
            )}
            <Exchanges exchanges={team.data?.exchanges ?? []} />
            {people.map((p) => (
              <Person
                key={p.developerId}
                person={p}
                people={people}
                founder={session?.role === 'owner'}
              />
            ))}
          </>
        )}
      </div>
    </>
  );
}

/** For the founder: what this person's AIs know about them. */
function Known({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold title="Memory" onOpen={() => setOpen(true)}>
      {open && <KnownAbout personId={id} />}
    </Fold>
  );
}

function Person({
  person,
  people,
  founder,
}: {
  person: TeamPerson;
  people: TeamPerson[];
  founder: boolean;
}) {
  const manager = people.find((p) => p.developerId === person.managerId);
  return (
    <Section
      title={person.displayName}
      action={
        <span className="text-xs text-muted">
          {[person.role !== 'member' && person.role, manager && `reports to ${manager.displayName}`]
            .filter(Boolean)
            .join(', ')}
        </span>
      }
    >
      {person.agents.length ? (
        <List>
          {person.agents.map((a) => (
            <AgentRow key={a.id} a={a} />
          ))}
        </List>
      ) : (
        <p className="text-xs text-muted">No agents yet</p>
      )}
      {founder && (
        <div className="mt-2">
          <Known id={person.developerId} />
        </div>
      )}
      {person.recentHandoffs.length > 0 && (
        <div className="mt-2">
          <Fold title="Handoffs" count={person.recentHandoffs.length}>
            <ul className="space-y-2">
              {person.recentHandoffs.map((h) => (
                <HandoffRow key={h.id} h={h} />
              ))}
            </ul>
          </Fold>
        </div>
      )}
    </Section>
  );
}

function AgentRow({ a }: { a: TeamAgent }) {
  const status = STATUS[a.status];
  const left = usageNotes(a.usage);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <ProviderMark provider={a.provider} app={a.app} size="md" />
      <div className="min-w-0 flex-1">
        <Link href={`/agents/${a.id}`} className="flex items-center gap-1.5 font-medium">
          <span className="truncate hover:underline">{a.displayName}</span>
          {a.app && a.displayName !== APP_NAME[a.app] && (
            <span className="text-2xs font-normal text-faint">{APP_NAME[a.app]}</span>
          )}
          <OriginBadge origin={a.origin} />
        </Link>
        {a.currentTask && (
          <div className="truncate text-xs text-muted">
            {a.currentTask.private ? (
              'Private project'
            ) : (
              <Link href={`/tasks?id=${a.currentTask.id}`} className="hover:underline">
                {a.currentTask.title}
              </Link>
            )}
          </div>
        )}
      </div>
      <div className="shrink-0 text-right">
        <Badge tone={status.tone}>{status.label}</Badge>
        {left && <div className="mt-1 text-2xs text-muted">{left}</div>}
      </div>
    </li>
  );
}

function HandoffRow({ h }: { h: TeamHandoff }) {
  if (h.private) return <li className="text-xs text-muted">Private project</li>;
  return (
    <li className="text-xs">
      <Link href={`/tasks?id=${h.taskId}`} className="hover:underline">
        {h.taskTitle}
      </Link>
      <div className="text-muted">
        {[
          `${h.fromName} → ${h.toName ?? 'nobody available'}`,
          relTime(h.createdAt),
          h.automatic && 'automatic',
          h.source === 'system_derived' && 'written by the system',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
    </li>
  );
}
