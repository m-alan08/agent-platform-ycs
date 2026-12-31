'use client';

import { Skeleton } from '@/components/skeleton';
import type { AgentProvider, ConnectedApp, Connection, GithubRepo } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import { type ReactNode, useRef, useState } from 'react';
import { CloudAis, OwnAis } from '@/components/cloud-ais';
import { ProviderMark } from '@/components/directory';
import { foundersSee, OrganizationSwitcher } from '@/components/organizations';
import { Problem } from '@/components/sign-in';
import { StandingMark } from '@/components/standing';
import {
  ActionButton,
  Button,
  ErrorNote,
  List,
  Page,
  PageHeader,
  Section,
  usePending,
} from '@/components/ui';
import { api, organizationChanged } from '@/lib/api';
import { APP_NAME, type Guide, NOT_OFFERED, guides, isLocalOnly } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { cx, relTime } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import { STANDING_LABEL, type Standing } from '@/lib/states';
import { startSignIn } from '@/lib/signin';

export default function ConnectPage() {
  const { session, signInUrl } = useIdentity();
  const health = useResource('health', () => api.health());
  const [others, setOthers] = useState(false);
  const mcpUrl = health.data?.connect?.mcpUrl;
  const signedIn = session?.auth === 'required' && !!session.developer;
  return (
    <>
      <PageHeader title="Connect" />
      <ErrorNote error={health.error} />
      <Page>
        {!health.data ? (
          !health.error && <Skeleton />
        ) : !mcpUrl ? (
          <>
            <LocalAis />
          </>
        ) : signedIn && signInUrl ? (
          <>
            <div className="empty:hidden md:hidden">
              <OrganizationSwitcher />
            </div>
            {health.data.managedRuns === 'on' && (
              <CloudAis Row={Row} Copyable={Copyable} byApp={!!health.data.app} />
            )}
            {health.data.app && !others ? (
              <button
                type="button"
                className="text-xs text-muted underline"
                onClick={() => setOthers(true)}
              >
                Other apps
              </button>
            ) : (
              <Ais url={mcpUrl} own={health.data.managedRuns !== 'on'} />
            )}
            <Repositories signInUrl={signInUrl} />
          </>
        ) : null}
      </Page>
    </>
  );
}

/** The colour of the maker, for an app that connects by itself. */
const makerOf = (app: ConnectedApp): { provider: AgentProvider; app?: ConnectedApp } =>
  app === 'claude' || app === 'claude-code'
    ? { provider: 'claude-code' }
    : app === 'chatgpt' || app === 'codex'
      ? { provider: 'codex' }
      : { provider: 'other', app };

/**
 * One line with one button: whose it is, how it stands, what to do. Everything else shows only
 * when it is opened. `standing` and `note` say what the server or the app said, nothing else.
 */
function Row({
  name,
  note,
  ai,
  standing,
  button,
  open,
  onToggle,
  children,
}: {
  name: string;
  note?: string;
  /** The AI whose colour stands before the name. */
  ai?: { provider?: AgentProvider; app?: ConnectedApp };
  /** `working`: a step is under way, and `note` names it. */
  standing?: Standing;
  button?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  // A mark alone is not read at a glance: without a note it has its own word.
  const says = note || (standing && standing !== 'working' ? STANDING_LABEL[standing] : '');
  return (
    <li className="px-4 py-3">
      <div className="flex min-h-7 items-center gap-3">
        {ai && <ProviderMark provider={ai.provider} app={ai.app} size="md" />}
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words">{name}</span>
          {(says || standing) && (
            <span
              role={standing === 'working' ? 'status' : undefined}
              className="flex items-center gap-1.5 text-xs text-muted"
            >
              {standing === 'working' ? (
                <span aria-hidden className="spinner" />
              ) : (
                standing && <StandingMark standing={standing} label="" />
              )}
              {says}
            </span>
          )}
        </span>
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
      {/* Under the name. Nothing, when what was opened has nothing to say yet. */}
      {open && (
        <div className={cx('mt-3 max-w-xl space-y-3 text-xs empty:hidden', ai && 'sm:pl-10')}>
          {children}
        </div>
      )}
    </li>
  );
}

/** Without sign-in the AIs are those of this computer. */
function LocalAis() {
  const { me } = useIdentity();
  const list = useResource(me && `chat-options:${me.id}`, () => api.chatOptions(`human:${me!.id}`));
  if (!list.data) return list.error ? <ErrorNote error={list.error} /> : <Skeleton />;
  return (
    <Section title="Your AIs">
      <List>
        <OwnAis Row={Row} Copyable={Copyable} ais={list.data.ais} />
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
            if (!own.length && NOT_OFFERED.includes(g.app)) return null;
            if (!own.length && g.web && isLocalOnly(url))
              return (
                <Row
                  key={g.app}
                  name={APP_NAME[g.app]}
                  ai={makerOf(g.app)}
                  note="Needs a public server"
                />
              );
            return (
              <Row
                key={g.app}
                name={APP_NAME[g.app]}
                ai={makerOf(g.app)}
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
                  ai={makerOf(c.app)}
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
        {facts.filter(Boolean).join(', ')}
      </span>
      <ActionButton
        size="sm"
        variant="danger"
        pendingLabel="Disconnecting…"
        doneLabel="Disconnected"
        action={async () => {
          setError(null);
          await api.revokeConnection(c.id);
          list.reload();
        }}
        onFail={(e) => setError(e.message)}
      >
        Disconnect
      </ActionButton>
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

function Repositories({ signInUrl }: { signInUrl: string }) {
  const { session } = useIdentity();
  const list = useResource('github-repos', () => api.githubRepos());
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const [link, linking] = usePending();
  const [open, setOpen] = useState<number | null>(null);
  const [here, setHere] = useState(false);
  const own = session?.role === 'owner' ? session.workspace : null;
  const refused = list.error instanceof YcsApiError ? list.error : null;

  const connect = (r: GithubRepo) => {
    setError(null);
    return run(
      async () => {
        const { token } = await api.connectRepo({
          repoId: r.id,
          useCurrentWorkspace: here && !r.founders.length,
        });
        organizationChanged(token);
      },
      (e) => setError(e.message),
    );
  };
  // Someone who came by invitation. Everything else works without GitHub.
  if (refused?.code === 'conflict')
    return (
      <Section title="Repositories">
        <List>
          <Row
            name="GitHub"
            button={link === 'pending' ? 'Linking…' : 'Link'}
            onToggle={() =>
              void linking(
                async () => startSignIn((await api.linkGithub()).url, '/connect'),
                (e) => setError(e.message),
              )
            }
          />
        </List>
        {error && <Problem>{error}</Problem>}
      </Section>
    );
  const repos = list.data?.repos;
  return (
    <Section title="Repositories">
      {list.error && <Problem>{list.error.message}</Problem>}
      {!list.data && !list.error && <Skeleton rows={2} />}
      {repos && (
        <>
          {repos.length === 0 ? (
            <p className="text-ui text-muted">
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
                      state={state}
                      pendingLabel="Connecting…"
                      doneLabel="Connected"
                      onClick={() => void connect(r)}
                    >
                      Yes, connect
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
            <button
              type="button"
              className="underline"
              onClick={() => startSignIn(signInUrl, '/connect')}
            >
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
        className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-line bg-raised/50 px-3 py-2 font-mono text-xs leading-relaxed"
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
