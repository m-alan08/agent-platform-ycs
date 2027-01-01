'use client';

import type { AgentQuestion, ChatEntry } from '@ycs/protocol';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { leaveInBox } from '@/lib/box';
import { asks, became, placeOf } from '@/lib/chats';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { NotifyMe, useAttention } from './attention';
import { Prose } from './prose';
import { StandingMark } from './standing';
import { Button, usePending } from './ui';

/** The decisions, for the person whose AI is asked. Allowed: it can still be stopped. */
export function Decide(p: { question: AgentQuestion; onDecided: () => void; size?: 'sm' | 'md' }) {
  // One that was changed is another question: nothing said about the old one stays.
  return <Decision key={p.question.id} {...p} />;
}

function Decision({
  question: q,
  onDecided,
  size = 'sm',
}: {
  question: AgentQuestion;
  onDecided: () => void;
  size?: 'sm' | 'md';
}) {
  const { me, auth } = useIdentity();
  const router = useRouter();
  const [state, run] = usePending();
  const [pressed, setPressed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!me || me.id !== q.toOwner?.id) return null;
  // Without sign-in nobody can say who the teammate is.
  const always = auth === 'required' && q.fromOwner.id !== me.id;
  const can = (q.can ?? ['allow', 'always', 'dismiss']).filter((c) => c !== 'always' || always);
  /** The pressed button says what it is doing; the others wait with it. */
  const decide = (
    what: typeof api.dismissQuestion,
    pendingLabel: string,
    more: { always?: boolean } = {},
    then?: (q: AgentQuestion) => void,
  ) => ({
    state: pressed === pendingLabel ? state : ('idle' as const),
    pendingLabel,
    disabled: state === 'pending' && pressed !== pendingLabel,
    onClick: () => {
      setPressed(pendingLabel);
      setError(null);
      void run(
        async () => {
          const now = await what(q.id, { as: { kind: 'human', id: me.id }, ...more });
          onDecided();
          then?.(now);
        },
        (e) => {
          if ((e as { status?: number }).status !== 404) return setError(e.message);
          setError('This question was changed.');
          onDecided();
        },
      );
    },
  });
  /** Their own chat has the words in its box, to be changed and sent, or not. */
  const open = (now: AgentQuestion) => {
    const path = now.toChatId ? `/chats/${now.toChatId}` : '/';
    leaveInBox(me.id, path, now.text);
    router.push(path);
  };
  const from = `${q.fromOwner.name}’s question`;
  return (
    <>
      <div className={cx('flex flex-wrap gap-y-2', size === 'sm' ? 'gap-x-1' : 'gap-x-2')}>
        {q.state === 'waiting' ? (
          <>
            {can.includes('allow') && (
              <Button
                size={size}
                variant="primary"
                aria-label={`Allow ${from}`}
                {...decide(api.allowQuestion, 'Allowing…')}
              >
                Allow
              </Button>
            )}
            {can.includes('take') && (
              <Button
                size={size}
                variant={can.includes('allow') ? 'outline' : 'primary'}
                aria-label={`Use ${from} in my chat`}
                {...decide(api.takeQuestion, 'Opening…', {}, open)}
              >
                Use in my chat
              </Button>
            )}
            {can.includes('always') && (
              <Button
                size={size}
                aria-label={`Always allow ${q.fromOwner.name}’s questions`}
                {...decide(api.allowQuestion, 'Always allowing…', { always: true })}
              >
                Always allow
              </Button>
            )}
            {can.includes('dismiss') && (
              <Button
                size={size}
                variant="ghost"
                className="-mr-2" // all three fit in one row of the sidebar
                aria-label={`Dismiss ${from}`}
                {...decide(api.dismissQuestion, 'Dismissing…')}
              >
                Dismiss
              </Button>
            )}
          </>
        ) : (
          <Button
            size={size}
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
      <p className="mb-1 text-ui text-muted">{asks(q, received)}</p>
      <p className="break-words whitespace-pre-wrap">{q.text}</p>
      {text && (
        <p className="flex items-center gap-2 text-ui text-muted">
          {q.state === 'allowed' && <StandingMark standing="working" label="" />}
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
      <p className="mb-1 text-ui text-muted">
        {own ? e.agentName : `${e.owner.name}’s ${e.agentName}`} answers
      </p>
      <Prose text={e.text} />
    </div>
  );
}

/** In the sidebar, wherever the person is. */
export function Questions() {
  const { data, reload } = useAttention().questions;
  if (!data?.length) return null;
  return (
    <section aria-label="Questions" className="pt-5">
      <div className="flex items-baseline justify-between px-2 pb-1">
        <h2 className="text-xs text-muted">Needs you</h2>
        <NotifyMe />
      </div>
      <ul className="space-y-2">
        {data.map((q) => (
          <li key={q.id} className="space-y-2 rounded-xl bg-raised/70 p-2">
            <Link href={placeOf(q)} className="block text-ui hover:underline">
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
