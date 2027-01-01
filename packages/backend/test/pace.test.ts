/** When a limit is used up at the pace of now: the arithmetic, and every case where it says nothing. */
import { describe, expect, it } from 'vitest';
import { type Reading, usedUpAt } from '../src/services/pace';

const NOW = new Date('2027-01-01T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const RESET = at(3 * HOUR);
/** Readings of the window that runs now, as [minutes ago, percent]. */
const read = (points: [number, number][], resetsAt: string | null = RESET): Reading[] =>
  points.map(([ago, usedPercent]) => ({ usedPercent, resetsAt, readAt: at(-ago * MINUTE) }));
const five = (usedPercent: number, resetsAt: string | null = RESET) => ({
  kind: 'five_hour' as const,
  usedPercent,
  resetsAt,
});
const minutes = (d: Date | null) => d && Math.round((d.getTime() - NOW.getTime()) / MINUTE);

describe('when a limit is used up at this pace', () => {
  it('follows the readings of the window that runs', () => {
    // 30 points in 30 minutes, 40 to go.
    const steady = read([
      [30, 30],
      [20, 40],
      [10, 50],
      [0, 60],
    ]);
    expect(minutes(usedUpAt(steady, five(60), NOW))).toBe(40);
    // Given in any order, it is the same.
    expect(minutes(usedUpAt([...steady].reverse(), five(60), NOW))).toBe(40);
    // What was used since the last reading was kept counts, and so does the time since.
    expect(
      minutes(
        usedUpAt(
          read([
            [40, 30],
            [30, 40],
            [10, 50],
          ]),
          five(50.9),
          NOW,
        ),
      ),
    ).toBe(94);
  });

  it('says nothing when that would be after the reset', () => {
    const slow = read([
      [60, 10],
      [30, 12],
      [5, 14],
    ]);
    // 4 points an hour, 86 to go, three hours left.
    expect(usedUpAt(slow, five(14), NOW)).toBeNull();
    expect(usedUpAt(slow, five(14, at(30 * HOUR)), NOW)).toBeNull();
  });

  it('says nothing from one reading, or from two', () => {
    expect(usedUpAt([], five(60), NOW)).toBeNull();
    expect(usedUpAt(read([[20, 30]]), five(60), NOW)).toBeNull();
    expect(
      usedUpAt(
        read([
          [20, 30],
          [5, 50],
        ]),
        five(60),
        NOW,
      ),
    ).toBeNull();
  });

  it('says nothing while the use is flat, or too short to tell', () => {
    expect(
      usedUpAt(
        read([
          [60, 40],
          [30, 40],
          [5, 40],
        ]),
        five(40),
        NOW,
      ),
    ).toBeNull();
    expect(
      usedUpAt(
        read([
          [60, 40],
          [30, 40.4],
          [5, 41],
        ]),
        five(41),
        NOW,
      ),
    ).toBeNull();
    // A burst of three minutes is no pace.
    expect(
      usedUpAt(
        read([
          [3, 40],
          [2, 50],
          [1, 60],
        ]),
        five(60),
        NOW,
      ),
    ).toBeNull();
    // Nothing was read for most of an hour: nobody is using it now.
    expect(
      usedUpAt(
        read([
          [80, 30],
          [70, 50],
          [60, 70],
        ]),
        five(70),
        NOW,
      ),
    ).toBeNull();
    // What lies further back than an hour and a half is not the pace of now.
    expect(
      usedUpAt(
        read([
          [200, 10],
          [150, 30],
          [100, 50],
        ]),
        five(50),
        NOW,
      ),
    ).toBeNull();
  });

  it('counts only the window that runs now when a reset lies in the history', () => {
    const before = read(
      [
        [50, 80],
        [40, 90],
        [35, 97],
      ],
      at(-30 * MINUTE),
    );
    // Two readings since the reset: not enough, whatever the old window was at.
    expect(
      usedUpAt(
        [
          ...before,
          ...read([
            [20, 5],
            [10, 15],
          ]),
        ],
        five(15),
        NOW,
      ),
    ).toBeNull();
    const since = read([
      [25, 5],
      [15, 25],
      [5, 45],
    ]);
    // 40 points in 25 minutes, 55 to go.
    expect(minutes(usedUpAt([...before, ...since], five(45), NOW))).toBe(34);
    // The same window, whose service counted its end a few seconds differently.
    const near = since.map((r) => ({ ...r, resetsAt: at(3 * HOUR + 20_000) }));
    expect(minutes(usedUpAt(near, five(45), NOW))).toBe(34);
    // A reading that does not say when it resets belongs to no window.
    expect(
      usedUpAt(
        read(
          [
            [25, 5],
            [15, 25],
            [5, 45],
          ],
          null,
        ),
        five(45),
        NOW,
      ),
    ).toBeNull();
  });

  it('starts again where the percent went down', () => {
    // It fell with the same reset time: a new count. Only what came after it is a pace.
    const fell = read([
      [50, 60],
      [40, 80],
      [30, 20],
      [20, 30],
      [10, 40],
    ]);
    // 20 points in 30 minutes since, 60 to go.
    expect(minutes(usedUpAt(fell, five(40), NOW))).toBe(90);
    expect(usedUpAt(fell.slice(0, 4), five(30), NOW)).toBeNull();
    // It reads less now than it last did: nothing is known of this count yet.
    expect(
      usedUpAt(
        read([
          [30, 30],
          [20, 40],
          [10, 50],
        ]),
        five(20),
        NOW,
      ),
    ).toBeNull();
  });

  it('takes no reading from the future, and no window that is over', () => {
    // A clock that went back leaves readings ahead of now: they are not evidence.
    const ahead = read([
      [-10, 30],
      [-5, 40],
      [-1, 50],
    ]);
    expect(usedUpAt(ahead, five(60), NOW)).toBeNull();
    const mixed = [
      ...read([
        [30, 30],
        [20, 40],
        [10, 50],
      ]),
      ...read([[-5, 55]]),
    ];
    expect(minutes(usedUpAt(mixed, five(60), NOW))).toBe(40);
    const steady = read([
      [30, 30],
      [20, 40],
      [10, 50],
    ]);
    expect(usedUpAt(steady, five(60, at(-MINUTE)), NOW)).toBeNull();
    expect(usedUpAt(steady, five(60, null), NOW)).toBeNull();
    expect(usedUpAt(steady, five(60, 'no time'), NOW)).toBeNull();
    expect(usedUpAt(steady, five(100), NOW)).toBeNull();
    expect(
      usedUpAt([{ ...steady[0]!, readAt: 'no time' }, ...steady.slice(1)], five(60), NOW),
    ).toBeNull();
  });

  it('judges a week by the whole week, once it holds a day', () => {
    const reset = at(4 * 24 * HOUR);
    const week = (usedPercent: number) => ({ kind: 'week' as const, usedPercent, resetsAt: reset });
    const morning = read(
      [
        [300, 10],
        [200, 20],
        [100, 30],
      ],
      reset,
    );
    expect(usedUpAt(morning, week(30), NOW)).toBeNull();
    // 60 points in two days, 30 to go: in one day.
    const days = read(
      [
        [48 * 60, 10],
        [30 * 60, 40],
        [20 * 60, 70],
      ],
      reset,
    );
    expect(minutes(usedUpAt(days, week(70), NOW))).toBe(24 * 60);
    const month = {
      kind: 'other' as const,
      span: 'month' as const,
      usedPercent: 70,
      resetsAt: reset,
    };
    expect(minutes(usedUpAt(days, month, NOW))).toBe(24 * 60);
  });

  it('says nothing of a limit whose length nobody knows', () => {
    const steady = read([
      [30, 30],
      [20, 40],
      [10, 50],
    ]);
    expect(usedUpAt(steady, { kind: 'other', usedPercent: 60, resetsAt: RESET }, NOW)).toBeNull();
    const day = { kind: 'other' as const, span: 'day' as const, usedPercent: 60, resetsAt: RESET };
    expect(minutes(usedUpAt(steady, day, NOW))).toBe(40);
  });
});
