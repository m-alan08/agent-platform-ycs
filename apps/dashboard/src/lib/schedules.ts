/** Scheduled chats in words: when one is sent, and how it stands. Nothing here asks the server. */
import type { ChatSchedule, ScheduleRepeat } from '@ycs/protocol';

export const REPEATS: Array<{ id: ScheduleRepeat; label: string }> = [
  { id: 'once', label: 'Once' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'weekly', label: 'Every week' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** For an `<input type="datetime-local">`: this moment on the person's own clock. */
export const localValue = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** What the box starts with: nine tomorrow morning. */
export function tomorrowMorning(now: Date): string {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return localValue(d);
}

/** The moment that the box shows, or null while it shows none, or one that has passed. */
export function momentOf(value: string, now: Date): string | null {
  const t = new Date(value).getTime();
  return Number.isFinite(t) && t > now.getTime() ? new Date(t).toISOString() : null;
}

export const ownTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** "Every day at 09:00", "Mondays at 09:00", "3 Mar, 09:00": on the clock of its own time zone. */
export function whenLine(
  s: Pick<ChatSchedule, 'repeat' | 'at' | 'timeZone' | 'nextAt'>,
  locale?: string,
): string {
  const show = (at: string, how: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: s.timeZone, hourCycle: 'h23', ...how }).format(
      new Date(at),
    );
  const time = show(s.at, { hour: '2-digit', minute: '2-digit' });
  if (s.repeat === 'daily') return `Every day at ${time}`;
  if (s.repeat === 'weekdays') return `Weekdays at ${time}`;
  if (s.repeat === 'weekly') return `${show(s.at, { weekday: 'long' })}s at ${time}`;
  return show(s.nextAt ?? s.at, {
    ...{ day: 'numeric', month: 'short' },
    ...{ hour: '2-digit', minute: '2-digit' },
  });
}

/** How it stands, where that is not simply "it will be sent". The reason is the server's. */
export function standingLine(s: ChatSchedule): string | null {
  if (s.stopped) return `Stopped${s.last?.reason ? `: ${s.last.reason}` : ''}`;
  if (s.paused) return 'Paused';
  if (s.pending?.offline) return 'Scheduled, waiting for your computer';
  if (s.pending) return 'Sent, waiting for the answer';
  return null;
}

/** Those that stopped by themselves: their person has to look. */
export const stoppedOf = (all: ChatSchedule[] | undefined) => (all ?? []).filter((s) => s.stopped);

/**
 * Whom else to send the same first message to: each other AI alone, and all of them together when
 * that is still within `most` chats.
 */
export function alsoChoices(
  others: Array<{ id: string; name: string }>,
  most = 3,
): Array<{ ids: string[]; label: string }> {
  const one = others.map((a) => ({ ids: [a.id], label: `and ${a.name}` }));
  const all =
    others.length > 1 && others.length < most
      ? [{ ids: others.map((a) => a.id), label: `and ${others.map((a) => a.name).join(', ')}` }]
      : [];
  return [...one, ...all];
}
