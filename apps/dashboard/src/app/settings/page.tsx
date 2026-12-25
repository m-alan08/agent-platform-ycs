'use client';

import type { DeletedChat } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { NoticesRow } from '@/components/attention';
import { Confirm } from '@/components/chat-title';
import { Alert, MemoryList, OwnInstructions, usePersonMemory } from '@/components/knowledge';
import { Button, Fold, Input, KV, List, Mono, PageHeader, Select } from '@/components/ui';
import {
  type Connection,
  DEFAULT_API_URL,
  api,
  loadConnection,
  setConnection,
  testConnection,
} from '@/lib/api';
import { fileSize } from '@/lib/files';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { signOut } from '@/lib/signin';
import { type Theme, setTheme, storedTheme } from '@/lib/theme';

/** Browser-only connection, read after mount so server and client render the same markup. */
function useStoredConnection(): Connection {
  const [c, setC] = useState<Connection>({ apiUrl: DEFAULT_API_URL });
  useEffect(() => {
    setC(loadConnection());
  }, []);
  return c;
}

/** One setting: what it is, what it is set to, and a button that opens it. */
function Row({
  name,
  value,
  button,
  close = 'Cancel',
  open,
  onToggle,
  children,
}: {
  name: string;
  value: React.ReactNode;
  button?: string;
  /** What the button says while it is open. */
  close?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{name}</span>
          <span className="block text-xs break-words text-muted">{value}</span>
        </span>
        {button && (
          <Button
            size="sm"
            aria-label={`${button}: ${name}`}
            {...(children ? { 'aria-expanded': !!open } : {})}
            onClick={onToggle}
          >
            {open ? close : button}
          </Button>
        )}
      </div>
      {open && <div className="mt-3 space-y-3">{children}</div>}
    </li>
  );
}

function ServerRow() {
  const current = useStoredConnection();
  const { session, auth } = useIdentity();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (current.apiUrl !== DEFAULT_API_URL) setUrl(current.apiUrl);
  }, [current.apiUrl]);
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shared = auth === 'required';
  const other = !!current.token || current.apiUrl !== DEFAULT_API_URL;
  return (
    <Row
      name="Server"
      value={shared ? (session?.workspace?.name ?? current.apiUrl) : 'This computer'}
      button="Change"
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <form
        className="space-y-2.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setStatus(null);
          try {
            const c = { apiUrl: url.replace(/\/$/, ''), token: token.trim() };
            const r = await testConnection(c);
            if (r.me.auth !== 'required' || !r.me.developer || r.me.agent) {
              throw new Error('That is not a personal key for a shared server.');
            }
            setConnection(c);
          } catch (err) {
            setStatus((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input
          aria-label="Server URL"
          placeholder="https://ycs.example.com/v1"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <Input
          aria-label="Your key"
          type="password"
          autoComplete="off"
          placeholder="Your key (ycs_h_…)"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </form>
      <p className="text-xs text-muted">Your key stays in this browser.</p>
      {status && (
        <p role="alert" className="text-xs text-bad">
          {status}
        </p>
      )}
      {other && (
        <Button variant="ghost" size="sm" onClick={() => setConnection(null)}>
          Disconnect
        </Button>
      )}
    </Row>
  );
}

/** Somebody with a key takes it out of this browser under Server instead. */
function You({ name, value }: { name: string; value: string }) {
  const { signInUrl, session } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  const cookie = !!signInUrl && !!session && !api.token;
  return (
    <>
      <Row
        name={name}
        value={value}
        {...(cookie ? { button: 'Sign out' } : {})}
        onToggle={() => {
          setError(null);
          signOut().catch((e: Error) => setError(e.message));
        }}
      />
      {error && (
        <li className="px-4 py-3">
          <Alert>{error}</Alert>
        </li>
      )}
    </>
  );
}

function ThemeRow() {
  const [theme, choose] = useState<Theme>('dark');
  useEffect(() => choose(storedTheme()), []);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="flex-1 font-medium">Theme</span>
      <Select
        aria-label="Theme"
        className="w-auto"
        value={theme}
        onChange={(e) => {
          const next = e.target.value as Theme;
          choose(next);
          setTheme(next);
        }}
      >
        <option value="dark">Dark</option>
        <option value="light">Light</option>
      </Select>
    </li>
  );
}

/** What every AI of this person knows about them. */
function KnowledgeRows({ me, shared }: { me: string; shared: boolean }) {
  const { data, reload } = usePersonMemory(me);
  const [open, setOpen] = useState<'instructions' | 'memory' | 'questions' | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!data) return null;
  const toggle = (what: NonNullable<typeof open>) => () => setOpen(open === what ? null : what);
  const change = (what: { on: boolean } | { questions: boolean } | { askAgain: string }) => {
    setError(null);
    api
      .updatePersonMemory(me, { as: { kind: 'human', id: me }, ...what })
      .then(reload)
      .catch((x: Error) => setError(x.message));
  };
  const who = shared && <p className="text-xs text-muted">The founder can read this.</p>;
  return (
    <>
      <Row
        name="Instructions"
        value={data.instructions.split('\n')[0]!.slice(0, 80) || 'None'}
        button="Edit"
        close="Close"
        open={open === 'instructions'}
        onToggle={toggle('instructions')}
      >
        <OwnInstructions memory={data} onSaved={reload} />
        {who}
      </Row>
      <Row
        name="Memory"
        value={data.on ? data.items.length || 'Empty' : 'Off'}
        button="Show"
        close="Hide"
        open={open === 'memory'}
        onToggle={toggle('memory')}
      >
        <MemoryList memory={data} onChange={reload} />
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={data.on}
            onChange={(e) => change({ on: e.target.checked })}
            className="size-4 accent-fg"
          />
          Your AIs use this and add to it
        </label>
        <Alert>{error}</Alert>
        {who}
      </Row>
      {data.questions !== undefined && (
        <Row
          name="Questions"
          value={data.questions ? 'On' : 'Off'}
          button="Edit"
          close="Close"
          open={open === 'questions'}
          onToggle={toggle('questions')}
        >
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={data.questions}
              onChange={(e) => change({ questions: e.target.checked })}
              className="size-4 accent-fg"
            />
            Teammates’ AIs may ask yours when you allow it.
          </label>
          {!!data.always?.length && (
            <ul aria-label="Always allowed" className="space-y-1">
              {data.always.map((p) => (
                <li key={p.id} className="flex items-center gap-3 text-[13px]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    <span className="block text-xs text-muted">Always allowed</span>
                  </span>
                  <Button
                    size="sm"
                    aria-label={`Ask me again about ${p.name}`}
                    onClick={() => change({ askAgain: p.id })}
                  >
                    Ask me again
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Alert>{error}</Alert>
        </Row>
      )}
    </>
  );
}

/** What people deleted, for 30 days. */
function DeletedRow({ me }: { me: string | undefined }) {
  const { data, reload } = useResource('deleted-chats', () => api.deletedChats());
  const [open, setOpen] = useState(false);
  const [erasing, setErasing] = useState<DeletedChat | null>(null);
  if (!data?.length) return null;
  return (
    <Row
      name="Deleted chats"
      value={data.length}
      button="Show"
      close="Hide"
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <ul className="space-y-1">
        {data.map((c) => (
          <li key={c.id} className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <Link href={`/chats/${c.id}`} className="block truncate text-[13px] hover:underline">
                {c.title}
              </Link>
              <span className="block text-xs text-muted">
                {c.ownerName}, erased on{' '}
                {new Date(c.erasesAt).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Erase ${c.title}`}
              onClick={() => setErasing(c)}
            >
              Erase
            </Button>
          </li>
        ))}
      </ul>
      {erasing && me && (
        <Confirm
          title="Erase this chat now?"
          action="Erase"
          onCancel={() => setErasing(null)}
          onConfirm={async () => {
            await api.eraseDeletedChat(erasing.id, `human:${me}`);
            setErasing(null);
            reload();
          }}
        >
          Nobody can read it again.
        </Confirm>
      )}
    </Row>
  );
}

/** How full the space for files is. */
function FilesRow() {
  const { data } = useResource('file-usage', () => api.fileUsage());
  if (!data?.used) return null;
  const full = data.used / data.max > 0.9;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="flex-1 font-medium">Files</span>
      <span className={full ? 'text-warn' : 'text-muted'}>
        {fileSize(data.used)} of {fileSize(data.max)}
      </span>
    </li>
  );
}

export default function SettingsPage() {
  const { developers, me, setMe, reloadDevelopers, auth, session } = useIdentity();
  const conn = useStoredConnection();
  const health = useResource('health', () => api.health());
  const [adding, setAdding] = useState(false);
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const shared = auth === 'required';
  return (
    <>
      <PageHeader title="Settings" />
      <div className="mx-auto max-w-xl space-y-6 p-6 max-sm:px-4">
        <List>
          {shared ? (
            <You
              name={me?.displayName ?? 'You'}
              value={[me && `@${me.handle}`, session?.role].filter(Boolean).join(', ')}
            />
          ) : (
            <Row
              name="You"
              value="This server does not check who you are."
              button="Add person"
              open={adding}
              onToggle={() => setAdding(!adding)}
            >
              <form
                className="space-y-2.5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setAddError(null);
                  try {
                    const d = await api.upsertDeveloper({ handle, displayName: name || handle });
                    setMe(d.id);
                    reloadDevelopers();
                    setHandle('');
                    setName('');
                    setAdding(false);
                  } catch (err) {
                    setAddError((err as Error).message);
                  }
                }}
              >
                <Input
                  aria-label="Handle"
                  placeholder="Handle, e.g. sam"
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  required
                />
                <Input
                  aria-label="Name"
                  placeholder="Name (optional)"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit">Add</Button>
              </form>
              {addError && (
                <p role="alert" className="text-xs text-bad">
                  {addError}
                </p>
              )}
            </Row>
          )}
          {!shared && developers.length > 0 && (
            <li className="px-4 py-3">
              <Select
                aria-label="Identity"
                value={me?.id ?? ''}
                onChange={(e) => setMe(e.target.value)}
              >
                {developers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.displayName} (@{d.handle})
                  </option>
                ))}
              </Select>
            </li>
          )}
          {me && <KnowledgeRows key={me.id} me={me.id} shared={shared} />}
          <ServerRow />
          <ThemeRow />
          <NoticesRow />
          {(!shared || session?.role === 'owner') && (
            <>
              <DeletedRow me={me?.id} />
              <FilesRow />
            </>
          )}
        </List>

        <Fold title="Privacy" open>
          <div className="space-y-2">
            <p>
              {shared
                ? 'People in a project see its work. Founders see every project.'
                : 'Agentycs keeps everything on this computer.'}
            </p>
            <p>
              <b className="font-medium">Shared:</b> names, computer names, status, file names,
              commands, branches, commits, test results, and the messages, tasks and decisions you
              or your agents send. Chats you start here, with their answers and files.
              {shared && ' The founder can also read your instructions and memory.'}
            </p>
            <p>
              <b className="font-medium">Never collected:</b> what you and your AI say anywhere
              else, the files of your projects and passwords.
            </p>
          </div>
        </Fold>

        <Fold title="About">
          <dl className="-my-1.5">
            <KV k="Address">
              <Mono>{conn.apiUrl}</Mono>
            </KV>
            <KV k="Version">{health.data?.protocolVersion ?? '—'}</KV>
            {health.data?.dbPath && (
              <KV k="Database">
                <Mono title={health.data.dbPath}>{health.data.dbPath}</Mono>
              </KV>
            )}
          </dl>
        </Fold>
      </div>
    </>
  );
}
