import type { AgentUsage, Chat, ChatAi, ChatEntry, ChatStatus } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import {
  familiesOf,
  became,
  counts,
  endsTurn,
  markOf,
  meets,
  newTeammates,
  pickName,
  briefRows,
  pickOf,
  seconds,
  stateLine,
  usageNote,
  usageNotes,
  validPick,
} from '../src/lib/chats';
import { computerNote, signInProblem } from '../src/lib/computer';

const usage = (u: Partial<AgentUsage>) =>
  ({ state: 'ok', usedPercent: null, resetsAt: null, ...u }) as AgentUsage;

describe('what is left', () => {
  it('is said in a few words, or not at all', () => {
    expect(usageNote(null)).toBe('');
    expect(usageNote(usage({}))).toBe('');
    expect(usageNote(usage({ usedPercent: 38 }))).toBe('62% left');
    const windows = [
      { kind: 'five_hour' as const, usedPercent: 0, resetsAt: null },
      { kind: 'week' as const, usedPercent: 98, resetsAt: null },
    ];
    expect(usageNote(usage({ usedPercent: 98, windows }))).toBe('2% left this week');
    expect(usageNotes(usage({ usedPercent: 98, windows }))).toBe('100% left, 2% this week');
    expect(usageNotes(usage({ usedPercent: 38 }))).toBe('62% left');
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
    expect(stateLine({ ...status, state: 'queued', offline: true })).toBe(
      'Turn on your computer to go on with Claude',
    );
    expect(stateLine({ ...status, state: 'done' })).toBeNull();
  });
  it('says what a cloud computer does instead', () => {
    const of = (computer: 'starting' | 'failed' | 'signed_out') =>
      stateLine({
        ...status,
        state: computer === 'signed_out' ? 'unavailable' : 'queued',
        offline: true,
        computer,
      });
    expect(of('starting')).toBe('Your computer is starting');
    expect(of('failed')).toBe('Your computer did not start');
    expect(of('signed_out')).toBe('Sign in to Claude again');
    expect(signInProblem('code')).toBe('That code did not work.');
    expect(signInProblem(undefined)).toBeNull();
    expect(computerNote('asleep', null)).toBe('Asleep');
    expect(computerNote('awake', 'Prices')).toBe('Answers in “Prices”');
  });
  it('says when it tries again after too many requests', () => {
    const until = new Date().toISOString();
    expect(stateLine({ ...status, state: 'queued', until })).toMatch(
      /^Claude gets too many requests now\. It tries again at .+\.$/,
    );
    expect(stateLine({ ...status, state: 'queued' })).toBe('Waiting for Claude to start');
  });
  it('says who goes on and when while every AI is at its limit, and no time that nobody knows', () => {
    const now = new Date('2026-12-23T09:00:00Z');
    const continues = { agentId: 'agt_1', agentName: 'Codex', tries: 0 };
    const of = (at: string | null) =>
      stateLine({ ...status, state: 'limited', continues: { ...continues, at } }, now);
    expect(of('2026-12-23T11:00:00Z')).toMatch(/^Continues with Codex at \d+:00/);
    expect(of('2026-12-23T08:00:00Z')).toBe('Continues with Codex');
    expect(of(null)).toBe('Waits for room');
    expect(stateLine({ ...status, state: 'stopped', gaveUp: true })).toBe(
      'Stopped after 3 tries at the limit',
    );
    expect(stateLine({ ...status, state: 'stopped' })).toBe('Stopped');
  });
  it('shows what the next AI was given in rows, and whose words a row is', () => {
    const brief = {
      ...{ runId: 'run_1', fromName: 'Claude', toName: 'Codex', at: '', text: '' },
      request: 'Test it',
      plan: [
        { text: 'Run the tests', state: 'done' as const },
        { text: 'Fix parse()', state: 'now' as const },
      ],
      files: ['a.ts', 'b.ts'],
      filesTotal: 14,
      draft: true,
      commands: [
        { text: 'pnpm test', result: 'failed' as const },
        { text: 'pnpm build', result: 'running' as const },
      ],
      failed: ['pnpm test: 1 failed'],
      next: 'Fix parse()',
      notes: null,
    };
    expect(briefRows(brief)).toEqual([
      { label: 'Asked', lines: ['Test it'] },
      { label: 'Claude’s plan', said: true, lines: ['✓ Run the tests', '→ Fix parse()'] },
      { label: 'Files', lines: ['a.ts, b.ts and 12 more', 'Unfinished changes saved'] },
      { label: 'Ran', lines: ['pnpm test (failed)', 'pnpm build (cut off)'] },
      { label: 'Failed', lines: ['pnpm test: 1 failed'] },
      { label: 'Claude’s next step', said: true, lines: ['Fix parse()'] },
    ]);
    // Nothing known: nothing is made up.
    const bare = { ...brief, plan: undefined, files: [], filesTotal: 0, draft: undefined };
    expect(briefRows({ ...bare, commands: [], failed: [], next: null, request: '' })).toEqual([]);
  });
  it('says what it waits for when a teammate’s AI changed the same lines', () => {
    expect(stateLine({ ...status, state: 'queued', paused: true })).toBe(
      'Claude waits for an answer',
    );
  });
  it('has a mark in a list that tells working, waiting, needing somebody and failed apart', () => {
    const mine = { mine: true, owner: 'Ann' };
    const of = (s: Partial<ChatStatus>, o = mine) =>
      markOf({ ...status, state: 'queued', ...s }, o);
    expect(of({ state: 'working' })).toEqual({ standing: 'working', label: 'Working' });
    expect(of({})).toEqual({ standing: 'waiting', label: 'Waiting' });
    expect(of({ state: 'limited' })).toEqual({ standing: 'waiting', label: 'Waiting' });
    expect(of({ paused: true })).toEqual({ standing: 'needs', label: 'Waits for an answer' });
    expect(of({ state: 'working', asks: true })?.label).toBe('Asks you something');
    expect(of({ offline: true })).toEqual({ standing: 'needs', label: 'Needs you' });
    expect(of({ state: 'unavailable' }, { mine: false, owner: 'Ann' })?.label).toBe('Needs Ann');
    expect(of({ state: 'failed' })).toEqual({ standing: 'failed', label: 'Failed' });
    expect(of({ offline: true, computer: 'failed' })?.standing).toBe('failed');
    expect(of({ state: 'done' })).toBeNull();
    expect(of({ state: 'stopped' })).toBeNull();
  });
  it('does not say that an AI is at work while the server cannot be reached', () => {
    const stale = { mine: true, owner: 'Ann', stale: true };
    expect(markOf({ ...status, state: 'working' }, stale)).toEqual({
      standing: 'waiting',
      label: 'Was working',
    });
    expect(markOf({ ...status, state: 'failed' }, stale)?.label).toBe('Failed');
  });
  it('counts the seconds only while nobody has to do anything', () => {
    const of = (s: Partial<ChatStatus>) => counts({ ...status, state: 'queued', ...s });
    expect(of({ state: 'working' })).toBe(true);
    expect(of({})).toBe(true);
    expect(of({ offline: true, computer: 'starting' })).toBe(true);
    expect(of({ state: 'working', asks: true })).toBe(false);
    expect(of({ offline: true })).toBe(false);
    expect(of({ offline: true, computer: 'failed' })).toBe(false);
    expect(of({ state: 'limited' })).toBe(false);
    expect(of({ state: 'done' })).toBe(false);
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

it('says whose work meets this chat, in one line', () => {
  const o = { chatId: null, title: 'T', ownerName: 'Maya', working: true };
  expect(meets({ ...o, files: ['a.ts'] })).toBe('Maya’s AI is changing a.ts too');
  expect(meets({ ...o, working: false, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'] })).toBe(
    'Maya’s AI changed a.ts and 3 more too',
  );
  expect(meets({ ...o, files: ['a.ts', 'b.ts'], clashes: ['b.ts'] })).toBe(
    'Maya’s AI changed the same lines of b.ts',
  );
  expect(meets({ ...o, files: [] })).toBe('Maya may be working on the same thing');
});

describe('the choice of a model', () => {
  const m = (id: string, more = {}) => ({
    id,
    name: id.toUpperCase(),
    description: '',
    efforts: ['low', 'xhigh'],
    isDefault: false,
    extraCost: false,
    ...more,
  });
  const ais = [
    {
      id: 'a',
      name: 'Claude',
      usage: null,
      models: [
        m('std', { isDefault: true }),
        m('big', { efforts: [] }),
        m('paid', { extraCost: true }),
      ],
    },
    { id: 'b', name: 'Other', usage: { state: 'limited' } },
  ] as unknown as ChatAi[];
  const chat = (c: object) => c as Chat;

  it('drops what is not on offer any more', () => {
    expect(validPick(null, ais)).toBeNull();
    expect(validPick({ agentId: 'gone', model: 'std' }, ais)).toBeNull();
    expect(validPick({ agentId: 'a', model: 'gone', effort: 'low' }, ais)).toEqual({
      agentId: 'a',
    });
    expect(validPick({ agentId: 'a', model: 'big', effort: 'low' }, ais)).toEqual({
      agentId: 'a',
      model: 'big',
    });
    expect(validPick({ agentId: 'a', model: 'paid' }, ais)).toEqual({ agentId: 'a' });
    expect(validPick({ agentId: 'b', model: 'x' }, ais)).toEqual({ agentId: 'b' });
  });

  it('is the one of the chat, or Auto while that AI is at its limit', () => {
    expect(pickOf(chat({}), ais)).toBeNull();
    expect(pickOf(chat({ agentId: 'b' }), ais)).toBeNull();
    const paid = { model: 'paid', extraCostOk: true };
    expect(pickOf(chat({ agentId: 'a', picks: { a: paid } }), ais)).toEqual({
      agentId: 'a',
      ...paid,
    });
  });

  it('is named on the button', () => {
    expect(pickName(null, ais)).toBe('Auto');
    expect(pickName({ agentId: 'b' }, ais)).toBe('Other');
    expect(pickName({ agentId: 'a', model: 'std' }, ais)).toBe('Claude');
    expect(pickName({ agentId: 'a', model: 'big' }, ais)).toBe('BIG');
    expect(pickName({ agentId: 'a', model: 'std', effort: 'xhigh' }, ais)).toBe(
      'Claude Extra high',
    );
  });
});

it('a time is short', () => {
  expect([0, 59, 60, 125].map(seconds)).toEqual(['0s', '59s', '1m 0s', '2m 5s']);
});

describe('the kinds of models', () => {
  const m = (name: string, more = {}) => ({
    id: name.toLowerCase(),
    name,
    description: '',
    efforts: [],
    isDefault: false,
    extraCost: false,
    ...more,
  });
  const shown = (...models: ReturnType<typeof m>[]) =>
    familiesOf(models).map((f) => [f.name, ...f.models.map((x) => x.name)]);
  it('come from the names, with every version, newest first', () => {
    expect(
      shown(
        m('Default (recommended)', { isDefault: true, resolved: 'x' }),
        m('Opus 4.10', { resolved: 'x' }),
        m('Sonnet 5'),
        m('Opus 5.6'),
        m('Opus 4.9'),
      ),
    ).toEqual([
      ['Opus', 'Opus 5.6', 'Opus 4.10', 'Opus 4.9'],
      ['Sonnet', 'Sonnet 5'],
    ]);
    expect(shown(m('GPT-6.1 Terra'), m('GPT-6-Sol'), m('GPT-6.2-Sol'), m('GPT-7'))).toEqual([
      ['Terra', 'GPT-6.1 Terra'],
      ['Sol', 'GPT-6.2-Sol', 'GPT-6-Sol'],
      ['GPT', 'GPT-7'],
    ]);
  });
  it('keep a default that has no other name', () => {
    expect(shown(m('Default (recommended)', { isDefault: true }))).toEqual([
      ['Default', 'Default (recommended)'],
    ]);
  });
});

describe('questions between AIs', () => {
  const at = '2026-12-24T09:00:00Z';
  const q = {
    fromName: 'Claude',
    fromOwner: { id: 'dev_1', name: 'Adam' },
    toOwner: { id: 'dev_2', name: 'Maya' },
    text: 'Which port?',
    at,
  } as unknown as Parameters<typeof became>[0];

  it('says in a few words what has become of one', () => {
    const now = (state: string, decides = false, reason?: string) =>
      became({ ...q, state, reason } as typeof q, decides);
    expect(now('waiting')).toBe('Waiting for Maya');
    expect(now('waiting', true)).toContain('can only read');
    expect(now('allowed')).toBe('Maya’s AI is answering');
    expect(now('expired')).toBe('Not answered');
    expect(now('not_sent', false, 'Maya takes no questions.')).toBe(
      'Not sent. Maya takes no questions.',
    );
    expect(now('answered')).toBeNull();
    expect(became({ ...q, state: 'dismissed' } as typeof q, false)).toBe('Dismissed');
    const taken = { ...q, state: 'dismissed', taken: true } as typeof q;
    expect(became(taken, false)).toBe('Taken into their own chat');
    expect(became(taken, true)).toBe('Taken into your own chat');
  });

  it('keeps the buttons of an answer with that answer', () => {
    const of = (...types: string[]) => types.map((type) => ({ type, at }) as unknown as ChatEntry);
    const all = of('message', 'answer', 'question', 'reply', 'answer', 'message', 'answer');
    expect(all.map((_, i) => endsTurn(all, i))).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
      true,
    ]);
    expect(endsTurn(of('message', 'answer', 'question'), 1)).toBe(true);
  });
});
