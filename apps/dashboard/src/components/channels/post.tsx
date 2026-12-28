'use client';

import type { ChannelPost, PostAuthor } from '@ycs/protocol';
import { useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  type Draft,
  type Line,
  type Sent,
  authorName,
  draftOf,
  mentionsOf,
  outcomeOf,
  repliesText,
  timeOf,
} from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { Confirm } from '../chat-title';
import { Prose } from '../prose';
import { Button, Dot } from '../ui';
import { useChannels } from './data';
import { EventBody, Label, saysMore } from './event';
import { Face, SmallFace } from './faces';
import { DOTS, Icon, Options } from './menu';
import { Writer } from './write';

/** A long one shows its first twelve lines. */
function Folded({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open) return;
    const el = ref.current!;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 4);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [children, open]);
  return (
    <>
      <div
        ref={ref}
        // The keyboard may reach a link below the fold.
        onFocus={() => long && setOpen(true)}
        className={cx(
          !open && 'max-h-[12lh] overflow-hidden',
          !open &&
            long &&
            '[mask-image:linear-gradient(to_bottom,black_calc(100%-2lh),transparent)]',
        )}
      >
        {children}
      </div>
      {(long || open) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 rounded text-ui text-muted hover:text-fg"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

export type Size = 'feed' | 'thread';
const row = 'gap-4 px-5 max-sm:gap-3.5 max-sm:px-4';
/** On a phone a thread has the size of the feed. */
const SIZE: Record<Size, { face: string; text: string }> = {
  feed: { face: 'w-[2.125rem]', text: 'text-body' },
  thread: { face: 'w-[2.125rem] lg:w-[1.875rem]', text: 'text-body lg:text-sm' },
};

function Frame({
  size,
  author,
  at,
  goesOn,
  open,
  label,
  actions,
  children,
}: {
  size: Size;
  author: PostAuthor;
  at: string;
  goesOn?: boolean;
  open?: boolean;
  label?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const s = SIZE[size];
  const name = authorName(author);
  const time = timeOf(at);
  return (
    <article
      aria-label={`${name}, ${time}`}
      className={cx(
        'group/post relative flex',
        row,
        goesOn ? '-mt-1.5 pb-2.5' : 'py-2.5',
        open && 'bg-accent/7',
      )}
    >
      <span className={cx('flex shrink-0 justify-center self-start', s.face)}>
        {!goesOn &&
          (size === 'feed' ? (
            <Face of={author} size="lg" />
          ) : (
            <>
              <span className="inline-flex lg:hidden">
                <Face of={author} size="lg" />
              </span>
              <span className="hidden lg:inline-flex">
                <Face of={author} size="md" />
              </span>
            </>
          ))}
      </span>
      <div className={cx('min-w-0 flex-1 !leading-normal', s.text)}>
        {!goesOn && (
          <header className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 pr-8">
            <span className="min-w-0 truncate font-semibold">{name}</span>
            <time
              dateTime={at}
              title={new Date(at).toLocaleString()}
              className="shrink-0 text-xs text-muted tabular-nums"
            >
              {time}
            </time>
            {label}
          </header>
        )}
        {children}
      </div>
      {actions && (
        <div className="absolute top-1.5 right-4 flex gap-0.5 max-sm:right-2">{actions}</div>
      )}
    </article>
  );
}

const quietButton =
  'flex h-7 items-center justify-center rounded-md bg-bg px-1.5 text-xs text-muted opacity-0 group-hover/post:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100';

export function Post({
  line: { post, goesOn },
  size,
  open,
  onOpen,
  onChanged,
  onGone,
  writable,
}: {
  line: Pick<Line, 'post' | 'goesOn'>;
  size: Size;
  /** Its thread is beside it. */
  open?: boolean;
  /** Opens its thread. Not in a thread. */
  onOpen?: (() => void) | undefined;
  onChanged: (p?: ChannelPost) => void;
  onGone: () => void;
  writable: boolean;
}) {
  const { me } = useIdentity();
  const team = useChannels().view?.team ?? [];
  const [editing, setEditing] = useState<Draft | null>(null);
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const as = { kind: 'human' as const, id: me?.id ?? '' };
  const e = post.event;
  const outcome = post.deleted ? null : outcomeOf(e);
  const own = !!post.mine && !post.deleted && !editing;
  const refocus = () =>
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLElement>('button[aria-haspopup]')?.focus(),
    );

  return (
    <div
      ref={root}
      data-seq={post.seq}
      data-id={post.id}
      // On a phone the whole line opens it. There is a button in it for everybody else.
      onClick={(ev) => {
        if (!onOpen || editing || !matchMedia('(hover: none)').matches) return;
        if ((ev.target as Element).closest('a,button,textarea,input,summary,[role=menu],dialog'))
          return;
        if (window.getSelection()?.isCollapsed !== false) onOpen();
      }}
    >
      <Frame
        {...{ size, author: post.author, at: post.at, goesOn, open: !!open }}
        label={
          <>
            {/* Of the first one in a thread, the name of the thread says it. */}
            {!post.deleted && (size === 'feed' || post.rootId) && <Label event={e} />}
            {e?.repository && (
              <span className="min-w-0 truncate text-xs text-muted">{e.repository}</span>
            )}
          </>
        }
        actions={
          <>
            {onOpen && !post.replies && !editing && (
              <button
                type="button"
                data-opens={post.id}
                onClick={onOpen}
                aria-label={`${writable ? 'Reply to' : 'Open the thread of'} ${authorName(post.author)}`}
                className={quietButton}
              >
                {writable ? 'Reply' : 'Open'}
              </button>
            )}
            {own && (
              <Options
                label="Your message"
                end
                button={<Icon d={DOTS} className="size-4 stroke-[2.6]" />}
                className={cx(quietButton, '[@media(hover:none)]:opacity-100')}
                options={[
                  ...(writable
                    ? [{ label: 'Edit', leaves: true, act: () => setEditing(draftOf(post, team)) }]
                    : []),
                  { label: 'Delete', bad: true, leaves: true, act: () => setAsking(true) },
                ]}
              />
            )}
          </>
        }
      >
        {post.deleted ? (
          <p className="text-muted">Deleted</p>
        ) : editing ? (
          <Writer
            label="Edit"
            projectId={post.projectId}
            first={editing}
            onCancel={() => {
              setEditing(null);
              refocus();
            }}
            onSend={async (d) => {
              const next = await api.editPost(post.channelId, post.id, {
                ...{ as, body: d.text.trim(), mentions: mentionsOf(d) },
              });
              setEditing(null);
              onChanged(next);
              refocus();
            }}
          />
        ) : (
          <>
            {saysMore(post) && (
              <Folded>
                <Prose text={post.body} />
              </Folded>
            )}
            {post.editedAt && <p className="text-xs text-muted">Edited</p>}
            <EventBody post={post} onDecided={onChanged} />
          </>
        )}
        {(outcome || (onOpen && (post.replies || post.forYou))) && (
          <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-2.5 gap-y-1 text-ui">
            {onOpen && post.replies && (
              <button
                type="button"
                data-opens={post.id}
                aria-expanded={!!open}
                onClick={onOpen}
                className="-m-1 flex items-center gap-2.5 rounded p-1 hover:underline"
              >
                <span className="flex gap-1.5">
                  {post.replies.faces.map((f) => (
                    <SmallFace key={f.id} of={f} />
                  ))}
                </span>
                <span className="font-medium text-[var(--tag-accent)]">
                  {repliesText(post.replies.count)}
                </span>
              </button>
            )}
            {onOpen && post.forYou && <Dot tone="info" label="For you" />}
            {outcome && <span className="text-muted">{outcome}</span>}
          </div>
        )}
      </Frame>
      {asking && (
        <Confirm
          title="Delete this message?"
          action="Delete"
          pendingLabel="Deleting…"
          onCancel={() => {
            setAsking(false);
            refocus();
          }}
          onConfirm={async () => {
            await api.deletePost(post.channelId, post.id, `human:${as.id}`);
            setAsking(false);
            onGone();
          }}
        >
          It cannot be brought back.
        </Confirm>
      )}
    </div>
  );
}

/** What was written and is not there yet. */
export function OnTheWay({
  sent,
  size,
  onRetry,
  onDrop,
}: {
  sent: Sent;
  size: Size;
  onRetry: () => void;
  onDrop: () => void;
}) {
  const { me } = useIdentity();
  if (!me) return null;
  return (
    <Frame {...{ size, at: sent.at, author: { kind: 'person', id: me.id, name: me.displayName } }}>
      <div className={cx(!sent.failed && 'text-muted')}>
        <Folded>
          <Prose text={sent.draft.text.trim()} />
        </Folded>
      </div>
      {sent.failed && (
        <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-ui">
          <span className="text-bad">Not sent</span>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
          <Button size="sm" variant="ghost" onClick={onDrop}>
            Discard
          </Button>
        </div>
      )}
    </Frame>
  );
}
