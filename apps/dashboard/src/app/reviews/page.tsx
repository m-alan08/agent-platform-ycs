'use client';

import { Skeleton } from '@/components/skeleton';
import type { ReviewDetail } from '@ycs/protocol';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Actor } from '@/components/directory';
import { StandingMark } from '@/components/standing';
import {
  ActionButton,
  Badge,
  Empty,
  ErrorNote,
  List,
  Mono,
  Page,
  PageHeader,
} from '@/components/ui';
import { api } from '@/lib/api';
import { cx, label, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const sevTone = { blocker: 'bad', major: 'bad', minor: 'warn', nit: 'neutral' } as const;

/** The sign-off can be refused, for example when the implementation moved on: say so. */
function ApproveReview({ r }: { r: ReviewDetail }) {
  const { me } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;
  const approve = async () => {
    setError(null);
    await api.approve({
      as: { kind: 'human', id: me.id },
      reviewRequestId: r.id,
      ...(r.taskId ? { taskId: r.taskId } : {}),
      // The approval is for the reviewed commit; refused if the task moved on.
      ...(r.taskId && r.commit && /^[0-9a-f]{40}$/.test(r.commit) ? { commit: r.commit } : {}),
      via: 'dashboard',
    });
  };
  return (
    <div className="space-y-2">
      <ActionButton
        variant={r.results.length ? 'primary' : 'outline'}
        action={approve}
        onFail={(e) => setError(e.message)}
        pendingLabel="Approving…"
        doneLabel="Approved"
      >
        Approve
      </ActionButton>
      {error && (
        <p role="alert" className="text-xs text-bad">
          Not approved: {error}
        </p>
      )}
    </div>
  );
}

const verdict = { approve: 'Approved by reviewer', request_changes: 'Changes requested' } as Record<
  string,
  string
>;

function Review({ r, open }: { r: ReviewDetail; open: boolean }) {
  const { me } = useIdentity();
  const latest = r.results.at(-1);
  const approval = r.approvals.at(-1);
  const over = !!approval || r.status === 'cancelled';
  // A verdict waits for a person to approve. Before it, the reviewer is asked, who may be this person.
  const mine = !!latest || (r.reviewer.kind === 'human' && r.reviewer.id === me?.id);
  const state = r.approvals.length ? (
    'Approved'
  ) : latest ? (
    (verdict[latest.verdict] ?? label(latest.verdict))
  ) : r.status === 'cancelled' ? (
    'Cancelled'
  ) : (
    <>
      Waiting for <Actor actor={r.reviewer} link={false} />
    </>
  );
  const facts: Array<[string, React.ReactNode]> = [
    ['Branch', r.branch],
    ['Commit', r.commit?.slice(0, 10)],
    ['Files', r.changedFiles.join(', ')],
  ];
  return (
    <li>
      <details open={open}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-raised/50 [&::-webkit-details-marker]:hidden">
          <span className="min-w-40 flex-1 truncate font-medium">
            {r.requirements.split('\n')[0]}
          </span>
          {/* Approved is how a review ends: its time says so. Anything else is said in a word. */}
          {approval ? (
            <span
              title="Approved"
              className="w-14 shrink-0 text-right text-xs text-faint tabular-nums"
            >
              {relTime(approval.createdAt)}
            </span>
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {!over && <StandingMark standing={mine ? 'needs' : 'waiting'} label="" />}
              <span
                className={cx(
                  'inline-flex min-w-0 items-center gap-1 text-xs font-medium',
                  latest?.verdict === 'request_changes'
                    ? 'text-bad'
                    : over
                      ? 'text-muted'
                      : 'text-warn',
                )}
              >
                {state}
              </span>
            </span>
          )}
        </summary>
        <div className="space-y-4 px-4 pb-4">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
            <Actor actor={r.reviewer} /> reviews <Actor actor={r.implementer} />
            <span>{relTime(r.createdAt)}</span>
          </div>
          {approval && (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
              <span className="font-medium text-ok">Approved</span> by{' '}
              <Actor actor={approval.approvedBy} link={false} />
            </div>
          )}
          <p className="break-words whitespace-pre-wrap">{r.requirements}</p>
          {r.results.map((res) => (
            <div key={res.id} className="border-t border-line pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Actor actor={res.reviewer} />
                <Badge tone={res.verdict === 'approve' ? 'ok' : 'warn'}>{label(res.verdict)}</Badge>
              </div>
              <p className="mt-1.5 break-words whitespace-pre-wrap">{res.summary}</p>
              {res.findings.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {res.findings.map((f, i) => (
                    <li key={i} className="flex flex-wrap gap-2 text-xs">
                      <Badge tone={sevTone[f.severity]}>{f.severity}</Badge>
                      <span className="min-w-0 flex-1 basis-40">
                        {f.summary}
                        {f.file && (
                          <Mono className="block break-all">
                            {f.file}
                            {f.line ? `:${f.line}` : ''}
                          </Mono>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {res.evidenceIds.length === 0 && (
                <p className="mt-2 text-xs text-muted">No test results attached</p>
              )}
            </div>
          ))}
          <dl className="space-y-1 text-xs">
            {facts.map(
              ([k, v]) =>
                v && (
                  <div key={k} className="flex gap-3">
                    <dt className="w-14 shrink-0 text-muted">{k}</dt>
                    <dd className="min-w-0 font-mono break-all">{v}</dd>
                  </div>
                ),
            )}
          </dl>
          {r.approvals.length === 0 && r.status !== 'cancelled' && <ApproveReview r={r} />}
        </div>
      </details>
    </li>
  );
}

function ReviewsInner() {
  const focus = useSearchParams().get('id');
  const reviews = useResource('reviews', () => api.listReviews());
  return (
    <>
      <PageHeader title="Reviews" />
      <ErrorNote error={reviews.error} />
      <Page>
        {!reviews.data && !reviews.error && <Skeleton />}
        {reviews.data?.length === 0 && <Empty title="No reviews yet" />}
        {!!reviews.data?.length && (
          <List>
            {reviews.data.map((r) => (
              <Review key={r.id} r={r} open={focus === r.id} />
            ))}
          </List>
        )}
      </Page>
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
