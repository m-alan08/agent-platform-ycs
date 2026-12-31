'use client';

import type { AgentProvider, ChatAi, Computer, ConnectedApp } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import { AppAis, InBrowser, limited } from '@/components/app-ais';
import { Skeleton } from '@/components/skeleton';
import { Button, Input, List, Section, usePending } from '@/components/ui';
import { api } from '@/lib/api';
import { NOT_OFFERED, OWN_AIS } from '@/lib/apps';
import { usageNotes } from '@/lib/chats';
import { computerNote, signInProblem } from '@/lib/computer';
import { useApp } from '@/lib/desktop';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import type { Standing } from '@/lib/states';

type Parts = {
  Row: (p: {
    name: string;
    note?: string;
    ai?: { provider?: AgentProvider; app?: ConnectedApp };
    standing?: Standing;
    button?: string;
    open?: boolean;
    onToggle?: () => void;
    children?: ReactNode;
  }) => ReactNode;
  Copyable: (p: { text: string }) => ReactNode;
};

/**
 * The AIs that answer in chats: Claude on a computer of the person's own, the others on their machine.
 * `byApp`: the Agentycs app connects those.
 */
export function CloudAis({ Row, Copyable, byApp }: Parts & { byApp: boolean }) {
  const app = useApp();
  const { me, session } = useIdentity();
  const [now, setNow] = useState<Computer>();
  const computer = useResource('computer', () => api.computer());
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const [open, setOpen] = useState(false);
  useEffect(() => setNow(undefined), [computer.data]);
  const c = now ?? computer.data;
  const signIn = c?.signIns[0];
  const busy = !!signIn && ['preparing', 'open', 'checking'].includes(signIn.state);
  // Nothing on the server's side of a sign-in is said to the page by itself.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void api.computer().then(setNow, () => {}), 1_000);
    return () => clearInterval(t);
  }, [busy]);
  if (!c || !options.data)
    return computer.error || options.error ? null : <Skeleton shape="list" rows={2} />;

  const cloud = c.available && c.allowed !== 'no';
  const claude = options.data.ais.find((a) => a.answers && a.provider === 'claude-code');
  const signedIn = signIn?.state === 'done';
  // The step the server is at. Only it knows when the next one begins.
  const step =
    signIn?.state === 'preparing' ? 'Starting' : signIn?.state === 'checking' ? 'Checking' : '';
  return (
    <>
      <Section title="Your AIs">
        <List>
          {cloud && (
            <Row
              name="Claude"
              ai={{ provider: 'claude-code' }}
              note={step || (claude ? usageNotes(claude.usage) : '')}
              standing={
                step
                  ? 'working'
                  : signIn?.state === 'none' && signIn.problem
                    ? 'failed'
                    : limited(claude)
              }
              button={signedIn ? 'Connected' : 'Sign in'}
              open={open || busy}
              onToggle={() => setOpen(!open)}
            >
              <SignIn c={c} onChange={setNow} />
            </Row>
          )}
          {byApp && app ? (
            <AppAis app={app} ais={options.data.ais} reload={options.reload} Row={Row} />
          ) : byApp && !cloud ? (
            app === null && <InBrowser ais={options.data.ais} Row={Row} />
          ) : (
            <OwnAis
              Row={Row}
              Copyable={Copyable}
              ais={options.data.ais}
              without={cloud ? 'claude' : undefined}
            />
          )}
        </List>
      </Section>
      {c.available && session?.role === 'owner' && <TeamComputers Row={Row} />}
    </>
  );
}

/** The AIs of a person's own computer: how much is left of each, or the one command that adds it. */
export function OwnAis({
  Row,
  Copyable,
  ais,
  without,
}: Parts & { ais: ChatAi[]; without?: string | undefined }) {
  const [open, setOpen] = useState<string | null>(null);
  return OWN_AIS.filter((x) => x.add !== without).map((x) => {
    const ai = ais.find(
      (a) => a.answers && a.provider === x.provider && (!x.app || a.app === x.app),
    );
    if (!ai && x.app && NOT_OFFERED.includes(x.app)) return null;
    if (ai && !ai.out)
      return (
        <Row
          key={x.add}
          name={x.name}
          ai={x}
          note={usageNotes(ai.usage) || 'Connected'}
          standing={limited(ai)}
        />
      );
    return (
      <Row
        key={x.add}
        name={x.name}
        ai={x}
        {...(ai ? { note: 'Signed out', standing: 'needs' as const } : {})}
        button={ai ? 'Sign in' : 'Add'}
        open={open === x.add}
        onToggle={() => setOpen(open === x.add ? null : x.add)}
      >
        <Copyable text={`pnpm ycs add ${x.add}`} />
        <p className="text-muted">Run this in the Agentycs folder on your computer.</p>
      </Row>
    );
  });
}

function SignIn({ c, onChange }: { c: Computer; onChange: (c: Computer) => void }) {
  const s = c.signIns[0]!;
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [state, pending] = usePending();
  const run = (what: () => Promise<Computer>) => {
    setError(null);
    return pending(
      async () => onChange(await what()),
      (e) => setError(e.message),
    );
  };
  const problem = error ?? signInProblem(s.problem);
  return (
    <>
      {s.state === 'none' && (
        <>
          {c.allowed === 'only_me' && (
            <p className="text-muted">Turned on for you only, not for your team.</p>
          )}
          <Button
            variant="primary"
            state={state}
            pendingLabel="Starting…"
            onClick={() =>
              void run(() => api.signInOnComputer({ onlyMe: c.allowed === 'only_me' }))
            }
          >
            {s.problem ? 'Try again' : 'Continue'}
          </Button>
        </>
      )}
      {s.state === 'open' && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.sendSignInCode({ code: code.trim() })).then(
              (ok) => ok && setCode(''),
            );
          }}
        >
          <a
            href={s.url}
            target="_blank"
            rel="noreferrer"
            className="inline-block text-fg underline"
          >
            Open Claude
          </a>
          <div className="flex gap-2">
            <Input
              aria-label="Code from Claude"
              placeholder="Paste the code"
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button
              type="submit"
              variant="primary"
              state={state}
              pendingLabel="Signing in…"
              disabled={!code.trim()}
            >
              Sign in
            </Button>
          </div>
        </form>
      )}
      {problem && (
        <p role="alert" className="break-words text-bad">
          {problem}
        </p>
      )}
      {c.state !== 'none' && (s.state === 'none' || s.state === 'done') && (
        <Remove onDone={onChange} />
      )}
    </>
  );
}

/** Asks once more, and names the chats whose changes would be lost. */
function Remove({ onDone }: { onDone: (c: Computer) => void }) {
  const [sure, setSure] = useState(false);
  const [chats, setChats] = useState<Array<{ id: string; title: string }>>();
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  // Deleting waits for the server.
  const remove = () =>
    run(
      async () => onDone(await api.removeComputer(!!chats)),
      (e) => {
        const kept = e instanceof YcsApiError && (e.details as { chats?: typeof chats })?.chats;
        if (kept) setChats(kept);
        else setError(e.message);
      },
    );
  return (
    <div className="space-y-3">
      {sure && (
        <p>
          {chats
            ? 'These chats have changes that are only on this computer. They will be lost:'
            : 'Everything on your cloud computer is deleted, with its sign-in.'}
        </p>
      )}
      {chats && (
        <ul className="space-y-1">
          {chats.map((x) => (
            <li key={x.id}>
              <Link href={`/chats/${x.id}`} className="break-words underline">
                {x.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="danger"
          state={state}
          pendingLabel="Removing…"
          onClick={() => (sure ? void remove() : setSure(true))}
        >
          {chats ? 'Remove anyway' : sure ? 'Yes, remove' : 'Remove'}
        </Button>
        {sure && (
          <Button
            size="sm"
            onClick={() => {
              setSure(false);
              setChats(undefined);
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

function TeamComputers({ Row }: Pick<Parts, 'Row'>) {
  const { me, developers } = useIdentity();
  const list = useResource('computers', () => api.teamComputers());
  const others = list.data?.filter((c) => c.developerId !== me?.id) ?? [];
  if (!others.length) return null;
  return (
    <Section title="Cloud computers">
      <List>
        {others.map((c) => (
          <Row
            key={c.developerId}
            name={developers.find((d) => d.id === c.developerId)?.displayName ?? 'Teammate'}
            note={computerNote(c.state, c.chat)}
          />
        ))}
      </List>
    </Section>
  );
}
