import type { CoordinationSignal, SummaryItem } from '@ycs/protocol';
import { CoordinationSignal as Schema } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { KIND_ORDER, attention, mostUrgentFirst } from '../src/lib/signals';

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

describe('attention', () => {
  const item = (id: string, severity: string, rest = {}) =>
    ({
      id,
      kind: 'blocked',
      severity,
      title: id,
      why: 'why',
      responsible: null,
      ...rest,
    }) as unknown as SummaryItem;
  const about = (kind: string, severity: string, type: string, id: string) =>
    ({ ...sig(kind, severity), title: kind, detail: 'why', subjects: [{ type, id }] }) as never;

  it('says a thing once when the summary and a signal are about the same record', () => {
    const { now } = attention(
      [item('a', 'warning', { kind: 'overlap', taskId: 'tsk_1' })],
      [
        about('scope_overlap', 'warning', 'task', 'tsk_1'),
        about('scope_overlap', 'action', 'task', 'tsk_2'),
      ],
    );
    expect(now.map((r) => r.id)).toEqual(['scope_overlap', 'a']);
  });

  it('keeps a signal that says something else about the same record', () => {
    const { now } = attention(
      [item('a', 'info', { kind: 'unowned', taskId: 'tsk_1' })],
      [
        about('scope_conflict', 'action', 'task', 'tsk_1'),
        about('file_overlap', 'warning', 'task', 'tsk_1'),
      ],
    );
    expect(now.map((r) => r.id)).toEqual(['scope_conflict', 'file_overlap']);
  });

  it('never hides one of several items about the same task', () => {
    const { now } = attention(
      [item('a', 'action', { taskId: 'tsk_1' }), item('b', 'warning', { taskId: 'tsk_1' })],
      [],
    );
    expect(now.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('keeps what can wait apart, and leads to the page where somebody can act', () => {
    const { now, later } = attention(
      [
        item('run', 'action', { kind: 'run_approval', taskId: 'tsk_1' }),
        item('review', 'warning', { taskId: 'tsk_1', reviewId: 'rev_1' }),
        item('later', 'info', { taskId: 'tsk_2' }),
      ],
      [],
    );
    expect(now.map((r) => r.href)).toEqual(['/runs', '/reviews?id=rev_1']);
    expect(later.map((r) => r.href)).toEqual(['/tasks?id=tsk_2']);
  });
});
