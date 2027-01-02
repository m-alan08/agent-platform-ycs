'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSelectedLayoutSegment } from 'next/navigation';
import { type ChannelHit, type ChatHit, type ChatListItem, CHATS_PAGE } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { followFocus } from '@/lib/ring';
import { api } from '@/lib/api';
import { channelsIn } from '@/lib/channels';
import {
  type ChatGroup,
  awayLabel,
  FEW,
  byRepository,
  isAway,
  waitingLine,
  waitsOnOthers,
} from '@/lib/by-repository';
import { foldedBy, rememberFolded } from '@/lib/folded';
import { followLooks } from '@/lib/ai-looks';
import { markOf } from '@/lib/chats';
import { cx } from '@/lib/format';
import { inkOf } from '@/lib/states';
import { IdentityProvider, useIdentity } from '@/lib/identity';
import { LiveProvider, useLive, useResource, warm } from '@/lib/live';
import { DeleteChat, Name } from './chat-title';
import { Choice } from './composer';
import { MenuRow, ROW_ROOM } from './row-menu';
import { APP_FILE, theApp, useApp, useAppUpdate } from '@/lib/desktop';
import { setKnown, showsFront } from '@/lib/front';
import { startSignIn, useArrival } from '@/lib/signin';
import { SigningIn } from './signing-in';
import { followTheme } from '@/lib/theme';
import { optimistically, useChanged } from '@/lib/optimistic';
import { remember } from '@/lib/recents';
import { useRecent } from './recents';
import { DirectoryProvider, useDirectory } from './directory';
import { ChannelsProvider, useChannels } from './channels/data';
import { PersonFace } from './channels/faces';
import { ChannelList, TeamList } from './channels/sidebar';
import { FounderNotice, OrganizationSwitcher } from './organizations';
import { AttentionProvider, useAttention } from './attention';
import { Keys } from './keys';
import { Questions } from './questions';
import { SignIn } from './sign-in';
import { Skeleton } from './skeleton';
import { NeedsYou } from './needs';
import { needsOf } from '@/lib/needs';
import { StandingMark } from './standing';
import { CLOSE_MS, Here, useStay } from './pop';
import { Usage } from './usage';
import { Dot } from './ui';
import { hold, useDrag } from './use-drag';
import { useRows } from './use-motion';

/** Everything behind the chats: one click away, and open while one of them is on screen. */
const MORE = [
  // The three lists behind its numbers belong to it.
  { href: '/overview', label: 'Overview', also: ['/agents', '/reviews', '/runs'] },
  { href: '/tasks', label: 'Tasks' },
  { href: '/messages', label: 'Messages' },
  { href: '/team', label: 'Team' },
  { href: '/memory', label: 'Decisions' },
];

const isActive = (n: { href: string; also?: string[] }, path: string) =>
  n.href === '/' ? path === '/' : [n.href, ...(n.also ?? [])].some((h) => path.startsWith(h));

function NavIcon({ label }: { label: string }) {
  const d: Record<string, string> = {
    'New chat': 'M12 5v14M5 12h14',
    Menu: 'M4 8h16M4 16h16',
    Overview: 'M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z',
    Team: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6.5 6.5 0 0 1 3.5 6',
    Messages: 'M4 5h16v11H8l-4 4z',
    Tasks: 'M4 6h2M4 12h2M4 18h2M9 6h11M9 12h11M9 18h11',
    Decisions: 'M5 4h11l3 3v13H5zM8 9h8M8 13h8M8 17h5',
    Search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.5 16.5 21 21',
    Update: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
    Connect: 'M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4',
    Settings:
      'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.5-1.5M5.5 18.5 7 17M17 17l1.5 1.5M5.5 5.5 7 7',
  };
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className="size-4 shrink-0 fill-none stroke-current"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d[label]} />
    </svg>
  );
}

/** Says something only when something is wrong. Screen readers hear both. */
function BackendStatus() {
  const { connection } = useLive();
  const { sessionEnded } = useIdentity();
  if (sessionEnded) return null; // the notice above the page says why nothing arrives
  if (connection === 'live')
    return (
      <p role="status" className="sr-only">
        Live
      </p>
    );
  return (
    <p role="status" className="flex items-center gap-2 px-4 pb-3 text-xs text-muted">
      <Dot tone={connection === 'connecting' ? 'warn' : 'bad'} />
      {/* It asks again by itself, see `LiveProvider`. */}
      {connection === 'connecting' ? 'Connecting…' : 'Server offline. Reconnecting…'}
    </p>
  );
}

function DemoNotice() {
  const health = useResource('health', () => api.health());
  if (health.data?.dataMode !== 'demo') return null;
  return (
    <p className="border-b border-warn/30 bg-warn/10 px-6 py-2 text-xs text-warn max-sm:px-4">
      Sample data. These are not real agents.
    </p>
  );
}

function Identity() {
  const { me } = useIdentity();
  const { state } = useChannels();
  const path = usePathname();
  const here = path.startsWith('/settings');
  return (
    <div
      className={cx(
        'relative isolate flex items-center rounded-lg text-ui',
        here ? 'font-medium text-fg' : 'text-muted hover:bg-raised/70 hover:text-fg',
      )}
    >
      {here && <Here />}
      <Link
        href="/settings"
        aria-label="Settings"
        aria-current={here ? 'page' : undefined}
        className="flex min-w-0 items-center gap-2 rounded-lg py-2 pr-1 pl-2"
      >
        {state === 'on' && me ? (
          <PersonFace id={me.id} name={me.displayName} />
        ) : (
          <span
            aria-hidden
            className="flex size-5 items-center justify-center rounded-full bg-fg text-2xs font-semibold text-bg"
          >
            {(me?.displayName ?? '?').slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="min-w-0 truncate">{me?.displayName ?? 'Settings'}</span>
      </Link>
      <Usage />
      <Link
        href="/settings"
        aria-hidden
        tabIndex={-1}
        className="flex flex-1 justify-end self-stretch rounded-lg py-2 pr-2"
      >
        <NavIcon label="Settings" />
      </Link>
    </div>
  );
}

/**
 * A newer app, after its question was answered with "Later". It stays until somebody takes it. A row like
 * those above it, as Claude's app has it in its sidebar: never a box of its own.
 */
function UpdateButton() {
  const app = useApp();
  const update = useAppUpdate(app);
  if (!update) return null;
  const busy = update.loading !== null;
  const row =
    'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-ui font-medium hover:bg-raised/70 disabled:hover:bg-transparent';
  // An older app cannot do it from here: the browser loads the new one.
  if (!app?.updateNow)
    return (
      <a href={APP_FILE} target="_blank" rel="noreferrer" className={row}>
        <NavIcon label="Update" />
        <span className="flex-1">Update</span>{' '}
        <span className="text-xs font-normal text-muted tabular-nums">{update.version}</span>
      </a>
    );
  return (
    <button type="button" disabled={busy} onClick={() => void app.updateNow?.()} className={row}>
      <NavIcon label="Update" />
      <span className="flex-1">{busy ? 'Updating' : 'Update'}</span>{' '}
      <span className="text-xs font-normal text-muted tabular-nums">
        {busy ? `${Math.round(update.loading! * 100)}%` : update.version}
      </span>
    </button>
  );
}

function NavItem({ href, label, also }: { href: string; label: string; also?: string[] }) {
  const active = isActive({ href, ...(also ? { also } : {}) }, usePathname());
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'relative isolate flex h-8 items-center gap-2 rounded-lg px-2 text-ui',
        active ? 'font-medium text-fg' : 'text-muted hover:bg-raised/70 hover:text-fg',
      )}
    >
      {active && <Here />}
      <NavIcon label={label} />
      {label}
    </Link>
  );
}

/** The newest few. The rest on request. */
const SHOWN = 8;

function ChatLinks({
  chats,
  team,
  waiting,
}: {
  chats: ChatListItem[];
  team?: boolean;
  /** Each with whom it waits for. */
  waiting?: boolean;
}) {
  const path = usePathname();
  const { me } = useIdentity();
  const { get } = useDirectory();
  // Without the server nobody knows that what was at work still is.
  const stale = useLive().connection === 'disconnected';
  const list = useRef<HTMLUListElement>(null);
  useRows(list);
  return (
    <ul ref={list}>
      {chats.map((c) => {
        const active = path === `/chats/${c.id}`;
        const mine = c.ownerId === me?.id;
        const unread = c.unread && mine;
        const mark = markOf(c.status, { mine, owner: c.ownerName, stale });
        const ai = c.status.agentId ? get({ kind: 'agent', id: c.status.agentId }) : undefined;
        const row = (
          <Link
            href={`/chats/${c.id}`}
            aria-current={active ? 'page' : undefined}
            onPointerEnter={() => warm(`chat:${c.id}:`, () => api.getChat(c.id))}
            className={cx(
              'relative isolate flex h-8 items-center gap-2 rounded-lg px-2 text-ui',
              active ? 'font-medium' : 'hover:bg-raised/70',
              mine && ROW_ROOM,
            )}
          >
            {active && <Here />}
            <span className={cx('min-w-0 flex-1 truncate', unread && 'font-semibold')}>
              {c.title}
            </span>
            {unread && <Dot tone="info" label="New" />}
            {/* Working in the colour of its AI, waiting, waiting for a person, or failed. */}
            {mark && <StandingMark standing={mark.standing} ink={inkOf(ai)} label={mark.label} />}

            {team && (
              <span className="max-w-20 shrink-0 truncate text-xs font-normal text-muted">
                {c.ownerName}
              </span>
            )}
            {waiting && (
              <span className="max-w-32 shrink-0 truncate text-xs font-normal text-muted">
                {waitingLine(c)}
              </span>
            )}
          </Link>
        );
        return <li key={c.id}>{mine ? <OwnChat chat={c}>{row}</OwnChat> : row}</li>;
      })}
    </ul>
  );
}

/** One's own chat in the list: named, pinned and deleted without opening it. */
function OwnChat({ chat, children }: { chat: ChatListItem; children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { auth } = useIdentity();
  const { chats } = useAttention();
  const [naming, setNaming] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Also when the row has moved to another list. */
  const focus = (id: string) => {
    const nav = root.current?.closest('nav');
    requestAnimationFrame(() =>
      nav?.querySelector<HTMLElement>(`a[href="/chats/${CSS.escape(id)}"]`)?.focus(),
    );
  };
  const change = async (more: { title?: string; pinned?: boolean }) => {
    setError(null);
    try {
      await optimistically(chat, more, () =>
        api.updateChat(chat.id, { as: { kind: 'human', id: chat.ownerId }, ...more }),
      );
      chats.reload();
    } catch (e) {
      setError(`Not saved. ${(e as Error).message}`);
    }
  };
  if (naming)
    return (
      <Name
        title={chat.title}
        className="h-8 w-full min-w-0 rounded-lg bg-raised px-2 text-ui max-sm:text-base"
        onDone={(title) => {
          setNaming(false);
          focus(chat.id);
          if (title && title !== chat.title) void change({ title });
        }}
      />
    );
  return (
    <div ref={root}>
      <MenuRow
        label={chat.title}
        options={[
          { label: 'Rename', leaves: true, act: () => setNaming(true) },
          {
            label: chat.pinned ? 'Unpin' : 'Pin',
            act: () => {
              void change({ pinned: !chat.pinned });
              focus(chat.id);
            },
          },
          { label: 'Delete', bad: true, leaves: true, act: () => setAsking(true) },
        ]}
      >
        {children}
      </MenuRow>
      {error && (
        <p role="alert" className="px-2 pb-1 text-xs text-bad">
          {error}
        </p>
      )}
      <DeleteChat
        chat={chat}
        shared={auth === 'required'}
        open={asking}
        onCancel={() => {
          setAsking(false);
          focus(chat.id);
        }}
        onDone={() => {
          const row = root.current?.closest('li');
          const near = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('a');
          setAsking(false);
          chats.reload();
          if (path === `/chats/${chat.id}`) router.push('/');
          else requestAnimationFrame(() => near?.focus());
        }}
      />
    </div>
  );
}

const more = 'h-8 rounded-lg px-2 text-xs text-muted hover:text-fg disabled:opacity-50';

function Chats({
  title,
  chats,
  team,
  head,
  away,
  waiting,
}: {
  title: string;
  chats: ChatListItem[];
  team?: boolean;
  /** In place of the title. */
  head?: React.ReactNode;
  /** Those whose work is merged or closed: behind a fold at the end. */
  away?: ChatListItem[];
  /** Those that wait for another person: behind a fold of their own. */
  waiting?: ChatListItem[];
}) {
  const [all, setAll] = useState(false);
  const [old, setOld] = useState(false);
  const [others, setOthers] = useState(false);
  const groups = useGroups(chats);
  if (!chats.length && !head && !away?.length && !waiting?.length) return null;
  // What is new is never behind the button.
  const shown = all ? chats : chats.filter((c, i) => i < SHOWN || (c.unread && !team));
  return (
    <section aria-label={title} className={head ? 'pt-4' : 'pt-5'}>
      {head ?? <h2 className="px-2 pb-1 text-xs text-muted">{title}</h2>}
      {groups ? (
        <Repositories groups={groups} team={team} />
      ) : (
        <>
          <ChatLinks chats={shown} team={team} />
          {shown.length < chats.length && (
            <button type="button" onClick={() => setAll(true)} className={more}>
              Show all {chats.length}
            </button>
          )}
        </>
      )}
      {!!waiting?.length && (
        <>
          <button
            type="button"
            aria-expanded={others}
            onClick={() => setOthers(!others)}
            className={more}
          >
            Waiting on others <span className="tabular-nums">{waiting.length}</span>
          </button>
          {others && <ChatLinks chats={waiting} waiting />}
        </>
      )}
      {!!away?.length && (
        <>
          <button type="button" aria-expanded={old} onClick={() => setOld(!old)} className={more}>
            {awayLabel(away)} <span className="tabular-nums">{away.length}</span>
          </button>
          {old && <ChatLinks chats={away} team={team} />}
        </>
      )}
    </section>
  );
}

/**
 * The chats of teammates that their owners let this person into, behind a fold of their own. Nothing
 * where there are none, and on a server without sign-in, which knows no teammates.
 */
function SharedWithYou() {
  const { auth, me } = useIdentity();
  const [shut, setShut] = useState(false);
  // An older server has no such list.
  const { data } = useResource(auth === 'required' && me ? 'chats-shared' : null, () =>
    api.sharedChats().catch(() => []),
  );
  if (!data?.length) return null;
  return (
    <section aria-label="Shared with you" className="pt-4">
      <button type="button" aria-expanded={!shut} onClick={() => setShut(!shut)} className={more}>
        Shared with you <span className="tabular-nums">{data.length}</span>
      </button>
      {!shut && <ChatLinks chats={data} team />}
    </section>
  );
}

/** The chats under their repositories, where they are of several. Null: of one, so a plain list. */
function useGroups(chats: ChatListItem[]): ChatGroup[] | null {
  const projects = useResource('projects', () => api.listProjects()).data;
  const groups = byRepository(chats, (id) => projects?.find((p) => p.id === id)?.name);
  return groups.length > 1 && groups.every((g) => g.name) ? groups : null;
}

/**
 * Each repository with its chats below, as Codex and Claude Code list theirs: the name folds them, and
 * what is new or open is never behind "Show all".
 */
function Repositories({ groups, team }: { groups: ChatGroup[]; team?: boolean }) {
  const { me } = useIdentity();
  const path = usePathname();
  const [folded, setFolded] = useState(() => foldedBy(me?.id ?? ''));
  const [all, setAll] = useState<string[]>([]);
  return (
    <>
      {groups.map((g) => {
        const key = `chats:${g.id}`;
        const shut = folded.includes(key);
        const shown = all.includes(g.id)
          ? g.chats
          : g.chats.filter((c, i) => i < FEW || (c.unread && !team) || path === `/chats/${c.id}`);
        return (
          <div key={g.id} role="group" aria-label={g.name}>
            <button
              type="button"
              aria-expanded={!shut}
              onClick={() => {
                rememberFolded(me?.id ?? '', key, !shut);
                setFolded((f) => (shut ? f.filter((k) => k !== key) : [...f, key]));
              }}
              className="flex h-7 w-full items-center gap-1 rounded-lg px-2 text-left text-xs text-muted hover:text-fg"
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden
                className={cx(
                  'size-3 shrink-0 fill-none stroke-current transition-transform motion-reduce:transition-none',
                  !shut && 'rotate-90',
                )}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
              <span className="min-w-0 flex-1 truncate">{g.name}</span>
              {shut && <span className="tabular-nums">{g.chats.length}</span>}
            </button>
            {!shut && (
              <>
                <ChatLinks chats={shown} team={team} />
                {shown.length < g.chats.length && (
                  <button
                    type="button"
                    onClick={() => setAll((a) => [...a, g.id])}
                    className={more}
                  >
                    Show all {g.chats.length}
                  </button>
                )}
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

function ChatsOfTeammate({ chats }: { chats: ChatListItem[] }) {
  const [all, setAll] = useState(false);
  const groups = useGroups(chats);
  if (!chats.length)
    return <p className="flex h-8 items-center px-2 text-ui text-muted">No chats</p>;
  if (groups) return <Repositories groups={groups} />;
  return (
    <>
      <ChatLinks chats={all ? chats : chats.slice(0, SHOWN)} />
      {!all && chats.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className={more}>
          Show all {chats.length}
        </button>
      )}
    </>
  );
}

/**
 * What a teammate's AIs are at, for somebody who may not read their chats: the titles the Team page
 * has too, each with its repository. So nobody reads "No chats" beside an AI that is working.
 */
function WorkOf({ person }: { person: string }) {
  const team = useResource('team-work', () => api.team());
  const work = (team.data?.work ?? []).filter((w) => w.personId === person);
  if (!team.data && !team.error) return null;
  if (!work.length)
    return <p className="flex h-8 items-center px-2 text-ui text-muted">Nothing right now</p>;
  return (
    <ul>
      {work.slice(0, FEW).map((w) => (
        <li key={w.id} className="flex h-8 items-center gap-2 px-2 text-ui text-muted">
          <span className="min-w-0 flex-1 truncate">{w.title}</span>
          <span className="max-w-20 shrink-0 truncate text-xs">{w.projectName}</span>
        </li>
      ))}
    </ul>
  );
}

/** Everything one person has asked, for the founder. The first page stays live. */
function ChatsOf({ owner }: { owner: string }) {
  const first = useResource(`chats:${owner}`, () => api.listChats({ owner }));
  const [older, setOlder] = useState<ChatListItem[]>([]);
  const [end, setEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chats = [...new Map([...older, ...(first.data ?? [])].map((c) => [c.id, c])).values()].sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
  );
  const groups = useGroups(chats);
  if (first.error ?? error)
    return (
      <p role="alert" className="px-2 text-ui text-bad">
        {first.error?.message ?? error}
      </p>
    );
  if (!first.data) return null;
  if (!chats.length)
    return <p className="flex h-8 items-center px-2 text-ui text-muted">No chats</p>;
  const load = () => {
    setBusy(true);
    api
      .listChats({ owner, before: chats.at(-1)! })
      .then((next) => {
        // What was on the first page may leave it when a newer one comes.
        setOlder([...chats, ...next]);
        setEnd(next.length < CHATS_PAGE);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <>
      {groups ? <Repositories groups={groups} /> : <ChatLinks chats={chats} />}
      {!end && chats.length >= CHATS_PAGE && (
        <button type="button" onClick={load} disabled={busy} className={more}>
          Load more
        </button>
      )}
    </>
  );
}

/** Whose chats the founder looks at. Empty: everybody's. */
function usePerson() {
  const { me, auth, session } = useIdentity();
  const founder = auth === 'off' || session?.role === 'owner';
  const { data } = useResource(founder && me ? 'chat-people' : null, () => api.chatPeople());
  const others = (data ?? []).filter((p) => p.id !== me?.id);
  const [chosen, choose] = useState('');
  return { others, chosen: others.some((p) => p.id === chosen) ? chosen : '', choose };
}

/** Looks a moment after the last letter. */
function useSearch(owner: string) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), text ? 200 : 0);
    return () => clearTimeout(t);
  }, [text]);
  const hits = useResource(text.trim() && q ? `search:${owner}:${q}` : null, async () => {
    const [chats, channels] = await Promise.all([
      api.searchChats(q, owner || undefined),
      // Channels belong to nobody, so one person's chats leave them out. An older server has none.
      owner ? [] : api.searchChannels(q).catch((): ChannelHit[] => []),
    ]);
    return { chats, channels };
  });
  return { text, setText, hits: hits.data, error: hits.error, on: !!text.trim() };
}

function Found({
  hits: { chats: hits, channels },
  me,
}: {
  hits: { chats: ChatHit[]; channels: ChannelHit[] };
  me: string | undefined;
}) {
  const path = usePathname();
  const projects = useResource('projects', () => api.listProjects()).data;
  // Which repository a hit is of: only where they are of several.
  const several = new Set([...hits, ...channels].map((h) => h.projectId)).size > 1;
  const repo = (id: string) => (several ? projects?.find((p) => p.id === id)?.name : undefined);
  if (!hits.length && !channels.length)
    return <p className="px-2 pt-5 text-ui text-muted">Nothing found</p>;
  return (
    <ul aria-label="Found" className="pt-3">
      {channels.map((h) => (
        <li key={h.postId}>
          <Link
            href={`/channels/${h.channelId}?thread=${encodeURIComponent(h.threadId)}`}
            className="block rounded-lg px-2 py-1.5 text-ui hover:bg-raised/70"
          >
            <span className="flex gap-2">
              <span className="min-w-0 flex-1 truncate">
                <span className="text-muted">#</span> {h.channelName}
              </span>
              {repo(h.projectId) && (
                <span className="max-w-24 shrink-0 truncate text-xs text-muted">
                  {repo(h.projectId)}
                </span>
              )}
            </span>
            <span className="line-clamp-2 text-xs break-words text-muted">{h.excerpt}</span>
          </Link>
        </li>
      ))}
      {hits.map((h) => (
        <li key={h.id}>
          <Link
            href={`/chats/${h.id}`}
            aria-current={path === `/chats/${h.id}` ? 'page' : undefined}
            className="block rounded-lg px-2 py-1.5 text-ui hover:bg-raised/70"
          >
            <span className="flex gap-2">
              <span className="min-w-0 flex-1 truncate">{h.title}</span>
              {(h.ownerId !== me || repo(h.projectId)) && (
                <span className="max-w-32 shrink-0 truncate text-xs text-muted">
                  {[h.ownerId !== me && h.ownerName, repo(h.projectId)].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
            {h.excerpt && (
              <span className="line-clamp-2 text-xs break-words text-muted">{h.excerpt}</span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function SidebarContent() {
  const path = usePathname();
  const { me, auth } = useIdentity();
  const { state } = useChannels();
  const channels = state === 'on';
  const pages = MORE.filter(
    (n) =>
      // Alone on one computer there is no team to show.
      (n.href !== '/team' || auth === 'required') &&
      // What people write to each other has its own place.
      (n.href !== '/messages' || !channels),
  );
  const person = usePerson();
  const search = useSearch(person.chosen);
  const { chats, questions } = useAttention();
  const whose = person.others.length > 0 && (
    <div className="flex items-center justify-between gap-2 pl-2">
      <h2 className="text-xs text-muted">Team</h2>
      <Choice
        label="Whose chats"
        value={person.chosen}
        onChange={(e) => person.choose(e.target.value)}
        className="h-7 text-xs"
      >
        <option value="">Everyone</option>
        {person.others.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Choice>
    </div>
  );
  const changed = useChanged();
  const listed = (chats.data ?? []).map(changed);
  const mine = listed.filter((c) => c.ownerId === me?.id);
  const team = listed.filter((c) => c.ownerId !== me?.id);
  const recent = useRecent(search.text, search.setText, me?.id, listed);
  return (
    <>
      <nav aria-label="Primary" className="flex min-h-0 flex-1 flex-col">
        <div className="px-2">
          <NavItem href="/" label="New chat" />
          <label className="mt-0.5 flex h-8 items-center gap-2 rounded-lg px-2 text-ui text-muted focus-within:bg-raised hover:bg-raised/70">
            <NavIcon label="Search" />
            <input
              type="search"
              aria-label="Search chats and channels"
              placeholder="Search"
              maxLength={200}
              value={search.text}
              onChange={(e) => search.setText(e.target.value)}
              {...recent.input}
              onKeyDown={(e) => {
                if (recent.onKey(e)) return;
                if (e.key !== 'Escape' || !search.text) return;
                e.preventDefault(); // on a phone it would close the drawer
                e.stopPropagation();
                search.setText('');
                recent.close(); // Escape means the list of chats again
              }}
              className="w-full min-w-0 bg-transparent text-fg placeholder:text-muted max-sm:text-base"
            />
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {recent.open ? (
            recent.list
          ) : search.on ? (
            search.error ? (
              <p role="alert" className="px-2 pt-5 text-ui text-bad">
                {search.error.message}
              </p>
            ) : (
              <>
                {whose && <div className="pt-4">{whose}</div>}
                {search.hits && (
                  // Opening one of them makes the words worth offering again.
                  <div onClick={() => me && remember(me.id, 'searches', search.text.trim())}>
                    <Found hits={search.hits} me={me?.id} />
                  </div>
                )}
              </>
            )
          ) : (!chats.data && chats.loading) || state === 'unknown' ? (
            <Skeleton shape="lines" rows={5} className="pt-9" />
          ) : (
            <>
              {/* On a channel's page they stand in the channel. */}
              {!(channels && path.startsWith('/channels/')) && <Questions />}
              <NeedsYou
                alone={(channels && path.startsWith('/channels/')) || !questions.data?.length}
              />
              {/* One's own first: the window is for chatting, and the rest is around it. */}
              <Chats title="Pinned" chats={mine.filter((c) => c.pinned)} />
              <Chats
                title="Yours"
                chats={mine.filter((c) => !c.pinned && !isAway(c, path) && !waitsOnOthers(c, path))}
                away={mine.filter((c) => isAway(c, path))}
                waiting={mine.filter((c) => waitsOnOthers(c, path))}
              />
              <SharedWithYou />
              {channels && (
                <>
                  <ChannelList />
                  <TeamList chats={team} people={person.others}>
                    {(id, theirs) =>
                      // The founder can ask for all of them, page by page.
                      person.others.some((p) => p.id === id) ? (
                        <ChatsOf owner={id} />
                      ) : theirs.length ? (
                        <ChatsOfTeammate chats={theirs} />
                      ) : (
                        <WorkOf person={id} />
                      )
                    }
                  </TeamList>
                </>
              )}
              {channels ? null : person.chosen ? (
                <section aria-label="Team" className="pt-4">
                  {whose}
                  <ChatsOf key={person.chosen} owner={person.chosen} />
                </section>
              ) : (
                <Chats title="Team" chats={team} team head={whose || undefined} />
              )}
            </>
          )}
        </div>
        <div className="max-h-[55%] shrink-0 space-y-0.5 overflow-y-auto px-2 pt-2">
          <details open={pages.some((n) => isActive(n, path))} className="group">
            <summary className="flex h-8 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-ui text-muted hover:bg-raised/70 hover:text-fg [&::-webkit-details-marker]:hidden">
              <svg
                viewBox="0 0 24 24"
                aria-hidden
                className="size-4 shrink-0 fill-none stroke-current transition-transform group-open:rotate-90 motion-reduce:transition-none"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
              More
            </summary>
            <div className="space-y-0.5">
              {pages.map((n) => (
                <NavItem key={n.href} {...n} />
              ))}
            </div>
          </details>
          <NavItem href="/connect" label="Connect" />
          <UpdateButton />
        </div>
      </nav>
      <div className="space-y-1 px-2 pt-0.5 pb-2">
        <OrganizationSwitcher />
        <Identity />
      </div>
    </>
  );
}

function Sidebar() {
  return (
    <aside className="sticky top-0 flex h-dvh w-[250px] shrink-0 flex-col pt-(--bar) border-r border-line bg-side max-md:hidden">
      <div className="flex h-14 shrink-0 items-center px-4 text-body font-semibold tracking-tight">
        Agentycs
      </div>
      <SidebarContent />
      <BackendStatus />
    </aside>
  );
}

const iconButton =
  'flex size-9 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg';

/** As wide as the drawer is below. */
const DRAWER = 280;

function useSmall() {
  const [small, setSmall] = useState(false);
  useEffect(() => {
    const m = matchMedia('(width < 48rem)');
    const look = () => setSmall(m.matches);
    look();
    m.addEventListener('change', look);
    return () => m.removeEventListener('change', look);
  }, []);
  return small;
}

/** On a phone the sidebar is a drawer. A native dialog keeps the focus in it and closes on Escape. */
function MobileBar() {
  const path = usePathname();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const there = useStay(open, CLOSE_MS);
  const pulled = useRef(false);
  useEffect(() => {
    if (!open) return ref.current?.close();
    ref.current?.showModal();
    // A finger pulled it in: nothing in it was chosen yet.
    if (pulled.current) ref.current?.focus();
  }, [open]);
  useEffect(() => setOpen(false), [path]);
  // It follows the finger, and goes to where that was heading.
  const small = useSmall();
  useDrag(small, {
    begin: (at, way) => {
      if (open ? way > 0 || !at.closest('.drawer') : way < 0 || !at.closest('#main,[data-app-bar]'))
        return false;
      // A thread or a file covers the page: that is what goes first.
      if (!open && document.querySelector('[data-own-screen],dialog[open],#main [role=dialog]'))
        return false;
      pulled.current = !open;
      hold(ref.current, open ? 0 : -DRAWER);
      setOpen(true);
      return true;
    },
    move: (x) => hold(ref.current, Math.min(0, (pulled.current ? -DRAWER : 0) + x)),
    end: (to) => {
      const stays = (pulled.current ? -DRAWER : 0) + to > -DRAWER / 2;
      hold(ref.current, null);
      if (stays) return;
      // It may not be open yet, after a short pull.
      ref.current?.close();
      setOpen(false);
    },
  });
  const { questions, unread, chats, handovers, finished } = useAttention();
  const { me } = useIdentity();
  const forYou = channelsIn(useChannels().view).some((c) => c.forYou > 0);
  // Everything that stands under "Needs you", not only what teammates' AIs ask.
  const asked =
    !!questions.data?.length ||
    !!handovers.data?.length ||
    (!!me && needsOf(chats.data ?? [], me.id, finished).some((n) => n.why !== 'news'));
  const news = unread || forYou;
  return (
    <div data-app-bar className="flex h-12 shrink-0 items-center justify-between px-2 md:hidden">
      <button
        type="button"
        aria-label={asked ? 'Menu, something needs you' : news ? 'Menu, something is new' : 'Menu'}
        className={cx(iconButton, 'relative')}
        onClick={() => {
          pulled.current = false;
          setOpen(true);
        }}
      >
        <NavIcon label="Menu" />
        {(asked || news) && (
          <span className="absolute top-1 right-1 flex">
            <Dot tone="info" />
          </span>
        )}
      </button>
      <span className="text-body font-semibold tracking-tight">Agentycs</span>
      <Link href="/" aria-label="New chat" className={iconButton}>
        <NavIcon label="New chat" />
      </Link>
      <dialog
        ref={ref}
        aria-label="Menu"
        tabIndex={-1}
        onClose={() => setOpen(false)}
        // A click beside the drawer, or on the page that is already open.
        onClick={(e) => {
          if (e.target === e.currentTarget || (e.target as Element).closest('a')) setOpen(false);
        }}
        className="drawer m-0 outline-none h-dvh max-h-none w-[280px] bg-side text-fg backdrop:bg-black/40"
      >
        {there && (
          <div className="flex h-full flex-col pt-[max(0.75rem,var(--bar))]">
            <SidebarContent />
          </div>
        )}
      </dialog>
    </div>
  );
}

/**
 * On a phone, what needs the person is the first thing on the start page, above the box to write
 * in: with its buttons, as in the drawer. On a wide window it is the top of the sidebar.
 */
function PhoneNeeds() {
  const small = useSmall();
  const path = usePathname();
  const { questions } = useAttention();
  if (!small || path !== '/') return null;
  return (
    <div
      data-phone-needs
      className="max-h-[60dvh] shrink-0 overflow-y-auto border-b border-line px-2 pb-2 empty:hidden"
    >
      <Questions />
      <NeedsYou alone={!questions.data?.length} />
    </div>
  );
}

/** A sign-in lasts 12 hours. The page stays as it is, with what was being written in it. */
function SessionEnded() {
  const { sessionEnded, signInUrl } = useIdentity();
  const path = usePathname();
  if (!sessionEnded) return null;
  return (
    <p role="alert" className="border-b border-warn/30 bg-warn/10 px-6 py-3 text-ui">
      Your sign-in has ended.{' '}
      {signInUrl ? (
        <button type="button" className="underline" onClick={() => startSignIn(signInUrl, path)}>
          Sign in again
        </button>
      ) : (
        <Link href="/settings" className="underline">
          Settings
        </Link>
      )}
    </p>
  );
}

/** On a server with sign-in, nothing but that is shown until somebody is. */
function SignedIn({ children }: { children: React.ReactNode }) {
  const { signedOut, signInUrl, session } = useIdentity();
  const arrived = useArrival();
  const path = usePathname();
  const sure = !!session || (signedOut && !!signInUrl);
  useEffect(() => {
    if (session) setKnown(true);
    else if (signedOut) setKnown(false);
  }, [session, signedOut]);
  // Until then a stranger sees nothing, instead of the inside of the app (FIRST in lib/theme.ts).
  useEffect(() => {
    const show = () => document.documentElement.classList.remove('stranger');
    if (sure) return show();
    const late = setTimeout(show, 2000);
    return () => clearTimeout(late);
  }, [sure]);
  if (!signedOut || !signInUrl) return children;
  const front = showsFront({ path, search: window.location.search, app: !!theApp(), arrived });
  return <SignIn url={signInUrl} arrived={arrived} front={front} />;
}

export function Shell({ children }: { children: React.ReactNode }) {
  useEffect(followTheme, []);
  useEffect(followLooks, []);
  useEffect(followFocus, []);
  // For everybody, also without a server that knows them. Its address may be / as well.
  if (useSelectedLayoutSegment() === 'download') return children;
  return (
    <LiveProvider>
      <IdentityProvider>
        <DirectoryProvider>
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-panel focus:px-3 focus:py-2"
          >
            Skip to content
          </a>
          <SigningIn />
          <SignedIn>
            <AttentionProvider>
              <ChannelsProvider>
                <Keys />
                <div className="flex min-h-dvh">
                  <Sidebar />
                  <div className="flex h-dvh min-w-0 flex-1 flex-col max-md:pt-(--bar)">
                    <MobileBar />
                    <DemoNotice />
                    <FounderNotice />
                    <SessionEnded />
                    <PhoneNeeds />
                    {/* It scrolls by itself, so notices above it never push a page off the screen. */}
                    <main id="main" className="relative min-h-0 flex-1 overflow-y-auto">
                      {children}
                    </main>
                  </div>
                </div>
              </ChannelsProvider>
            </AttentionProvider>
          </SignedIn>
        </DirectoryProvider>
      </IdentityProvider>
    </LiveProvider>
  );
}
