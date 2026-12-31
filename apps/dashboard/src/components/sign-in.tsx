'use client';

import type { GithubRepo, GithubRepos } from '@ycs/protocol';
import { YcsApiError } from '@ycs/client';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { theApp } from '@/lib/desktop';
import { useResource } from '@/lib/live';
import { backTo, isChannelPath } from '@/lib/people';
import { startSignIn } from '@/lib/signin';
import { Landing } from './landing/landing';
import { foundersSee } from './organizations';
import { Skeleton } from './skeleton';
import { Button, Select, usePending } from './ui';

export const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-xs text-bad">
    {children}
  </p>
);

export function Centered({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-4 py-16 text-center">
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {children}
    </div>
  );
}

/** One page with one button, and after it the one step that is still missing. `front`: for strangers. */
export function SignIn(p: { url: string; arrived: boolean; front: boolean }) {
  // Answers somebody who is signed in but in no organization yet.
  const list = useResource('github-repos', () => api.githubRepos());
  const refused = list.error instanceof YcsApiError && list.error.status === 401;
  if (p.front && !(list.data && !refused)) return list.loading ? null : <Landing />;
  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4">
      {list.data && !refused ? (
        <FirstStep list={list.data} url={p.url} />
      ) : list.loading && !list.data ? (
        <Skeleton shape="form" />
      ) : (
        <WithGithub {...p} />
      )}
    </main>
  );
}

/** Whoever followed a link to a channel comes back to it. */
const signInFrom = (url: string) =>
  startSignIn(url, backTo(window.location.pathname, window.location.search));

function WithGithub({ url, arrived }: { url: string; arrived: boolean }) {
  return (
    <Centered title="Agentycs">
      <p className="text-ui text-muted">{foundersSee(null)}</p>
      <Button variant="primary" onClick={() => signInFrom(url)}>
        Continue with GitHub
      </Button>
      {arrived && (
        <Problem>
          Your browser did not keep the sign-in. The addresses of this page and of the server have
          to belong to the same site.
        </Problem>
      )}
    </Centered>
  );
}

function FirstStep({ list, url }: { list: GithubRepos; url: string }) {
  const { repos, installUrl, missing } = list;
  const own = repos.filter((r) => r.admin && !r.connected);
  const again = () => signInFrom(url);
  const toChannel = isChannelPath(usePathname());
  const [away, setAway] = useState(false);
  const install = () => {
    // The app opens it in the browser and stays here.
    if (theApp()) setAway(true);
    window.location.assign(installUrl);
  };
  // Signing in joins every connected repository it can, so this one has moved to another account.
  const moved = repos.length > 0 && repos.every((r) => r.connected);
  // They came by a link. A repository of their own would not lead them there.
  if (toChannel && !moved)
    return (
      <Step
        title="Almost there"
        text="You need push access to this channel’s repository on GitHub. Ask whoever sent you the link."
        button="Check again"
        onClick={again}
      />
    );
  if (own.length) return <ConnectRepository repos={own} installUrl={installUrl} />;
  if (repos[0])
    return (
      <Step
        title="Almost there"
        text={
          moved
            ? `Ask the founder of ${repos[0].fullName} on Agentycs to invite you.`
            : `Ask an admin of ${repos.find((r) => !r.connected)!.fullName} to connect it.`
        }
        button="Check again"
        onClick={again}
      />
    );
  return missing === 'push' ? (
    <Step
      title="Almost there"
      text="You need push access to a repository. Ask your team for it."
      button="Check again"
      onClick={again}
    />
  ) : (
    <Step
      title="Choose your repositories"
      text="Agentycs sees only the repositories you pick on GitHub."
      button={away ? 'Done' : 'Continue on GitHub'}
      onClick={away ? again : install}
    />
  );
}

function Step(p: { title: string; text: string; button: string; onClick: () => void }) {
  return (
    <Centered title={p.title}>
      <p className="max-w-full text-ui break-words text-muted">{p.text}</p>
      <Button variant="primary" onClick={p.onClick}>
        {p.button}
      </Button>
    </Centered>
  );
}

function ConnectRepository({ repos, installUrl }: { repos: GithubRepo[]; installUrl: string }) {
  const [id, setId] = useState(repos[0]!.id);
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  const repo = repos.find((r) => r.id === id) ?? repos[0]!;
  return (
    <Centered title="Connect a repository">
      {repos.length > 1 ? (
        <Select
          aria-label="Repository"
          value={repo.id}
          disabled={state !== 'idle'}
          onChange={(e) => setId(Number(e.target.value))}
        >
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.fullName}
            </option>
          ))}
        </Select>
      ) : (
        <p className="max-w-full text-ui font-medium break-words">{repo.fullName}</p>
      )}
      <p className="text-ui text-muted">
        Everyone who can push joins. {foundersSee(repo.founders.length ? repo.founders : ['You'])}
      </p>
      <Button
        variant="primary"
        state={state}
        pendingLabel="Connecting…"
        doneLabel="Connected"
        onClick={() => {
          setError(null);
          void run(
            async () => {
              await api.connectRepo({ repoId: repo.id });
              window.location.assign('/');
            },
            (e) => setError(e.message),
          );
        }}
      >
        Connect
      </Button>
      <a href={installUrl} className="text-xs text-muted underline" rel="noreferrer">
        Other repositories
      </a>
      {error && <Problem>{error}</Problem>}
    </Centered>
  );
}
