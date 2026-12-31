'use client';

import type { Channel, ChannelPerson, Joining } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { aiState, isConnected } from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { peopleIn, peopleText } from '@/lib/people';
import { Grow, useDialog } from '../pop';
import { Button, ButtonLink, Input } from '../ui';
import { useTeam } from './data';
import { AiFace, PersonFace } from './faces';
import { CROSS, Icon, iconButton } from './menu';

const FACES =
  'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6.5 6.5 0 0 1 3.5 6';

/** In the header: how many are here. */
export function PeopleButton({
  projectId,
  open,
  onOpen,
}: {
  projectId: string;
  open: boolean;
  onOpen: () => void;
}) {
  const n = peopleIn(useTeam(), projectId).length;
  if (!n) return null;
  return (
    <button
      type="button"
      data-people
      aria-label={peopleText(n)}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
      className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-ui text-muted tabular-nums hover:bg-raised hover:text-fg"
    >
      <Icon d={FACES} />
      {n}
    </button>
  );
}

const row = 'flex h-9 w-full items-center rounded-lg px-3 text-left text-ui hover:bg-raised';

/**
 * Everybody in this channel, and how somebody else comes in. It hangs below its button, and on a phone
 * it is a sheet. The browser keeps the focus in it, and gives it back to whatever opened it.
 */
export function People({
  channel,
  open,
  adding,
  onAdding,
  onClose,
}: {
  channel: Channel;
  open: boolean;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  onClose: () => void;
}) {
  const { auth, session } = useIdentity();
  const people = peopleIn(useTeam(), channel.projectId);
  const { ref, there } = useDialog(open);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const at = document.querySelector('[data-people]')?.getBoundingClientRect();
      ref.current?.style.setProperty('--top', `${(at?.bottom ?? 52) + 4}px`);
      ref.current?.style.setProperty('--right', `${at ? innerWidth - at.right : 24}px`);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, ref]);
  if (!there) return null;
  const founder = session?.role === 'owner';
  const alone = people.every((p) => p.you);
  return (
    <dialog
      ref={ref}
      aria-label="People"
      onClose={() => open && onClose()}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="sheet inset-auto m-0 max-h-[calc(100dvh-var(--top)-1rem)] overflow-y-auto border border-line bg-panel text-fg shadow-lg max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[85dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-t-2xl max-sm:backdrop:bg-black/40 sm:top-(--top) sm:right-(--right) sm:w-80 sm:origin-top-right sm:rounded-xl sm:backdrop:bg-transparent"
    >
      {/* All of it, so that a click beside it is one on the dialog itself. */}
      <div className="p-2 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="flex h-8 items-center justify-between pl-3">
          <h2 className="text-ui font-medium">{alone ? 'Only you' : peopleText(people.length)}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className={iconButton}>
            <Icon d={CROSS} />
          </button>
        </div>
        <PersonList people={people} />
        <div className="mt-1 border-t border-line pt-1">
          {auth === 'off' ? (
            <Link href="/settings" className={row}>
              Add people
            </Link>
          ) : founder ? (
            <>
              <button
                type="button"
                aria-expanded={adding}
                onClick={() => onAdding(!adding)}
                className={row}
              >
                Add people
              </button>
              <Grow open={adding}>
                <AddPeople projectId={channel.projectId} channelId={channel.id} />
              </Grow>
            </>
          ) : (
            <CopyLink id={channel.id} className="px-3 py-2" />
          )}
          <Link href="/connect" className={row}>
            Connect an AI
          </Link>
        </div>
      </div>
    </dialog>
  );
}

/** As many as fit without a scroll bar of their own. */
const FIT = 6;

function PersonList({ people }: { people: ChannelPerson[] }) {
  return (
    <div
      {...(people.length > FIT ? { tabIndex: 0, role: 'group', 'aria-label': 'Everyone' } : {})}
      className="max-h-[min(18rem,40dvh)] overflow-y-auto rounded-lg"
    >
      <ul>
        {people.map((p) => (
          <li key={p.id} className="flex min-h-9 items-center gap-2 px-3 text-ui">
            <PersonFace id={p.id} name={p.name} />
            <span title={p.name} className="min-w-0 flex-1 truncate">
              {p.name}
            </span>
            {p.ais.length > 0 && (
              <span className="flex max-w-1/2 flex-wrap justify-end gap-1 py-1">
                {p.ais.map((a) => (
                  <span key={a.id} role="img" aria-label={aiState(a)} title={aiState(a)}>
                    <AiFace of={{ ...a, kind: 'ai' }} off={!isConnected(a)} />
                  </span>
                ))}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * For the founder. Asked anew each time it opens, and kept nowhere. Without a channel, as on the page
 * of the team, the link is the one to the app.
 */
export function AddPeople({ projectId, channelId }: { projectId: string; channelId?: string }) {
  const [got, setGot] = useState<Joining | 'busy' | 'failed'>('busy');
  useEffect(() => {
    let gone = false;
    api.joining(projectId).then(
      (j) => !gone && setGot(j),
      // An older server. The link works all the same.
      () => !gone && setGot('failed'),
    );
    return () => {
      gone = true;
    };
  }, [projectId]);
  const repository = typeof got === 'object' ? got.repository : undefined;
  const waiting = repository?.waiting ?? [];
  return (
    <div className="space-y-3 px-3 pt-1 pb-3" aria-busy={got === 'busy'}>
      {waiting.length > 0 && (
        <section aria-label="On GitHub, not here yet">
          <h3 className="text-xs text-muted">On GitHub, not here yet</h3>
          <div
            {...(waiting.length > FIT
              ? { tabIndex: 0, role: 'group', 'aria-label': 'Not here yet' }
              : {})}
            className="mt-1 max-h-36 overflow-y-auto rounded-lg"
          >
            <ul>
              {waiting.map((login) => (
                <li key={login} title={login} className="truncate py-1 text-ui">
                  {login}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      <CopyLink id={channelId} />
      {repository && (
        <ButtonLink
          href={repository.accessUrl}
          target="_blank"
          rel="noreferrer"
          title={repository.name}
          className="w-full"
        >
          Add on GitHub
        </ButtonLink>
      )}
      {repository === null && (
        <p className="text-xs text-muted">
          This project is not connected to GitHub, so nobody new can join it.
        </p>
      )}
    </div>
  );
}

/** The address of this channel. Where the browser does not let it be copied, it is there to be copied by hand. */
function CopyLink({ id, className }: { id?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'by hand'>('idle');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state === 'by hand') field.current?.select();
    if (state !== 'copied') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  const link = () => `${window.location.origin}${id ? `/channels/${id}` : ''}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link());
      setState('copied');
    } catch {
      setState('by hand');
    }
  };
  return (
    <div className={cx('space-y-2', className)}>
      {state === 'by hand' ? (
        <Input
          ref={field}
          readOnly
          aria-label={id ? 'Link to this channel' : 'Link to Agentycs'}
          defaultValue={link()}
          onFocus={(e) => e.target.select()}
          className="max-sm:text-base"
        />
      ) : (
        <Button className="w-full" onClick={() => void copy()}>
          <span aria-live="polite">{state === 'copied' ? 'Copied' : 'Copy link'}</span>
        </Button>
      )}
    </div>
  );
}
