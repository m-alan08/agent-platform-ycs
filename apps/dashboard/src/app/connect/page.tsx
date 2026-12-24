'use client';

import type { Connection, GithubRepo, SignInResponse } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { CloudAis } from '@/components/cloud-ais';
import { foundersSee, OrganizationSwitcher } from '@/components/organizations';
import { Button, ErrorNote, Fold, List, PageHeader, Section } from '@/components/ui';
import { api, loadConnection, setConnection } from '@/lib/api';
import { APP_NAME, type Guide, guides, isLocalOnly } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import { clientFor, startSignIn, takeSignInCode } from '@/lib/signin';

export default function ConnectPage() {
  const { session, sessionEnded } = useIdentity();
  const health = useResource('health', () => api.health());
  const signIn = useSignIn();
  const [expired, setExpired] = useState(false);
  const mcpUrl = health.data?.connect?.mcpUrl;
  // The address the server knows itself by: the sign-in cookie belongs to that name alone.
  const signInUrl = mcpUrl ? new URL('/auth/github/start', mcpUrl).href : '';
  const signedIn = session?.auth === 'required' && !!session.developer;
  const newcomer = !expired && signIn.result?.setupToken ? signIn.result : null;
  return (
    <>
      <PageHeader title="Connect" />
      <ErrorNote error={health.error} />
      <div className="mx-auto max-w-xl space-y-8 p-6 max-sm:px-4">
        {!health.data ? null : !mcpUrl ? (
          <>
            <LocalAis>
              <Centered title="Not set up on this server">
                <Link href="/settings" className="text-xs underline">
                  Use another server
                </Link>
              </Centered>
            </LocalAis>
            <Fold title="Connect from the command line">
              <pre
                tabIndex={0}
                className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre"
              >
                {[
                  'pnpm ycs register --provider claude-code --key claude-code:<you>:<folder> \\',
                  '  --name "Claude" --dev <you> --project <project> --managed',
                  'pnpm ycs repo allow <repository> <folder>',
                  'pnpm ycs runtime consent --executor claude',
                  'pnpm ycs worker --executor claude',
                ].join('\n')}
              </pre>
            </Fold>
          </>
        ) : signIn.busy ? (
          <p role="status" className="py-16 text-center text-[13px] text-muted">
            Signing you in…
          </p>
        ) : signedIn ? (
          <>
            <div className="empty:hidden md:hidden">
              <OrganizationSwitcher />
            </div>
            {health.data.managedRuns === 'on' && <CloudAis Row={Row} Copyable={Copyable} />}
            <Ais url={mcpUrl} own={health.data.managedRuns !== 'on'} />
            <Repositories signInUrl={signInUrl} />
          </>
        ) : newcomer ? (
          <Repositories
            setupToken={newcomer.setupToken}
            signInUrl={signInUrl}
            onExpired={() => setExpired(true)}
          />
        ) : (
          <Centered title={sessionEnded || expired ? 'Sign in again' : 'Join your team'}>
            <Button variant="primary" onClick={() => startSignIn(signInUrl)}>
              Continue with GitHub
            </Button>
            <p className="text-xs text-muted">{foundersSee(null)}</p>
            {signIn.error && <Problem>{signIn.error}</Problem>}
          </Centered>
        )}
      </div>
    </>
  );
}

/** Finishes a sign-in when the browser comes back with a code. */
function useSignIn() {
  const [state, setState] = useState<{
    busy: boolean;
    error: string | null;
    result: SignInResponse | null;
  }>({ busy: false, error: null, result: null });
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return; // effects run twice in development; a code works once
    done.current = true;
    const back = takeSignInCode();
    if (!back) return;
    const { apiUrl, code } = back;
    if (!apiUrl)
      return setState({
        busy: false,
        error: 'This sign-in was not started in this tab. Start again.',
        result: null,
      });
    setState({ busy: true, error: null, result: null });
    clientFor(apiUrl)
      .exchangeCode({ code })
      .then(
        (result) => {
          if (result.token) setConnection({ apiUrl, token: result.token });
          else setState({ busy: false, error: null, result });
        },
        (e: Error) => setState({ busy: false, error: e.message, result: null }),
      );
  }, []);
  return state;
}

const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-xs text-bad">
    {children}
  </p>
);

function Centered({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-4 py-16 text-center">
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {children}
    </div>
  );
}

/** One line with one button. Everything else shows only when it is opened. */
function Row({
  name,
  note,
  button,
  open,
  onToggle,
  children,
}: {
  name: string;
  note?: string;
  button?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex min-h-7 items-center gap-3">
        <span className="min-w-0 flex-1 font-medium break-words">{name}</span>
        {note && <span className="text-xs text-muted">{note}</span>}
        {button && (
          <Button
            size="sm"
            aria-label={`${button} ${name}`}
            aria-expanded={!!open}
            onClick={onToggle}
          >
            {button}
          </Button>
        )}
      </div>
      {open && <div className="mt-3 space-y-3 text-xs">{children}</div>}
    </li>
  );
}

/** Without sign-in the AIs come from the command line. What is left of each still matters. */
function LocalAis({ children }: { children: ReactNode }) {
  const { me } = useIdentity();
  const list = useResource(me && `chat-options:${me.id}`, () => api.chatOptions(`human:${me!.id}`));
  const ais = list.data?.ais.filter((a) => a.answers) ?? [];
  if (!ais.length) return children;
  return (
    <Section title="Your AIs">
      <List>
        {ais.map((a) => (
          <Row key={a.id} name={a.name} note={usageNotes(a.usage)} />
        ))}
      </List>
    </Section>
  );
}

/** `own`: no other list on this page has the person's AIs. */
function Ais({ url, own: only }: { url: string; own: boolean }) {
  const { me, developers } = useIdentity();
  const list = useResource('connections', () => api.connections());
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const left = (own: Connection[]) =>
    own
      .map((c) => usageNotes(options.data?.ais.find((a) => a.id === c.agentId)?.usage ?? null))
      .find(Boolean);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (key: string) => ({
    open: open === key,
    onToggle: () => setOpen(open === key ? null : key),
  });
  const active = (list.data ?? []).filter((c) => !c.revokedAt);
  const mine = active.filter((c) => c.developerId === me?.id);
  const team = active.filter((c) => c.developerId !== me?.id);
  const nameOf = (c: Connection) => (c.app === 'other' ? c.clientName : APP_NAME[c.app]);
  return (
    <>
      <Section title={only ? 'Your AIs' : 'Other apps'}>
        {list.error && <Problem>{list.error.message}</Problem>}
        <List>
          {guides(url).map((g) => {
            const own = mine.filter((c) => c.app === g.app);
            if (!own.length && g.web && isLocalOnly(url))
              return <Row key={g.app} name={APP_NAME[g.app]} note="Needs a public server" />;
            return (
              <Row
                key={g.app}
                name={APP_NAME[g.app]}
                note={left(own) ?? ''}
                button={own.length ? 'Connected' : 'Connect'}
                {...toggle(g.app)}
              >
                {own.length ? (
                  own.map((c) => <Details key={c.id} c={c} list={list} />)
                ) : (
                  <Setup guide={g} />
                )}
              </Row>
            );
          })}
        </List>
      </Section>
      {team.length > 0 && (
        <Section title="Team">
          <List>
            {team.map((c) => {
              const owner = developers.find((d) => d.id === c.developerId)?.displayName;
              return (
                <Row
                  key={c.id}
                  name={owner ? `${nameOf(c)} (${owner})` : nameOf(c)}
                  button="Manage"
                  {...toggle(c.id)}
                >
                  <Details c={c} list={list} />
                </Row>
              );
            })}
          </List>
        </Section>
      )}
    </>
  );
}

function Setup({ guide: g }: { guide: Guide }) {
  return (
    <>
      <Copyable text={g.copy} />
      <p className="text-muted">
        {g.then}{' '}
        {g.href && (
          <a href={g.href} target="_blank" rel="noreferrer" className="text-fg underline">
            Open {APP_NAME[g.app]}
          </a>
        )}
      </p>
    </>
  );
}

function Details({ c, list }: { c: Connection; list: Resource<Connection[]> }) {
  const [error, setError] = useState<string | null>(null);
  const facts = [
    c.app === 'other' && c.clientName,
    c.lastUsedAt ? `Used ${relTime(c.lastUsedAt)}` : 'Not used yet',
    c.projectScope &&
      `${c.projectScope.length} ${c.projectScope.length === 1 ? 'project' : 'projects'}`,
    !c.verified && 'Name not verified',
  ];
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="min-w-0 flex-1 break-words text-muted">
        {facts.filter(Boolean).join(' · ')}
      </span>
      <Button
        size="sm"
        variant="danger"
        onClick={() =>
          api.revokeConnection(c.id).then(list.reload, (e: Error) => setError(e.message))
        }
      >
        Disconnect
      </Button>
      {error && <Problem>{error}</Problem>}
    </div>
  );
}

/** Says more than "Connected" only when GitHub could not be asked, or the repository moved. */
function status(link: GithubRepo['link']) {
  if (link?.state === 'moved') return 'Moved on GitHub';
  if (link?.state === 'suspended') return `Paused, last checked ${relTime(link.checkedAt)}`;
  if (link?.state === 'held') return `Last checked ${relTime(link.checkedAt)}`;
  return 'Connected';
}

function Repositories({
  setupToken,
  signInUrl,
  onExpired,
}: {
  setupToken?: string;
  signInUrl: string;
  /** The setup token ran out: there is nothing to do but sign in again. */
  onExpired?: () => void;
}) {
  const { session } = useIdentity();
  const client = setupToken ? clientFor(loadConnection().apiUrl, setupToken) : api;
  const list = useResource('github-repos', () => client.githubRepos());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [here, setHere] = useState(false);
  const own = session?.role === 'owner' ? session.workspace : null;
  const refused = list.error instanceof YcsApiError ? list.error : null;
  const expired = refused?.status === 401;
  useEffect(() => {
    if (expired) onExpired?.();
  }, [expired, onExpired]);

  const connect = async (r: GithubRepo) => {
    setBusy(true);
    setError(null);
    try {
      const { token } = await client.connectRepo({
        repoId: r.id,
        useCurrentWorkspace: here && !r.founders.length,
      });
      setConnection({ apiUrl: loadConnection().apiUrl, token });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  // Someone who came by invitation. Everything else works without GitHub.
  if (refused?.code === 'conflict')
    return (
      <Section title="Repositories">
        <List>
          <Row
            name="GitHub"
            button="Link"
            onToggle={() =>
              void api.linkGithub().then(
                ({ url }) => startSignIn(url),
                (e: Error) => setError(e.message),
              )
            }
          />
        </List>
        {error && <Problem>{error}</Problem>}
      </Section>
    );
  const repos = list.data?.repos;
  return (
    <Section title={setupToken ? 'Connect a repository' : 'Repositories'}>
      {list.error && !expired && <Problem>{list.error.message}</Problem>}
      {repos && (
        <>
          {repos.length === 0 ? (
            <p className="text-[13px] text-muted">
              None yet. Ask your team for push access, or add your own.
            </p>
          ) : (
            <List>
              {repos.map((r) =>
                r.connected || !r.admin ? (
                  <Row
                    key={r.id}
                    name={r.fullName}
                    note={r.connected ? status(r.link) : 'Ask a repo admin'}
                  />
                ) : (
                  <Row
                    key={r.id}
                    name={r.fullName}
                    button="Connect"
                    open={open === r.id}
                    onToggle={() => {
                      setOpen(open === r.id ? null : r.id);
                      setHere(false);
                      setError(null);
                    }}
                  >
                    <p className="text-muted">
                      Everyone who can push joins.{' '}
                      {foundersSee(r.founders.length ? r.founders : here ? null : ['You'])}
                    </p>
                    {own && !r.founders.length && (
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={here}
                          onChange={(e) => setHere(e.target.checked)}
                        />
                        Add to {own.name}
                      </label>
                    )}
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => void connect(r)}
                    >
                      {busy ? 'Connecting…' : 'Yes, connect'}
                    </Button>
                    {error && <Problem>{error}</Problem>}
                  </Row>
                ),
              )}
            </List>
          )}
          <p className="mt-3 flex gap-4 text-xs text-muted">
            <a href={list.data!.installUrl} className="underline" rel="noreferrer">
              Add repositories
            </a>
            <button type="button" className="underline" onClick={() => startSignIn(signInUrl)}>
              Refresh
            </button>
          </p>
        </>
      )}
    </Section>
  );
}

/** Copy, or select the text for copying by hand when the browser blocks the clipboard. */
function Copyable({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'selected'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      window.getSelection()?.selectAllChildren(ref.current!);
      setState('selected');
    }
  };
  return (
    <div className="flex items-start gap-2">
      <pre
        tabIndex={0}
        role="group"
        aria-label="What to copy"
        className="min-w-0 flex-1 overflow-x-auto rounded-md border border-line bg-raised/50 px-3 py-2 font-mono text-[12px] leading-relaxed"
      >
        <code ref={ref}>{text}</code>
      </pre>
      <Button className="shrink-0" onClick={copy}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className={state === 'selected' ? 'self-center' : 'sr-only'}>
        {state === 'copied' ? 'Copied' : state === 'selected' ? 'Press Ctrl/⌘ C' : ''}
      </span>
    </div>
  );
}
