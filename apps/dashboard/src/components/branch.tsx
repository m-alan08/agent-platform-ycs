'use client';

import type { ChatBranch, ChatChanges, PushProblem } from '@ycs/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { changed } from '@/lib/chats';
import { prLine, prNeeds } from '@/lib/needs';
import { ActionButton, Button, usePending } from './ui';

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
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-4 py-1.5 text-ui">
      <span className="shrink-0 font-medium">
        {draft && 'Draft saved, '}
        {changed(c)}
      </span>
      {c.deleted !== c.files && (
        <span className="shrink-0 tabular-nums">
          <span className="text-ok">+{c.added}</span> <span className="text-bad">−{c.removed}</span>
        </span>
      )}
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
  keepGreen,
  onChange,
}: {
  chatId: string;
  changes: ChatChanges;
  draft?: boolean;
  branch: ChatBranch;
  /** Set for the person whose chat it is. */
  me: string | undefined;
  /** Its person has the server ask the AI by itself. */
  keepGreen?: boolean | undefined;
  onChange: () => void;
}) {
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  // Said once "Push" is clicked. The next click pushes.
  const [warned, setWarned] = useState(false);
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

  const button = (
    label: string,
    pendingLabel: string,
    what: (as: { kind: 'human'; id: string }) => Promise<unknown>,
    first?: () => void,
  ) =>
    me && (
      <Button
        className="ml-auto"
        state={state}
        pendingLabel={pendingLabel}
        onClick={(e) => {
          if (first) return first();
          // The second half of a double click has not read anything.
          if (b.state === 'ask' && e.detail > 1) return;
          setError(null);
          void run(
            async () => {
              await what({ kind: 'human', id: me });
              onChange();
            },
            (e) => setError(e.message),
          );
        }}
      >
        {label}
      </Button>
    );
  const note =
    error ??
    (b.state === 'failed' ? PROBLEMS[b.problem ?? 'unreachable'] : null) ??
    (b.state === 'ask' && me && warned ? 'Everyone can see this repository.' : null);
  return (
    <div>
      <Changes changes={changes} {...(draft ? { draft } : {})}>
        {b.state === 'failed' &&
          (b.problem === 'unpublished'
            ? button('Push all', 'Pushing…', (as) =>
                api.pushChat(chatId, { as, unpublished: true }),
              )
            : button('Push again', 'Pushing…', (as) => api.pushChat(chatId, { as })))}
        {b.state === 'ask' &&
          button(
            'Push',
            'Pushing…',
            (as) => api.pushChat(chatId, { as, everyone: true }),
            warned ? undefined : () => setWarned(true),
          )}
        {b.canOpen &&
          button('Create PR', 'Creating PR…', (as) => api.openPullRequest(chatId, { as }))}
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
      {pr?.state === 'open' && (me || prLine(pr)) && (
        <div className="mt-2 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 px-4 text-xs text-muted">
          {prLine(pr) && (
            <span data-pr-line className={prNeeds(pr) ? 'text-warn' : undefined}>
              {prLine(pr)}
            </span>
          )}
          {me && prNeeds(pr) && (
            <ActionButton
              size="xs"
              variant="soft"
              pendingLabel="Sending…"
              action={() => {
                setError(null);
                return api.fixPullRequest(chatId, { as: { kind: 'human', id: me } }).then(onChange);
              }}
              onFail={(e) => setError(e.message)}
            >
              Fix
            </ActionButton>
          )}
          {me && (
            <label
              title="Its AI is asked by itself to fix failing checks, review comments and conflicts, at most twice for a pull request. That uses your plan. Nothing is merged or approved."
              className="ml-auto flex cursor-pointer items-center gap-1.5"
            >
              <input
                type="checkbox"
                checked={!!keepGreen}
                onChange={(e) => {
                  setError(null);
                  void api
                    .updateChat(chatId, {
                      as: { kind: 'human', id: me },
                      keepGreen: e.target.checked,
                    })
                    .then(onChange, (x: Error) => setError(x.message));
                }}
              />
              Keep this pull request green
            </label>
          )}
        </div>
      )}
      {note && (
        <p
          role={error || b.state === 'ask' ? 'alert' : undefined}
          className="mt-2 text-ui break-words text-warn"
        >
          {note}
        </p>
      )}
    </div>
  );
}
