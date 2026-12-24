'use client';

import type { ChatBranch, ChatChanges, PushProblem } from '@ycs/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from './ui';

const PROBLEMS: Record<PushProblem, string> = {
  unreachable: 'Could not reach GitHub.',
  refused: 'A rule of this repository refused the push.',
  workflows: 'Agentycs may not change GitHub workflows.',
  conflict: 'Somebody else changed the same lines on this branch.',
  access: 'You may no longer push to this repository.',
  app: 'Agentycs may not write to this repository. Accept its rights on GitHub.',
  other_repository: 'The folder on that computer is another repository.',
  unpublished: 'Commits of yours that are not on GitHub would go with it.',
};

export function Changes({
  changes: c,
  draft,
  children,
}: {
  changes: ChatChanges;
  draft?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-4 py-1.5 text-[13px]">
      <span className="shrink-0 font-medium">
        {draft && 'Draft saved, '}
        {c.files} {c.files === 1 ? 'file' : 'files'} changed
      </span>
      <span className="shrink-0 tabular-nums">
        <span className="text-ok">+{c.added}</span> <span className="text-bad">−{c.removed}</span>
      </span>
      {children ??
        (c.branch && (
          <span
            title={`On this branch, on the computer that did the work: ${c.branch}`}
            className="ml-auto min-w-0 truncate font-mono text-xs text-muted"
          >
            {c.branch}
          </span>
        ))}
    </div>
  );
}

/** The newest changes of a chat, and the one thing to do with them. */
export function BranchChanges({
  chatId,
  changes,
  draft,
  branch: b,
  me,
  onChange,
}: {
  chatId: string;
  changes: ChatChanges;
  draft?: boolean;
  branch: ChatBranch;
  /** Set for the person whose chat it is. */
  me: string | undefined;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pr = b.pullRequest;
  const undecided = !!pr && pr.state !== 'merged';
  useEffect(() => {
    if (!undecided) return;
    // It is merged on GitHub, so coming back from there is when it changes.
    const ask = () => void api.refreshPullRequest(chatId).catch(() => {});
    ask();
    window.addEventListener('focus', ask);
    return () => window.removeEventListener('focus', ask);
  }, [undecided, chatId]);

  const act = async (what: (as: { kind: 'human'; id: string }) => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what({ kind: 'human', id: me! });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const button = (label: string, what: Parameters<typeof act>[0]) =>
    me && (
      <Button className="ml-auto" disabled={busy} onClick={() => void act(what)}>
        {label}
      </Button>
    );
  const note =
    error ??
    (b.state === 'failed' ? PROBLEMS[b.problem ?? 'unreachable'] : null) ??
    (b.state === 'ask' && me ? 'Everyone can see this repository.' : null);
  return (
    <div>
      <Changes changes={changes} {...(draft ? { draft } : {})}>
        {b.state === 'failed' &&
          (b.problem === 'unpublished'
            ? button('Push all', (as) => api.pushChat(chatId, { as, unpublished: true }))
            : button('Push again', (as) => api.pushChat(chatId, { as })))}
        {b.state === 'ask' && button('Push', (as) => api.pushChat(chatId, { as, everyone: true }))}
        {b.canOpen && button('Create PR', (as) => api.openPullRequest(chatId, { as }))}
        {b.state === 'pushed' && !b.canOpen && pr && (
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            className="ml-auto underline hover:text-fg"
          >
            PR #{pr.number} {pr.state}
          </a>
        )}
      </Changes>
      {note && (
        <p role={error ? 'alert' : undefined} className="mt-2 text-[13px] break-words text-warn">
          {note}
        </p>
      )}
    </div>
  );
}
