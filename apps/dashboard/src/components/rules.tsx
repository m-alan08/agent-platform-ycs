'use client';

import { type AiMaker, type ProjectRules, AiMaker as Makers, MAKER_NAME } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { Alert } from './knowledge';
import { Button, Fold, Input, usePending } from './ui';

const pathsOf = (text: string) =>
  text
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

/** What the rules cover, said once where they are set. */
const EDGE =
  'Holds for chats here and the pull requests opened from them, not for work in a folder of one’s own or on GitHub itself.';

/**
 * The owner's rules of a project: which AIs are used in it, and paths that wait for the owner
 * before a pull request. Everybody in the project reads them; only the owner changes them.
 */
export function Rules({ projectId }: { projectId: string }) {
  const { auth, session, me } = useIdentity();
  const owner = auth !== 'required' || session?.role === 'owner';
  const res = useResource(`rules:${projectId}`, () => api.projectRules(projectId));
  const rules = res.data;
  if (!rules) return null;
  const any = rules.blockedMakers.length + rules.ownerPaths.length > 0;
  if (!owner)
    return any ? (
      <p className="text-muted">
        {[
          rules.blockedMakers.length &&
            `Not used here: ${rules.blockedMakers.map((m) => MAKER_NAME[m]).join(', ')}.`,
          rules.ownerPaths.length && `The owner looks at: ${rules.ownerPaths.join(', ')}.`,
        ]
          .filter(Boolean)
          .join(' ')}
      </p>
    ) : null;
  return (
    <Fold title="Owner’s rules" count={any ? 1 : 0}>
      <RulesForm
        key={rules.at ?? ''}
        rules={rules}
        onSave={(next) =>
          api
            .setProjectRules(projectId, { as: { kind: 'human', id: me?.id ?? '' }, ...next })
            .then(res.reload)
        }
      />
    </Fold>
  );
}

function RulesForm({
  rules,
  onSave,
}: {
  rules: ProjectRules;
  onSave: (next: Pick<ProjectRules, 'blockedMakers' | 'ownerPaths'>) => Promise<unknown>;
}) {
  const [blocked, setBlocked] = useState<AiMaker[]>(rules.blockedMakers);
  const [paths, setPaths] = useState(rules.ownerPaths.join(', '));
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  const changed =
    blocked.toSorted().join() !== rules.blockedMakers.toSorted().join() ||
    pathsOf(paths).join() !== rules.ownerPaths.join();
  return (
    <form
      className="space-y-3 px-4 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        void run(
          () => onSave({ blockedMakers: blocked, ownerPaths: pathsOf(paths) }),
          (x) => setError(x.message),
        );
      }}
    >
      <fieldset>
        <legend className="mb-1 text-muted">AIs used here</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {Makers.options.map((m) => (
            <label key={m} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={!blocked.includes(m)}
                onChange={(e) =>
                  setBlocked(e.target.checked ? blocked.filter((x) => x !== m) : [...blocked, m])
                }
              />
              {MAKER_NAME[m]}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-1 block text-muted">
          Paths that need your yes before a pull request
        </span>
        <Input
          aria-label="Paths that need your yes"
          placeholder="billing/, .github/, LICENSE"
          autoCapitalize="none"
          value={paths}
          onChange={(e) => setPaths(e.target.value)}
        />
      </label>
      <p className="text-muted">{EDGE}</p>
      <Alert>{error}</Alert>
      {changed && (
        <Button type="submit" size="sm" variant="primary" state={state} pendingLabel="Saving…">
          Save
        </Button>
      )}
    </form>
  );
}
