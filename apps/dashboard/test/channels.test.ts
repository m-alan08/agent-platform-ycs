import type {
  AgentQuestion,
  Channel,
  ChannelPerson,
  ChannelPost,
  ChannelsView,
  ChatListItem,
  PostAuthor,
  PostEvent,
} from '@ycs/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  type Draft,
  type Sent,
  NOTHING,
  aiState,
  authorName,
  channelName,
  dayOf,
  draftOf,
  foldedOf,
  goesOn,
  groupsOf,
  hasNews,
  hueOf,
  isGrouped,
  isRefused,
  labelOf,
  linesOf,
  louder,
  loudOf,
  mentionsOf,
  namesakes,
  newsOf,
  offered,
  others,
  outcomeOf,
  rewritten,
  fewOf,
  stillOut,
  someonesOf,
  standsOf,
  threadTitle,
  together,
  typedAt,
  waitingChat,
  wholeName,
  withChannel,
  withNewest,
  withPage,
  withPost,
  withSomeone,
} from '../src/lib/channels';
import { answersOnce } from '../src/lib/chats';
import { wordsOfChannels } from '../src/lib/notices';
import { takeTurns } from '../src/lib/updates';

const channel = (id: string, more: Partial<Channel> = {}): Channel => ({
  ...{ id, projectId: 'p1', projectName: 'shop', name: 'general', auto: true, archived: false },
  ...{ muted: false, unread: false, forYou: 0, yours: false },
  ...more,
});
const view = (...projects: Array<[string, Channel[]]>): ChannelsView => ({
  projects: projects.map(([name, channels], i) => ({ id: `p${i + 1}`, name, channels })),
  team: [],
});
const maya: PostAuthor = { kind: 'person', id: 'maya', name: 'Maya' };
const samsAi: PostAuthor = {
  ...{ kind: 'ai', id: 'a-sam', name: 'ChatGPT', provider: 'codex' },
  owner: { id: 'sam', name: 'Sam' },
};
const priyasAi: PostAuthor = {
  ...{ kind: 'ai', id: 'a-priya', name: 'Claude', provider: 'claude-code' },
  owner: { id: 'priya', name: 'Priya' },
};
const post = (seq: number, more: Partial<ChannelPost> = {}): ChannelPost => ({
  ...{ id: `m${seq}`, seq, channelId: 'c1', projectId: 'p1', rootId: null, author: maya },
  ...{ body: `Post ${seq}`, at: new Date(2026, 11, 28, 10, seq).toISOString() },
  ...more,
});
const event = (more: Partial<PostEvent>): PostEvent => ({
  ...{ type: 'clash', state: 'open', about: [] },
  ...more,
});
const team: ChannelPerson[] = [
  { id: 'maya', name: 'Maya', you: true, ais: [] },
  {
    ...{ id: 'sam', name: 'Sam', you: false },
    ais: [{ id: 'a-sam', name: 'ChatGPT', provider: 'codex', connection: 'online' }],
  },
];

it('offers only people of this project', () => {
  const away = { id: 'leo', name: 'Leo', you: false, projectIds: ['p2'], ais: [] };
  const names = (projectId: string) =>
    someonesOf([...team, away], [], projectId, 'maya').map((s) => s.name);
  expect([names('p1'), names('p2')]).toEqual([['Sam'], ['Sam', 'Leo']]);
});

describe('the sidebar', () => {
  const drawn = (groups: ReturnType<typeof groupsOf>) =>
    groups.map((g) => [g.name, g.rows.map((r) => r.name)]);
  it('names the only channel of the only project by the project', () => {
    expect(isGrouped(view(['shop', [channel('c1')]]))).toBe(false);
    expect(drawn(groupsOf(view(['shop', [channel('c1')]])))).toEqual([['shop', ['shop']]]);
  });
  it('makes each of several projects a section, also with one channel, its own one first', () => {
    const extra = channel('c3', { auto: false, name: 'checkout' });
    const v = view(['lab', [channel('c2')]], ['shop', [extra, channel('c1')]], ['tea', []]);
    expect(isGrouped(v)).toBe(true);
    expect(drawn(groupsOf(v))).toEqual([
      ['lab', ['general']],
      ['shop', ['general', 'checkout']],
      ['tea', []],
    ]);
    expect(channelName(extra, false)).toBe('checkout');
  });
  it('does not move a section when something is new in it', () => {
    const v = view(['lab', [channel('c1')]], ['shop', [channel('c2', { forYou: 3 })]]);
    expect(groupsOf(v).map((g) => g.name)).toEqual(['lab', 'shop']);
  });
  it('tells two projects of the same name apart by their owner', () => {
    const v = view(['Shop', []], ['shop', []], ['tea', []]);
    const repo = (id: string, slug: string, fullName?: string) => ({
      ...{ id, slug },
      ...(fullName ? { github: { fullName, state: 'ok' as const, checkedAt: '' } } : {}),
    });
    const names = (known: ReturnType<typeof repo>[]) => groupsOf(v, known).map((g) => g.name);
    const all = [repo('p1', 'shop', 'acme/Shop'), repo('p2', 'shop-2'), repo('p3', 't', 'x/tea')];
    expect(names(all)).toEqual(['acme/Shop', 'shop-2', 'tea']);
    expect(names([])).toEqual(['Shop', 'shop', 'tea']);
    expect(namesakes(v).map((p) => p.id)).toEqual(['p1', 'p2']);
  });
  it('says in a notice which repository a channel is of', () => {
    const c = channel('c1', { name: 'general', auto: true, projectId: 'p1', projectName: 'shop' });
    expect(wholeName(view(['shop', [c]]), c)).toBe('shop');
    expect(wholeName(view(['shop', [c]], ['tea', []]), c)).toBe('shop/general');
    const known = [{ id: 'p1', slug: 'shop-1' }];
    expect(wholeName(view(['shop', [c]], ['shop', []]), c, known)).toBe('shop-1/general');
  });
  it('adds up what is new in a folded one, without what is muted', () => {
    const muted = channel('c1', { muted: true, unread: true });
    expect(hasNews(muted)).toBe(false);
    expect(newsOf([muted])).toEqual({ forYou: 0, unread: false });
    expect(newsOf([muted, channel('c2', { unread: true })])).toEqual({ forYou: 0, unread: true });
    // What is for the person also counts there, as it does at its row.
    const mine = [channel('c2', { forYou: 2 }), channel('c3', { muted: true, forYou: 1 })];
    expect(hasNews(mine[1]!)).toBe(true);
    expect(newsOf(mine).forYou).toBe(3);
  });
  it('takes one channel from another answer, and an archived one away', () => {
    const v = view(['shop', [channel('c1', { unread: true })]]);
    expect(withChannel(v, channel('c1')).projects[0]!.channels[0]!.unread).toBe(false);
    expect(withChannel(v, channel('c9')).projects[0]!.channels).toHaveLength(2);
    expect(withChannel(v, channel('c1', { archived: true })).projects[0]!.channels).toEqual([]);
    expect(withChannel(v, channel('c9', { archived: true }))).toEqual(v);
  });
  it('says how an AI is', () => {
    const ai = team[1]!.ais[0]!;
    expect(aiState(ai)).toBe('ChatGPT');
    expect(aiState({ ...ai, usage: 'limited' })).toBe('ChatGPT, at its limit');
    expect(aiState({ ...ai, connection: 'offline' })).toBe('ChatGPT, not connected');
    expect(aiState({ ...ai, out: true })).toBe('ChatGPT, signed out');
  });
  it('keeps the chats of who is not on the team any more', () => {
    const gone = { id: 'leo', name: 'Leo' };
    expect(others(team, [gone, gone, { id: 'sam', name: 'Sam' }], 'maya')).toEqual([gone]);
  });
  it('gives a small team different colours', () => {
    const ids = ['d', 'a', 'c', 'b'];
    expect(new Set(ids.map((id) => hueOf(id, ids))).size).toBe(4);
    expect(hueOf('x', [])).toBe(hueOf('x', []));
  });
});

describe('the feed', () => {
  const now = new Date(2026, 11, 28, 12);
  it('lets one person go on without saying the name again', () => {
    expect(goesOn(post(1), post(2))).toBe(true);
    expect(goesOn(undefined, post(2))).toBe(false);
    expect(goesOn(post(1), post(9))).toBe(false); // eight minutes later
    expect(goesOn(post(1), post(2, { author: samsAi }))).toBe(false);
    expect(goesOn(post(1), post(2, { body: 'x'.repeat(500) }))).toBe(false);
    expect(goesOn(post(1, { event: event({}) }), post(2))).toBe(false);
    const replies = { count: 1, faces: [], lastAt: post(1).at };
    expect(goesOn(post(1, { replies }), post(2))).toBe(false);
  });
  it('says the day once, and where the new ones begin', () => {
    const before = new Date(2026, 11, 27, 10).toISOString();
    const lines = linesOf(
      [post(1, { at: before }), post(2), post(3, { mine: true }), post(4)],
      2,
      now,
    );
    expect(lines.map((l) => l.day)).toEqual(['Yesterday', 'Today', undefined, undefined]);
    expect(lines.map((l) => l.fresh)).toEqual([false, false, false, true]);
    expect(lines[3]!.goesOn).toBe(false);
    expect(linesOf([post(1)], undefined, now)[0]!.fresh).toBe(false);
    expect(dayOf(new Date(2025, 0, 2).toISOString(), now)).toContain('2025');
  });
  it('puts pages together', () => {
    const kept = { posts: [post(1), post(2), post(3)], more: true };
    const page = { posts: [post(3, { body: 'New' }), post(4)], more: true };
    const next = withNewest(kept, page, false)!;
    expect(next.posts.map((p) => p.seq)).toEqual([1, 2, 3, 4]);
    expect(next.posts[2]!.body).toBe('New');
    // At the end older ones go, and come again when they are wanted.
    expect(withNewest(kept, page, true)).toEqual(page);
    // One that is not there any more goes.
    expect(withNewest(kept, { posts: [post(2)], more: true }, false)!.posts).toHaveLength(2);
    // They do not meet.
    expect(withNewest(kept, { posts: [post(7)], more: true }, false)).toBeNull();
    expect(withNewest(kept, { posts: [], more: false }, false)!.posts).toEqual([]);
  });
  it('puts an older page in its place', () => {
    const kept = { posts: [post(5), post(6)], more: true };
    const older = withPage(kept, { posts: [post(3), post(4)], more: false }, 5);
    expect(older).toMatchObject({ more: false });
    expect(older.posts.map((p) => p.seq)).toEqual([3, 4, 5, 6]);
    // The same page again, without one that was deleted.
    const again = withPage(older, { posts: [post(4)], more: true }, 5);
    expect(again.posts.map((p) => p.seq)).toEqual([3, 4, 5, 6]);
    const all = withPage(older, { posts: [post(4)], more: false }, 5);
    expect(all.posts.map((p) => p.seq)).toEqual([4, 5, 6]);
  });
  it('puts one post in its place', () => {
    const kept = { posts: [post(1), post(3)], more: false };
    expect(withPost(kept, post(2)).posts.map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(withPost(kept, post(3, { body: 'x' })).posts[1]!.body).toBe('x');
  });
});

describe('what happened', () => {
  const asked = (more: Partial<AgentQuestion> = {}) =>
    ({ state: 'waiting', toOwner: { id: 'sam', name: 'Sam' }, ...more }) as AgentQuestion;
  it('has a label, or none when it is not known', () => {
    expect(labelOf(event({}), 'maya')).toEqual({ text: 'Same lines', tone: 'warn' });
    expect(labelOf(event({ type: 'handoff' }), 'maya')?.tone).toBe('info');
    expect(labelOf(event({ type: 'pull_request' }), 'maya')?.text).toBe('Done');
    expect(labelOf(event({ type: 'party' }), 'maya')).toBeNull();
    expect(labelOf(undefined, 'maya')).toBeNull();
    const q = event({ type: 'question', about: [{ author: priyasAi }, { author: samsAi }] });
    expect(labelOf(q, 'maya')?.text).toBe('Asks Sam’s ChatGPT');
    expect(labelOf(q, 'sam')?.text).toBe('Asks your ChatGPT');
    expect(labelOf(event({ type: 'question', question: asked() }), 'x')?.text).toBe(
      'Asks Sam’s AI',
    );
  });
  it('says how it ended and who decided', () => {
    expect(outcomeOf(event({}))).toBeNull();
    expect(outcomeOf(event({ state: 'settled', settled: { by: 'Sam' } }))).toBe('Settled by Sam');
    expect(outcomeOf(event({ state: 'settled', settled: { choice: 'nobody' } }))).toBe(
      'Went on by itself',
    );
    expect(outcomeOf(event({ state: 'over' }))).toBe('No longer clashes');
    // Its words say it.
    expect(outcomeOf(event({ type: 'review', state: 'approved' }))).toBeNull();
    const q = (question: AgentQuestion, more = {}) =>
      outcomeOf(event({ type: 'question', question, ...more }));
    expect(q(asked())).toBe('Waiting for Sam');
    // (1.27.0) Another AI than the one asked answered: the thread says which, and why.
    const instead = { fromName: 'Gemini', toName: 'Grok', limit: true };
    expect(q(asked({ state: 'answered', instead }), { settled: { by: 'Sam' } })).toBe(
      'Gemini reached its limit. Grok answered.',
    );
    expect(q(asked({ state: 'answered', instead: { ...instead, limit: false } }))).toBe(
      'Gemini could not answer. Grok answered.',
    );
    expect(q(asked(), { waits: {} })).toBeNull();
    expect(q(asked({ state: 'dismissed' }), { settled: { by: 'Sam' } })).toBe('Dismissed by Sam');
    expect(q(asked({ state: 'dismissed', taken: true }))).toBe('Taken into their own chat');
    const refused = event({
      ...{ type: 'question', state: 'not_sent' },
      question: {
        ...{ state: 'not_sent', reason: 'It is full.', fromOwner: { id: 'sam', name: 'Sam' } },
      } as AgentQuestion,
    });
    expect(outcomeOf(refused, 'sam')).toBe('It is full.');
    expect(outcomeOf(refused, 'maya')).toBe('Not sent');
    expect(outcomeOf(event({ type: 'question', state: 'gone' }))).toBe('This chat was deleted');
    expect(q(asked({ state: 'expired' }))).toBe('No answer');
  });
  it('marks how a question stands, from what the server says', () => {
    const of = (q: Partial<AgentQuestion>, me?: string, ais = team[1]!.ais, more = {}) =>
      standsOf(
        event({
          ...{ type: 'question', about: [{ author: priyasAi }, { author: samsAi }] },
          ...{ question: asked(q), ...more },
        }),
        me,
        [team[0]!, { ...team[1]!, ais }],
      );
    type Ais = ChannelPerson['ais'];
    const ai = team[1]!.ais[0]!;
    expect(of({})).toEqual({ text: 'Waiting for Sam', standing: 'waiting' });
    // Who decides has the buttons.
    expect(of({}, 'sam', undefined, { waits: {} })).toBeNull();
    // Only while one of their AIs is connected and has room.
    expect(of({ state: 'allowed' })).toEqual({
      ...{ text: 'Answering…', standing: 'working' },
      ai: { provider: 'codex' },
    });
    // The server knows better: no computer has taken it yet, however ready their AI looks.
    expect(of({ state: 'allowed', work: 'queued' })).toEqual({
      ...{ text: 'Starting…', standing: 'waiting' },
    });
    expect(of({ state: 'allowed', work: 'working' })?.standing).toBe('working');
    const off: Ais = [{ ...ai, connection: 'offline' }];
    expect(of({ state: 'allowed' }, 'maya', off)).toEqual({
      ...{ text: 'Answers when Sam’s ChatGPT is connected', standing: 'waiting' },
    });
    expect(of({ state: 'allowed' }, 'sam', off)?.text).toBe(
      'Answers when your ChatGPT is connected',
    );
    expect(of({ state: 'allowed' }, 'maya', [{ ...ai, usage: 'limited' }])).toEqual({
      ...{ text: 'Answers when Sam’s ChatGPT has room again', standing: 'waiting' },
    });
    const out: Ais = [{ ...ai, out: true }];
    expect(of({ state: 'allowed' }, 'maya', out)).toEqual({
      ...{ text: 'Answers when Sam signs in to ChatGPT again', standing: 'waiting' },
    });
    expect(of({ state: 'allowed' }, 'sam', out)).toEqual({
      ...{ text: 'Answers when you sign in to ChatGPT again', standing: 'needs' },
    });
    // Another AI of the same person takes it: the mark has its colour.
    const two: Ais = [...off, { ...ai, id: 'a-sam-2', name: 'Claude', provider: 'claude-code' }];
    expect(of({ state: 'allowed' }, 'maya', two)?.ai).toEqual({ provider: 'claude-code' });
    // Nothing is known of their AIs: no mark says that one is at work.
    expect(of({ state: 'allowed' }, 'maya', [])).toEqual({ text: 'Answering…' });
    expect(of({ state: 'expired' })).toEqual({ text: 'No answer', standing: 'failed' });
    expect(of({ state: 'not_sent', fromOwner: { id: 'priya', name: 'Priya' } })).toEqual({
      ...{ text: 'Not sent', standing: 'failed' },
    });
    expect(of({ state: 'dismissed' })).toEqual({ text: 'Dismissed' });
    expect(of({ state: 'dismissed', taken: true }, 'sam')?.text).toBe('Taken into your own chat');
    expect(of({ state: 'answered' })).toBeNull();
  });
  it('names its thread', () => {
    const files = ['src/cart.js'];
    expect(threadTitle(post(1, { event: event({ files }) }))).toBe('Same lines in cart.js');
    expect(threadTitle(post(1))).toBe('Thread');
    // Once a day: a line without a label, like any news that this page has no word for.
    expect(threadTitle(post(1, { event: event({ type: 'daily' }) }))).toBe('Yesterday');
    expect(labelOf(event({ type: 'daily' }), 'maya')).toBeNull();
    expect(authorName(samsAi)).toBe('Sam’s ChatGPT');
  });
  it('is decided for one’s own chat', () => {
    const chat = { id: 'cht_1', title: 'Tax' };
    const e = event({ about: [{ author: priyasAi }, { author: samsAi, chat }], waits: {} });
    expect(waitingChat(e, 'sam')).toBe(chat);
    expect(waitingChat(e, 'maya')).toBeUndefined();
    const { waits: _, ...over } = e;
    expect(waitingChat(over, 'sam')).toBeUndefined();
  });
});

describe('who is meant', () => {
  const chat = (id: string, title: string, projectId = 'p1') =>
    ({ id, title, projectId, ownerId: 'sam', ownerName: 'Sam', status: {} }) as ChatListItem;
  const all = someonesOf(
    team,
    [chat('c1', 'Tax'), chat('c2', 'Photos'), chat('c3', 'X', 'p2')],
    'p1',
    'maya',
  );
  const write = (d: Draft, text: string) => rewritten(d, text);
  const say = (before: string, name: string, after = '') => {
    const d = write(NOTHING, `${before}@${after}`);
    return withSomeone(
      d,
      before.length + 1,
      all.find((s) => s.key === name)!,
    ).draft;
  };

  it('offers people, then the chats of AIs in this project', () => {
    expect(all.map((s) => [s.name, s.title])).toEqual([
      ['Sam', undefined],
      ['Sam’s ChatGPT', 'Tax'],
      ['Sam’s ChatGPT', 'Photos'],
    ]);
    expect(offered(all, "sam's").map((s) => s.key)).toEqual(['c1', 'c2']);
    expect(offered(all, 'photo').map((s) => s.key)).toEqual(['c2']);
    expect(offered(all, 'sam how are')).toEqual([]);
    expect(offered(all, ' ')).toEqual([]);
  });
  it('offers each AI that can be asked here, one’s own first, with or without a chat', () => {
    const ai = (id: string, name: string, more: object = {}) => ({
      ...{ id, name, provider: 'other' as const, connection: 'online' as const },
      ...{ answersIn: ['p1'], ...more },
    });
    const people = [
      {
        id: 'sam',
        name: 'Sam',
        you: false,
        ais: [ai('g', 'Gemini'), ai('x', 'Grok', { answersIn: ['p2'] })],
      },
      { id: 'maya', name: 'Maya', you: true, ais: [ai('c', 'Claude', { connection: 'offline' })] },
    ];
    const found = someonesOf(people, [chat('c1', 'Tax')], 'p1', 'maya');
    expect(found.map((s) => [s.key, s.name, s.title])).toEqual([
      ['sam', 'Sam', undefined],
      ['c', 'Maya’s Claude', 'not connected'],
      ['g', 'Sam’s Gemini', undefined],
      ['c1', 'Sam’s Gemini', 'Tax'],
    ]);
    const gemini = found.find((s) => s.key === 'g')!;
    const d = withSomeone({ text: '@Gem', picked: [] }, 4, gemini).draft;
    expect(mentionsOf(d)).toEqual([{ agentId: 'g' }]);
  });
  it('looks at an "@" that begins a word', () => {
    expect(typedAt('Hi @sa', 6)).toEqual({ from: 3, typed: 'sa' });
    expect(typedAt('me@sa', 5)).toBeNull();
    expect(typedAt('@a\nb', 4)).toBeNull();
  });
  it('puts the name in and keeps the id', () => {
    const d = say('Hi ', 'c2', ', look');
    expect(d.text).toBe('Hi @Sam’s ChatGPT , look');
    expect(mentionsOf(d)).toEqual([{ chatId: 'c2', agentId: 'a-sam' }]);
  });
  it('moves with the text, and goes with its name', () => {
    const d = say('Hi ', 'sam');
    const moved = write(d, `Well. ${d.text}`);
    expect(moved.picked[0]!.from).toBe(9);
    expect(mentionsOf(write(moved, moved.text.replace('Sam', 'Sm')))).toEqual([]);
    expect(mentionsOf(write(d, 'Hi @Samuel'))).toEqual([]);
    expect(mentionsOf(write(d, `${d.text}and all`))).toHaveLength(1);
    expect(mentionsOf(write(d, ''))).toEqual([]);
  });
  it('tells two chats of one AI apart by their place', () => {
    const one = say('', 'c1');
    const typing = write(one, `${one.text}@`);
    const two = withSomeone(typing, typing.text.length, all[2]!).draft;
    expect(mentionsOf(two)).toHaveLength(2);
    // The first name goes: the second one stays.
    expect(mentionsOf(rewritten(two, two.text.slice(one.text.length), 0))).toEqual([
      { chatId: 'c2', agentId: 'a-sam' },
    ]);
  });
  it('finds them again in a post that is changed', () => {
    const mentions = [
      { name: 'Sam', mention: { personId: 'sam' } },
      { name: 'ChatGPT', mention: { chatId: 'c1', agentId: 'a-sam' } },
    ];
    const body = 'Hi @Sam and @Sam’s ChatGPT';
    expect(mentionsOf(draftOf(post(1, { body, mentions }), team))).toHaveLength(2);
    expect(draftOf(post(1, { body, mentions }), []).picked[1]!.text).toBe('@Sam’s ChatGPT');
    expect(draftOf(post(1, { body: 'Hi', mentions }), team).picked).toEqual([]);
  });
  it('comes back above what was written since', () => {
    const back = together(say('Hi ', 'sam'), say('And ', 'sam'));
    for (const p of back.picked) expect(back.text.startsWith(p.text, p.from)).toBe(true);
    expect(back.picked).toHaveLength(2);
  });
});

describe('on its way', () => {
  const out = (key: string, text = 'Hello ', after = 3): Sent => ({
    ...{ key, place: 'c1', draft: { text, picked: [] }, at: '', after, failed: false },
  });
  const sent = out('k1');
  const mine = (seq: number, more: Partial<ChannelPost> = {}) =>
    post(seq, { body: 'Hello', mine: true, ...more });
  const left = (all: Sent[], posts: ChannelPost[]) => stillOut(all, posts).map((s) => s.key);
  it('is there once the server has it', () => {
    expect(left([sent], [mine(4)])).toEqual([]);
    expect(left([sent], [mine(2)])).toEqual(['k1']);
    expect(left([sent], [post(4, { body: 'Hello' })])).toEqual(['k1']);
  });
  it('is refused, or only lost', () => {
    expect([400, 409, 429].map((status) => isRefused({ status }))).toEqual([true, true, true]);
    expect([0, 408, 502, undefined].map((status) => isRefused({ status }))).toEqual(
      Array(4).fill(false),
    );
  });
});

describe('news', () => {
  const v = (forYou: number) => view(['shop', [channel('c1', { forYou })]]);
  const q = { id: 'q1', projectId: 'p1' } as AgentQuestion;
  it('tells of more, not of the same or less', () => {
    const of = (a: number, b: number) =>
      louder(loudOf(v(a), [], [], 'me'), loudOf(v(b), [], [], 'me'), v(b).projects[0]!.channels)
        .news;
    expect([of(0, 1), of(1, 1), of(2, 1)].map((n) => n.length)).toEqual([1, 0, 0]);
  });
  it('leaves out a question that told of itself, before or after its channel', () => {
    const c = (n: number) => v(n).projects[0]!.channels;
    const start = loudOf(v(0), [], [], 'me');
    expect(louder(start, loudOf(v(1), [q], [], 'me'), c(1)).news).toEqual([]);
    const first = louder(start, loudOf(v(0), [q], [], 'me'), c(0));
    const then = louder(first.told, loudOf(v(1), [q], [], 'me'), c(1));
    expect(then.news).toEqual([]);
    expect(louder(then.told, loudOf(v(2), [q], [], 'me'), c(2)).news).toHaveLength(1);
  });
  it('is one notice when there are more than three', () => {
    const news = [1, 2, 3, 4].map((n) => ({ id: `c${n}`, name: 'x', forYou: 1 }));
    expect(wordsOfChannels(news.slice(1))).toHaveLength(3);
    expect(wordsOfChannels(news).map((w) => w.title)).toEqual(['4 channels have news for you']);
  });
});

describe('taking turns', () => {
  it('asks one thing every two seconds, the thread first, and nobody waits for ever', async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    const turns = takeTurns(2000, 10_000);
    const names = ['side', 'feed', 'thread'];
    names.forEach((name, i) =>
      turns.join(name, () => Promise.resolve(asked.push(name)), 2 - i, name === 'side'),
    );
    const all = () => names.forEach((n) => turns.want(n));
    // A change every tenth of a second, for twenty seconds.
    turns.want('thread');
    for (let i = 0; i < 200; i++) {
      all();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(asked.length).toBeLessThanOrEqual(11);
    expect(asked[0]).toBe('thread');
    expect(new Set(asked).size).toBe(3);
    // Nobody looks: only the sidebar, for the notices, and seldom.
    turns.turn(false);
    asked.length = 0;
    for (let i = 0; i < 200; i++) {
      all();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(asked).toEqual(['side', 'side']);
    turns.stop();
    vi.useRealTimers();
  });
});

describe('the same words twice', () => {
  const out = (key: string): Sent => ({
    ...{ key, place: 'c1', draft: { text: 'Yes', picked: [] }, at: '', after: 3, failed: false },
  });
  const both = [out('k1'), out('k2')];
  const mine = (seq: number, clientMessageId?: string) =>
    post(seq, { body: 'Yes', mine: true, ...(clientMessageId ? { clientMessageId } : {}) });
  it('are told apart by what they were sent as', () => {
    expect(stillOut(both, [mine(4, 'k2')]).map((s) => s.key)).toEqual(['k1']);
    // Of another window.
    expect(stillOut(both, [mine(4, 'k9')])).toBe(both);
  });
  it('need two posts on an older server, also once the first one is forgotten', () => {
    const rest = stillOut(both, [mine(4)]);
    expect(rest.map((s) => s.key)).toEqual(['k2']);
    expect(stillOut(rest, [mine(4)])).toBe(rest);
    expect(stillOut(rest, [mine(4), mine(5)])).toEqual([]);
  });
});

it('means only who was chosen last for a name', () => {
  const pick = (d: Draft, name: string, id: string) =>
    withSomeone(d, d.text.length, { name, mention: { personId: id } }).draft;
  const first = pick({ text: 'Hi @Sa', picked: [] }, 'Sam', 'sam');
  const back = rewritten(first, first.text.slice(0, -1), first.text.length - 1);
  const next = pick(back, 'Sam’s Claude', 'ai');
  expect(next.text).toBe('Hi @Sam’s Claude ');
  expect(mentionsOf(next)).toEqual([{ personId: 'ai' }]);
});

it('keeps posts that did not change the same objects', () => {
  const kept = { posts: [post(1), post(2), post(3)], more: true };
  const copy = (...seqs: number[]) => ({ posts: seqs.map((n) => post(n)), more: true });
  const next = withNewest(kept, copy(2, 3, 4), false)!;
  expect(next.posts.map((p, i) => p === kept.posts[i])).toEqual([true, true, true, false]);
  expect(withPage(kept, copy(1, 2), 3).posts[1]).toBe(kept.posts[1]);
  const edited = { posts: [post(2), post(3, { body: 'New' })], more: true };
  expect(withNewest(kept, edited, true)!.posts[1]!.body).toBe('New');
});

it('shows the first eight of many, and those that must not be missed', () => {
  const all = Array.from({ length: 12 }, (_, i) => i);
  expect(fewOf(all, (n) => n === 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 10]);
  expect(fewOf(all.slice(0, 8), () => false)).toHaveLength(8);
});

it('names the AI that answers, where the server says it', () => {
  const q = { state: 'waiting' } as AgentQuestion;
  expect(answersOnce(q)).toBe('Your AI answers once, on your plan.');
  const answers = { name: 'Claude', provider: 'claude-code' as const };
  expect(answersOnce({ ...q, answers })).toBe('Your Claude answers once, on your plan.');
});

describe('many updates', () => {
  const now = new Date(2026, 11, 28, 12);
  const update = (seq: number, type = 'pull_request', more: Partial<ChannelPost> = {}) =>
    post(seq, { author: samsAi, event: event({ type, state: 'open' }), ...more });
  const rows = (posts: ChannelPost[], read?: number) =>
    foldedOf(linesOf(posts, read, now), 'maya').map((r) =>
      'text' in r ? `${r.lines.length}: ${r.text}` : r.post.id,
    );
  it('are one line from four on', () => {
    const three = [update(1), update(2), update(3)];
    expect(rows(three)).toEqual(['m1', 'm2', 'm3']);
    const types = ['handoff', 'review', 'pull_request', 'party'];
    expect(rows([...three, ...types.map((t, i) => update(4 + i, t))])).toEqual(['7: 7 updates']);
  });
  it('leave out what somebody has to see', () => {
    const yours = { author: { ...samsAi, owner: { id: 'maya', name: 'Maya' } } };
    const loud: ChannelPost[] = [
      post(5),
      update(5, 'question', { author: maya }),
      update(5, 'done', { forYou: true }),
      update(5, 'done', { replies: { count: 1, faces: [], lastAt: '' } }),
      update(5, 'done', { event: event({ type: 'question', waits: {} }) }),
      update(5, 'done', { event: event({ about: [yours] }) }),
    ];
    const four = [1, 2, 3, 4].map((n) => update(n));
    for (const p of loud)
      expect(rows([...four, p, update(6)])).toEqual(['4: 4 pull requests', 'm5', 'm6']);
    // Between others it is one of many.
    expect(rows([...four, update(5, 'clash')])).toEqual(['5: 5 updates']);
  });
  it('begin anew with a day, and with what is new', () => {
    const before = { at: new Date(2026, 11, 27, 10).toISOString() };
    const old = [1, 2, 3, 4].map((n) => update(n, 'review', before));
    const today = [5, 6, 7, 8].map((n) => update(n));
    expect(rows([...old, ...today])).toEqual(['4: 4 reviews', '4: 4 pull requests']);
    // "New" is for what people write.
    const lines = linesOf([...today, post(9)], 4, now);
    expect(lines.find((l) => l.fresh)!.post.id).toBe('m9');
    expect(linesOf(today, 4, now).some((l) => l.fresh)).toBe(false);
  });
  it('are the same posts in it, with three faces at most', () => {
    const posts = [1, 2, 3, 4, 5].map((n) =>
      update(n, 'done', { author: { ...samsAi, id: `a${n % 4}` } }),
    );
    const [fold] = foldedOf(linesOf(posts, undefined, now), 'maya');
    if (!fold || !('text' in fold)) throw new Error('not folded');
    expect(fold.lines.every((l, i) => l.post === posts[i])).toBe(true);
    expect(fold.faces).toHaveLength(3);
    expect(fold.text).toBe('5 updates');
  });
});
