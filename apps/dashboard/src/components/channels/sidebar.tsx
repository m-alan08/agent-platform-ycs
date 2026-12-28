'use client';

import type { Channel, ChatListItem } from '@ycs/protocol';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { type ChannelGroup, aiState, fewOf, groupsOf, isConnected, others } from '@/lib/channels';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { Grow, Here } from '../pop';
import { Button, Dot, Input, Select, usePending } from '../ui';
import { useNews, useRows } from '../use-motion';
import { useChannels } from './data';
import { AiFace, PersonFace } from './faces';
import { Icon, PLUS } from './menu';

const heading = 'px-2 pb-1 text-xs text-muted';

/** The first ones of a long list, so that what stands below stays near. */
function useFew<T>(all: T[], must: (x: T) => boolean) {
  const [whole, setWhole] = useState(false);
  const few = fewOf(all, must);
  const button = few.length < all.length && (
    <button
      type="button"
      aria-expanded={whole}
      onClick={() => setWhole(!whole)}
      className="flex h-8 w-full items-center rounded-lg px-2 text-ui text-muted hover:bg-raised/70 hover:text-fg"
    >
      {whole ? 'Show fewer' : 'Show all'}
    </button>
  );
  return [whole ? all : few, button] as const;
}

export function ChannelList() {
  const { view } = useChannels();
  const path = usePathname();
  const [adding, setAdding] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  if (!view?.projects.length) return null;
  return (
    <section aria-label="Channels" className="pt-4">
      <div className="flex items-center justify-between pb-0.5">
        <h2 className="px-2 text-xs text-muted">Channels</h2>
        <button
          ref={plus}
          type="button"
          aria-label="Add a channel"
          aria-expanded={adding}
          onClick={() => setAdding(!adding)}
          className="mr-1 flex size-6 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg"
        >
          <Icon d={PLUS} className="size-3.5" />
        </button>
      </div>
      <Grow open={adding}>
        <NewChannel
          projects={view.projects}
          onDone={() => {
            setAdding(false);
            plus.current?.focus();
          }}
        />
      </Grow>
      <Groups groups={groupsOf(view)} path={path} />
    </section>
  );
}

const pathOf = (c: Channel) => `/channels/${c.id}`;
const isNews = (c: Channel) => c.forYou > 0 || (c.unread && !c.muted);

function Groups({ groups, path }: { groups: ChannelGroup[]; path: string }) {
  const [shown, button] = useFew(groups, (g) =>
    g.rows.some(({ channel: c }) => isNews(c) || path === pathOf(c)),
  );
  return (
    <>
      {shown.map((g) => (
        <Rows key={g.id} group={g} path={path} />
      ))}
      {button}
    </>
  );
}

function Rows({ group: g, path }: { group: ChannelGroup; path: string }) {
  const [shown, button] = useFew(g.rows, ({ channel: c }) => isNews(c) || path === pathOf(c));
  const list = useRef<HTMLUListElement>(null);
  useRows(list);
  return (
    <div>
      {g.title && <h3 className="truncate px-2 pt-2 pb-0.5 text-2xs text-muted">{g.title}</h3>}
      <ul ref={list}>
        {shown.map(({ channel: c, name }) => {
          const active = path === pathOf(c);
          const unread = c.unread && !c.muted;
          return (
            <li key={c.id}>
              <Link
                href={pathOf(c)}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'relative isolate flex h-8 items-center gap-2 rounded-lg px-2 text-ui',
                  !active && 'hover:bg-raised/70 hover:text-fg',
                  unread ? 'font-semibold text-fg' : active ? 'font-medium' : 'text-muted',
                  c.muted && !active && 'text-faint',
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
            </li>
          );
        })}
      </ul>
      {button}
    </div>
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
        'shrink-0 rounded-full bg-fg px-1.5 text-2xs font-semibold text-bg tabular-nums',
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
        autoFocus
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
  const row = 'flex min-h-8 items-center gap-2.5 rounded-lg px-2 text-ui text-muted';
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
                      <AiFace of={{ ...a, kind: 'ai' }} off={!isConnected(a)} />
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
