'use client';

import { Skeleton } from '@/components/skeleton';
import type {
  LimitBoardAi,
  TeamAgent,
  TeamAgentStatus,
  TeamHandoff,
  TeamPerson,
} from '@ycs/protocol';
import Link from 'next/link';
import { useState } from 'react';
import { OriginBadge, ProviderMark } from '@/components/directory';
import { KnownAbout } from '@/components/knowledge';
import { StandingMark } from '@/components/standing';
import { Limits } from '@/components/usage';
import { AddPeople } from '@/components/channels/people';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Fold,
  List,
  Page,
  PageHeader,
  Section,
} from '@/components/ui';
import { api } from '@/lib/api';
import { APP_NAME } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { relTime } from '@/lib/format';
import { boardAi } from '@/lib/limit-board';
import { useIdentity } from '@/lib/identity';
import { usePaced, useResource } from '@/lib/live';
import { type Standing, inkOf } from '@/lib/states';
import { ThisWeek } from './week';
import { Exchanges, Work } from './work';

/** The mark is the one of a chat. An AI with nothing to do has neither a mark nor a word. */
const STATUS: Record<
  TeamAgentStatus,
  { tone: 'bad' | 'warn' | 'accent' | 'neutral'; label: string; standing?: Standing }
> = {
  limited: { tone: 'bad', label: 'At its limit', standing: 'waiting' },
  near_limit: { tone: 'warn', label: 'Near its limit' },
  blocked: { tone: 'bad', label: 'Blocked', standing: 'needs' },
  working: { tone: 'accent', label: 'Working', standing: 'working' },
  idle: { tone: 'neutral', label: 'Idle' },
};

export default function TeamPage() {
  const { auth, session, projectId: chosen } = useIdentity();
  const [adding, setAdding] = useState(false);
  const founder = auth === 'required' && session?.role === 'owner';
  // Who may add people: the founder, to the project they are in, or their first where none is chosen.
  const projects = useResource(founder ? 'projects' : null, () => api.listProjects());
  const projectId = chosen ?? projects.data?.[0]?.id ?? null;
  const mayAdd = founder && !!projectId;
  const team = usePaced(auth === 'required' ? 'team' : null, async () => ({
    ...(await api.team()),
    read: Date.now(),
  }));
  // For the founder alone: the server refuses it to everybody else.
  const limits = useResource(founder ? 'team-limits' : null, () => api.teamLimits());
  const people = team.data?.people ?? [];
  return (
    <>
      <PageHeader
        title="Team"
        actions={
          mayAdd && (
            <Button size="sm" aria-expanded={adding} onClick={() => setAdding(!adding)}>
              Add people
            </Button>
          )
        }
      />
      <ErrorNote error={team.error} />
      <Page>
        {mayAdd && adding && (
          <section aria-label="Add people" className="max-w-sm rounded-xl border border-line">
            <div className="pt-2">
              <AddPeople projectId={projectId} />
            </div>
          </section>
        )}
        {!team.data && !team.error && auth !== 'off' && <Skeleton />}
        {auth === 'off' ? (
          <Empty title="Needs a shared server">
            <Link href="/settings" className="underline">
              Connect to one
            </Link>
          </Empty>
        ) : (
          <>
            {founder && <ThisWeek />}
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
                limits={limits.data?.people.find((x) => x.developerId === p.developerId)?.ais}
              />
            ))}
          </>
        )}
      </Page>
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

/** For the founder: each of this person's AIs, how full its limits are and how often it ran out. */
function LimitsOf({ ais }: { ais: LimitBoardAi[] }) {
  const board = ais.map((a) => boardAi(a));
  return (
    <>
      {board.map((a) => a.ranOut && <p key={a.id}>{a.ranOut}</p>)}
      <Fold title="Limits">
        <ul className="space-y-4">
          {board.map((a) => (
            <li key={a.id}>
              <p className="mb-2 text-xs font-medium">{a.name}</p>
              {a.rows.length ? (
                <div className="max-w-xs">
                  <Limits rows={a.rows} />
                </div>
              ) : (
                <p className="text-xs text-muted">{a.none}</p>
              )}
              {a.counts && <p className="mt-2 text-xs text-muted">{a.counts}</p>}
            </li>
          ))}
        </ul>
      </Fold>
    </>
  );
}

function Person({
  person,
  people,
  founder,
  limits,
}: {
  person: TeamPerson;
  people: TeamPerson[];
  founder: boolean;
  limits?: LimitBoardAi[] | undefined;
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
      {founder && !!limits?.length && (
        <div className="mt-2 text-xs">
          <LimitsOf ais={limits} />
        </div>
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
            <span className="text-xs font-normal text-muted">{APP_NAME[a.app]}</span>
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
        {a.status !== 'idle' && (
          <span className="inline-flex items-center gap-1.5">
            {status.standing && <StandingMark standing={status.standing} ink={inkOf(a)} label="" />}
            <Badge tone={status.tone}>{status.label}</Badge>
          </span>
        )}
        {left && <div className="text-xs text-muted">{left}</div>}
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
          `${h.fromName} to ${h.toName ?? 'nobody available'}`,
          relTime(h.createdAt),
          h.automatic && 'automatic',
          h.source === 'system_derived' && 'written by the system',
        ]
          .filter(Boolean)
          .join(', ')}
      </div>
    </li>
  );
}
