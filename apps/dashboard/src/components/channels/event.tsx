'use client';

import type { ChannelPost, PostEvent } from '@ycs/protocol';
import Link from 'next/link';
import { api } from '@/lib/api';
import { type LabelTone, authorName, labelOf, waitingChat } from '@/lib/channels';
import { safeUrl } from '@/lib/chat-text';
import { answersOnce, when } from '@/lib/chats';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { OverlapChoices } from '../overlap-ask';
import { Decide } from '../questions';
import { AiFace } from './faces';
import { Icon } from './menu';

const TONES: Record<LabelTone, string> = {
  warn: '--tag-warn',
  info: '--tag-info',
  neutral: '--muted',
  ok: '--tag-ok',
  accent: '--tag-accent',
};

/** What kind of news it is, beside the name: a word in its colour, without a box. */
export function Label({ event }: { event: PostEvent }) {
  const { me } = useIdentity();
  const label = labelOf(event, me?.id);
  if (!label) return null;
  return (
    <span
      style={{ color: `var(${TONES[label.tone]})` }}
      className="min-w-0 truncate text-xs font-medium"
    >
      {label.text}
    </span>
  );
}

const MERGE =
  'M6 8.5v7M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z' +
  'M18 15.5V9a3 3 0 0 0-3-3h-3M14.5 3.5 12 6l2.5 2.5M18 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z';

/** One quiet line. Its number leads to GitHub. */
function PullRequest({ event: e }: { event: PostEvent }) {
  const pr = e.pullRequest!;
  const url = safeUrl(pr.url);
  const tone = { open: 'text-ok', merged: 'text-fg', closed: 'text-bad' }[e.state];
  const name = `Pull request ${pr.number}`;
  return (
    <p className="mt-1 flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-ui text-muted">
      <Icon d={MERGE} className={cx('size-4 shrink-0', tone ?? 'text-muted')} />
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          referrerPolicy="no-referrer"
          aria-label={`Open pull request ${pr.number}`}
          className="rounded font-medium text-fg hover:underline"
        >
          {name}
        </a>
      ) : (
        <span className="font-medium text-fg">{name}</span>
      )}
      {pr.additions !== undefined && pr.deletions !== undefined && (
        <span className="tabular-nums">
          <span className="text-ok">+{pr.additions}</span>{' '}
          <span className="text-bad">−{pr.deletions}</span>
        </span>
      )}
      <span className={cx(e.state === 'open' && 'sr-only')}>{e.state}</span>
    </p>
  );
}

/** Which chats it is about. Who has the project can open them. */
function Chats({ event: e }: { event: PostEvent }) {
  const chats = [
    ...new Map(e.about.flatMap((a) => (a.chat ? [[a.chat.id, a] as const] : []))).values(),
  ];
  if (!chats.length) return null;
  return (
    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ui">
      {chats.map(({ author, chat }) => (
        <Link
          key={chat!.id}
          href={`/chats/${chat!.id}`}
          className="group/chat inline-flex min-w-0 items-center gap-2 text-muted"
        >
          {/* Of two, it says whose. */}
          {chats.length > 1 && author.kind === 'ai' && (
            <>
              <AiFace of={author} size="xs" />
              <span className="sr-only">{authorName(author)}: </span>
            </>
          )}
          <span className="shrink-0">Open chat</span>
          <span className="truncate text-fg group-hover/chat:underline">
            {chat!.title}
            {chat!.computer && `, ${chat!.computer}`}
          </span>
        </Link>
      ))}
    </p>
  );
}

/** What stands under the words of something that happened. */
export function EventBody({
  post,
  inThread,
  onDecided,
}: {
  post: ChannelPost;
  /** With the way to the chats. In the channel the words are enough. */
  inThread: boolean;
  onDecided: () => void;
}) {
  const { me } = useIdentity();
  const e = post.event;
  if (!e) return null;
  const q = e.question;
  const asked = !!q && !!e.waits && q.toOwner?.id === me?.id;
  const chat = waitingChat(e, me?.id);
  const other = e.about.map((a) => a.author).find((a) => a.owner && a.owner.id !== me?.id);
  const allows = asked && (q.can ?? ['allow']).includes('allow');
  return (
    <>
      {e.pullRequest && <PullRequest event={e} />}
      {inThread && <Chats event={e} />}
      {asked && (
        <div className="mt-2 space-y-2">
          <Decide question={q} onDecided={onDecided} size="md" />
          {allows && <p className="text-ui text-muted">{answersOnce(q)}</p>}
        </div>
      )}
      {chat && (
        <div className="mt-2 space-y-2 text-ui">
          <OverlapChoices
            size="md"
            other={other && authorName(other)}
            onChoose={async (choice) => {
              await api.answerOverlap(chat.id, { as: { kind: 'human', id: me!.id }, choice });
              onDecided();
            }}
          />
          {e.waits?.until && (
            <p className="text-muted">Goes on by itself at {when(e.waits.until)}</p>
          )}
        </div>
      )}
    </>
  );
}
