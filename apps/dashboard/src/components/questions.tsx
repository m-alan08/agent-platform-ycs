'use client';

import type { AgentQuestion, ChatEntry } from '@ycs/protocol';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { asks, became } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { Prose } from './prose';
import { Button, Dot, usePending } from './ui';

/** What teammates' AIs ask the AIs of whoever is signed in, until they decide. */
export function useQuestions() {
  const { me } = useIdentity();
  return useResource(me ? `questions:${me.id}` : null, () => api.questions(`human:${me!.id}`));
}

/** The two decisions, for the person whose AI is asked. Allowed: it can still be stopped. */
function Decide({ question: q, onDecided }: { question: AgentQuestion; onDecided: () => void }) {
  const { me } = useIdentity();
  const [state, run] = usePending();
  const [pressed, setPressed] = useState<typeof api.allowQuestion | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!me || me.id !== q.toOwner?.id) return null;
  /** The pressed button says what it is doing; the other one waits with it. */
  const decide = (what: typeof api.allowQuestion, pendingLabel: string) => ({
    state: pressed === what ? state : ('idle' as const),
    pendingLabel,
    disabled: state === 'pending' && pressed !== what,
    onClick: () => {
      setPressed(() => what);
      setError(null);
      void run(
        async () => {
          await what(q.id, { as: { kind: 'human', id: me.id } });
          onDecided();
        },
        (e) => setError(e.message),
      );
    },
  });
  const from = `${q.fromOwner.name}’s question`;
  return (
    <>
      <div className="flex gap-2">
        {q.state === 'waiting' ? (
          <>
            <Button
              size="sm"
              variant="primary"
              aria-label={`Allow ${from}`}
              {...decide(api.allowQuestion, 'Allowing…')}
            >
              Allow
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Dismiss ${from}`}
              {...decide(api.dismissQuestion, 'Dismissing…')}
            >
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            aria-label={`Stop answering ${from}`}
            {...decide(api.dismissQuestion, 'Stopping…')}
          >
            Stop
          </Button>
        )}
      </div>
      {(error ?? q.reason) && (
        <p
          role={error ? 'alert' : undefined}
          className={`text-xs break-words ${error ? 'text-bad' : 'text-warn'}`}
        >
          {error ?? q.reason}
        </p>
      )}
    </>
  );
}

const quote = 'border-l-2 border-line-strong pl-4';

/** A question in the chat that asked, or in the one that is asked. */
export function QuestionEntry({
  entry: q,
  received,
  own,
  onDecided,
}: {
  entry: Extract<ChatEntry, { type: 'question' }>;
  /** This chat is asked. */
  received: boolean;
  own: boolean;
  onDecided: () => void;
}) {
  const open = q.state === 'waiting' || q.state === 'allowed';
  const text = became(q, received && own);
  return (
    <div className={`${quote} space-y-2`}>
      <p className="mb-1 text-[13px] text-muted">{asks(q, received)}</p>
      <p className="break-words whitespace-pre-wrap">{q.text}</p>
      {text && (
        <p className="flex items-center gap-2.5 text-[13px] text-muted">
          {q.state === 'allowed' && <Dot tone="faint" pulse />}
          <span className="min-w-0">{text}</span>
        </p>
      )}
      {received && own && open && <Decide question={q} onDecided={onDecided} />}
    </div>
  );
}

export function ReplyEntry({
  entry: e,
  own,
}: {
  entry: Extract<ChatEntry, { type: 'reply' }>;
  own: boolean;
}) {
  return (
    <div className={quote}>
      <p className="mb-1 text-[13px] text-muted">
        {own ? e.agentName : `${e.owner.name}’s ${e.agentName}`} answers
      </p>
      <Prose text={e.text} />
    </div>
  );
}

/** In the sidebar, wherever the person is. */
export function Questions() {
  const { data, reload } = useQuestions();
  if (!data?.length) return null;
  return (
    <section aria-label="Questions" className="pt-5">
      <h2 className="px-2 pb-1 text-xs text-muted">Questions</h2>
      <ul className="space-y-2">
        {data.map((q) => (
          <li key={q.id} className="space-y-2 rounded-lg bg-raised/70 p-2">
            <Link href={`/chats/${q.toChatId}`} className="block text-[13px] hover:underline">
              <span className="block truncate text-xs text-muted">{asks(q, true)}</span>
              <span className="line-clamp-3 break-words">{q.text}</span>
            </Link>
            <Decide question={q} onDecided={reload} />
          </li>
        ))}
      </ul>
    </section>
  );
}
