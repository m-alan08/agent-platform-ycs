'use client';

import type { Channel, ChannelsView, ChatListItem } from '@ycs/protocol';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  type ChannelGroup,
  aiState,
  fewOf,
  groupsOf,
  hasNews,
  isConnected,
  newsOf,
  others,
} from '@/lib/channels';
import { foldedBy, rememberFolded } from '@/lib/folded';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { Grow, Here } from '../pop';
import { MenuRow, ROW_ROOM } from '../row-menu';
import { Button, Dot, Input, Select, usePending } from '../ui';
import { useNews, useRows } from '../use-motion';
import { useChannels, useNamesakes } from './data';
import { AiFace, PersonFace } from './faces';
import { Name } from './header';
import { Icon, PLUS } from './menu';

const heading = 'px-2 pb-1 text-xs text-muted';

/** The first ones of a long list, so that what stands below stays near. */
function useFew<T>(all: T[], must: (x: T) => boolean, className = 'px-2') {
  const [whole, setWhole] = useState(false);
  const few = fewOf(all, must);
  const button = few.length < all.length && (
    <button
      type="button"
      aria-expanded={whole}
      onClick={() => setWhole(!whole)}
      className={cx(
        'flex h-8 w-full items-center rounded-lg text-ui text-muted hover:bg-raised/70 hover:text-fg',
        className,
      )}
    >
      {whole ? 'Show fewer' : 'Show all'}
    </button>
  );
  return [whole ? all : few, button] as const;
}

export function ChannelList() {
  const { view } = useChannels();
  const { me } = useIdentity();
  if (!view?.projects.length) return null;
  // Another person folded other ones.
  return <Channels key={me?.id} view={view} me={me?.id ?? ''} />;
}

const TOP = 'top';

function Channels({ view, me }: { view: ChannelsView; me: string }) {
  const path = usePathname();
  const groups = groupsOf(view, useNamesakes(view));
  /** Where the form is open: at the top, or in this project. Only one is. */
  const [adding, setAdding] = useState<string | null>(null);
  const [folded, setFolded] = useState(() => foldedBy(me));
  const [shown, button] = useFew(
    groups,
    (g) => g.id === adding || g.rows.some(({ channel: c }) => hasNews(c) || path === pathOf(c)),
  );
  const form = (where: string, label: string) => ({
    label,
    open: adding === where,
    onOpen: (open: boolean) => setAdding(open ? where : null),
  });
  const [archived, setArchived] = useState<Channel | null>(null);
  const forget = useCallback(() => setArchived(null), []);
  return (
    <Archived value={setArchived}>
      <section aria-label="Channels" className="pt-4">
        <Adding
          {...form(TOP, 'Add a channel')}
          projects={groups}
          head={<h2 className="px-2 text-xs text-muted">Channels</h2>}
        />
        {groups.length === 1 ? (
          <Rows group={groups[0]!} path={path} />
        ) : (
          shown.map((g) => (
            <Section
              key={g.id}
              group={g}
              path={path}
              form={form(g.id, `Add a channel to ${g.name}`)}
              folded={folded.includes(g.id)}
              onFold={(yes) => {
                rememberFolded(me, g.id, yes);
                setFolded((all) => (yes ? [...all, g.id] : all.filter((id) => id !== g.id)));
              }}
            />
          ))
        )}
        {button}
        {archived && <Undo key={archived.id} channel={archived} onGone={forget} />}
      </section>
    </Archived>
  );
}

interface Form {
  label: string;
  open: boolean;
  onOpen: (open: boolean) => void;
}

/** A heading with its "+", and the form that this opens below. */
function Adding({
  label,
  open,
  onOpen,
  projects,
  head,
}: Form & { projects: Array<{ id: string; name: string }>; head: React.ReactNode }) {
  const plus = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  // Also when it is opened again on its way out.
  useEffect(() => {
    if (open) form.current?.querySelector('input')?.focus();
  }, [open]);
  return (
    <>
      <div className="flex items-center justify-between gap-1">
        {head}
        <button
          ref={plus}
          type="button"
          aria-label={label}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
          className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg pointer-coarse:mr-0 pointer-coarse:size-8"
        >
          <Icon d={PLUS} className="size-4" />
        </button>
      </div>
      <Grow open={open}>
        <div ref={form}>
          <NewChannel
            projects={projects}
            onDone={() => {
              onOpen(false);
              plus.current?.focus();
            }}
          />
        </div>
      </Grow>
    </>
  );
}

const pathOf = (c: Channel) => `/channels/${c.id}`;

/** A project with its channels. Folded, the one that is on the screen still stands there. */
function Section({
  group: g,
  path,
  form,
  folded,
  onFold,
}: {
  group: ChannelGroup;
  path: string;
  form: Form;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const here = g.rows.filter(({ channel: c }) => path === pathOf(c));
  const hidden = g.rows.filter((r) => !here.includes(r)).map((r) => r.channel);
  return (
    <div className="pt-2">
      <Adding
        {...form}
        projects={[g]}
        head={
          <h3 className="min-w-0 flex-1">
            <button
              type="button"
              aria-expanded={!folded}
              onClick={() => onFold(!folded)}
              title={g.name}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-muted hover:bg-raised/70 hover:text-fg"
            >
              <span className="flex w-4 shrink-0 justify-center">
                <Icon
                  d="M9 6l6 6-6 6"
                  className={cx(
                    'size-4 text-faint transition-transform motion-reduce:transition-none',
                    !folded && 'rotate-90',
                  )}
                />
              </span>
              <span className="min-w-0 flex-1 truncate">{g.name}</span>
              {folded && <News {...newsOf(hidden)} />}
            </button>
          </h3>
        }
      />
      <Grow open={!folded}>
        <Rows group={g} path={path} />
      </Grow>
      <Grow open={folded && here.length > 0}>
        <ul>
          {here.map((r) => (
            <Row key={r.channel.id} {...r} active />
          ))}
        </ul>
      </Grow>
    </div>
  );
}

function Rows({ group: g, path }: { group: ChannelGroup; path: string }) {
  const [shown, button] = useFew(
    g.rows,
    ({ channel: c }) => hasNews(c) || path === pathOf(c),
    'pr-2 pl-8',
  );
  const list = useRef<HTMLUListElement>(null);
  useRows(list);
  return (
    <>
      <ul ref={list}>
        {shown.map((r) => (
          <Row key={r.channel.id} {...r} active={path === pathOf(r.channel)} />
        ))}
      </ul>
      {button}
    </>
  );
}

/** What was archived from the list, for as long as it can be taken back there. */
const Archived = createContext<(c: Channel) => void>(() => {});
const UNDO_MS = 10_000;

function Row({ channel: c, name, active }: { channel: Channel; name: string; active: boolean }) {
  const { me } = useIdentity();
  const { put, reload } = useChannels();
  const archived = useContext(Archived);
  const [naming, setNaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const unread = c.unread && !c.muted;
  const as = { kind: 'human' as const, id: me?.id ?? '' };
  const change = (call: Promise<Channel>) => {
    setError(null);
    call.then(
      (now) => {
        if (now.archived) archived(now);
        put(now);
        reload();
      },
      (e: Error) => setError(e.message),
    );
  };
  if (naming)
    return (
      <li ref={row}>
        <Name
          name={c.name}
          className="h-8 w-full min-w-0 rounded-lg bg-raised px-2 text-ui max-sm:text-base"
          onDone={(to, left) => {
            setNaming(false);
            if (!left) requestAnimationFrame(() => row.current?.querySelector('a')?.focus());
            if (to && to !== c.name) change(api.updateChannel(c.id, { as, name: to }));
          }}
        />
      </li>
    );
  return (
    <li ref={row}>
      <MenuRow
        label={name}
        options={[
          {
            label: c.muted ? 'Unmute' : 'Mute',
            act: () => change(api.channelMine(c.id, { as, muted: !c.muted })),
          },
          ...(c.yours
            ? [
                { label: 'Rename', leaves: true, act: () => setNaming(true) },
                {
                  label: 'Archive',
                  act: () => change(api.updateChannel(c.id, { as, archived: true })),
                },
              ]
            : []),
        ]}
      >
        <Link
          href={pathOf(c)}
          aria-current={active ? 'page' : undefined}
          className={cx(
            'relative isolate flex h-8 items-center gap-2 rounded-lg px-2 text-ui',
            !active && 'hover:bg-raised/70 hover:text-fg',
            unread ? 'font-semibold text-fg' : active ? 'font-medium' : 'text-muted',
            c.muted && !active && 'text-faint',
            ROW_ROOM,
          )}
        >
          {active && <Here />}
          <span aria-hidden className="w-4 shrink-0 text-center font-normal text-muted">
            #
          </span>
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {c.muted && <span className="sr-only">, muted</span>}
          <News forYou={c.forYou} unread={unread} />
        </Link>
      </MenuRow>
      {error && (
        <p role="alert" className="px-2 pb-1 text-xs text-bad">
          {error}
        </p>
      )}
    </li>
  );
}

function Undo({ channel: c, onGone }: { channel: Channel; onGone: () => void }) {
  const { me } = useIdentity();
  const { put, reload } = useChannels();
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (state !== 'idle') return;
    const t = setTimeout(onGone, UNDO_MS);
    return () => clearTimeout(t);
  }, [onGone, state]);
  return (
    <p role="status" className="flex h-8 items-center gap-2 px-2 text-ui text-muted">
      <span className="min-w-0 flex-1 truncate">{error ?? `# ${c.name} archived`}</span>
      <button
        type="button"
        className="shrink-0 rounded font-medium text-fg hover:underline"
        aria-disabled={state !== 'idle' || undefined}
        onClick={() =>
          void run(
            async () => {
              const as = { kind: 'human' as const, id: me?.id ?? '' };
              put(await api.updateChannel(c.id, { as, archived: false }));
              reload();
              onGone();
            },
            (e) => setError(e.message),
          )
        }
      >
        Undo
      </button>
    </p>
  );
}

/** How many are for this person, or that there is something. It jumps when there is more. */
function News({ forYou, unread }: { forYou: number; unread: boolean }) {
  const news = useNews(forYou || unread);
  if (!forYou) return unread && <Dot tone="info" label="New" />;
  return (
    <span
      key={forYou}
      className={cx(
        'min-w-4 shrink-0 rounded-full bg-fg px-1 text-center text-2xs font-semibold text-bg tabular-nums',
        news && 'pop',
      )}
    >
      {forYou > 99 ? '99+' : forYou}
      <span className="sr-only"> for you</span>
    </span>
  );
}

function NewChannel({
  projects,
  onDone,
}: {
  projects: Array<{ id: string; name: string }>;
  onDone: () => void;
}) {
  const { me } = useIdentity();
  const { put, reload } = useChannels();
  const router = useRouter();
  const [name, setName] = useState('');
  const [project, setProject] = useState(projects[0]!.id);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  return (
    <form
      className="space-y-2 px-2 pt-1 pb-3"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault(); // on a phone it would close the drawer
        e.stopPropagation();
        onDone();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        void run(
          async () => {
            const c = await api.createChannel({ as: { kind: 'human', id: me!.id }, project, name });
            put(c);
            reload();
            onDone();
            router.push(`/channels/${c.id}`);
          },
          (err) => setError(err.message),
        );
      }}
    >
      <Input
        aria-label="Name of the channel"
        placeholder="Name"
        maxLength={41}
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="max-sm:text-base"
      />
      {projects.length > 1 && (
        <Select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        variant="primary"
        disabled={!name.trim()}
        state={state}
        pendingLabel="Adding…"
      >
        Add
      </Button>
    </form>
  );
}

/** Everybody with their AIs. A person opens what they asked. */
export function TeamList({
  chats,
  people,
  children,
}: {
  /** Of the others. */
  chats: ChatListItem[];
  /** Everybody who has chats here, where that is known. */
  people: Array<{ id: string; name: string }>;
  children: (person: string, chats: ChatListItem[]) => React.ReactNode;
}) {
  const { me } = useIdentity();
  const team = useChannels().view?.team ?? [];
  const gone = others(
    team,
    [...people, ...chats.map((c) => ({ id: c.ownerId, name: c.ownerName }))],
    me?.id,
  ).map((p) => ({ ...p, you: false, ais: [] }));
  const all = [...team, ...gone];
  const [shown, button] = useFew(all, () => false);
  // Alone there is no team to show.
  if (!all.some((p) => !p.you)) return null;
  const row = 'flex min-h-8 items-center gap-2 rounded-lg px-2 text-ui text-muted';
  return (
    <section aria-label="Team" className="pt-5">
      <h2 className={heading}>Team</h2>
      <ul>
        {shown.map((p) => {
          const line = (
            <>
              <PersonFace id={p.id} name={p.name} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {p.ais.length > 0 && (
                <span className="flex max-w-1/2 flex-wrap justify-end gap-1 py-1">
                  {p.ais.map((a) => (
                    <span key={a.id} role="img" aria-label={aiState(a)} title={aiState(a)}>
                      <AiFace of={{ ...a, kind: 'ai' }} off={!isConnected(a)} lively />
                    </span>
                  ))}
                </span>
              )}
            </>
          );
          return (
            <li key={p.id}>
              {p.you ? (
                <div className={row}>{line}</div>
              ) : (
                <Person line={line} className={row}>
                  {() =>
                    children(
                      p.id,
                      chats.filter((c) => c.ownerId === p.id),
                    )
                  }
                </Person>
              )}
            </li>
          );
        })}
      </ul>
      {button}
    </section>
  );
}

function Person({
  line,
  className,
  children,
}: {
  line: React.ReactNode;
  className: string;
  children: () => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx(className, 'w-full text-left hover:bg-raised/70 hover:text-fg')}
      >
        {line}
      </button>
      <Grow open={open}>{open && <div className="pb-1 pl-5">{children()}</div>}</Grow>
    </>
  );
}
