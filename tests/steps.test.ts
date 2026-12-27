/** What an AI did between two things that it said, as one line. */
import { expect, it } from 'vitest';
import type { ChatPart, PartOf } from '../packages/protocol/src';
import {
  doneLine,
  stepOf,
  stepWords,
  stretches,
  thoughtFor,
} from '../apps/dashboard/src/lib/steps';

const at = '2026-12-27T10:00:00.000Z';
let n = 0;
const id = () => `p${++n}`;
const text = (text = 'Hi'): ChatPart => ({ id: id(), kind: 'text', at, text });
const thought = (text = 'Hm', seconds?: number): ChatPart => ({
  ...{ id: id(), kind: 'thinking', at, text },
  ...(seconds ? { seconds } : {}),
});
const did = (
  act: PartOf<'tool'>['act'],
  title: string,
  state: PartOf<'tool'>['state'] = 'done',
  files?: string[],
): ChatPart => ({
  ...{ id: id(), kind: 'tool', at, name: 'T', act, title, state },
  ...(files ? { files: files.map((path) => ({ path, diff: '', added: 1, removed: 0 })) } : {}),
});
const notice = (level: 'info' | 'error' | 'detail'): ChatPart => ({
  ...{ id: id(), kind: 'notice', at, level, text: level },
});
const ask = (state: 'open' | 'answered', option?: string, about: 'tool' | 'choice' = 'tool') =>
  ({
    ...{ id: id(), kind: 'ask', at, about, title: 'Run it?', state },
    options: [
      { id: 'yes', label: 'Yes', kind: 'yes' },
      { id: 'no', label: 'No', kind: 'no' },
    ],
    ...(option ? { answer: { option } } : {}),
  }) as ChatPart;
const todo = (): ChatPart => ({ id: id(), kind: 'todo', at, items: [{ text: 'A', state: 'now' }] });

/** `3` for a line of three steps, else the kind of what stands by itself. */
const shape = (parts: ChatPart[]) =>
  stretches(parts).map((x) => ('part' in x ? x.part.kind : x.steps.length));

it('there is one line between two texts, and lists and notices stand below it', () => {
  expect(shape([text(), thought(), did('code', 'a'), text(), did('read', 'b'), text()])).toEqual([
    ...['text', 2, 'text', 1, 'text'],
  ]);
  expect(
    shape([did('code', 'a'), todo(), did('code', 'b'), notice('error'), did('code', 'c')]),
  ).toEqual([3, 'todo', 'notice']);
  expect(shape(Array.from({ length: 300 }, () => did('code', 'a')))).toEqual([300]);
  // What shows nothing does not divide it.
  expect(
    shape([did('code', 'a'), text(' '), thought(''), notice('detail'), did('code', 'b')]),
  ).toEqual([2]);
});

it('a question is never folded, but a yes to a step is a part of it', () => {
  expect(shape([did('code', 'a'), ask('open')])).toEqual([1, 'ask']);
  expect(shape([did('code', 'a'), ask('answered', 'yes'), did('code', 'b')])).toEqual([3]);
  expect(shape([did('code', 'a'), ask('answered', 'no'), did('code', 'b')])).toEqual([1, 'ask', 1]);
  expect(shape([did('code', 'a'), ask('answered', 'yes', 'choice')])).toEqual([1, 'ask']);
});

it('counts what was done, each file once', () => {
  const run = (k: number) => Array.from({ length: k }, (_, i) => did('code', `c${i}`));
  expect(
    doneLine([
      ...run(5),
      did('file', 'a.ts', 'done', ['a.ts']),
      did('file', 'a.ts', 'done', ['a.ts']),
      ...['x', 'y', 'z', 'z'].map((f) => did('read', f)),
    ]),
  ).toBe('Ran 5 commands, changed 1 file, read 3 files');
  expect(
    doneLine([thought(), did('file', 'a, b', 'done', ['a', 'b']), did('code', 'x', 'failed')]),
  ).toBe('Ran 1 command, changed 2 files, 1 failed');
  expect(doneLine([did('code', 'x', 'denied'), did('code', 'y', 'stopped')])).toBe(
    'Ran 1 command, 1 not allowed, 1 stopped',
  );
  expect(doneLine([did('read', 'x', 'failed'), did('file', 'y', 'failed')])).toBe('2 steps failed');
  expect(
    doneLine([
      did('search', 'q'),
      did('page', 'u'),
      did('page', 'v'),
      did('helper', 'h'),
      did('other', 'o'),
    ]),
  ).toBe('Searched the web, opened 2 pages, used 1 helper, used 1 tool');
  expect(doneLine([thought('a', 3), thought('b', 4)])).toBe('');
  expect(thoughtFor([thought('a', 3), did('code', 'x'), thought('b', 4)])).toBe(7);
});

it('says what it does now', () => {
  const words = (steps: ChatPart[]) => {
    const p = stepOf(steps);
    return p && stepWords(p);
  };
  expect(words([did('code', 'a'), did('code', 'npm test', 'running'), did('read', 'b')])).toBe(
    'Running npm test',
  );
  expect(words([did('code', 'npm test')])).toBe('Ran npm test');
  expect(words([did('code', 'npm test'), thought()])).toBeNull();
});

it('what the person said meanwhile stands between two lines of steps', () => {
  const said: ChatPart = { id: 'said:1', kind: 'said', at, text: 'Use tea' };
  const all = [did('read', 'a.ts'), did('read', 'b.ts'), said, did('read', 'c.ts')];
  expect(shape(all)).toEqual([2, 'said', 1]);
});
