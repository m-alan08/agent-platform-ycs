import type { WeekRepository } from '@ycs/protocol';
import { describe, expect, it } from 'vitest';
import { fourWeeksLine, weekGroups } from '../src/lib/week';

const none: WeekRepository = {
  projectId: 'prj_1',
  name: 'shop',
  ...{ merged: [], openLong: [], waiting: [], handovers: [], questions: [], local: [] },
  fourWeeks: { opened: 0, merged: 0, medianHoursToMerge: null },
};
const at = '2027-01-01T00:00:00.000Z';
const chat = { chatId: 'cht_1', title: 'Add b', person: 'maya' };

describe('the week of a repository', () => {
  it('shows only the kinds that have something', () => {
    expect(weekGroups(none)).toEqual([]);
    const groups = weekGroups({
      ...none,
      merged: [{ ...chat, number: 3, url: 'u', ai: 'Claude', at }],
      waiting: [
        { ...chat, why: 'sign_in', on: 'maya', since: at },
        { ...chat, why: 'owner', on: 'the owner', since: at },
      ],
      handovers: [{ chatId: null, title: 'Add c', from: 'maya', to: 'adam', since: at }],
      questions: [{ chatId: 'cht_2', from: 'maya', to: null, since: at }],
    });
    expect(groups.map((g) => g.label)).toEqual([
      'Merged',
      'Waiting on a person',
      'Handed over, not taken',
      'Asked, not answered',
    ]);
    expect(groups[0]!.rows[0]).toMatchObject({ chatId: 'cht_1', note: 'maya, Claude' });
    expect(groups[1]!.rows.map((r) => r.note)).toEqual([
      'maya has to sign in to its AI',
      'Waits for your yes',
    ]);
    // A chat that is gone has no link, and nobody is named who is not known.
    expect(groups[2]!.rows[0]).toMatchObject({ chatId: null, note: 'maya to adam' });
    expect(groups[3]!.rows[0]!.text).toBe('maya’s AI asks a teammate’s');
  });

  it('says the four weeks in one line, and nothing where there was no pull request', () => {
    expect(fourWeeksLine(none)).toBe('');
    const of = (fourWeeks: WeekRepository['fourWeeks']) => fourWeeksLine({ ...none, fourWeeks });
    expect(of({ opened: 5, merged: 3, medianHoursToMerge: 6.4 })).toBe(
      '4 weeks: 5 opened, 3 merged, 6h to merge',
    );
    expect(of({ opened: 2, merged: 0, medianHoursToMerge: null })).toBe(
      '4 weeks: 2 opened, 0 merged',
    );
    expect(of({ opened: 1, merged: 1, medianHoursToMerge: 0.2 })).toContain('12m to merge');
    expect(of({ opened: 1, merged: 1, medianHoursToMerge: 72 })).toContain('3d to merge');
  });
});
