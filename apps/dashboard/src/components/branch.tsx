'use client';

import type { ChatBranch, ChatChanges, OwnerLook, PushProblem } from '@ycs/protocol';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { changed } from '@/lib/chats';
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

/** Which of the owner's paths the changes touch, and whether the owner said yes. */
export function lookNote(l: OwnerLook): string {
  const n = l.paths.length + (l.more ?? 0);
  const what = `${l.paths.slice(0, 3).join(', ')}${n > 3 ? ` and ${n - 3} more` : ''}`;
  return l.state === 'approved'
    ? `${l.by ?? 'The owner'} said yes to the changes in ${what}.`
    : `Changes ${what}, which the owner looks at first.`;
}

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
  ownerLook: look,
  owner,
  me,
  onChange,
}: {
  /** Its changes touch a path that the owner of the organization looks at. */
  ownerLook?: OwnerLook | undefined;
  /** Set for an owner who reads somebody else's chat: they can say yes. */
  owner?: string | undefined;
  chatId: string;
  changes: ChatChanges;
  draft?: boolean;
  branch: ChatBranch;
  /** Set for the person whose chat it is. */
  me: string | undefined;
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
    (b.state === 'ask' && me && warned ? 'Everyone can see this repository.' : null) ??
    (look ? lookNote(look) : null);
  const waits = look?.state === 'waiting';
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
          !waits &&
          button('Create PR', 'Creating PR…', (as) => api.openPullRequest(chatId, { as }))}
        {b.canOpen && waits && me && (
          <span className="ml-auto text-muted">Create PR waits for the owner’s yes</span>
        )}
        {waits && owner && (
          <ActionButton
            className="ml-auto"
            pendingLabel="…"
            action={() =>
              api.approveOwnerLook(chatId, { as: { kind: 'human', id: owner } }).then(onChange)
            }
            onFail={(e) => setError(e.message)}
          >
            Yes
          </ActionButton>
        )}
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
