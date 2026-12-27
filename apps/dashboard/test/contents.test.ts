import { describe, expect, it } from 'vitest';
import { atMost, keeper } from '../src/lib/contents';
import { firstOf } from '../src/lib/first';

describe('the contents of files', () => {
  it('are loaded once, and the oldest go when it is too much', async () => {
    const asked: string[] = [];
    const get = keeper((id) => {
      asked.push(id);
      return Promise.resolve(new Blob([id]));
    }, 100);
    const file = (id: string, size = 40) => ({ id, size });
    await Promise.all([get(file('a')), get(file('a')), get(file('b'))]);
    expect(asked).toEqual(['a', 'b']);
    await get(file('a')); // now `b` is the oldest
    await get(file('c'));
    await get(file('a'));
    await get(file('b'));
    expect(asked).toEqual(['a', 'b', 'c', 'b']);
    expect(await (await get(file('huge', 1000))).text()).toBe('huge');
  });

  it('are asked for again after a failure', async () => {
    let n = 0;
    const get = keeper(
      () => (n++ ? Promise.resolve(new Blob(['x'])) : Promise.reject(new Error('lost'))),
      100,
    );
    await expect(get({ id: 'a', size: 1 })).rejects.toThrow('lost');
    expect(await (await get({ id: 'a', size: 1 })).text()).toBe('x');
  });
});

it('no more than two are drawn at once, and none that nobody sees any more', async () => {
  const run = atMost(2);
  let now = 0;
  let most = 0;
  const job = async () => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    return 'drawn';
  };
  const failing = run(
    () => Promise.reject(new Error('damaged')),
    () => true,
  );
  const all = [true, true, false, true, true].map((wanted) => run(job, () => wanted));
  await expect(failing).rejects.toThrow('damaged');
  expect(await Promise.all(all)).toEqual(['drawn', 'drawn', undefined, 'drawn', 'drawn']);
  expect(most).toBe(2);
});

it('of the places of one file, the first on the page shows it', () => {
  const join = firstOf<number>((a, b) => a < b);
  const said: Record<number, boolean> = {};
  const at = (key: string, n: number) => join(key, n, (first) => (said[n] = first));
  const leave5 = at('x', 5);
  expect(said[5]).toBe(true);
  const leave2 = at('x', 2);
  at('x', 9);
  at('y', 7);
  expect(said).toEqual({ 5: false, 2: true, 9: false, 7: true });
  leave2();
  expect(said[5]).toBe(true);
  leave5();
  expect(said[9]).toBe(true);
});
