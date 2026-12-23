'use client';

import type { ReviewDetail } from '@ycs/protocol';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Actor } from '@/components/directory';
import { Badge, Button, Empty, ErrorNote, Mono, PageHeader, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, humanize, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const sevTone = { blocker: 'bad', major: 'bad', minor: 'warn', nit: 'neutral' } as const;

/** The sign-off can be refused, for example when the implementation moved on: say so. */
function ApproveReview({ r }: { r: ReviewDetail }) {
  const { me } = useIdentity();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.approve({
        as: { kind: 'human', id: me.id },
        reviewRequestId: r.id,
        ...(r.taskId ? { taskId: r.taskId } : {}),
        // The approval is for the reviewed commit; refused if the task moved on.
        ...(r.taskId && r.commit && /^[0-9a-f]{40}$/.test(r.commit) ? { commit: r.commit } : {}),
        via: 'dashboard',
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 space-y-2">
      <div className="flex items-center justify-end gap-3">
        <p className="text-2xs text-faint">
          Human approval is your explicit sign-off, independent of agent verdicts.
        </p>
        <Button size="sm" disabled={busy} onClick={() => void approve()}>
          Approve as {me.displayName}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-right text-xs text-bad">
          Not approved: {error}
        </p>
      )}
    </div>
  );
}

function ReviewsInner() {
  const sp = useSearchParams();
  const focus = sp.get('id');
  const reviews = useResource('reviews', () => api.listReviews());
  return (
    <>
      <PageHeader
        title="Reviews"
        description="Independent review requests and findings. An agent review is one signal; human approval is recorded separately."
      />
      <ErrorNote error={reviews.error} />
      <div className="space-y-4 p-6">
        {reviews.data?.length === 0 && (
          <Empty title="No review requests yet">
            Request one with <Mono>pnpm ycs review request --to codex:… --requirements …</Mono>
          </Empty>
        )}
        {(reviews.data ?? []).map((r) => {
          const latest = r.results.at(-1);
          return (
            <Panel key={r.id} className={cx('p-5', focus === r.id && 'ring-2 ring-accent/40')}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={r.status === 'completed' ? 'ok' : 'warn'}>{humanize(r.status)}</Badge>
                {latest && (
                  <Badge
                    tone={
                      latest.verdict === 'approve'
                        ? 'ok'
                        : latest.verdict === 'request_changes'
                          ? 'bad'
                          : 'neutral'
                    }
                  >
                    {latest.reviewer.kind === 'human' ? 'human' : 'agent'} verdict:{' '}
                    {humanize(latest.verdict)}
                  </Badge>
                )}
                {r.approvals.length > 0 ? (
                  <Badge tone="accent">human approved</Badge>
                ) : (
                  <Badge>no human approval</Badge>
                )}
                <span className="flex-1" />
                <Mono>{r.id}</Mono>
                <span className="text-2xs text-faint">{relTime(r.createdAt)}</span>
              </div>
              <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-2xs text-faint">Implementer</dt>
                  <dd>
                    <Actor actor={r.implementer} />
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Reviewer</dt>
                  <dd>
                    <Actor actor={r.reviewer} />
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Branch</dt>
                  <dd>
                    <Mono>{r.branch ?? '—'}</Mono>
                  </dd>
                </div>
                <div>
                  <dt className="text-2xs text-faint">Commit</dt>
                  <dd>
                    <Mono>{r.commit?.slice(0, 10) ?? '—'}</Mono>
                  </dd>
                </div>
              </dl>
              <div className="mt-3">
                <h3 className="text-2xs font-semibold tracking-wide text-faint uppercase">
                  Requirements
                </h3>
                <p className="mt-1 text-[13px] whitespace-pre-wrap">{r.requirements}</p>
              </div>
              {r.changedFiles.length > 0 && (
                <div className="mt-3">
                  <h3 className="text-2xs font-semibold tracking-wide text-faint uppercase">
                    Changed files
                  </h3>
                  <p className="mt-1 flex flex-wrap gap-x-3">
                    {r.changedFiles.map((f) => (
                      <Mono key={f}>{f}</Mono>
                    ))}
                  </p>
                </div>
              )}
              {r.results.map((res) => (
                <div key={res.id} className="mt-4 rounded-md border border-line bg-raised/40 p-3">
                  <div className="flex items-center gap-2 text-[13px]">
                    <Actor actor={res.reviewer} />
                    <Badge tone={res.verdict === 'approve' ? 'ok' : 'warn'}>
                      {humanize(res.verdict)}
                    </Badge>
                    <span className="flex-1" />
                    <span className="text-2xs text-faint">{relTime(res.createdAt)}</span>
                  </div>
                  <p className="mt-1.5 text-[13px] whitespace-pre-wrap">{res.summary}</p>
                  {res.findings.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {res.findings.map((f, i) => (
                        <li key={i} className="flex gap-2 text-xs">
                          <Badge tone={sevTone[f.severity]}>{f.severity}</Badge>
                          {f.file && (
                            <Mono>
                              {f.file}
                              {f.line ? `:${f.line}` : ''}
                            </Mono>
                          )}
                          <span>{f.summary}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-2xs text-faint">
                    {res.evidenceIds.length
                      ? `${res.evidenceIds.length} evidence reference(s)`
                      : 'No test evidence attached by the reviewer.'}
                  </p>
                </div>
              ))}
              {r.approvals.length === 0 && <ApproveReview r={r} />}
            </Panel>
          );
        })}
      </div>
    </>
  );
}

export default function ReviewsPage() {
  return (
    <Suspense>
      <ReviewsInner />
    </Suspense>
  );
}
