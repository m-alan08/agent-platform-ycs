/**
 * (1.21.0) What Agentycs adds to an answer, when the server is as far away as the real one: 0.3 s for
 * each request of the worker. The AI is a stand-in; no model is called.
 */
import { expect, it } from 'vitest';
import { REPO, team, until } from './fixtures/two-people';

const FAR = 300;

it.each([
  ['in a repository', REPO],
  ['without one', null],
])('an answer %s begins and ends at once', async (_, repository) => {
  const { adam, logged } = await team({ own: true, farMs: FAR });
  const before: number[] = [];
  const after: number[] = [];
  let id = '';
  for (let n = 0; n < 4; n++) {
    // The worker asks for work again.
    await new Promise((r) => setTimeout(r, 2 * FAR));
    const asked = performance.now();
    if (n) await adam.say(id, `More ${n}`);
    else id = await adam.ask('Hello', repository);
    const turn = await adam.begins();
    before.push(performance.now() - asked);
    if (repository) turn.changes(`src/${n}.ts`);
    await new Promise((r) => setTimeout(r, 400));
    const ended = performance.now();
    turn.ends();
    await until(async () => (await adam.look(id)).chat.status.state === 'done');
    after.push(performance.now() - ended);
  }
  const all = (x: number[]) => x.map(Math.round).join(', ');
  console.log(`${repository ?? 'no repository'}: ${all(before)} ms before, ${all(after)} ms after`);
  console.log(logged.filter((l) => l.includes('(ms:')).join('\n'));
  // The way to the worker takes half of the time already.
  expect(Math.min(...before.slice(1))).toBeLessThan(500);
  expect(before[0]).toBeLessThan(900);
  // Two ways: the last words, and that it is over.
  expect(Math.min(...after)).toBeLessThan(2 * FAR);
});
