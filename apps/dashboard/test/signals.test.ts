import type { CoordinationSignal } from '@ycs/protocol';
import { CoordinationSignal as Schema } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { KIND_ORDER, mostUrgentFirst } from '../src/lib/signals';

const sig = (kind: string, severity: string) =>
  ({ id: kind, kind, severity }) as unknown as CoordinationSignal;

describe('mostUrgentFirst', () => {
  it('ranks every kind of signal', () => {
    expect([...KIND_ORDER].sort()).toEqual([...Schema.shape.kind.options].sort());
  });

  it('puts severity first, then how directly it blocks someone', () => {
    const sorted = mostUrgentFirst([
      sig('context_gap', 'info'),
      sig('outdated_review', 'warning'),
      sig('blocked_by_dependency', 'warning'),
      sig('scope_conflict', 'action'),
    ]);
    expect(sorted.map((s) => s.kind)).toEqual([
      'scope_conflict',
      'blocked_by_dependency',
      'outdated_review',
      'context_gap',
    ]);
  });

  it('puts a kind it does not know last, not first', () => {
    const sorted = mostUrgentFirst([sig('brand_new', 'warning'), sig('context_gap', 'warning')]);
    expect(sorted.map((s) => s.kind)).toEqual(['context_gap', 'brand_new']);
  });
});
