'use client';

import { lastUsed, preselect, rememberLast } from '@/lib/last';
import { Field } from '@/components/field';
import type { ActorRef, Task } from '@ycs/protocol';
import { parseCriteriaText } from '@ycs/protocol';
import { useState } from 'react';
import { CriteriaInput, criteriaProblems } from '@/components/criteria';
import { useDirectory } from '@/components/directory';
import { Button, Input, Select, Textarea, usePending, LastUsed } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';

export function NewTask({
  projectId,
  onDone,
  defaultAssignee = '',
  lockAssignee = false,
}: {
  projectId: string;
  onDone: (t: Task) => void;
  /** e.g. "agent:agt_…" */
  defaultAssignee?: string;
  lockAssignee?: boolean;
}) {
  const { me } = useIdentity();
  const dir = useDirectory();
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [criteria, setCriteria] = useState('');
  const parsed = parseCriteriaText(criteria);
  const [chosen, setAssignee] = useState<string | null>(null);
  const own = preselect(
    dir.agents.filter((a) => a.agent.developerId === me?.id).map((a) => `agent:${a.agent.id}`),
    lastUsed(me?.id, 'assignee'),
  );
  const assignee = chosen ?? (defaultAssignee || own.value);
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  return (
    <form
      className="space-y-2.5 border-b border-line bg-panel p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!me) return setError('Choose your identity in Settings first.');
        setError(null);
        await run(
          async () => {
            const [k, id] = assignee.split(':');
            const t = await api.createTask({
              project: projectId,
              as: { kind: 'human', id: me.id },
              title: title.trim(),
              ...(desc ? { description: desc } : {}),
              ...(parsed.length ? { acceptanceCriteria: parsed } : {}),
              ...(assignee ? { assignee: { kind: k, id } as ActorRef } : {}),
              via: 'dashboard',
            });
            setTitle('');
            setDesc('');
            setCriteria('');
            rememberLast(me!.id, 'assignee', assignee);
            onDone(t);
          },
          (err) => setError(err.message),
        );
      }}
    >
      <div className={cx('grid gap-2.5', !lockAssignee && 'sm:grid-cols-[1fr_200px]')}>
        <Field value={title} problem={(v) => (v.trim() ? null : 'Say what needs doing')}>
          {(f) => (
            <Input
              {...f}
              aria-label="Task title"
              placeholder="Task title"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          )}
        </Field>
        {!lockAssignee && (
          <Select
            aria-label="Assignee"
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
          >
            <option value="">Unassigned</option>
            {dir.agents.map((a) => (
              <option key={a.agent.id} value={`agent:${a.agent.id}`}>
                {a.agent.displayName}
              </option>
            ))}
            {dir.developers.map((d) => (
              <option key={d.id} value={`human:${d.id}`}>
                {d.displayName}
              </option>
            ))}
          </Select>
        )}
        <LastUsed shown={!lockAssignee && own.last && assignee === own.value} />
      </div>
      <details className="text-xs">
        <summary className="w-fit cursor-pointer text-muted hover:text-fg">Details</summary>
        <div className="mt-2 space-y-2.5">
          <Textarea
            aria-label="Description"
            placeholder="Description"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
          />
          <CriteriaInput value={criteria} onChange={setCriteria} id="new-task-criteria" />
        </div>
      </details>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3">
        <p className="flex-1 text-xs text-faint">
          {assignee && 'This asks for the work. It does not allow risky actions.'}
        </p>
        <Button
          type="submit"
          variant="primary"
          disabled={!title.trim() || !!criteriaProblems(parsed)}
          state={state}
          pendingLabel="Creating…"
          doneLabel="Created"
        >
          Create
        </Button>
      </div>
    </form>
  );
}
