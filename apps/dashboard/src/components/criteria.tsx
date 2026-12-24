'use client';

import { Field } from '@/components/field';
import type { Task } from '@ycs/protocol';
import { parseCriteriaText } from '@ycs/protocol';
import { useState } from 'react';
import { ActionButton, Button, Label, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';

const MAX = 20;
const MAX_LEN = 280;

/** Problems that the server would reject, shown before submitting. */
export function criteriaProblems(items: string[]): string | null {
  if (items.length > MAX) return `At most ${MAX} criteria (${items.length} given).`;
  const long = items.findIndex((c) => c.length > MAX_LEN);
  if (long >= 0) return `Criterion ${long + 1} is longer than ${MAX_LEN} characters.`;
  return null;
}

/** One criterion per line, with a preview of exactly what will be stored. */
export function CriteriaInput({
  value,
  onChange,
  id = 'criteria',
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  const items = parseCriteriaText(value);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Done when (one per line)</Label>
      <Field value={value} check={false} problem={(v) => criteriaProblems(parseCriteriaText(v))}>
        {(f) => (
          <Textarea
            {...f}
            // The visible label above points here.
            id={id}
            aria-label="Acceptance criteria"
            rows={Math.min(8, Math.max(3, items.length + 1))}
            placeholder={'All tests pass\nOnly src/pricing.js changes'}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
      <p className="text-2xs text-faint" aria-live="polite" data-testid="criteria-preview">
        {items.length === 0 ? '' : `${items.length} ${items.length === 1 ? 'item' : 'items'}`}
        {items.length === 1 && /\s\|\s/.test(items[0]!) ? '. Put each one on its own line.' : ''}
      </p>
    </div>
  );
}

/** The task's criteria, editable by a person. */
export function AcceptanceCriteria({ task }: { task: Task }) {
  const { me } = useIdentity();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const items = task.acceptanceCriteria ?? [];
  if (!editing)
    return (
      <div>
        {items.length ? (
          <ol
            className="list-decimal space-y-0.5 pl-5 text-[13px]"
            aria-label="Acceptance criteria"
          >
            {items.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ol>
        ) : (
          <p className="text-xs text-muted">Not set</p>
        )}
        {me && (
          <Button
            size="sm"
            variant="ghost"
            className="mt-1"
            onClick={() => {
              setText(items.join('\n'));
              setEditing(true);
            }}
          >
            Edit
          </Button>
        )}
      </div>
    );
  const parsed = parseCriteriaText(text);
  return (
    <div className="space-y-1.5">
      <CriteriaInput value={text} onChange={setText} id={`criteria-${task.id}`} />
      <div className="flex items-center gap-2">
        <ActionButton
          size="sm"
          disabled={!!criteriaProblems(parsed)}
          pendingLabel="Saving…"
          doneLabel="Saved"
          onFail={(e) => setError(e.message)}
          action={async () => {
            setError(null);
            await api.updateTask(task.id, {
              as: { kind: 'human', id: me!.id },
              acceptanceCriteria: parsed,
              via: 'dashboard',
            });
            setEditing(false);
          }}
        >
          Save
        </ActionButton>
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
        {error && <span className="text-xs text-bad">{error}</span>}
      </div>
    </div>
  );
}
