'use client';

import type { ChatReview, ChatReviewers } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { cannotRead, findingPlace, reviewLine } from '@/lib/chats';
import { Prose } from './prose';
import { Button, usePending } from './ui';

type Me = { kind: 'human'; id: string };

/** Below the newest changes of one's own chat: have another of one's AIs read them. */
export function ReviewAsk({
  chatId,
  me,
  onChange,
}: {
  chatId: string;
  me: string;
  onChange: () => void;
}) {
  const [found, setFound] = useState<ChatReviewers | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const as: Me = { kind: 'human', id: me };
  const toggle = () => {
    setError(null);
    setOpen(!open);
    if (!open)
      void api.chatReviewers(chatId, `human:${me}`).then(setFound, (e: Error) => {
        setError(e.message);
      });
  };
  return (
    <div className="!mt-1 text-ui">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="py-1 text-muted underline hover:text-fg"
      >
        Review
      </button>
      {open && found && (
        <div className="mt-1">
          {found.ais.length ? (
            <>
              <p className="mb-2 text-muted">
                Another AI of yours reads them. It uses that AI’s plan.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {found.ais.map((a, i) => {
                  const why = cannotRead(a);
                  return (
                    <Button
                      key={a.id}
                      size="sm"
                      variant={i === 0 && !why ? 'soft' : 'outline'}
                      disabled={!!why}
                      title={why ?? `Uses your ${a.name} plan`}
                      state={state}
                      onClick={() => {
                        setError(null);
                        void run(
                          async () => {
                            await api.startChatReview(chatId, { as, agentId: a.id });
                            setOpen(false);
                            onChange();
                          },
                          (e) => setError(e.message),
                        );
                      }}
                    >
                      {a.name}
                      {why && <span className="font-normal"> · {why}</span>}
                    </Button>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="text-muted">
              {found.writer
                ? 'Connect a second AI to have these read.'
                : 'There is nothing to read yet.'}
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1 break-words text-warn">
          {error}
        </p>
      )}
    </div>
  );
}

/** What another AI of the person says about the changes. Its words, which nobody has checked. */
export function ReviewEntry({
  review: r,
  chatId,
  me,
  busy,
  onChange,
}: {
  review: ChatReview;
  chatId: string;
  /** Set for the person whose chat it is. */
  me: string | undefined;
  /** The chat's AI is answering: nothing can be sent to it now. */
  busy: boolean;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const line = reviewLine(r);
  const act = (what: (as: Me) => Promise<unknown>) => () => {
    setError(null);
    void run(
      async () => {
        await what({ kind: 'human', id: me! });
        onChange();
      },
      (e) => setError(e.message),
    );
  };
  const open = r.state === 'waiting' || r.state === 'reading' || r.state === 'limited';
  return (
    <div className="border-l-2 border-line-strong pl-4">
      <p className="mb-1 text-ui text-muted">
        Review by <span className="text-fg">{r.reviewerName}</span>
        {r.state === 'done' && ' · its view, not checked'}
      </p>
      {line && (
        <p role="status" className="text-ui">
          {line}
          {me && open && (
            <button
              type="button"
              aria-disabled={state === 'pending' || undefined}
              onClick={act((as) => api.stopChatReview(chatId, r.id, { as }))}
              className="ms-2 py-1 underline"
            >
              Stop
            </button>
          )}
        </p>
      )}
      {r.state !== 'done' && r.reason && (
        <p className="mt-1 text-ui break-words text-muted">{r.reason}</p>
      )}
      {r.state === 'done' && (
        <>
          {r.summary && <Prose text={r.summary} />}
          {r.findings?.length ? (
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-ui">
              {r.findings.map((f, i) => (
                <li key={i} className="break-words">
                  <span className="text-muted">{f.severity}</span>
                  {findingPlace(f) && (
                    <span className="ms-2 font-mono text-xs text-muted">{findingPlace(f)}</span>
                  )}
                  <span className="ms-2">{f.summary}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-1 text-ui text-muted">It found nothing to fix.</p>
          )}
          {r.outdated && !r.sent && (
            <p className="mt-2 text-ui text-muted">The changes are newer than this.</p>
          )}
          {r.sent ? (
            <p className="mt-2 text-ui text-muted">Sent to {r.writerName}</p>
          ) : (
            me &&
            !!r.findings?.length && (
              <Button
                className="mt-3"
                size="sm"
                state={state}
                pendingLabel="Sending…"
                disabled={busy}
                onClick={act((as) => api.fixFromReview(chatId, r.id, { as }))}
              >
                Fix these
              </Button>
            )
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-ui break-words text-warn">
          {error}
        </p>
      )}
    </div>
  );
}
