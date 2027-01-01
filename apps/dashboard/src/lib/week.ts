/** The week of a repository as lines for the Team page: what each kind is called, and its rows. */
import type { WeekRepository, WeekWaiting } from '@ycs/protocol';

export interface WeekRow {
  key: string;
  /** Null: the chat is gone. */
  chatId: string | null;
  text: string;
  /** Who, in a few words. */
  note: string;
  /** Since when, or when. */
  at: string;
}
export interface WeekGroup {
  label: string;
  rows: WeekRow[];
}

const WAITS: Record<WeekWaiting['why'], (w: WeekWaiting) => string> = {
  asks: (w) => `Its AI asks ${w.on}`,
  overlap: (w) => `${w.on} decides on an overlap`,
  sign_in: (w) => `${w.on} has to sign in to its AI`,
  owner: () => 'Waits for your yes',
};

const by = (person: string, ai: string | null) => (ai ? `${person}, ${ai}` : person);

/** Only the kinds that have something. */
export function weekGroups(r: WeekRepository): WeekGroup[] {
  const groups: WeekGroup[] = [
    {
      label: 'Merged',
      rows: r.merged.map((p) => ({
        ...{ key: `m${p.chatId}${p.number}`, chatId: p.chatId, text: p.title },
        ...{ note: by(p.person, p.ai), at: p.at },
      })),
    },
    {
      label: 'Open over 3 days',
      rows: r.openLong.map((p) => ({
        ...{ key: `o${p.chatId}${p.number}`, chatId: p.chatId, text: p.title },
        ...{ note: by(p.person, p.ai), at: p.at },
      })),
    },
    {
      label: 'Waiting on a person',
      rows: r.waiting.map((w) => ({
        ...{ key: `w${w.chatId}${w.why}`, chatId: w.chatId, text: w.title },
        ...{ note: WAITS[w.why](w), at: w.since },
      })),
    },
    {
      label: 'Handed over, not taken',
      rows: r.handovers.map((h, i) => ({
        ...{ key: `h${i}`, chatId: h.chatId, text: h.title },
        ...{ note: `${h.from} to ${h.to}`, at: h.since },
      })),
    },
    {
      label: 'Asked, not answered',
      rows: r.questions.map((q, i) => ({
        ...{ key: `q${i}`, chatId: q.chatId },
        text: `${q.from}’s AI asks ${q.to ? `${q.to}’s` : 'a teammate’s'}`,
        ...{ note: '', at: q.since },
      })),
    },
    {
      label: 'On one computer only, untouched 3 days',
      rows: r.local.map((c) => ({
        ...{ key: `l${c.chatId}`, chatId: c.chatId, text: c.title, note: c.person, at: c.since },
      })),
    },
  ];
  return groups.filter((g) => g.rows.length);
}

const hours = (h: number) =>
  h < 1
    ? `${Math.max(1, Math.round(h * 60))}m`
    : h < 48
      ? `${Math.round(h)}h`
      : `${Math.round(h / 24)}d`;

/** The last four weeks in one line. Empty when no pull request came from a chat. */
export function fourWeeksLine({ fourWeeks: f }: WeekRepository): string {
  if (!f.opened && !f.merged) return '';
  const median = f.medianHoursToMerge === null ? '' : `, ${hours(f.medianHoursToMerge)} to merge`;
  return `4 weeks: ${f.opened} opened, ${f.merged} merged${median}`;
}
