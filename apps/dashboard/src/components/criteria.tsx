'use client';

import type { Task } from '@ycs/protocol';
import { parseCriteriaText } from '@ycs/protocol';
import { useState } from 'react';
import { Button, Label, Textarea } from '@/components/ui';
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
  const problem = criteriaProblems(items);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Acceptance criteria — one per line</Label>
      <Textarea
        id={id}
        aria-label="Acceptance criteria"
        rows={Math.min(8, Math.max(3, items.length + 1))}
        placeholder={
          'orderTotal(200, 0.0725) returns 215\nAll unit tests pass\nOnly src/pricing.js changes'
        }
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="text-2xs text-faint" aria-live="polite" data-testid="criteria-preview">
        {items.length === 0
          ? 'No criteria.'
          : `Will be stored as ${items.length} ${items.length === 1 ? 'criterion' : 'criteria'}.`}
        {items.length === 1 && /\s\|\s/.test(items[0]!)
          ? ' It contains "|": put each criterion on its own line if you meant several.'
          : ''}
        {problem && <span className="text-bad"> {problem}</span>}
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
          <p className="text-xs text-muted">No acceptance criteria.</p>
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
            Edit criteria
          </Button>
        )}
      </div>
    );
  const parsed = parseCriteriaText(text);
  return (
    <div className="space-y-1.5">
      <CriteriaInput value={text} onChange={setText} id={`criteria-${task.id}`} />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={!!criteriaProblems(parsed)}
          onClick={async () => {
            setError(null);
            try {
              await api.updateTask(task.id, {
                as: { kind: 'human', id: me!.id },
                acceptanceCriteria: parsed,
                via: 'dashboard',
              });
              setEditing(false);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Save criteria
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
        {error && <span className="text-xs text-bad">{error}</span>}
      </div>
    </div>
  );
}
