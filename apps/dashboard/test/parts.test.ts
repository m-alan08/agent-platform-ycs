import { describe, expect, it } from 'vitest';
import type { ChatPart, ChatParts, PartOf } from '@ycs/protocol';
import { answerText, applyParts, complete, nested } from '../src/lib/parts';

const at = '2026-12-25T00:00:00.000Z';
const text = (id: string, t: string, parent?: string): ChatPart => ({
  ...{ id, kind: 'text', text: t, at },
  ...(parent ? { parent } : {}),
});
const one: ChatParts = { runs: { r: { rev: 1, parts: [text('a', 'Hel')] } } };

describe('the parts of an answer', () => {
  it('grow in place, and new ones come below', () => {
    const next = applyParts(one, {
      runId: 'r',
      rev: 2,
      changes: [{ append: { id: 'a', field: 'text', text: 'lo' } }, { set: text('b', 'Two') }],
    })!;
    expect(next.runs.r).toEqual({ rev: 2, parts: [text('a', 'Hello'), text('b', 'Two')] });
    expect(one.runs.r!.parts).toEqual([text('a', 'Hel')]); // the one before is not changed
  });
  it('are read anew when a change was missed, and one that is known does nothing', () => {
    const change = [{ append: { id: 'a', field: 'text' as const, text: 'x' } }];
    expect(applyParts(one, { runId: 'r', rev: 3, changes: change })).toBeNull();
    expect(applyParts(one, { runId: 'r', rev: 1, changes: change })).toBe(one);
    expect(applyParts(one, { runId: 'new', rev: 1, changes: change })).toBeNull();
    expect(applyParts(one, { runId: 'new', rev: 1, changes: [{ set: text('x', 'X') }] })).toEqual({
      runs: { ...one.runs, new: { rev: 1, parts: [text('x', 'X')] } },
    });
  });
  it('stand under the tool of their helper', () => {
    const { top, under } = nested([
      text('t', ''),
      text('h', 'by the helper', 't'),
      text('o', '', 'gone'),
    ]);
    expect(top.map((p) => p.id)).toEqual(['t', 'o']);
    expect(under.get('t')!.map((p) => p.id)).toEqual(['h']);
  });
});

describe('a question', () => {
  const ask: PartOf<'ask'> = {
    ...{ id: 'q', kind: 'ask', about: 'choice', title: 'Which?', state: 'answered', at },
    questions: [{ id: 'c', text: 'Which?', choices: [{ id: 'o0', label: 'Red' }], other: true }],
    options: [{ id: 'no', label: 'Deny', kind: 'no' }],
  };
  it('is ready once everything that is needed is there', () => {
    expect(complete(ask.questions, {})).toBe(false);
    expect(complete(ask.questions, { c: [' '] })).toBe(false);
    expect(complete(ask.questions, { c: ['o0'] })).toBe(true);
    expect(complete([{ id: 'x', text: '', optional: true }], {})).toBe(true);
    expect(complete(undefined, undefined)).toBe(true);
  });
  it('says what was answered', () => {
    expect(answerText({ ...ask, state: 'open' })).toBeNull();
    expect(answerText({ ...ask, state: 'closed' })).toBe('Not answered');
    expect(answerText({ ...ask, answer: { answers: { c: ['o0', 'my own'] } } })).toBe(
      'Red, my own',
    );
    expect(answerText({ ...ask, answer: { option: 'no', note: 'later' } })).toBe('Deny: later');
  });
});
