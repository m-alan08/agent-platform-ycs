import type { ChatAi, ChatStatus } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { facesOf, kindOf, sayFaces } from '../src/lib/ai-faces';
import { USUAL, looksFrom } from '../src/lib/ai-looks';
import { caretIn, gazeAt, passing } from '../src/lib/lively';
import { type Dot, type Look, RESTING, eachDot, worldsOf } from '../src/lib/worlds';

const ai = (id: string, more: Partial<ChatAi> = {}): ChatAi =>
  ({
    id,
    name: id,
    provider: 'claude-code',
    connection: 'online',
    usage: null,
    answers: true,
    projectIds: ['p1'],
    ...more,
  }) as ChatAi;
const status = (state: ChatStatus['state'], agentId: string, more: Partial<ChatStatus> = {}) =>
  ({ state, agentId, agentName: null, until: null, reason: null, ...more }) as ChatStatus;
const faces = (
  ais: ChatAi[],
  chats: Array<{ ownerId: string; status: ChatStatus }> = [],
  more: Partial<Parameters<typeof facesOf>[0]> = {},
) => facesOf({ ais, chats, me: 'me', projectId: 'p1', live: true, ...more } as never);
const states = (...a: Parameters<typeof faces>) => faces(...a).map((f) => `${f.kind} ${f.state}`);

describe('the faces of the AIs', () => {
  it('are one for each kind, in one order, for the project that is chosen', () => {
    const all = [
      ai('g', { provider: 'other', app: 'gemini' }),
      ai('x', { provider: 'codex' }),
      ai('c'),
      ai('c2'),
      ai('elsewhere', { provider: 'other', app: 'grok', projectIds: ['p2'] }),
      ai('reads only', { provider: 'other', app: 'cursor', answers: false }),
    ];
    expect(states(all)).toEqual(['claude awake', 'codex awake', 'gemini awake']);
    expect(states(all, [], { projectId: 'p2' as never })).toEqual(['grok awake']);
    expect(faces([])).toEqual([]);
    expect(faces(all, [], { projectId: undefined })).toEqual([]);
  });
  it('sleep when nobody would answer, unless another one of the kind would', () => {
    expect(states([ai('c', { connection: 'offline' })])).toEqual(['claude asleep']);
    expect(states([ai('c', { out: true })])).toEqual(['claude asleep']);
    for (const two of [
      [ai('c', { out: true }), ai('c2')],
      [ai('c2'), ai('c', { out: true })],
    ])
      expect(states(two)).toEqual(['claude awake']);
  });
  it('work only while the server says that this AI is at a chat of this person', () => {
    const chat = (s: ChatStatus, ownerId = 'me') => [{ ownerId, status: s }];
    const working = chat(status('working', 'c'));
    expect(states([ai('c')], working)).toEqual(['claude working']);
    expect(states([ai('c2'), ai('c')], working)).toEqual(['claude working']);
    expect(states([ai('c')], chat(status('working', 'c'), 'sam'))).toEqual(['claude awake']);
    expect(states([ai('c')], working, { live: false })).toEqual(['claude awake']);
    expect(states([ai('c', { out: true })], working)).toEqual(['claude asleep']);
    for (const s of [
      status('queued', 'c'),
      status('failed', 'c'),
      status('working', 'c', { asks: true }),
      status('working', 'c', { paused: true }),
    ])
      expect(states([ai('c')], chat(s))).toEqual(['claude awake']);
  });
  it('say all of it in words, and call an unknown AI by its name', () => {
    const some = [
      ai('c'),
      ai('x', { provider: 'codex', out: true }),
      ai('Newest', { provider: 'other' }),
    ];
    expect(sayFaces(faces(some, [{ ownerId: 'me', status: status('working', 'c') }]))).toBe(
      'Claude working, ChatGPT not connected, Newest ready',
    );
    expect(kindOf({ provider: 'from a newer server' as never })).toBe('other');
  });
});

describe('the worlds at the foot of the start page', () => {
  const seen = (w: number, h: number, look: Look = RESTING) => {
    const all: Dot[] = [];
    eachDot(worldsOf(w, h), h, look, (d) => all.push({ ...d }));
    return all;
  };
  it('are three, side by side and nearly from one edge to the other, and never too many dots', () => {
    for (const [w, h] of [
      [360, 134],
      [1030, 168],
      [2300, 208],
    ] as const) {
      const dots = seen(w, h);
      const xs = [0, 1, 2].map((i) => dots.filter((d) => d.i === i).map((d) => d.x));
      const [a, b, c] = xs.map((x) => [Math.min(...x), Math.max(...x)] as const);
      expect(a![1]).toBeLessThan(b![0] + 0.03 * w);
      expect(b![1]).toBeLessThan(c![0] + 0.03 * w);
      expect(dots.length).toBeGreaterThan(300);
      expect(dots.length).toBeLessThan(9000);
      expect(Math.min(...dots.map((d) => d.y - d.r))).toBeGreaterThan(0);
    }
    const wide = seen(1030, 168).map((d) => d.x);
    expect(Math.max(...wide) - Math.min(...wide)).toBeGreaterThan(0.95 * 1030);
    expect(worldsOf(0, 0)).toEqual([]);
  });
  it('are lit from where the pointer is, and dots rise under it', () => {
    const lit = (at: Look['at']) => {
      const of = seen(1030, 168, { ...RESTING, at }).filter((d) => d.i === 1);
      const sum = (left: boolean) =>
        of.filter((d) => d.x < 515 === left).reduce((n, d) => n + d.light, 0);
      return sum(true) - sum(false);
    };
    expect(lit({ x: 0, y: -300 })).toBeGreaterThan(0);
    expect(lit({ x: 1030, y: -300 })).toBeLessThan(0);
    const under = (at: Look['at']) =>
      seen(1030, 168, { ...RESTING, at })
        .filter((d) => Math.hypot(d.x - 515, d.y - 120) < 30)
        .reduce((n, d) => Math.max(n, d.r), 0);
    expect(under({ x: 515, y: 120 })).toBeGreaterThan(under({ x: 515, y: -900 }) + 0.5);
  });
  it('turn', () => {
    const place = (look: Look) =>
      seen(1030, 168, look)
        .slice(0, 50)
        .map((d) => d.x);
    expect(place({ ...RESTING, turn: 0.4 })).not.toEqual(place(RESTING));
  });
});

describe('what passes over a face', () => {
  it('is drowsy only when nobody was there for a while, and never what only an event may say', () => {
    const all = (quiet: boolean) =>
      new Set(Array.from({ length: 100 }, (_, i) => passing(i / 100, quiet)));
    expect(all(false).has('drowsy')).toBe(false);
    expect(all(true).has('drowsy')).toBe(true);
    for (const quiet of [true, false])
      for (const never of ['focused', 'sorry', undefined] as const)
        expect(all(quiet).has(never as never)).toBe(false);
  });
});

describe('where the faces look', () => {
  it('is towards it, further the further it is, and never out of the face', () => {
    expect(gazeAt(0, 0)).toEqual({ x: 0, y: 0 });
    const [near, far] = [gazeAt(20, 0), gazeAt(90, 0)];
    expect(near.x).toBeGreaterThan(0);
    expect(far.x).toBeGreaterThan(near.x);
    for (const [dx, dy] of [
      [4000, 0],
      [-900, 700],
      [0, -5000],
    ] as const) {
      const { x, y } = gazeAt(dx, dy);
      expect(Math.hypot(x, y)).toBeCloseTo(3);
      expect([Math.sign(x), Math.sign(y)]).toEqual([Math.sign(dx), Math.sign(dy)]);
    }
  });
  it('is at the line that is being typed, and stays inside the box', () => {
    const box = { left: 100, top: 300, width: 400 };
    expect(caretIn(box, 'ab').x).toBeGreaterThan(caretIn(box, 'a').x);
    expect(caretIn(box, 'a long first line\na')).toEqual(caretIn(box, 'a'));
    expect(caretIn(box, 'x'.repeat(5000)).x).toBeLessThanOrEqual(500);
    expect(caretIn({ ...box, width: 0 }, 'ab').x).toBe(100);
  });
});

describe('how somebody wants to see an AI', () => {
  it('is as usual until they choose, and stays so for the others', () => {
    expect(looksFrom(null)).toEqual(USUAL);
    expect(looksFrom('{"claude":{"hue":"green","icon":"cat"}}')).toEqual({
      ...USUAL,
      claude: { hue: 'green', icon: 'cat' },
    });
  });
  it('survives what was damaged, or came from a newer version', () => {
    for (const bad of ['', '{', '7', '[]', '"x"', '{"claude":null}', '{"claude":{"hue":"plaid"}}'])
      expect(looksFrom(bad)).toEqual(USUAL);
    expect(looksFrom('{"grok":{"hue":"red","icon":"toString"}}').grok).toEqual({
      hue: 'red',
      icon: 'square',
    });
  });
});
