'use client';

import type { Connection, GithubRepo, SignInResponse } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { OrganizationSwitcher, whatFoundersSee } from '@/components/organizations';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Input,
  Label,
  PageHeader,
  Panel,
  Section,
  Select,
} from '@/components/ui';
import { api, loadConnection, setConnection } from '@/lib/api';
import { APP_NAME, guides, isLocalOnly } from '@/lib/apps';
import { relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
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
  return (
    <>
      <PageHeader title="Connect" description="Your repositories and your AIs." />
      <ErrorNote error={health.error} />
      <div className="max-w-3xl space-y-8 p-6 max-sm:px-4">
        {!health.data ? (
          !health.error && <p className="text-xs text-muted">Loading…</p>
        ) : !mcpUrl ? (
          <Panel>
            <Empty title="Not set up on this server">
              Connecting AIs needs a shared server with sign-in through GitHub. To use one, enter
              its address in{' '}
              <Link href="/settings" className="underline">
                Settings
              </Link>
              .
            </Empty>
          </Panel>
        ) : signIn.busy ? (
          <p role="status" className="text-[13px] text-muted">
            Signing you in…
          </p>
        ) : signedIn ? (
          <>
            <OrganizationSwitcher />
            <ConnectAi url={mcpUrl} />
            <Connections />
            <Repositories signInUrl={signInUrl} />
          </>
        ) : signIn.result?.setupToken && !expired ? (
          <NoOrganization
            result={signIn.result}
            signInUrl={signInUrl}
            onExpired={() => setExpired(true)}
          />
        ) : (
          <SignIn error={signIn.error} ended={sessionEnded || expired} url={signInUrl} />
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

function SignIn({ error, ended, url }: { error: string | null; ended: boolean; url: string }) {
  return (
    <Panel className="space-y-3 p-5 text-[13px]">
      <h2 className="text-[15px] font-semibold">Sign in to join your team</h2>
      {ended && !error && <p>Your sign-in has ended. Sign in again to continue.</p>}
      <p className="text-muted">
        If you can push to a repository that is connected here, you join its organization
        automatically. The founder of an organization can see {whatFoundersSee}.
      </p>
      <Button variant="primary" onClick={() => startSignIn(url)}>
        Sign in with GitHub
      </Button>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </Panel>
  );
}

/** Signed in, but in no organization yet: connecting a repository creates or joins one. */
function NoOrganization({
  result,
  signInUrl,
  onExpired,
}: {
  result: SignInResponse;
  signInUrl: string;
  onExpired: () => void;
}) {
  return (
    <>
      <Panel className="space-y-2 p-5 text-[13px]">
        <h2 className="text-[15px] font-semibold">Hello {result.developer.displayName}</h2>
        <p className="text-muted">{result.reason ?? 'You are not in an organization yet.'}</p>
      </Panel>
      <Repositories setupToken={result.setupToken} signInUrl={signInUrl} onExpired={onExpired} />
    </>
  );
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
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<GithubRepo | null>(null);
  const [filter, setFilter] = useState('');
  const [here, setHere] = useState(false);
  const own = session?.role === 'owner' ? session.workspace : null;
  const expired = list.error instanceof YcsApiError && list.error.status === 401;
  useEffect(() => {
    if (expired) onExpired?.();
  }, [expired, onExpired]);
  const repos = (list.data?.repos ?? []).filter((r) =>
    r.fullName.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const connect = async (r: GithubRepo) => {
    setBusy(r.id);
    setError(null);
    try {
      const { token } = await client.connectRepo({
        repoId: r.id,
        useCurrentWorkspace: here && !r.founders.length,
      });
      setConnection({ apiUrl: loadConnection().apiUrl, token });
    } catch (e) {
      setError(e as Error);
      setBusy(null);
    }
  };
  // Someone who came by invitation. Everything else works without GitHub.
  if (list.error instanceof YcsApiError && list.error.code === 'conflict')
    return (
      <Section title="Repositories">
        <Panel className="space-y-3 p-4 text-[13px]">
          <p className="text-muted">
            Link your GitHub account to connect repositories. Your teammates then join by signing
            in, without an invitation.
          </p>
          <Button
            onClick={() =>
              api.linkGithub().then(
                ({ url }) => startSignIn(url),
                (e: Error) => setError(e),
              )
            }
          >
            Link GitHub account
          </Button>
          {error && (
            <p role="alert" className="text-xs text-bad">
              {error.message}
            </p>
          )}
        </Panel>
      </Section>
    );
  return (
    <Section title="Repositories" {...(list.data ? { count: list.data.repos.length } : {})}>
      <Panel className="text-[13px]">
        <p className="border-b border-line px-4 py-3 text-xs text-muted">
          Everyone who can push to a connected repository joins its organization when they sign in.
        </p>
        {(error ?? list.error) && (
          <p role="alert" className="border-b border-line px-4 py-3 text-xs text-bad">
            {(error ?? list.error)!.message}
          </p>
        )}
        {list.loading && !list.data && <p className="px-4 py-3 text-xs text-muted">Loading…</p>}
        {(list.data?.repos.length ?? 0) > 8 && (
          <div className="border-b border-line p-3">
            <Input
              aria-label="Find a repository"
              placeholder="Find a repository"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        )}
        <ul className="divide-y divide-line">
          {repos.map((r) => (
            <li key={r.id} className="px-4 py-2.5">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 break-words">{r.fullName}</span>
                {r.connected ? (
                  <Badge tone="ok">connected</Badge>
                ) : r.admin ? (
                  <Button
                    size="sm"
                    aria-label={`Connect ${r.fullName}`}
                    aria-expanded={confirm?.id === r.id}
                    disabled={busy !== null}
                    onClick={() => {
                      setConfirm(confirm?.id === r.id ? null : r);
                      setHere(false);
                    }}
                  >
                    Connect
                  </Button>
                ) : (
                  <span className="text-xs text-muted">ask a repository admin</span>
                )}
              </div>
              {confirm?.id === r.id && (
                <div className="mt-2 space-y-2 rounded-md bg-raised p-3 text-xs">
                  <p>
                    {r.founders.length
                      ? `${r.founders.join(', ')} can see `
                      : here
                        ? `The founders of ${own?.name} can see `
                        : 'You become the founder of a new organization. You can see '}
                    {whatFoundersSee}.
                  </p>
                  {own && !r.founders.length && (
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={here}
                        onChange={(e) => setHere(e.target.checked)}
                      />
                      Put it in {own.name} instead of a new organization
                    </label>
                  )}
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => void connect(r)}
                  >
                    {busy === r.id ? 'Connecting…' : 'Yes, connect'}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {list.data && !list.data.repos.length && (
          <Empty title="No repositories yet">
            Install the GitHub App on the repositories you want to use here.
          </Empty>
        )}
        {list.data && list.data.repos.length > 0 && !repos.length && (
          <p className="px-4 py-3 text-xs text-muted">No repository matches.</p>
        )}
        {list.data && (
          <p className="border-t border-line px-4 py-3 text-xs">
            <a href={list.data.installUrl} className="underline" rel="noreferrer">
              Add the GitHub App to more repositories
            </a>
            , then{' '}
            <button type="button" className="underline" onClick={() => startSignIn(signInUrl)}>
              refresh this list
            </button>
            .
          </p>
        )}
      </Panel>
    </Section>
  );
}

/** Copy, or select the text for copying by hand when the browser blocks the clipboard. */
function Copyable({ label, text }: { label: string; text: string }) {
  const ref = useRef<HTMLElement>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'selected'>('idle');
  useEffect(() => setState('idle'), [text]);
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
        aria-label={label}
        className="min-w-0 flex-1 overflow-x-auto rounded-md border border-line bg-raised/50 px-3 py-2 font-mono text-[12px] leading-relaxed"
      >
        <code ref={ref}>{text}</code>
      </pre>
      <Button className="shrink-0" aria-label={`Copy ${label.toLowerCase()}`} onClick={copy}>
        {state === 'copied' ? 'Copied' : 'Copy'}
      </Button>
      <span role="status" className={state === 'selected' ? 'self-center text-xs' : 'sr-only'}>
        {state === 'copied' ? 'Copied' : state === 'selected' ? 'Selected: press Ctrl/⌘ C' : ''}
      </span>
    </div>
  );
}

function ConnectAi({ url }: { url: string }) {
  const all = guides(url);
  const [app, setApp] = useState(all[0]!.app);
  const g = all.find((x) => x.app === app)!;
  return (
    <Section title="Connect an AI">
      <Panel className="space-y-4 p-4 text-[13px]">
        <div>
          <Label>Address</Label>
          <Copyable label="Address" text={url} />
        </div>
        <div>
          <Label htmlFor="app">Your AI</Label>
          <Select
            id="app"
            className="w-full sm:w-60"
            value={app}
            onChange={(e) => setApp(e.target.value as typeof app)}
          >
            {all.map((x) => (
              <option key={x.app} value={x.app}>
                {APP_NAME[x.app]}
              </option>
            ))}
          </Select>
        </div>
        {g.web && isLocalOnly(url) && (
          <p className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-xs">
            {APP_NAME[g.app]} runs in the cloud and cannot reach this address, because this server
            is only on your computer. It will work once the server has a public address.
          </p>
        )}
        <ol className="list-decimal space-y-1 pl-5">
          {g.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        {g.code && <Copyable label="Setup" text={g.code} />}
        <p className="text-xs text-muted">
          You approve each AI on our page and choose its projects there. We never ask for the
          password or key of your AI account.
        </p>
      </Panel>
    </Section>
  );
}

function Connections() {
  const { me } = useIdentity();
  const list = useResource('connections', () => api.connections());
  const active = (list.data ?? []).filter((c) => !c.revokedAt);
  return (
    <Section title="Connected AIs" {...(list.data ? { count: active.length } : {})}>
      <Panel className="text-[13px]">
        {list.error && (
          <p role="alert" className="px-4 py-3 text-xs text-bad">
            {list.error.message}
          </p>
        )}
        {list.data && !active.length && (
          <Empty title="No AI connected yet">Pick your AI above to add the first one.</Empty>
        )}
        <ul className="divide-y divide-line">
          {active.map((c) => (
            <ConnectionRow key={c.id} c={c} mine={c.developerId === me?.id} onDone={list.reload} />
          ))}
        </ul>
      </Panel>
    </Section>
  );
}

function ConnectionRow({ c, mine, onDone }: { c: Connection; mine: boolean; onDone: () => void }) {
  const { developers } = useIdentity();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = c.app === 'other' ? c.clientName : APP_NAME[c.app];
  const owner = developers.find((d) => d.id === c.developerId)?.displayName;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
      <div className="min-w-0 flex-1 basis-40">
        <Link href={`/agents/${c.agentId}`} className="font-medium break-words hover:underline">
          {name}
        </Link>
        <p className="text-xs text-muted">
          {!mine && owner && `${owner} · `}
          {c.projectScope
            ? `${c.projectScope.length} ${c.projectScope.length === 1 ? 'project' : 'projects'}`
            : 'all projects'}
          {' · '}
          {c.lastUsedAt ? `used ${relTime(c.lastUsedAt)}` : 'not used yet'}
        </p>
        {error && (
          <p role="alert" className="text-xs text-bad">
            {error}
          </p>
        )}
      </div>
      {!c.verified && (
        <Badge title="The app gave this name itself; nothing proves it">unverified name</Badge>
      )}
      {asking ? (
        <span className="flex gap-2">
          <Button
            size="sm"
            variant="danger"
            onClick={() =>
              api.revokeConnection(c.id).then(onDone, (e: Error) => setError(e.message))
            }
          >
            Disconnect {name}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Keep
          </Button>
        </span>
      ) : (
        <Button size="sm" aria-label={`Disconnect ${name}`} onClick={() => setAsking(true)}>
          Disconnect
        </Button>
      )}
    </li>
  );
}
