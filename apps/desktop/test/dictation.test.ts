/** Dictation without a window and without a microphone. How well it hears: scripts/voice-cases.ts, on a Mac. */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dictation } from '@ycs/protocol';
import { QUIET, heard, namesIn, withSpoken } from '../../dashboard/src/lib/dictation';
import { Dictating, type DictatingOptions } from '../src/dictation';
import { alike, written } from '../src/words';

const NAMES = ['getUser', 'loadUser', 'run-end.ts', 'chat files.ts'];

describe('F3: names are written as in code', () => {
  it.each([
    ['Fix the O off callback on Lockelhist.', '', 'Fix the OAuth callback on localhost.'],
    [
      'Fix the call back on Local Hurst.',
      'Fix the call back on localhost',
      'Fix the call back on localhost.',
    ],
    [
      'Add a use effect hook that loads the user.',
      'Add a useEffect hook that loadUser',
      'Add a useEffect hook that loads the user.',
    ],
    [
      'Rename the function, get user to load user.',
      '',
      'Rename the function, getUser to loadUser.',
    ],
    ['Update the read, me, and the change log.', '', 'Update the README, and the changelog.'],
    ['Open a pool request.', '', 'Open a pull request.'],
    ['Open (run end.ts), please.', '', 'Open (run-end.ts), please.'],
    ['Open run end dot ts.', '', 'Open run-end.ts.'],
    ['Run V test again.', 'Run the test again', 'Run vitest again.'],
    ['Cars, the J-Song is wrong.', '', 'Cars, the JSON is wrong.'],
    ['Start the doctor container.', '', 'Start the Docker container.'],
    ['Install it within PM and go on.', '', 'Install it with npm and go on.'],
    ['Replace used steak with a reducer.', '', 'Replace useState with a reducer.'],
    ['Fix the wealth cal back now.', '', 'Fix the OAuth callback now.'],
    ['Build a Jocker image.', '', 'Build a Docker image.'],
    ['Keep it in post-Gur SQL and go on.', '', 'Keep it in PostgreSQL and go on.'],
    ['The J-Sun file and the Jason object.', '', 'The JSON file and the JSON object.'],
    ['The wed hook is called.', '', 'The webhook is called.'],
    ['Log in with O off and go on.', '', 'Log in with OAuth and go on.'],
    ['Run and PM install now.', '', 'Run npm install now.'],
    // Between the same words, less must sound alike.
    [
      'Is there a web for failed payment?',
      'Is there a webhook for failed payments?',
      'Is there a webhook for failed payment?',
    ],
    [
      "Convert this from Java's scripted now.",
      'Convert this from JavaScript now',
      'Convert this from JavaScript now.',
    ],
  ])('%s', (said, second, right) => expect(written(said, second, NAMES)).toBe(right));

  it.each([
    'Read me a story, and how do I get user feedback?',
    'He read me the log of the change.',
    'Take the car to a v test drive.',
    'My son and I use state parks.',
    'We need to change. Log it.',
    '',
    'Öffne die Datei und lies sie vor.',
    'The doctor said that we used steak in the recipe.',
    'Finish it within PM hours.',
    'Jason and Anna file their taxes.',
    'I live with often tired people and post great recipes.',
    'Put it on the local list of shops.',
  ])('leaves other words alone: %s', (said) => expect(written(said, '', NAMES)).toBe(said));

  it('puts a name in only where something like it was said', () => {
    expect(written('Send it to Anna.', 'localhost Send it to Anna')).toBe('Send it to Anna.');
    expect(written('Is there a table for two?', 'Is there a webhook for two')).toBe(
      'Is there a table for two?',
    );
    expect(alike('', 'a')).toBe(0);
    expect(alike('abc', 'abc')).toBe(1);
  });
});

describe('F1: where it goes', () => {
  const put = (before: string, said: string, after = '', max = 1_000) =>
    withSpoken({ before, after }, said, max);
  it('stands at the cursor with the spaces it needs', () => {
    expect(put('', ' Hello.').text).toBe('Hello.');
    expect(put('Fix the', 'login').text).toBe('Fix the login');
    expect(put('Fix the ', 'login', 'page').text).toBe('Fix the login page');
    expect(put('Fix (', 'login', '), now').text).toBe('Fix (login), now');
    expect(put('One\n', 'two', '\nthree')).toEqual({ text: 'One\ntwo\nthree', at: 7, full: false });
  });
  it('E5: nothing said changes nothing', () =>
    expect(put('a ', '  ', ' b')).toEqual({ text: 'a  b', at: 2, full: false }));
  it('E6: stops where the message is full', () => {
    const r = put('ab', 'cdefgh', '', 6);
    expect(r).toEqual({ text: 'ab cde', at: 6, full: true });
    expect(put('abcdef', 'g', '', 6).text.length).toBeLessThanOrEqual(7);
  });
});

describe('the bars of the voice', () => {
  it('move on with each moment, and are dots in a quiet room', () => {
    const one = heard(QUIET, 0.9);
    expect(one).toHaveLength(QUIET.length);
    expect(one.at(-1)).toBeCloseTo(1);
    const two = heard(one, 0.15);
    expect(two.slice(-2).map((x) => Math.round(x))).toEqual([1, 0]);
    expect(heard(QUIET, 7).at(-1)).toBe(1);
  });
});

describe('E10: which names it is told', () => {
  it('those written as names, the newest first, each once', () => {
    expect(
      namesIn([
        'Open src/lib/old.ts',
        'getUser in `apps/run-end.ts`, then getUser and ChatTitle. Hello World',
      ]),
    ).toEqual(['getUser', 'run-end.ts', 'ChatTitle', 'old.ts']);
    expect(namesIn([])).toEqual([]);
    expect(namesIn([Array.from({ length: 500 }, (_, i) => `aName${i}`).join(' ')])).toHaveLength(
      60,
    );
  });
  it('is quick with a long chat', () => {
    const long = Array.from({ length: 400 }, (_, i) => `word ${i} `.repeat(400));
    const begun = performance.now();
    namesIn(long);
    expect(performance.now() - begun).toBeLessThan(1_500);
  });
});

describe('the helper', () => {
  let dir: string;
  let told: Dictation[];
  let d: Dictating;
  const says = (o: object) => writeFileSync(join(dir, 'says.json'), JSON.stringify(o));
  const make = (more: Partial<DictatingOptions> = {}) =>
    (d = new Dictating({
      program: join(import.meta.dirname, '../../../tests/setup/stand-in-dictate.mjs'),
      chosen: join(dir, 'chosen.json'),
      own: () => 'en-US',
      mayListen: () => Promise.resolve(true),
      say: (x) => told.push(x),
      log: () => {},
      lastMs: 300,
      ...more,
    }));
  const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), 5_000);
  const last = () => told.at(-1);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-dictate-'));
    told = [];
    vi.stubEnv('DICTATE_SAYS', join(dir, 'says.json'));
    chmodSync(join(import.meta.dirname, '../../../tests/setup/stand-in-dictate.mjs'), 0o755);
    make();
  });
  afterEach(() => {
    d.drop();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const LISTENS = [0, { is: 'listening' }];

  it('hands on the words as they come, and the last ones after "stop"', async () => {
    says({
      say: [
        LISTENS,
        [5, { is: 'level', level: 3 }],
        [10, { is: 'text', done: '', now: 'Open a pool' }],
      ],
      stop: [
        { is: 'text', done: 'Open a pool request.', now: '' },
        { is: 'end', why: 'stopped' },
      ],
    });
    await d.start(['runEnd']);
    await until(() => told.some((x) => x.is === 'text'));
    expect(told).toContainEqual({ is: 'level', level: 1 });
    d.stop();
    await until(() => last()?.is === 'end');
    expect(told.at(-2)).toEqual({ is: 'text', done: 'Open a pull request.', now: '' });
    expect(last()).toEqual({ is: 'end', why: 'stopped' });
    const words = JSON.parse(
      readFileSync(join(dir, 'says.json.log'), 'utf8').split('\n')[0]!.slice(6),
    ) as { words: string[] };
    expect(words.words[0]).toBe('runEnd');
    expect(words.words.length).toBeLessThanOrEqual(100);
  });

  it('E14: one that crashes, hangs or is not there ends it, and the words stay', async () => {
    says({ say: [LISTENS, [5, { is: 'text', done: 'One.', now: ' two' }], [30, 'crash']] });
    await d.start([]);
    await until(() => last()?.is === 'end');
    expect(told.slice(-2)).toEqual([
      { is: 'text', done: 'One. two', now: '' },
      { is: 'end', why: 'failed' },
    ]);
    says({ say: [LISTENS, [5, { is: 'text', done: 'One.', now: '' }]], stop: null });
    await d.start([]);
    await until(() => last()?.is === 'text');
    d.stop();
    await until(() => last()?.is === 'end');
    expect(last()).toEqual({ is: 'end', why: 'stopped' });
    told = [];
    says({ say: [] });
    make({ startMs: 100 });
    await d.start([]);
    await until(() => last()?.is === 'end');
    expect(last()).toEqual({ is: 'end', why: 'failed' });
    make({ program: join(dir, 'none') });
    expect(await d.languages()).toBeNull();
    told = [];
    await d.start([]);
    await until(() => last()?.is === 'end');
  });

  it('E12: says that the person refused, and why it stopped by itself', async () => {
    make({ mayListen: () => Promise.resolve(false) });
    await d.start([]);
    expect(told).toEqual([{ is: 'end', why: 'refused' }]);
    make();
    told = [];
    says({ say: [LISTENS, [5, { is: 'end', why: 'silent' }]] });
    await d.start([]);
    await until(() => last()?.is === 'end');
    expect(last()).toEqual({ is: 'end', why: 'silent' });
  });

  it('says nothing after it was dropped, also while macOS still asks', async () => {
    let yes!: (x: boolean) => void;
    make({ mayListen: () => new Promise((r) => (yes = r)) });
    const starting = d.start([]);
    d.drop();
    yes(true);
    await starting;
    make();
    // Late enough that whoever waits for the first is there before the second.
    says({ say: [LISTENS, [500, { is: 'text', done: 'late', now: '' }]] });
    await d.start([]);
    await until(() => last()?.is === 'listening');
    d.drop();
    await new Promise((r) => setTimeout(r, 700));
    expect(told).toEqual([{ is: 'listening' }]);
  });

  it('F4: keeps the language that was chosen, and only one it knows', async () => {
    expect(await d.languages()).toEqual({
      language: 'en-US',
      languages: ['de-DE', 'en-US', 'fr-FR'],
    });
    await d.choose('xx-XX');
    expect((await d.languages())?.language).toBe('en-US');
    await d.choose('de-DE');
    expect((await make().languages())?.language).toBe('de-DE');
    says({ say: [LISTENS] });
    await d.start([]);
    await until(() => last()?.is === 'listening');
    expect(readFileSync(join(dir, 'says.json.log'), 'utf8')).toMatch(/^de-DE /);
  });
});
