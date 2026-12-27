'use client';

import type { ChatRef } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { FilePreview, FileRoom } from './file-preview';
import { useChange, usePreview } from './preview';
import { usePending } from './ui';
import { useFirst } from './use-first';

/** Where an answer is, for what a person can do with something in it. */
export interface RefPlace {
  chatId: string;
  runId: string;
  partId: string;
  /** Set for the person whose chat it is, also when the answer is over. */
  me: string | undefined;
}

interface Props {
  of: ChatRef;
  label: string;
  alone: boolean;
  place: RefPlace | undefined;
}

/**
 * A file that an AI named, in its place in the answer. `label`: the words of the link. `alone`: there
 * is room for its beginning. Several can stand side by side in a container that wraps. The same file
 * is shown once in an answer, at its first place with room; the others are names that open it.
 */
export function FileRef({ of, label, alone, place }: Props) {
  const root = useRef<HTMLSpanElement>(null);
  const [asked, setAsked] = useState<false | 'soon' | 'away'>(false);
  const state = of.state ?? (of.file ? 'here' : 'gone');
  // What the computer said since counts, not the click.
  const open = usePreview();
  useEffect(() => {
    if (state === 'coming' || state === 'ask') return;
    // What was clicked opens as soon as it is there.
    if (asked === 'soon' && of.file) open(of.file);
    setAsked(false);
  }, [state]);
  const coming = state === 'coming' || (state === 'ask' && asked);
  const file = state === 'here' ? of.file : undefined;
  const room = alone && (coming || !!file);
  const first = useFirst(
    root,
    room ? `${place?.runId ?? ''} ${file ? file.id : `coming ${of.name}`}` : null,
  );
  const shown = room && first;
  return (
    <span
      ref={root}
      className={cx(shown ? 'block w-80 max-w-full' : alone && 'inline-block max-w-full')}
    >
      {file ? (
        shown ? (
          <FilePreview file={file} />
        ) : (
          <Opens label={label} file={file} />
        )
      ) : coming ? (
        <Coming name={shown ? of.name : label} room={shown} mine={!!asked}>
          {asked === 'away' && (
            <span className="text-[13px] text-muted"> Comes when your computer is on</span>
          )}
        </Coming>
      ) : state === 'ask' ? (
        <Ask
          of={of}
          label={label}
          place={place}
          onAsked={(away) => setAsked(away ? 'away' : 'soon')}
        />
      ) : state === 'changed' ? (
        <Changed of={of} label={label} place={place} />
      ) : (
        <Named label={label} why={state === 'refused' ? of.why : undefined} />
      )}
    </span>
  );
}

const link =
  'rounded text-start underline decoration-faint underline-offset-2 [overflow-wrap:anywhere] hover:decoration-fg focus-visible:outline-2 focus-visible:outline-fg';

function Opens({ label, file }: { label: string; file: NonNullable<ChatRef['file']> }) {
  const open = usePreview();
  return (
    <button type="button" title={file.name} onClick={() => open(file)} className={link}>
      {label}
    </button>
  );
}

/** `mine`: this person has just clicked "Show", and that button had the keyboard. */
function Coming({
  name,
  room,
  mine,
  children,
}: {
  name: string;
  room: boolean;
  mine: boolean;
  children?: React.ReactNode;
}) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (mine) box.current?.focus({ preventScroll: true });
  }, [mine]);
  return (
    <span ref={box} tabIndex={-1} role="status" className="outline-none">
      <span className="sr-only">On its way: </span>
      {room ? (
        <FileRoom name={name}>
          <span aria-hidden className="live-pulse block h-full bg-raised" />
        </FileRoom>
      ) : (
        <span className="live-pulse">{name}</span>
      )}
      {children}
    </span>
  );
}

function Ask({
  of,
  label,
  place,
  onAsked,
}: Omit<Props, 'alone'> & {
  onAsked: (away: boolean) => void;
}) {
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  if (!place?.me) return <>{label}</>;
  const { chatId, runId, partId, me } = place;
  return (
    <>
      <button
        type="button"
        aria-label={`Show ${label}`}
        title={`Show ${of.name}`}
        aria-disabled={state === 'pending' || undefined}
        onClick={() => {
          if (state === 'pending') return;
          setError(null);
          void run(
            async () => {
              const { away } = await api.showRef(chatId, {
                as: { kind: 'human', id: me },
                ...{ runId, partId, refId: of.id },
              });
              onAsked(!!away);
            },
            (e) => setError(e.message),
          );
        }}
        className={cx(link, 'decoration-dotted', state === 'pending' && 'live-pulse')}
      >
        {label}
      </button>
      {error && (
        <span role="alert" className="text-[13px] text-warn">
          {' '}
          {error}
        </span>
      )}
    </>
  );
}

function Changed({ of, label, place }: Omit<Props, 'alone'>) {
  const open = useChange();
  if (!open || !place) return <>{label}</>;
  return (
    <button
      type="button"
      title={`Changes in ${of.name}`}
      onClick={() => open({ chatId: place.chatId, runId: place.runId, name: of.text ?? of.name })}
      className={link}
    >
      {label}
    </button>
  );
}

const Named = ({ label, why }: { label: string; why: string | undefined }) => (
  <>
    {label}
    {why && <span className="text-[13px] text-muted"> {why}</span>}
  </>
);
