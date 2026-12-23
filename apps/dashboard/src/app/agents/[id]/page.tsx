'use client';

import type { ActivityEvent, Message, ReviewDetail, ReviewResult } from '@ycs/protocol';
import Link from 'next/link';
import { use, useState } from 'react';
import { EventRow, MessageRow } from '@/components/activity';
import { Actor, OriginBadge, ProviderMark, providerLabel } from '@/components/directory';
import { Composer, MessageThread } from '@/components/messages';
import { NewTask } from '@/components/new-task';
import { ConnectionBadge, ProvenanceBadge, TaskStateBadge } from '@/components/status';
import {
  Badge,
  Empty,
  ErrorNote,
  KV,
  Mono,
  PageHeader,
  Panel,
  Section,
  Tabs,
} from '@/components/ui';
import { api } from '@/lib/api';
import { humanize, relTime } from '@/lib/format';
import { useResource } from '@/lib/live';

type Tab = 'timeline' | 'messages' | 'tasks' | 'evidence' | 'handoffs' | 'reviews';

export default function AgentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tab, setTab] = useState<Tab>('timeline');
  const agent = useResource(`agent:${id}`, () => api.getAgent(id));
  const events = useResource(`agent-events:${id}`, () =>
    api.listEvents({ agentId: id, limit: 200 }),
  );
  const messages = useResource(`agent-msgs:${id}`, () =>
    api.listMessages({ participant: `agent:${id}`, limit: 200 }),
  );
  const tasks = useResource(`agent-tasks:${id}`, () => api.listTasks({ assignee: `agent:${id}` }));
  const reviews = useResource(`agent-reviews:${id}`, () => api.listReviews());
  const handoffs = useResource(`agent-handoffs:${id}`, () => api.listHandoffs());
  const evidence = useResource(`agent-evidence:${id}`, () => api.listEvidence());

  const a = agent.data;
  const s = a?.currentSession;
  const mine = (r: ReviewDetail) =>
    (r.reviewer.kind === 'agent' && r.reviewer.id === id) ||
    (r.implementer.kind === 'agent' && r.implementer.id === id);
  const myReviews = (reviews.data ?? []).filter(mine);
  const myHandoffs = (handoffs.data ?? []).filter((h) => h.from.id === id || h.to?.id === id);
  const myEvidence = (evidence.data ?? []).filter((e) => e.provenance.reportedBy.id === id);
  const testEvents = (events.data ?? []).filter((e) => e.data.type === 'test_run');
  type Item =
    | { t: 'event'; at: string; key: string; e: ActivityEvent }
    | { t: 'message'; at: string; key: string; m: Message }
    | { t: 'review'; at: string; key: string; r: ReviewDetail }
    | { t: 'result'; at: string; key: string; r: ReviewDetail; res: ReviewResult };
  const timeline: Item[] = [
    ...(events.data ?? []).map((e): Item => ({ t: 'event', at: e.occurredAt, key: e.id, e })),
    ...(messages.data ?? []).map((m): Item => ({ t: 'message', at: m.createdAt, key: m.id, m })),
    ...myReviews.map((r): Item => ({ t: 'review', at: r.createdAt, key: r.id, r })),
    ...myReviews.flatMap((r) =>
      r.results.map((res): Item => ({ t: 'result', at: res.createdAt, key: res.id, r, res })),
    ),
  ].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));

  return (
    <>
      <PageHeader
        title={a ? a.agent.displayName : 'Agent'}
        description={
          a
            ? `${providerLabel[a.agent.provider]} · ${a.developer.displayName} · ${a.agent.agentKey}`
            : undefined
        }
        actions={
          <Link
            href={`/messages?to=agent:${id}`}
            className="inline-flex h-8 items-center rounded-md border border-line-strong bg-panel px-3 text-[13px] font-medium hover:bg-raised"
          >
            Message
          </Link>
        }
      />
      <ErrorNote error={agent.error} />
      {a && (
        <div className="grid gap-6 p-6 xl:grid-cols-[320px_minmax(0,1fr)]">
          <div className="space-y-6">
            <Panel className="p-4">
              <div className="mb-3 flex items-center gap-3">
                <ProviderMark provider={a.agent.provider} size="md" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium">
                    {a.agent.displayName} <OriginBadge origin={a.agent.origin} />
                  </div>
                  <ConnectionBadge state={a.connection} />
                </div>
              </div>
              <dl className="divide-y divide-line">
                <KV k="Provider">{providerLabel[a.agent.provider]}</KV>
                <KV k="Developer">{a.developer.displayName}</KV>
                {a.restricted ? (
                  <KV k="Status">
                    Not visible to you: only its developer, their manager and owners see its work
                  </KV>
                ) : (
                  <>
                    <KV k="Session">
                      {s ? (
                        <Mono title={s.id}>{s.id}</Mono>
                      ) : (
                        <span className="text-faint">none active</span>
                      )}
                    </KV>
                    <KV k="Status">
                      {s ? `${s.reportedStatus}${s.statusNote ? ` — ${s.statusNote}` : ''}` : '—'}
                    </KV>
                    <KV k="Current task">
                      {s?.currentTaskId ? (
                        <Link href={`/tasks?id=${s.currentTaskId}`}>
                          <Mono>{s.currentTaskId}</Mono>
                        </Link>
                      ) : (
                        '—'
                      )}
                    </KV>
                    <KV k="Branch">
                      <Mono>{s?.branch ?? '—'}</Mono>
                    </KV>
                    <KV k="Worktree">
                      <Mono>{s?.worktree ?? '—'}</Mono>
                    </KV>
                    <KV k="Machine">{a.agent.machine ?? '—'}</KV>
                    <KV k="Heartbeat">{relTime(s?.lastHeartbeatAt)}</KV>
                    <KV k="Started">{relTime(s?.startedAt)}</KV>
                    <KV k="Pending inbox">
                      {a.pendingInbox ? (
                        <Badge tone="warn">{a.pendingInbox} unacknowledged</Badge>
                      ) : (
                        '0'
                      )}
                    </KV>
                  </>
                )}
                <KV k="Capabilities">{a.agent.capabilities.join(', ') || '—'}</KV>
              </dl>
            </Panel>
            {!a.restricted && (
              <Section title="Files touched" count={a.recentFiles.length}>
                <Panel className="px-3 py-2">
                  {a.recentFiles.length ? (
                    <ul className="space-y-1">
                      {a.recentFiles.map((f) => (
                        <li key={f}>
                          <Mono>{f}</Mono>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="py-2 text-xs text-muted">
                      No file activity reported. File activity requires a collector (Codex C2) or
                      explicit events.
                    </p>
                  )}
                </Panel>
              </Section>
            )}
            <Section title="Test outcomes" count={testEvents.length}>
              <Panel>
                {testEvents.length ? (
                  <ul className="divide-y divide-line">
                    {testEvents.slice(0, 8).map((e) => (
                      <EventRow key={e.id} e={e} showAgent={false} />
                    ))}
                  </ul>
                ) : (
                  <p className="px-3 py-3 text-xs text-muted">No executed tests recorded.</p>
                )}
              </Panel>
            </Section>
            {!a.restricted && (
              <Section title="Sessions" count={a.sessions.length}>
                <Panel>
                  <ul className="divide-y divide-line">
                    {a.sessions.map((x) => (
                      <li key={x.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                        <ConnectionBadge state={x.connection} />
                        <Mono className="truncate">{x.branch ?? '—'}</Mono>
                        <span className="flex-1" />
                        <span className="text-faint">{relTime(x.startedAt)}</span>
                      </li>
                    ))}
                  </ul>
                </Panel>
              </Section>
            )}
          </div>

          <Panel className="min-w-0 overflow-hidden">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'timeline', label: 'Timeline', count: timeline.length },
                { id: 'messages', label: 'Messages', count: messages.data?.length },
                { id: 'tasks', label: 'Tasks', count: tasks.data?.length },
                { id: 'evidence', label: 'Evidence', count: myEvidence.length },
                { id: 'handoffs', label: 'Handoffs', count: myHandoffs.length },
                { id: 'reviews', label: 'Reviews', count: myReviews.length },
              ]}
            />
            {tab === 'timeline' &&
              (timeline.length ? (
                <ul className="divide-y divide-line">
                  {timeline.map((it) =>
                    it.t === 'event' ? (
                      <EventRow key={it.key} e={it.e} showAgent={false} />
                    ) : it.t === 'message' ? (
                      <MessageRow key={it.key} m={it.m} />
                    ) : (
                      <li key={it.key} className="flex items-start gap-3 px-3 py-2">
                        <span
                          className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent"
                          aria-hidden
                        />
                        <Link href="/reviews" className="min-w-0 flex-1 text-[13px]">
                          {it.t === 'review' ? (
                            <>
                              <span className="text-muted">Review requested · </span>
                              <Actor actor={it.r.requestedBy} link={false} />
                              <span className="text-faint"> → </span>
                              <Actor actor={it.r.reviewer} link={false} />
                              <span className="ml-2 text-2xs text-faint">
                                {humanize(it.r.status)}
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="text-muted">Review verdict · </span>
                              <span className="font-medium">{humanize(it.res.verdict)}</span>
                              <span className="text-faint"> by </span>
                              <Actor actor={it.res.reviewer} link={false} />
                              <span className="ml-2 text-2xs text-faint">
                                {it.res.findings.length} finding(s)
                              </span>
                            </>
                          )}
                        </Link>
                        <span className="text-2xs text-faint">{relTime(it.at)}</span>
                      </li>
                    ),
                  )}
                </ul>
              ) : (
                <Empty title="No activity" />
              ))}
            {tab === 'messages' && s && (
              <div className="border-b border-line">
                <Composer
                  projectId={s.projectId}
                  defaultTo={`agent:${id}`}
                  lockRecipient
                  onSent={() => messages.reload()}
                />
              </div>
            )}
            {tab === 'messages' && (
              <MessageThread
                messages={messages.data ?? []}
                emptyText="No messages sent or received by this agent."
              />
            )}
            {tab === 'tasks' && s && (
              <NewTask
                projectId={s.projectId}
                defaultAssignee={`agent:${id}`}
                lockAssignee
                onDone={() => tasks.reload()}
              />
            )}
            {tab === 'tasks' &&
              ((tasks.data ?? []).length ? (
                <ul className="divide-y divide-line">
                  {tasks.data!.map((t) => (
                    <li key={t.id}>
                      <Link
                        href={`/tasks?id=${t.id}`}
                        className="flex items-center gap-3 px-4 py-2.5 hover:bg-raised/50"
                      >
                        <TaskStateBadge state={t.state} />
                        <span className="flex-1 truncate">{t.title}</span>
                        <span className="text-2xs text-faint">{relTime(t.updatedAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No assigned tasks" />
              ))}
            {tab === 'evidence' &&
              (myEvidence.length ? (
                <ul className="divide-y divide-line">
                  {myEvidence.map((e) => (
                    <li key={e.id} className="flex items-center gap-3 px-4 py-2.5">
                      <Badge>{humanize(e.kind)}</Badge>
                      <Mono className="truncate">{e.ref}</Mono>
                      <span className="flex-1 truncate text-muted">{e.summary}</span>
                      <ProvenanceBadge source={e.provenance.source} />
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No evidence recorded by this agent" />
              ))}
            {tab === 'handoffs' &&
              (myHandoffs.length ? (
                <ul className="divide-y divide-line">
                  {myHandoffs.map((h) => (
                    <li key={h.id} className="px-4 py-3">
                      <div className="flex items-center gap-2 text-[13px]">
                        <Actor actor={h.from} /> <span className="text-faint">→</span>{' '}
                        {h.to ? (
                          <Actor actor={h.to} />
                        ) : (
                          <span className="text-muted">unassigned</span>
                        )}
                        <span className="flex-1" />
                        <span className="text-2xs text-faint">{relTime(h.createdAt)}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted">{h.nextAction}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No handoffs" />
              ))}
            {tab === 'reviews' &&
              (myReviews.length ? (
                <ul className="divide-y divide-line">
                  {myReviews.map((r) => (
                    <li key={r.id}>
                      <Link
                        href={`/reviews?id=${r.id}`}
                        className="flex items-center gap-3 px-4 py-2.5 hover:bg-raised/50"
                      >
                        <Badge tone={r.status === 'completed' ? 'ok' : 'warn'}>
                          {humanize(r.status)}
                        </Badge>
                        <span className="text-xs text-muted">
                          {r.reviewer.id === id ? 'Reviewer' : 'Implementer'}
                        </span>
                        <span className="flex-1 truncate">{r.requirements.split('\n')[0]}</span>
                        {r.results.at(-1) && (
                          <Badge tone={r.results.at(-1)!.verdict === 'approve' ? 'ok' : 'warn'}>
                            {humanize(r.results.at(-1)!.verdict)}
                          </Badge>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No reviews" />
              ))}
          </Panel>
        </div>
      )}
    </>
  );
}
