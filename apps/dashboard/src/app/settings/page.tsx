'use client';

import { Field } from '@/components/field';
import { serverUrlProblem, slugProblem, tidyHandle, tidyServerUrl } from '@/lib/tidy';
import { Skeleton } from '@/components/skeleton';
import type { DeletedChat, DictationLanguages } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AiLookRows } from '@/components/ai-look-rows';
import { NoticesRow, PushRow } from '@/components/attention';
import { Confirm } from '@/components/chat-title';
import { ScheduledRows, useSchedules } from '@/components/scheduled';
import { Alert, MemoryList, OwnInstructions, usePersonMemory } from '@/components/knowledge';
import {
  ActionButton,
  Button,
  Fold,
  Input,
  KV,
  List,
  Mono,
  Page,
  PageHeader,
  Section,
  Select,
  Switch,
  usePending,
  type Pending,
} from '@/components/ui';
import {
  type Connection,
  DEFAULT_API_URL,
  api,
  loadConnection,
  setConnection,
  testConnection,
} from '@/lib/api';
import { fileSize } from '@/lib/files';
import { cx } from '@/lib/format';
import { useApp } from '@/lib/desktop';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { signOut } from '@/lib/signin';
import { type Theme, setTheme, storedTheme } from '@/lib/theme';

/** Browser-only connection, read after mount so server and client render the same markup. */
function useStoredConnection(): Connection {
  const [c, setC] = useState<Connection>({ apiUrl: '' });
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
      {open && <div className="mt-3 max-w-xl space-y-3">{children}</div>}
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
  const [state, run] = usePending();
  const shared = auth === 'required';
  const other = !!current.token || (!!current.apiUrl && current.apiUrl !== DEFAULT_API_URL);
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
          setStatus(null);
          await run(
            async () => {
              const c = { apiUrl: tidyServerUrl(url), token: token.trim() };
              const wrong = serverUrlProblem(c.apiUrl);
              if (wrong) throw new Error(wrong);
              const r = await testConnection(c);
              if (r.me.auth !== 'required' || !r.me.developer || r.me.agent) {
                throw new Error('That is not a personal key for a shared server.');
              }
              setConnection(c);
            },
            (err) => setStatus(err.message),
          );
        }}
      >
        <Field
          value={url}
          tidy={tidyServerUrl}
          onTidy={setUrl}
          problem={(v) => serverUrlProblem(tidyServerUrl(v))}
        >
          {(f) => (
            <Input
              {...f}
              aria-label="Server URL"
              placeholder="ycs.example.com"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          )}
        </Field>
        <Field
          value={token}
          tidy={(v) => v.trim()}
          onTidy={setToken}
          check={false}
          problem={(v) =>
            !v.trim()
              ? 'Paste your key'
              : v.trim().startsWith('ycs_h_')
                ? null
                : 'Starts with ycs_h_'
          }
        >
          {(f) => (
            <Input
              {...f}
              aria-label="Your key"
              type="password"
              autoComplete="off"
              placeholder="Your key (ycs_h_…)"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required
            />
          )}
        </Field>
        <Button type="submit" state={state} pendingLabel="Checking…" doneLabel="Connected">
          Connect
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
  const { signInUrl, session, me } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  const cookie = !!signInUrl && !!session && !api.token;
  const [state, run] = usePending();
  return (
    <>
      <Row
        name={name}
        value={value}
        {...(cookie ? { button: state === 'pending' ? 'Signing out…' : 'Sign out' } : {})}
        onToggle={() => {
          setError(null);
          void run(
            () => signOut(me?.id),
            (e) => setError(e.message),
          );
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
        <option value="auto">Same as computer</option>
        <option value="dark">Dark</option>
        <option value="light">Light</option>
      </Select>
    </li>
  );
}

/** Only in the app. */
function AtLoginRow() {
  const app = useApp();
  const [on, setOn] = useState<boolean>();
  useEffect(() => void app?.startsAtLogin().then(setOn, () => {}), [app]);
  if (!app || on === undefined) return null;
  return (
    <li>
      <label className="flex items-center gap-3 px-4 py-3">
        <span className="flex-1 font-medium">Open when I log in</span>
        <Switch on={on} onChange={(next) => void app.startsAtLogin(next).then(setOn, () => {})} />
      </label>
    </li>
  );
}

/** Only in the app, and only where it can dictate. */
function DictationRow() {
  const app = useApp();
  const [now, setNow] = useState<DictationLanguages | null>(null);
  useEffect(() => void app?.dictates?.().then(setNow, () => {}), [app]);
  if (!app || !now) return null;
  const name = new Intl.DisplayNames(undefined, { type: 'language' });
  const all = [...new Set([now.language, ...now.languages])]
    .map((l) => ({ l, says: name.of(l) ?? l }))
    .sort((a, b) => a.says.localeCompare(b.says));
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <label htmlFor="dictation-language" className="flex-1 font-medium">
        Dictation
      </label>
      <Select
        id="dictation-language"
        className="w-auto max-w-[60%]"
        value={now.language}
        onChange={(e) => {
          const language = e.target.value;
          setNow({ ...now, language });
          void app.dictationLanguage?.(language);
        }}
      >
        {all.map(({ l, says }) => (
          <option key={l} value={l}>
            {says}
          </option>
        ))}
      </Select>
    </li>
  );
}

const Saving = ({ state }: { state: Pending }) => (
  <span aria-live="polite" className="text-xs text-muted">
    {state === 'pending' ? 'Saving…' : state === 'done' ? 'Saved' : ''}
  </span>
);

/** What every AI of this person knows about them. */
function KnowledgeRows({ me, shared }: { me: string; shared: boolean }) {
  const { data, reload } = usePersonMemory(me);
  const [open, setOpen] = useState<'instructions' | 'memory' | 'questions' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  if (!data)
    return (
      <li>
        <Skeleton shape="lines" rows={2} className="px-4 py-3" />
      </li>
    );
  const toggle = (what: NonNullable<typeof open>) => () => setOpen(open === what ? null : what);
  // Who may ask and what is remembered is access, so the box moves when the server agrees.
  const change = (what: { on: boolean } | { questions: boolean }) => {
    setError(null);
    void run(
      async () => {
        await api.updatePersonMemory(me, { as: { kind: 'human', id: me }, ...what });
        reload();
      },
      (x) => setError(x.message),
    );
  };
  const saving = <Saving state={state} />;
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
        <label className="flex items-center gap-2 text-ui">
          <input
            type="checkbox"
            checked={data.on}
            onChange={(e) => change({ on: e.target.checked })}
            className="size-4 accent-fg"
          />
          Your AIs use this and add to it
          {saving}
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
          <label className="flex items-center gap-2 text-ui">
            <input
              type="checkbox"
              checked={data.questions}
              onChange={(e) => change({ questions: e.target.checked })}
              className="size-4 accent-fg"
            />
            Teammates’ AIs may ask yours when you allow it.
            {saving}
          </label>
          {!!data.always?.length && (
            <ul aria-label="Always allowed" className="space-y-1">
              {data.always.map((p) => (
                <li key={p.id} className="flex items-center gap-3 text-ui">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    <span className="block text-xs text-muted">Always allowed</span>
                  </span>
                  <ActionButton
                    size="sm"
                    aria-label={`Ask me again about ${p.name}`}
                    pendingLabel="Saving…"
                    action={async () => {
                      setError(null);
                      await api.updatePersonMemory(me, {
                        as: { kind: 'human', id: me },
                        askAgain: p.id,
                      });
                      reload();
                    }}
                    onFail={(x) => setError(x.message)}
                  >
                    Ask me again
                  </ActionButton>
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
              <Link href={`/chats/${c.id}`} className="block truncate text-ui hover:underline">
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
      {me && (
        <Confirm
          open={!!erasing}
          title="Erase this chat now?"
          action="Erase"
          pendingLabel="Erasing…"
          onCancel={() => setErasing(null)}
          onConfirm={async () => {
            if (!erasing) return;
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
      <span className={cx('tabular-nums', full ? 'text-warn' : 'text-muted')}>
        {fileSize(data.used)} of {fileSize(data.max)}
      </span>
    </li>
  );
}

/** What is sent later. Not there while nothing is scheduled. */
function Scheduled() {
  const { data } = useSchedules();
  if (!data?.length) return null;
  return (
    <Section title="Scheduled" count={data.length}>
      <List>
        <ScheduledRows />
      </List>
    </Section>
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
  const [addState, add] = usePending();
  const shared = auth === 'required';
  return (
    <>
      <PageHeader title="Settings" />
      <Page>
        <Section title="Account">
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
                    await add(
                      async () => {
                        const tidy = tidyHandle(handle);
                        const d = await api.upsertDeveloper({
                          handle: tidy,
                          displayName: name.trim() || tidy,
                        });
                        setMe(d.id);
                        reloadDevelopers();
                        setHandle('');
                        setName('');
                        setAdding(false);
                      },
                      (err) => setAddError(err.message),
                    );
                  }}
                >
                  <Field
                    value={handle}
                    tidy={tidyHandle}
                    onTidy={setHandle}
                    problem={(v) => slugProblem(tidyHandle(v))}
                  >
                    {(f) => (
                      <Input
                        {...f}
                        aria-label="Handle"
                        placeholder="Handle, e.g. sam"
                        autoCapitalize="none"
                        value={handle}
                        onChange={(e) => setHandle(e.target.value)}
                        required
                      />
                    )}
                  </Field>
                  <Input
                    aria-label="Name"
                    placeholder="Name (optional)"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Button type="submit" state={addState} pendingLabel="Adding…" doneLabel="Added">
                    Add
                  </Button>
                </form>
                {addError && (
                  <p role="alert" className="text-xs text-bad">
                    {addError}
                  </p>
                )}
              </Row>
            )}
            {!shared && developers.length > 0 && (
              <li className="flex items-center gap-3 px-4 py-3">
                <label htmlFor="identity" className="flex-1 font-medium">
                  Identity
                </label>
                <Select
                  id="identity"
                  aria-label="Identity"
                  className="w-auto max-w-[60%]"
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
            {(!shared || session?.role === 'owner') && <DeletedRow me={me?.id} />}
          </List>
        </Section>

        {me && (
          <Section title="For your AIs">
            <List>
              <KnowledgeRows key={me.id} me={me.id} shared={shared} />
            </List>
          </Section>
        )}

        <Scheduled />

        <Section title="Look of your AIs">
          <List>
            <AiLookRows />
          </List>
        </Section>

        <Section title="This device">
          <List>
            <ThemeRow />
            <AtLoginRow />
            <DictationRow />
            <NoticesRow />
            <PushRow />
          </List>
        </Section>

        {/* What few people change. Open when it is in use, or in the way. */}
        <Fold title="More" open={!!conn.token || !!health.error}>
          <ul className="-mx-4 divide-y divide-line">
            <ServerRow />
            {(!shared || session?.role === 'owner') && <FilesRow />}
            <li>
              <Link
                href="/projects"
                className="flex items-center justify-between px-4 py-3 font-medium hover:bg-raised/50"
              >
                Projects
                <span aria-hidden className="text-faint">
                  ›
                </span>
              </Link>
            </li>
          </ul>
        </Fold>

        {/* Always there to read, after what people change. */}
        <Section title="Privacy">
          <div className="max-w-xl space-y-2 text-ui text-muted">
            <p>
              {shared
                ? 'People in a project see its work. Founders see every project.'
                : 'Agentycs keeps everything on this computer.'}
            </p>
            <p>
              <b className="font-medium text-fg">Shared:</b> names, computer names, status, file
              names, commands, branches, commits, test results, and the messages, tasks and
              decisions you or your agents send. Chats you start here, with their answers and files.
              {shared && ' The founder can also read your instructions and memory.'}
            </p>
            <p>
              <b className="font-medium text-fg">Never collected:</b> passwords, and project files
              that no chat changed or attached. What you say in an AI’s own app stays there, unless
              you switch on showing it here.
            </p>
          </div>
        </Section>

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
      </Page>
    </>
  );
}
