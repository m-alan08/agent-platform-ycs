import type { ChatAi, ChatStatus } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { facesOf, kindOf, sayFaces } from '../src/lib/ai-faces';
import { caretIn, gazeAt } from '../src/lib/lively';
import { dotsOf } from '../src/lib/worlds';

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
  it('are three, apart, inside the strip, and few enough to be drawn at once', () => {
    for (const [w, h] of [
      [360, 115],
      [1030, 144],
      [2300, 176],
    ] as const) {
      const dots = dotsOf(w, h);
      const [a, b, c] = [0, 1, 2].map((i) => dots.filter((d) => d.i === i).map((d) => d.x));
      expect(Math.max(...a!)).toBeLessThan(Math.min(...b!));
      expect(Math.max(...b!)).toBeLessThan(Math.min(...c!));
      expect(dots.length).toBeLessThan(2500);
      // None is cut off at the top.
      expect(Math.min(...dots.map((d) => d.y - d.r))).toBeGreaterThan(-5);
    }
    expect(dotsOf(0, 0)).toEqual([]);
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
