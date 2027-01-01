import type { ChatPause, OverlapChoice } from '@ycs/protocol';
import Link from 'next/link';
import { useId, useState } from 'react';
import { someOf, when } from '@/lib/chats';
import { ActionButton } from './ui';

/** Each says what this person's AI does next. */
const choices = (other: string): Array<[OverlapChoice, string]> => [
  ['go_on', 'Go on anyway'],
  ['leave', `Leave it to ${other}`],
  ['split', 'Split the work'],
];

/** What its person can say to it. */
export function OverlapChoices({
  onChoose,
  other = 'the other AI',
  size = 'sm',
}: {
  /** The AI on the other side. */
  other?: string | undefined;
  onChoose: (choice: OverlapChoice) => Promise<unknown>;
  size?: 'xs' | 'sm' | 'md';
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <div className={`flex flex-wrap ${size === 'xs' ? 'gap-1' : 'gap-2'}`}>
        {choices(other).map(([choice, label], i) => (
          <ActionButton
            key={choice}
            size={size}
            variant={size === 'xs' ? (i ? 'ghost' : 'soft') : i ? 'outline' : 'primary'}
            pendingLabel="Sending…"
            action={() => {
              setError(null);
              return onChoose(choice);
            }}
            onFail={(e) => setError(e.message)}
          >
            {label}
          </ActionButton>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}
    </>
  );
}

/** (1.20.0) A teammate's AI changed the same lines, and more of them: this one waits for its person. */
export function OverlapAsk({
  pause,
  owner,
  onChoose,
}: {
  pause: ChatPause;
  owner: string;
  /** Absent: it is somebody else's chat. */
  onChoose: ((choice: OverlapChoice) => Promise<unknown>) | undefined;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="space-y-3 rounded-xl border border-line-strong px-4 py-3.5 text-ui"
    >
      <h2 id={id} className="font-medium break-words">
        {pause.ownerName}’s AI changed the same lines of {someOf(pause.files)}
      </h2>
      <p className="break-words">
        <Link href={`/chats/${pause.chatId}`} className="underline">
          {pause.title}
        </Link>
      </p>
      {onChoose && <OverlapChoices other={`${pause.ownerName}’s AI`} onChoose={onChoose} />}
      <p className="text-muted">
        {onChoose ? '' : `Waits for ${owner}. `}Goes on by itself at {when(pause.until)}
      </p>
    </section>
  );
}
