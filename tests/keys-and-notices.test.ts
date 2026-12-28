import type { ChatListItem } from '../packages/protocol/src';
import { filesLike } from '../packages/protocol/src';
import { describe, expect, it } from 'vitest';
import { actOf, hitsIn, neighbour } from '../apps/dashboard/src/lib/keys';
import { mentionAt, withFile } from '../apps/dashboard/src/lib/mentions';
import { cameSince, standing, wordsOf } from '../apps/dashboard/src/lib/notices';

const chat = (id: string, status: object, more: object = {}) =>
  ({ id, ownerId: 'me', title: id, status, ...more }) as unknown as ChatListItem;
const since = (a: ChatListItem[], b: ChatListItem[]) =>
  cameSince(standing(a, 'me'), standing(b, 'me'));

describe('notices of chats (F8)', () => {
  const works = { state: 'working' };
  it('come when an answer ends or something is asked, once', () => {
    const now = (status: object) => since([chat('a', works)], [chat('a', status)]);
    expect(now({ state: 'done' })).toEqual([{ id: 'a', is: 'ready' }]);
    expect(now({ state: 'failed' })).toEqual([{ id: 'a', is: 'failed' }]);
    expect(now({ state: 'limited' })).toEqual([{ id: 'a', is: 'failed' }]);
    expect(now({ state: 'working', asks: true })).toEqual([{ id: 'a', is: 'asks' }]);
    expect(now({ state: 'working', paused: true })).toEqual([{ id: 'a', is: 'asks' }]);
    // Stopped by the person, or still at it.
    expect(now({ state: 'stopped' })).toEqual([]);
    expect(now(works)).toEqual([]);
    const done = [chat('a', { state: 'done' })];
    expect(since(done, done)).toEqual([]);
    const asks = [chat('a', { state: 'working', asks: true })];
    expect(since(asks, asks)).toEqual([]);
    expect(since(asks, done)).toEqual([{ id: 'a', is: 'ready' }]);
  });

  it('are not about old chats, those of others, or those in the AI’s own app', () => {
    const done = { state: 'done' };
    expect(since([], [chat('a', done)])).toEqual([]);
    for (const more of [{ ownerId: 'her' }, { from: { app: 'claude' } }])
      expect(since([chat('a', works, more)], [chat('a', done, more)])).toEqual([]);
  });

  it('say the name and how it stands, and many are one', () => {
    const news = (n: number, is: 'ready' | 'asks' = 'ready') =>
      Array.from({ length: n }, (_, i) => ({ id: `${i}`, is, title: `Chat ${i}` }));
    expect(wordsOf(news(1))).toEqual([{ id: '0', title: 'Chat 0', body: 'Answer ready' }]);
    expect(wordsOf(news(3))).toHaveLength(3);
    expect(wordsOf(news(10))).toEqual([{ id: '0', title: '10 chats are ready', body: '' }]);
    expect(wordsOf([...news(4), ...news(1, 'asks')])[0]!.title).toBe('5 chats have news');
  });
});

describe('"@" (F9)', () => {
  const at = (text: string) => mentionAt(text, text.length)?.typed;
  it('is a file only where one can be meant', () => {
    expect(at('@')).toBe('');
    expect(at('look at @src/ap')).toBe('src/ap');
    expect(at('(@a')).toBe('a');
    expect(at('one\n@b')).toBe('b');
    for (const no of ['me@home.org', 'a @b c', '`@Input', '```ts\n@Input', 'x @"a', 'none'])
      expect(at(no)).toBeUndefined();
    expect(at('```ts\nx\n```\n@a')).toBe('a');
    expect(at('`x` @a')).toBe('a');
  });

  it('is written out, in quotes when the name has a space', () => {
    const put = (text: string, cursor: number, path: string) =>
      withFile(text, mentionAt(text, cursor)!, path);
    expect(put('see @ap', 7, 'src/app.ts')).toEqual({ text: 'see @src/app.ts ', at: 16 });
    expect(put('see @ap now', 7, 'app.ts')).toEqual({ text: 'see @app.ts now', at: 12 });
    expect(put('@m', 2, 'my file.md').text).toBe('@"my file.md" ');
  });

  it('offers the likeliest first', () => {
    const files = ['lib/user/index.ts', 'src/user.ts', 'src/load-user.ts', 'u/s/e/r.ts', 'b.ts'];
    expect(filesLike(files, 'user')).toEqual([
      ...['src/user.ts', 'src/load-user.ts', 'lib/user/index.ts', 'u/s/e/r.ts'],
    ]);
    expect(filesLike(files, 'zzz')).toEqual([]);
    expect(
      filesLike(
        Array.from({ length: 99 }, (_, i) => `${i}.ts`),
        '',
      ),
    ).toHaveLength(20);
  });
});

describe('keys (F10)', () => {
  const key = (k: string, o: object = {}) =>
    ({
      key: k,
      code: '',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...o,
    }) as KeyboardEvent;
  it('go by the place of a key, and leave the browser its own', () => {
    const cmd = { metaKey: true };
    expect(actOf(key('k', cmd), true, false)).toBe('search');
    expect(actOf(key('k', { ctrlKey: true }), true, true)).toBeNull();
    expect(actOf(key('K', { ctrlKey: true }), false, true)).toBe('search');
    expect(actOf(key('f', cmd), true, true)).toBe('find');
    expect(actOf(key('f', cmd), true, false)).toBeNull();
    // A German keyboard has "ü" there.
    const left = { ...cmd, shiftKey: true, code: 'BracketLeft' };
    expect(actOf(key('Ü', left), true, true)).toBe('before');
    expect(actOf(key('{', left), true, false)).toBeNull();
    expect(actOf(key('/', { ...cmd, shiftKey: true, code: 'Digit7' }), true, true)).toBe('keys');
    expect(actOf(key('Escape'), true, false)).toBe('stop');
    expect(actOf(key('k'), true, true)).toBeNull();
  });

  it('another chat: round the list, and from its start where none is open', () => {
    expect(neighbour(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(neighbour(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(neighbour(['a', 'b'], undefined, 1)).toBe('a');
    expect(neighbour([], 'a', 1)).toBeUndefined();
  });

  it('finds text across pieces of it', () => {
    expect(hitsIn(['Hello ', 'wor', 'ld, HELLO'], 'hello')).toEqual([
      { from: [0, 0], to: [0, 5] },
      { from: [2, 4], to: [2, 9] },
    ]);
    expect(hitsIn(['wor', 'ld'], 'world')).toEqual([{ from: [0, 0], to: [1, 2] }]);
    expect(hitsIn(['a', '\n', 'b'], 'ab')).toEqual([]);
    expect(hitsIn(['abc'], ' ')).toEqual([]);
  });
});
