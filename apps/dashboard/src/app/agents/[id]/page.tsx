'use client';

import { Skeleton } from '@/components/skeleton';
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
  Button,
  Empty,
  ErrorNote,
  Fold,
  KV,
  Mono,
  Page,
  PageHeader,
  Tabs,
} from '@/components/ui';
import { api } from '@/lib/api';
import { APP_NAME } from '@/lib/apps';
import { label, relTime } from '@/lib/format';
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

  // Only tabs with something in them, besides the three everybody needs.
  const extra = [
    { id: 'reviews' as const, label: 'Reviews', count: myReviews.length },
    { id: 'handoffs' as const, label: 'Handoffs', count: myHandoffs.length },
    { id: 'evidence' as const, label: 'Evidence', count: myEvidence.length },
  ].filter((t) => t.count > 0);

  return (
    <>
      <PageHeader
        title={a ? a.agent.displayName : 'Agent'}
        actions={
          <Button size="sm" variant="primary" onClick={() => setTab('messages')}>
            Message
          </Button>
        }
      />
      <ErrorNote error={agent.error} />
      {!a && !agent.error && (
        <Skeleton shape="detail" className="mx-auto max-w-3xl p-6 max-sm:px-4" />
      )}
      {a && (
        <Page>
          <div className="flex items-center gap-3">
            <ProviderMark provider={a.agent.provider} app={a.agent.app} size="md" />
            <div className="min-w-0 flex-1 text-ui">
              <div className="flex items-center gap-1.5">
                {a.developer.displayName} <OriginBadge origin={a.agent.origin} />
              </div>
              <div className="truncate text-xs text-muted">
                {a.restricted
                  ? 'Only its owner, their manager and founders see its work.'
                  : (s?.statusNote ??
                    (a.agent.app ? APP_NAME[a.agent.app] : providerLabel[a.agent.provider]))}
              </div>
            </div>
            <ConnectionBadge state={a.connection} />
          </div>
          {!a.restricted && (
            <Fold title="Details">
              <dl className="-my-1.5">
                <KV k="Task">
                  {s?.currentTaskId ? (
                    <Link href={`/tasks?id=${s.currentTaskId}`} className="underline">
                      {tasks.data?.find((t) => t.id === s.currentTaskId)?.title ?? 'Open'}
                    </Link>
                  ) : (
                    'None'
                  )}
                </KV>
                {s?.branch && (
                  <KV k="Branch">
                    <Mono>{s.branch}</Mono>
                  </KV>
                )}
                {s?.worktree && <KV k="Folder">{s.worktree}</KV>}
                {a.agent.machine && <KV k="Computer">{a.agent.machine}</KV>}
                {s?.lastHeartbeatAt && <KV k="Last seen">{relTime(s.lastHeartbeatAt)}</KV>}
                {a.pendingInbox > 0 && <KV k="Unread">{a.pendingInbox} messages</KV>}
                {a.recentFiles.length > 0 && (
                  <KV k="Files">
                    {a.recentFiles.map((f) => (
                      <Mono key={f} className="block truncate">
                        {f}
                      </Mono>
                    ))}
                  </KV>
                )}
                <KV k="ID">
                  <Mono>{a.agent.agentKey}</Mono>
                </KV>
              </dl>
            </Fold>
          )}

          {/* As wide as the rows of a list, so that what stands in the tabs lines up with the title. */}
          <div className="-mx-4 min-w-0">
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'timeline', label: 'Activity' },
                { id: 'messages', label: 'Messages' },
                { id: 'tasks', label: 'Tasks' },
              ]}
              more={extra}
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
                      <li key={it.key} className="flex items-start gap-3 px-4 py-3">
                        <Link
                          href="/reviews"
                          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui"
                        >
                          {it.t === 'review' ? (
                            <>
                              <Actor actor={it.r.requestedBy} link={false} />
                              <span className="text-muted">asked for a review by</span>
                              <Actor actor={it.r.reviewer} link={false} />
                            </>
                          ) : (
                            <>
                              <Actor actor={it.res.reviewer} link={false} />
                              <span className="text-muted">reviewed:</span>
                              <span className="font-medium">{label(it.res.verdict)}</span>
                              <span className="text-xs text-muted">
                                {it.res.findings.length} finding
                                {it.res.findings.length === 1 ? '' : 's'}
                              </span>
                            </>
                          )}
                        </Link>
                        <span className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
                          {relTime(it.at)}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
              ) : (
                <Empty title="No activity yet" />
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
            {tab === 'messages' && <MessageThread messages={messages.data ?? []} />}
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
                        className="flex items-center gap-3 px-4 py-3 hover:bg-raised/50"
                      >
                        <span className="min-w-0 flex-1 truncate">{t.title}</span>
                        <TaskStateBadge state={t.state} />
                        <span className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
                          {relTime(t.updatedAt)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No tasks yet" />
              ))}
            {tab === 'evidence' &&
              (myEvidence.length ? (
                <ul className="divide-y divide-line">
                  {myEvidence.map((e) => (
                    <li key={e.id} className="flex items-start gap-3 px-4 py-3">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{e.summary}</span>
                        <span className="block truncate text-xs text-muted">
                          {label(e.kind)} <Mono>{e.ref}</Mono>
                        </span>
                      </span>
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
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui">
                        <Actor actor={h.from} />
                        <span className="text-muted">to</span>
                        {h.to ? (
                          <Actor actor={h.to} />
                        ) : (
                          <span className="text-muted">unassigned</span>
                        )}
                        <span className="flex-1" />
                        <span className="text-xs text-faint tabular-nums">
                          {relTime(h.createdAt)}
                        </span>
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
                        className="flex items-center gap-3 px-4 py-3 hover:bg-raised/50"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{r.requirements.split('\n')[0]}</span>
                          <span className="block text-xs text-muted">
                            {r.reviewer.id === id ? 'Reviewer' : 'Implementer'}
                          </span>
                        </span>
                        {/* The verdict once there is one; until then, how the request stands. */}
                        {r.results.at(-1) ? (
                          <Badge tone={r.results.at(-1)!.verdict === 'approve' ? 'ok' : 'warn'}>
                            {label(r.results.at(-1)!.verdict)}
                          </Badge>
                        ) : (
                          <Badge tone={r.status === 'completed' ? 'ok' : 'warn'}>
                            {label(r.status)}
                          </Badge>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No reviews" />
              ))}
          </div>
        </Page>
      )}
    </>
  );
}
