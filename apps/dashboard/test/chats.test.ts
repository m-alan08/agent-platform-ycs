import type {
  AgentUsage,
  Chat,
  ChatAi,
  ChatEntry,
  ChatReview,
  ChatReviewer,
  ChatStatus,
} from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import {
  asks,
  familiesOf,
  became,
  canEdit,
  canReview,
  cannotRead,
  findingPlace,
  reviewLine,
  reviewsAt,
  counts,
  endsTurn,
  markOf,
  meets,
  newTeammates,
  pickName,
  briefRows,
  pickOf,
  readers,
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
  expect(meets({ ...o, files: [], issue: 12 })).toBe('Maya started a chat on issue #12 too');
  // Once both change the same files, that says more.
  expect(meets({ ...o, files: ['a.ts'], issue: 12 })).toBe('Maya’s AI is changing a.ts too');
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

describe('what another AI read of the changes', () => {
  const entry = (type: string, id: string, at: string) => ({ type, id, at }) as ChatEntry;
  const entries = [
    entry('message', 'm1', '2027-01-01T10:00:00.000Z'),
    entry('answer', 'run1', '2027-01-01T10:01:00.000Z'),
    entry('message', 'm2', '2027-01-01T10:05:00.000Z'),
    entry('answer', 'run2', '2027-01-01T10:06:00.000Z'),
  ];
  const review = (r: Partial<ChatReview>) =>
    ({ id: 'rvw', after: 'run1', reviewerName: 'ChatGPT', state: 'done', ...r }) as ChatReview;

  it('stands below what was there when it came, never above the answer it is about', () => {
    const early = review({ id: 'a', at: '2027-01-01T10:02:00.000Z' });
    const late = review({ id: 'b', at: '2027-01-01T10:05:30.000Z' });
    const wrongClock = review({ id: 'c', at: '2027-01-01T09:00:00.000Z' });
    expect(reviewsAt(entries, [early, late, wrongClock])).toEqual(
      new Map([
        [1, [early, wrongClock]],
        [2, [late]],
      ]),
    );
    // Of an answer that this version of the chat does not have.
    expect(reviewsAt(entries, [review({ after: 'run9' })]).size).toBe(0);
    expect(reviewsAt(entries, undefined).size).toBe(0);
  });

  it('says in one sentence what goes on, and why an AI cannot read now', () => {
    expect(reviewLine(review({}))).toBeNull();
    expect(reviewLine(review({ state: 'waiting' }))).toBe('Waiting for ChatGPT');
    expect(reviewLine(review({ state: 'waiting', offline: true }))).toBe(
      'Turn on your computer for ChatGPT to read them',
    );
    expect(reviewLine(review({ state: 'limited', until: null }))).toBe(
      'ChatGPT reached its limit. It reads them when the limit resets.',
    );
    const ai = (a: Partial<ChatReviewer>) =>
      ({ ready: true, limited: false, until: null, ...a }) as ChatReviewer;
    expect(cannotRead(ai({}))).toBeNull();
    expect(cannotRead(ai({ ready: false, limited: true }))).toBe('Computer off');
    expect(cannotRead(ai({ limited: true }))).toBe('At its limit');
    expect(findingPlace({ severity: 'major', summary: 's', file: 'a.ts', line: 3 })).toBe('a.ts:3');
    expect(findingPlace({ severity: 'major', summary: 's' })).toBeNull();
  });

  it('can be asked for finished changes on a branch, one at a time', () => {
    const answer = (a: object) => ({ type: 'answer', changes: { branch: 'b' }, ...a }) as ChatEntry;
    expect(canReview(answer({}), undefined)).toBe(true);
    expect(canReview(answer({}), [review({})])).toBe(true);
    expect(canReview(answer({}), [review({ state: 'reading' })])).toBe(false);
    expect(canReview(answer({ unfinished: true }), undefined)).toBe(false);
    expect(canReview(answer({ changes: null }), undefined)).toBe(false);
    expect(canReview(entries[0]!, undefined)).toBe(false);
  });
});

describe('who can read a chat, in one line', () => {
  it('is its person, and on a shared server the founder', () => {
    expect(readers('shop', false)).toBe('Only you can read this chat.');
    expect(readers('shop', true)).toBe('Only you and the founder can read this chat.');
  });

  it('names a teammate who was let in, instead of saying "only you"', () => {
    expect(readers('shop', true, 'Bob')).toBe('You, Bob and the founder can read this chat.');
    expect(readers('shop', false, 'Bob')).toBe('You and Bob can read this chat.');
  });
});

describe('who asks, in the row of a question', () => {
  const q = (fromName: string, more: object = {}) =>
    ({
      fromName,
      fromOwner: { id: 'dev_bob', name: 'Bob' },
      toOwner: { id: 'dev_maya', name: 'Maya' },
      ...more,
    }) as unknown as Parameters<typeof asks>[0];

  it('names the AI and its person when an AI asked', () => {
    expect(asks(q('Claude'), true)).toBe('Bob’s Claude asks');
    expect(asks(q('Claude'), false)).toBe('Claude asks Maya');
  });

  it('names the person alone when they asked themselves, as of "who knows" a path', () => {
    expect(asks(q('Bob'), true)).toBe('Bob asks');
    expect(asks(q('Bob'), false)).toBe('Bob asks Maya');
  });
});

describe('canEdit', () => {
  const message = (by?: { id: string; name: string }): ChatEntry => ({
    ...{ type: 'message', id: 'cmg_1', text: 'Plan the sale', teammates: [] },
    at: '2027-01-02T00:00:00.000Z',
    ...(by ? { by } : {}),
  });
  it('is for the chat’s person, and only for what they wrote themselves', () => {
    expect(canEdit(message(), true)).toBe(true);
    // A teammate whom they let in wrote it: it stays as it was written.
    expect(canEdit(message({ id: 'dev_2', name: 'Bob' }), true)).toBe(false);
    // Somebody who only reads the chat edits nothing.
    expect(canEdit(message(), false)).toBe(false);
  });
});
