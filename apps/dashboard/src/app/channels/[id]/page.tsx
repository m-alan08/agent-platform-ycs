'use client';

import type { Channel, ChannelPost, PostThread } from '@ycs/protocol';
import { useParams, usePathname, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChannels, useTeam } from '@/components/channels/data';
import { Header, Search, useName } from '@/components/channels/header';
import { type Look, usePosts } from '@/components/channels/log';
import { CROSS, Icon, iconButton } from '@/components/channels/menu';
import { People } from '@/components/channels/people';
import { Place, useReading } from '@/components/channels/place';
import { CLOSE_MS, useStay } from '@/components/pop';
import { Skeleton } from '@/components/skeleton';
import { Button } from '@/components/ui';
import { hold, useDrag } from '@/components/use-drag';
import { api, organizationChanged } from '@/lib/api';
import { isNews, threadTitle } from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { isElsewhere, isTaken } from '@/lib/keys';
import { backTo, mayMove, peopleIn } from '@/lib/people';
import { startSignIn } from '@/lib/signin';

export default function ChannelPage() {
  return (
    <Suspense fallback={<Waiting />}>
      <Opened />
    </Suspense>
  );
}

const Waiting = () => (
  <>
    <h1 className="sr-only">Channel</h1>
    <Skeleton shape="lines" rows={6} className="p-4" />
  </>
);

function Opened() {
  const { id } = useParams<{ id: string }>();
  const { me, sessionEnded } = useIdentity();
  const { state, error, reload } = useChannels();
  // The notice above the page says it.
  if (state !== 'on' && sessionEnded) return <h1 className="sr-only">Channel</h1>;
  if (state === 'unknown') return <Waiting />;
  if (state === 'failed') return <Failed error={error} onRetry={reload} />;
  if (!me || state === 'off') return <Elsewhere id={id} />;
  // A new key per channel and person: nothing of one carries over to another.
  return <ChannelView key={`${id}:${me.id}`} id={id} as={`human:${me.id}`} />;
}

const NotThere = () => (
  <>
    <h1 className="sr-only">Channel</h1>
    <p className="p-6 text-ui text-muted">This channel is not there.</p>
  </>
);

/** Not in this organization. When another one of theirs has it, that is where they go. */
function Elsewhere({ id }: { id: string }) {
  const { session, signInUrl } = useIdentity();
  const path = usePathname();
  const here = session?.workspace?.id;
  const several = (session?.organizations?.length ?? 0) > 1;
  const [looked, setLooked] = useState(!several);
  const asked = useRef(false);
  useEffect(() => {
    if (!several || asked.current) return;
    asked.current = true;
    const go = async () => {
      const { workspaceId } = await api.channelOrganization(id);
      if (workspaceId === here || !mayMove()) return setLooked(true);
      organizationChanged((await api.switchOrganization(workspaceId)).token);
    };
    go().catch(() => setLooked(true));
  }, [several, id, here]);
  if (!looked) return <Waiting />;
  if (!signInUrl) return <NotThere />;
  return (
    <>
      <h1 className="sr-only">Channel</h1>
      <div className="flex flex-col items-start gap-3 p-6 text-ui text-muted">
        <p>
          This channel is not there, or you need push access to its repository on GitHub. Ask
          whoever sent you the link.
        </p>
        {/* Only a new sign-in shows us what they may do since. */}
        <Button size="sm" onClick={() => startSignIn(signInUrl, backTo(path))}>
          Check again
        </Button>
      </div>
    </>
  );
}

const Failed = ({ error, onRetry }: { error: string | undefined; onRetry: () => void }) => (
  <>
    <h1 className="sr-only">Channel</h1>
    <div role="alert" className="flex flex-col items-start gap-3 p-6 text-ui">
      <p className="break-words text-bad">{error ?? 'The server does not answer.'}</p>
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  </>
);

const pathOf = (id: string, thread?: string) =>
  `/channels/${id}${thread ? `?thread=${encodeURIComponent(thread)}` : ''}`;

const isUnseen = (c: Channel) => c.unread || c.forYou > 0;

function ChannelView({ id, as }: { id: string; as: string }) {
  const { view, put, open } = useChannels();
  const { sessionEnded } = useIdentity();
  const thread = useSearchParams().get('thread');
  const [read, setRead] = useState<number>();
  // The one that was there when the page came does not come in, nor does another in its place.
  const [shown, setShown] = useState({ thread, still: !!thread });
  if (shown.thread !== thread) setShown({ thread, still: !!shown.thread && !!thread });
  const goes = useStay(!!thread, CLOSE_MS);
  const lastThread = useRef(thread);
  if (thread) lastThread.current = thread;
  const seen = thread ?? (goes ? lastThread.current : null);
  const [channel, setChannel] = useState<Channel>();
  const [searching, setSearching] = useState(false);
  const [people, setPeople] = useState({ open: false, adding: false });
  const known = view?.projects.flatMap((p) => p.channels).find((c) => c.id === id);
  const now = known ?? channel;
  const name = useName(now);
  useEffect(() => {
    if (name) document.title = `# ${name} · Agentycs`;
  }, [name]);
  useEffect(() => {
    open.current = id;
    return () => {
      open.current = null;
    };
  }, [id, open]);

  const heard = useCallback(
    (c: Channel) => {
      setChannel(c);
      put(c);
    },
    [put],
  );
  const posts = usePosts(
    `feed:${id}:${as}`,
    id,
    1,
    async (before) => {
      const page = await api.posts(id, { as, ...(before ? { before } : {}) });
      heard(page.channel);
      // Where "New" stands is said once: reading on does not move it. What comes while they look is not.
      const news = page.posts.some((p) => p.seq > page.read && isNews(p));
      if (!before) setRead((r) => r ?? (news ? page.read : Infinity));
      return page;
      // With something new it begins there, and that is not known yet.
    },
    !!known && !isUnseen(known),
  );
  const report = useReading(id);
  const root = useRef<HTMLElement>(null);

  // What came while nobody looked is new when they are back.
  const reached = useRef(0);
  useEffect(() => {
    const look = () => {
      if (document.hidden && posts.at.current.end) setRead(reached.current);
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [posts.at]);

  const onRead = (l: Look) => {
    const last = l.seen.at(-1)?.seq ?? 0;
    reached.current = Math.max(reached.current, last);
    const asked = new Set(posts.kept?.posts.flatMap((p) => (p.forYou ? [p.id] : [])));
    report(
      last,
      l.seen.flatMap((s) => (asked.has(s.id) ? [s.id] : [])),
    );
  };

  /** It was opened from the feed: going back is closing it. */
  const fromFeed = useRef(false);
  const last = useRef(thread);
  const show = (postId: string) => {
    if (postId === thread) return;
    if (thread) window.history.replaceState(null, '', pathOf(id, postId));
    else {
      fromFeed.current = true;
      window.history.pushState(null, '', pathOf(id, postId));
    }
  };
  /** Going back takes a moment, in which it can be asked for again. */
  const closing = useRef(false);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = fromFeed.current;
    if (fromFeed.current) window.history.back();
    else window.history.replaceState(null, '', pathOf(id));
  }, [id]);
  // Back to its line, also with the button of the browser.
  useEffect(() => {
    const was = last.current;
    last.current = thread;
    if (thread || !was) return;
    fromFeed.current = false;
    closing.current = false;
    // Its line may be gone, or hidden behind what was found.
    const line = `[data-opens="${CSS.escape(was)}"]`;
    for (const el of document.querySelectorAll<HTMLElement>(`${line}, [role=log], [type=search]`)) {
      if (!el.checkVisibility() || el.closest('nav,[inert]')) continue;
      if (!el.matches(line) && document.querySelector(line)?.checkVisibility()) continue;
      return el.focus({ preventScroll: true });
    }
  }, [thread]);
  useEffect(() => {
    if (!thread) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (!isTaken(e) && !isElsewhere(e)) close();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [thread, close]);

  if (!now)
    return posts.error ? (
      posts.error.status === 404 ? (
        <Elsewhere id={id} />
      ) : (
        <Failed error={posts.error.message} onRetry={posts.reload} />
      )
    ) : (
      <Waiting />
    );
  // The list had it a moment ago.
  if (posts.error?.status === 404) return <NotThere />;

  return (
    <div data-fills className="relative flex h-full overflow-x-clip">
      <section
        ref={root}
        aria-label={`# ${name}`}
        // Going back it is there at once, to take the focus.
        className={cx('flex min-w-0 flex-1 flex-col', thread && 'covered max-lg:invisible')}
      >
        {searching ? (
          <Search
            channel={now}
            onClose={() => {
              setSearching(false);
              // The button it was opened with.
              requestAnimationFrame(() =>
                root.current?.querySelector<HTMLElement>('h1 button')?.focus(),
              );
            }}
            onOpen={(postId) => {
              // On a phone the thread covers it, and going back leads to the feed.
              if (!matchMedia('(width >= 64rem)').matches) setSearching(false);
              show(postId);
            }}
          />
        ) : (
          <Header
            channel={now}
            onSearch={() => setSearching(true)}
            onOpen={show}
            people={people.open}
            onPeople={() => setPeople({ open: true, adding: false })}
          />
        )}
        <People
          channel={now}
          {...people}
          onAdding={(adding) => setPeople({ open: true, adding })}
          onClose={() => setPeople((p) => ({ ...p, open: false }))}
        />
        <div className={cx('flex min-h-0 flex-1 flex-col', searching && 'hidden')}>
          {posts.error && !sessionEnded && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-2 text-ui"
            >
              <span className="text-bad">{posts.error.message}</span>
              <Button size="sm" onClick={posts.reload}>
                Try again
              </Button>
            </div>
          )}
          <Place
            name="Messages"
            place={id}
            size="feed"
            channel={now}
            posts={posts}
            read={read}
            openId={thread}
            onOpen={show}
            onRead={onRead}
            loading={!posts.kept && !posts.error}
            label="Message everyone, or @ an AI"
            empty={
              <Nothing channel={now} onInvite={() => setPeople({ open: true, adding: true })} />
            }
          />
        </div>
      </section>
      {seen && (
        <Thread
          key={seen}
          channel={now}
          postId={seen}
          {...{ as, report }}
          going={!thread}
          still={shown.still}
          first={posts.kept?.posts.find((p) => p.id === seen && !p.rootId)}
          onClose={close}
        />
      )}
    </div>
  );
}

/** Nobody has written yet. Alone, the next step is somebody else. */
function Nothing({ channel, onInvite }: { channel: Channel; onInvite: () => void }) {
  const { auth, session } = useIdentity();
  const alone = peopleIn(useTeam(), channel.projectId).every((p) => p.you);
  const invites = auth === 'off' || session?.role === 'owner';
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-ui text-muted">
      <p className="text-center text-balance">
        The people and AIs of {channel.projectName} write to each other here.
      </p>
      {alone && invites && auth === 'off' && (
        <Link
          href="/settings"
          className="flex h-8 items-center rounded-lg border border-line-strong bg-panel px-3 font-medium text-fg hover:bg-raised"
        >
          Invite
        </Link>
      )}
      {alone && invites && auth !== 'off' && (
        <Button aria-haspopup="dialog" onClick={onInvite}>
          Invite
        </Button>
      )}
    </div>
  );
}

const canHover = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

function Thread({
  channel,
  postId,
  as,
  report,
  going,
  still,
  first,
  onClose,
}: {
  channel: Channel;
  postId: string;
  as: string;
  report: ReturnType<typeof useReading>;
  /** It is on its way out. */
  going: boolean;
  /** Its first post, as the channel has it. */
  first: ChannelPost | undefined;
  /** It is there at once. */
  still: boolean;
  onClose: () => void;
}) {
  const { put } = useChannels();
  const root = useRef<HTMLElement>(null);
  const [head, setHead] = useState(first);
  // On a phone it goes back under the finger, and the channel is seen behind it.
  const behind = () => root.current?.previousElementSibling as HTMLElement | null | undefined;
  useDrag(!going, {
    begin: (at, way) => {
      if (way < 0 || !root.current?.contains(at)) return false;
      if (matchMedia('(width >= 64rem)').matches || document.querySelector('dialog[open]'))
        return false;
      behind()?.style.setProperty('visibility', 'visible');
      return true;
    },
    move: (x) => hold(root.current, Math.max(0, x)),
    end: (to) => {
      const el = root.current;
      hold(el, null);
      if (el && to > el.clientWidth / 2) {
        // There until the page has gone back.
        el.style.transform = 'translateX(100%)';
        onClose();
      } else behind()?.style.removeProperty('visibility');
    },
  });
  useLayoutEffect(() => {
    if (going) behind()?.style.removeProperty('visibility');
    // Asked for again while it was leaving.
    else hold(root.current, null);
  }, [going]);
  const [tellAis, setTellAis] = useState<PostThread['tellAis']>();
  const name = useName(channel);
  const posts = usePosts(`thread:${postId}`, channel.id, 0, async (before) => {
    const t = await api.thread(channel.id, postId, { as, ...(before ? { before } : {}) });
    setHead(t.head);
    setTellAis(t.tellAis);
    put(t.channel);
    return { posts: t.replies, more: t.more };
  });
  // With a keyboard one writes at once. On a phone the keys would cover what there is to read.
  const [writes] = useState(canHover);
  const focused = writes && !channel.archived;
  useEffect(() => {
    if (!focused) root.current?.focus({ preventScroll: true });
  }, [focused]);
  const missing = posts.error?.status === 404;
  return (
    <section
      ref={root}
      tabIndex={-1}
      data-own-screen={going ? undefined : true}
      {...(going ? { inert: true, 'aria-hidden': true, 'data-closing': true } : {})}
      data-begun={still || undefined}
      aria-label={head ? threadTitle(head) : 'Thread'}
      className="slides flex flex-col bg-bg max-lg:absolute max-lg:inset-0 max-lg:z-10 lg:w-[340px] lg:shrink-0 lg:border-l lg:border-line 2xl:w-[420px]"
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-6 max-lg:px-2">
        <button
          type="button"
          aria-label="Back"
          onClick={onClose}
          className={cx(iconButton, 'lg:hidden')}
        >
          <Icon d="M15 5l-7 7 7 7" className="size-5" />
        </button>
        <div className="min-w-0 flex-1 max-lg:text-center">
          <h2 className="truncate text-body font-semibold">{threadTitle(head)}</h2>
          <p className="truncate text-xs text-muted lg:hidden"># {name}</p>
        </div>
        {/* The name stays in the middle. */}
        <span aria-hidden className="size-8 shrink-0 lg:hidden" />
        <button
          type="button"
          aria-label="Close thread"
          onClick={onClose}
          className={cx(iconButton, '-mr-2 max-lg:hidden')}
        >
          <Icon d={CROSS} />
        </button>
      </header>
      {missing ? (
        <p className="p-5 text-ui text-muted">This thread is not there.</p>
      ) : (
        <>
          {posts.error && (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-6 py-2 text-ui">
              <span className="text-bad">{posts.error.message}</span>
              <Button size="sm" onClick={posts.reload}>
                Try again
              </Button>
            </div>
          )}
          <Place
            name="Replies"
            place={`${channel.id}:${head?.id ?? postId}`}
            size="thread"
            channel={head?.deleted ? { ...channel, archived: true } : channel}
            posts={posts}
            extra={head}
            rootId={head?.id ?? postId}
            tellAis={channel.archived ? undefined : tellAis}
            onRead={(l) => {
              const all = [...(head ? [head] : []), ...(posts.kept?.posts ?? [])];
              const asked = new Set(all.flatMap((p) => (p.forYou ? [p.id] : [])));
              report(
                0,
                l.seen.flatMap((s) => (asked.has(s.id) ? [s.id] : [])),
              );
            }}
            loading={!posts.kept && !posts.error}
            label="Reply"
            focused={focused}
          />
        </>
      )}
    </section>
  );
}
