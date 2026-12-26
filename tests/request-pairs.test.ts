/**
 * How well a detector tells that two requests are about the same thing, on forty written pairs.
 * It holds what `main` does today with the words of titles, so that a change can be compared with it.
 */
import { expect, it } from 'vitest';
import { titleTerms } from '../packages/protocol/src';
import { REQUEST_PAIRS, type RequestPair } from './fixtures/request-pairs';

export function measure(alike: (a: string, b: string) => boolean) {
  const said = REQUEST_PAIRS.filter((p) => alike(p.a, p.b));
  const names = (all: RequestPair[]) => all.map((p) => `${p.why}: ${p.a} | ${p.b}`);
  return {
    missed: names(REQUEST_PAIRS.filter((p) => p.same && !said.includes(p))),
    falseAlarms: names(said.filter((p) => !p.same)),
  };
}
const shared = (least: number) => (a: string, b: string) => {
  const mine = new Set(titleTerms(a));
  return titleTerms(b).filter((t) => mine.has(t)).length >= least;
};

it('has twenty pairs of each kind', () => {
  expect(REQUEST_PAIRS.filter((p) => p.same)).toHaveLength(20);
  expect(REQUEST_PAIRS.filter((p) => !p.same)).toHaveLength(20);
});

it('shared words, as tasks are compared today, miss nearly all and are often wrong', () => {
  const two = measure(shared(2));
  expect([two.missed.length, two.falseAlarms.length]).toEqual([18, 9]);
  // Asking for less finds more and is wrong more often: other words do not mend it.
  const one = measure(shared(1));
  expect([one.missed.length, one.falseAlarms.length]).toEqual([10, 14]);
});
