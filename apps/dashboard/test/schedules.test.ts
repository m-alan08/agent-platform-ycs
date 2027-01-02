import { describe, expect, it } from 'vitest';
import type { ChatListItem, ChatSchedule } from '@ycs/protocol';
import { awayLabel, isAway } from '../src/lib/by-repository';
import {
  alsoChoices,
  localValue,
  momentOf,
  standingLine,
  stoppedOf,
  tomorrowMorning,
  whenLine,
} from '../src/lib/schedules';

const s = (more: Partial<ChatSchedule>) =>
  ({
    ...{ id: 'sch_1', text: 'Run the checks', repeat: 'daily', failures: 0 },
    ...{ at: '2027-03-26T08:00:00.000Z', nextAt: '2027-03-27T08:00:00.000Z' },
    ...{ timeZone: 'Europe/Vienna' },
    ...more,
  }) as ChatSchedule;

describe('when a scheduled message is sent, in words', () => {
  it('names the time on the clock of its own time zone', () => {
    expect(whenLine(s({}), 'en-GB')).toBe('Every day at 09:00');
    expect(whenLine(s({ repeat: 'weekdays' }), 'en-GB')).toBe('Weekdays at 09:00');
    expect(whenLine(s({ repeat: 'weekly' }), 'en-GB')).toBe('Fridays at 09:00');
    expect(whenLine(s({ repeat: 'once', nextAt: '2027-03-26T08:00:00.000Z' }), 'en-GB')).toBe(
      '26 Mar, 09:00',
    );
  });

  it('says how it stands only where it is not simply waiting for its time', () => {
    expect(standingLine(s({}))).toBeNull();
    expect(standingLine(s({ paused: true, nextAt: null }))).toBe('Paused');
    expect(standingLine(s({ pending: { chatId: 'cht_1', offline: true } }))).toBe(
      'Scheduled, waiting for your computer',
    );
    expect(standingLine(s({ pending: { chatId: 'cht_1' } }))).toBe('Sent, waiting for the answer');
    // The reason is the server's own, word for word.
    const stopped = s({
      stopped: true,
      last: { at: '2027-03-26T08:00:00.000Z', reason: 'No room.' },
    });
    expect(standingLine(stopped)).toBe('Stopped: No room.');
    expect(stoppedOf([s({}), stopped])).toEqual([stopped]);
    expect(stoppedOf(undefined)).toEqual([]);
  });

  it('offers nine tomorrow morning, and takes no time that has passed', () => {
    const now = new Date(2027, 0, 5, 16, 30);
    expect(tomorrowMorning(now)).toBe('2027-01-06T09:00');
    expect(localValue(now)).toBe('2027-01-05T16:30');
    expect(momentOf('2027-01-06T09:00', now)).toBe(new Date(2027, 0, 6, 9).toISOString());
    expect(momentOf('2027-01-05T16:00', now)).toBeNull();
    expect(momentOf('', now)).toBeNull();
  });
});

describe('the same message to several AIs', () => {
  const ais = [
    { id: 'a', name: 'ChatGPT' },
    { id: 'b', name: 'Gemini' },
    { id: 'c', name: 'Grok' },
  ];
  it('offers each other AI, and both others while that is three chats at most', () => {
    expect(alsoChoices(ais.slice(0, 1))).toEqual([{ ids: ['a'], label: 'and ChatGPT' }]);
    expect(alsoChoices(ais.slice(0, 2)).at(-1)).toEqual({
      ids: ['a', 'b'],
      label: 'and ChatGPT, Gemini',
    });
    expect(alsoChoices(ais).every((c) => c.ids.length === 1)).toBe(true);
  });

  it('a chat whose person kept another one of its set leaves the list', () => {
    const chat = (more: object) =>
      ({ id: 'c1', status: { state: 'done' }, ...more }) as ChatListItem;
    expect(isAway(chat({ kept: false }), '/')).toBe(true);
    expect(isAway(chat({ kept: true }), '/')).toBe(false);
    expect(isAway(chat({}), '/')).toBe(false);
    // Not while it is open, or still at work.
    expect(isAway(chat({ kept: false }), '/chats/c1')).toBe(false);
    expect(isAway(chat({ kept: false, status: { state: 'working' } }), '/')).toBe(false);
  });

  it('the fold that holds it does not call it merged', () => {
    const chat = (more: object) => ({ id: 'c1', ...more }) as ChatListItem;
    expect(awayLabel([chat({ landed: 'merged' }), chat({ landed: 'closed' })])).toBe('Merged');
    expect(awayLabel([chat({ kept: false })])).toBe('Not kept');
    expect(awayLabel([chat({ kept: false }), chat({ landed: 'merged' })])).toBe('Put away');
    // Merged counts, whatever was kept.
    expect(awayLabel([chat({ kept: false, landed: 'merged' })])).toBe('Merged');
  });
});
