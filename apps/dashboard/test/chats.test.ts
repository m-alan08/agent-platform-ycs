import type { AgentUsage, ChatEntry } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { blocksOf } from '../src/lib/blocks';
import { newTeammates, stateLine, usageNote } from '../src/lib/chats';

const usage = (u: Partial<AgentUsage>) =>
  ({ state: 'ok', usedPercent: null, resetsAt: null, ...u }) as AgentUsage;

describe('what is left', () => {
  it('is said in a few words, or not at all', () => {
    expect(usageNote(null)).toBe('');
    expect(usageNote(usage({}))).toBe('');
    expect(usageNote(usage({ usedPercent: 38 }))).toBe('62% left');
    expect(usageNote(usage({ state: 'limited' }))).toBe('at its limit');
    expect(usageNote(usage({ state: 'limited', resetsAt: new Date().toISOString() }))).toMatch(
      /^back /,
    );
  });
});

describe('the state of a chat', () => {
  const status = { agentId: null, agentName: 'Claude', until: null, reason: null };
  it('is one sentence, and nothing once it is answered', () => {
    expect(stateLine({ ...status, state: 'working' })).toBe('Claude is working');
    expect(stateLine({ ...status, state: 'limited' })).toBe(
      'Claude reached its limit. It continues when the limit resets.',
    );
    expect(stateLine({ ...status, state: 'done' })).toBeNull();
  });
});

it('a teammate’s work is mentioned once', () => {
  const t = (chatId: string) => ({ chatId, title: chatId, ownerName: 'Sam' });
  const m = (teammates: ReturnType<typeof t>[]) =>
    ({ type: 'message', teammates }) as unknown as ChatEntry;
  const entries = [m([t('a')]), m([t('a'), t('b')])];
  expect(newTeammates(entries, 0)).toEqual([t('a')]);
  expect(newTeammates(entries, 1)).toEqual([t('b')]);
});

describe('an answer', () => {
  it('is split into paragraphs, lists, headings and code', () => {
    expect(blocksOf('# Done\nOne\ntwo\n\n- a\n  more\n- b\n\n2. c\n```ts\n- x\n```\nend')).toEqual([
      { type: 'heading', text: 'Done' },
      { type: 'text', text: 'One\ntwo' },
      { type: 'list', start: null, items: ['a\nmore', 'b'] },
      { type: 'list', start: 2, items: ['c'] },
      { type: 'code', text: '- x' },
      { type: 'text', text: 'end' },
    ]);
  });
  it('shows code that never ends', () => {
    expect(blocksOf('```\nx')).toEqual([{ type: 'code', text: 'x' }]);
    expect(blocksOf('')).toEqual([]);
  });
});
