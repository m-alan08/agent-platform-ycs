'use client';

import type { ChannelPost, PostAuthor } from '@ycs/protocol';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api } from '@/lib/api';
import {
  type Draft,
  type Fold,
  type Sent,
  authorName,
  draftOf,
  mentionsOf,
  repliesText,
  standsOf,
  timeOf,
} from '@/lib/channels';
import { namesIn } from '@/lib/dictation';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { inkOf } from '@/lib/states';
import { Confirm } from '../chat-title';
import { Copy } from '../copy';
import { Prose } from '../prose';
import { StandingMark } from '../standing';
import { Button, Dot } from '../ui';
import { useHeight, useLanding } from '../use-motion';
import { useTeam } from './data';
import { EventBody, Label } from './event';
import { Face, SmallFace } from './faces';
import { DOTS, Icon, Options } from './menu';
import { Writer, draftIn, forgetDraft } from './write';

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
  const all = useRef<HTMLDivElement>(null);
  useHeight(all);
  return (
    <div ref={all}>
      <div
        ref={ref}
        // The keyboard may reach a link below the fold.
        onFocus={() => long && setOpen(true)}
        className={cx(
          // Outside of the text a quotation mark would be cut off, or stand on the face.
          '[hanging-punctuation:none] [&_.hang]:indent-0!',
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
    </div>
  );
}

export type Size = 'feed' | 'thread';
const row = 'gap-4 px-6 max-sm:gap-3 max-sm:px-4';
/** On a phone a thread has the size of the feed. */
const SIZE: Record<Size, { face: string; text: string }> = {
  feed: { face: 'w-9', text: 'text-body' },
  thread: { face: 'w-9 lg:w-7', text: 'text-body' },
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
        goesOn ? '-mt-2 pb-3' : 'py-3',
        open && 'bg-raised/60',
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
          <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 pr-8">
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
      {actions && <div className="absolute top-2 right-4 flex gap-1 max-sm:right-2">{actions}</div>}
    </article>
  );
}

const quietButton =
  'flex h-7 items-center justify-center rounded-lg bg-bg px-2 text-xs text-muted opacity-0 group-hover/post:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100';

/** In a long channel only those that changed are drawn again: give it the same functions. */
export const Post = memo(function Post({
  post,
  goesOn,
  me,
  size,
  open,
  onOpen,
  onChanged,
  onGone,
  writable,
}: {
  post: ChannelPost;
  goesOn: boolean;
  me: string | undefined;
  size: Size;
  /** Its thread is beside it. */
  open?: boolean;
  /** Opens its thread. Not in a thread. */
  onOpen?: ((id: string) => void) | undefined;
  onChanged: (p?: ChannelPost) => void;
  onGone: () => void;
  writable: boolean;
}) {
  const team = useTeam();
  /** A change that was begun is still there when they come back. */
  const place = `edit:${size}:${post.id}`;
  const [begun] = useState(() => (post.mine ? draftIn(me, place) : undefined));
  const [editing, setEditing] = useState<Draft | null>(begun?.text ? begun : null);
  const endEdit = () => {
    forgetDraft(me, place);
    setEditing(null);
  };
  const [asking, setAsking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useHeight(root);
  useLanding(root, post.mine ? post.body : null);
  const as = { kind: 'human' as const, id: me ?? '' };
  const e = post.event;
  const stands = post.deleted ? null : standsOf(e, me, team);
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
        if (window.getSelection()?.isCollapsed !== false) onOpen(post.id);
      }}
    >
      <Frame
        {...{ size, author: post.author, at: post.at, goesOn, open: !!open }}
        label={
          <>
            {/* Of the first one in a thread, the name of the thread says it. */}
            {!post.deleted && (size === 'feed' || post.rootId) && e && <Label event={e} />}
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
                onClick={() => onOpen(post.id)}
                aria-label={`${writable ? 'Reply to' : 'Open the thread of'} ${authorName(post.author)}`}
                className={quietButton}
              >
                {writable ? 'Reply' : 'Open'}
              </button>
            )}
            {!own && !post.deleted && !editing && post.body && (
              <Copy
                text={draftOf(post, team).text}
                label="Copy"
                className="bg-bg opacity-0 group-hover/post:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:hidden"
              />
            )}
            {own && (
              <Options
                label="Your message"
                end
                button={<Icon d={DOTS} className="size-4 stroke-[2.6]" />}
                className={cx(quietButton, '[@media(hover:none)]:opacity-100')}
                options={[
                  {
                    label: 'Copy',
                    act: () =>
                      void navigator.clipboard.writeText(draftOf(post, team).text).catch(() => {}),
                  },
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
            place={place}
            first={editing}
            focused={editing !== begun}
            names={() => namesIn([post.body])}
            onCancel={() => {
              endEdit();
              refocus();
            }}
            onSend={async (d) => {
              const next = await api.editPost(post.channelId, post.id, {
                ...{ as, body: d.text.trim(), mentions: mentionsOf(d) },
              });
              endEdit();
              onChanged(next);
              refocus();
            }}
          />
        ) : (
          <>
            <Folded>
              <Prose text={post.body} />
            </Folded>
            {post.editedAt && <p className="text-xs text-muted">Edited</p>}
            <EventBody post={post} inThread={size === 'thread'} onDecided={onChanged} />
          </>
        )}
        {(stands || (onOpen && (post.replies || (post.forYou && !e?.waits)))) && (
          <div className="mt-1 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-ui">
            {onOpen && post.replies && (
              <button
                type="button"
                data-opens={post.id}
                aria-expanded={!!open}
                onClick={() => onOpen(post.id)}
                className="-m-1 flex items-center gap-2 rounded p-1 hover:underline"
              >
                <span className="flex gap-1">
                  {post.replies.faces.map((f) => (
                    <SmallFace key={f.id} of={f} />
                  ))}
                </span>
                <span className="font-medium text-[var(--tag-accent)]">
                  {repliesText(post.replies.count)}
                </span>
              </button>
            )}
            {onOpen && post.forYou && !e?.waits && <Dot tone="info" label="For you" />}
            {stands && (
              <span
                data-stands={stands.standing}
                className={cx(
                  'flex min-w-0 items-center gap-1',
                  stands.standing === 'failed' ? 'text-bad' : 'text-muted',
                )}
              >
                {/* The words beside it say it. */}
                {stands.standing && (
                  <StandingMark standing={stands.standing} ink={inkOf(stands.ai)} label="" />
                )}
                <span className="min-w-0 break-words">{stands.text}</span>
              </span>
            )}
          </div>
        )}
      </Frame>
      <Confirm
        open={asking}
        title="Delete this message?"
        action="Delete"
        pendingLabel="Deleting…"
        onCancel={() => {
          setAsking(false);
          refocus();
        }}
        onConfirm={async () => {
          await api.deletePost(post.channelId, post.id, `human:${as.id}`);
          const log = root.current?.closest<HTMLElement>('[role=log]');
          flushSync(() => setAsking(false));
          onGone();
          // Its button goes with it.
          requestAnimationFrame(() => log?.focus({ preventScroll: true }));
        }}
      >
        It cannot be brought back.
      </Confirm>
    </div>
  );
});

/** Many updates in one quiet line. It opens them where they stand. */
export function Updates({
  fold,
  open,
  onToggle,
}: {
  fold: Fold;
  open: boolean;
  onToggle: () => void;
}) {
  const last = fold.lines.at(-1)!.post;
  return (
    <div data-seq={last.seq} data-id={last.id} className="py-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cx(
          'flex min-h-8 w-full items-center text-left text-ui text-muted hover:text-fg',
          row,
        )}
      >
        <span aria-hidden className={cx('flex shrink-0 justify-center', SIZE.feed.face)}>
          <Icon
            d="M9 6l6 6-6 6"
            className={cx(
              'size-4 transition-transform motion-reduce:transition-none',
              open && 'rotate-90',
            )}
          />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex shrink-0 gap-1">
            {fold.faces.map((f) => (
              <SmallFace key={f.id} of={f} />
            ))}
          </span>
          <span>{fold.text}</span>
        </span>
      </button>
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
  const ref = useRef<HTMLDivElement>(null);
  useLanding(ref, sent.draft.text.trim());
  if (!me) return null;
  return (
    <div ref={ref}>
      <Frame
        {...{ size, at: sent.at, author: { kind: 'person', id: me.id, name: me.displayName } }}
      >
        <div className={cx(!sent.failed && 'text-muted')}>
          <Folded>
            <Prose text={sent.draft.text.trim()} />
          </Folded>
        </div>
        {sent.failed && (
          <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-ui">
            <span className="min-w-0 break-words text-bad">
              {sent.reason ? `Not sent. ${sent.reason}` : 'Not sent'}
            </span>
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
            <Button size="sm" variant="ghost" onClick={onDrop}>
              Discard
            </Button>
          </div>
        )}
      </Frame>
    </div>
  );
}
