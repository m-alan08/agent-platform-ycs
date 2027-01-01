/**
 * The limits of the person's AIs, for the sign in the menu bar and for a warning before one runs
 * out. Everything here is what the server says that a worker read: nothing is read from another
 * app, and nothing is worked out but which reading is the fullest. Knows nothing of Electron.
 */
import type { ChatAi, UsageWindow } from '@ycs/protocol';
import { NAMES, kindOf } from '../../dashboard/src/lib/ai-faces';
import { when } from '../../dashboard/src/lib/chats';
import { usageRows } from '../../dashboard/src/lib/usage';

/** From here on the five hours are nearly used, and the person is told. */
export const WARN_AT = 85;
/** Two reset times this close are the same window: services count down from "in N seconds". */
const SAME_WINDOW_MS = 5 * 60_000;

export type LimitAi = Pick<ChatAi, 'name' | 'provider' | 'app' | 'usage' | 'pace' | 'answers'>;

export interface AiLimits {
  /** One for each kind of AI: two computers with the same plan have the same limits. */
  key: string;
  name: string;
  /** Used of the five hours that run now, 0 to 100. Null: it has no such limit, or none was read. */
  five: number | null;
  /** "Claude · 62% · resets 3:10 PM", then its other limits, then what the server estimates. */
  lines: string[];
}

const running = (w: UsageWindow, now: Date) =>
  !w.resetsAt || Date.parse(w.resetsAt) > now.getTime();
const fiveOf = (ai: LimitAi) => ai.usage?.windows?.find((w) => w.kind === 'five_hour');
const small = (s: string) => s.replace(/^./, (c) => c.toLowerCase());

/** Those AIs of the person that answer and have a reading, each kind once: the newest reading. */
function eachKind(ais: LimitAi[]): { key: string; name: string; ai: LimitAi }[] {
  const newest = new Map<string, { key: string; name: string; ai: LimitAi }>();
  for (const ai of ais) {
    if (!ai.answers || !ai.usage) continue;
    const kind = kindOf(ai);
    const key = kind === 'other' ? `other ${ai.name}` : kind;
    const had = newest.get(key)?.ai;
    if (!had || Date.parse(ai.usage.reportedAt) > Date.parse(had.usage!.reportedAt))
      newest.set(key, { key, name: kind === 'other' ? ai.name : NAMES[kind], ai });
  }
  return [...newest.values()];
}

export function limitsOf(ais: LimitAi[], now = new Date()): AiLimits[] {
  return eachKind(ais).map(({ key, name, ai: a }) => {
    const five = fiveOf(a);
    // Without the limits of single models: the menu has one line for each limit of the plan.
    const rows = usageRows({ ...a, usage: { ...a.usage!, models: [] } }, now);
    const lines = rows.flatMap((r, i) => {
      // The five hours need no name: they are what the sign shows.
      const own = i === 0 && !!five && r.percent !== null;
      const parts = [
        ...(i === 0 ? [name] : []),
        ...(own ? [] : [r.label]),
        ...(r.percent === null ? [] : [`${r.percent}%`]),
        ...(r.resets ? [small(r.resets)] : []),
      ];
      return [parts.join(' · '), ...(r.pace ? [r.pace] : [])];
    });
    return {
      key,
      name,
      five: !five ? null : running(five, now) ? Math.round(five.usedPercent) : 0,
      lines,
    };
  });
}

/** What the sign shows: the fullest five hours among them. Null: nobody has such a reading. */
export function fullest(all: AiLimits[]): AiLimits | null {
  return all.reduce<AiLimits | null>(
    (most, a) => (a.five !== null && (most === null || a.five > most.five!) ? a : most),
    null,
  );
}

/** What was said already, so that each thing is said once. Kept in a file, across starts. */
export type Said = Record<
  string,
  {
    /** The reset time of the five hours that were warned about. `no-time`: its service gave none. */
    warned?: string;
    /** It reached a limit. `until`: when that one resets, if anybody said. */
    reached?: { until: string | null };
  }
>;

export interface Notice {
  title: string;
  body: string;
}

const sameWindow = (a: string | undefined, b: string) =>
  !!a && (a === b || Math.abs(Date.parse(a) - Date.parse(b)) <= SAME_WINDOW_MS);

/**
 * What to tell the person now, and what has been told from now on. One warning for each window of
 * five hours that passes 85%, and one word when a limit that was reached has reset.
 */
export function notices(
  ais: LimitAi[],
  said: Said,
  now = new Date(),
): { said: Said; say: Notice[] } {
  const next: Said = {};
  const say: Notice[] = [];
  const all = eachKind(ais);
  // Whoever is not listed now keeps what was said: offline, or signed out for a moment.
  for (const [key, was] of Object.entries(said))
    if (!all.some((a) => a.key === key)) next[key] = was;
  for (const { key, name, ai: a } of all) {
    const u = a.usage!;
    const was = said[key] ?? {};
    const now_: Said[string] = {};

    const five = fiveOf(a);
    if (five && running(five, now) && five.usedPercent >= WARN_AT) {
      const window = five.resetsAt ?? 'no-time';
      const told = five.resetsAt ? sameWindow(was.warned, five.resetsAt) : was.warned === window;
      if (!told)
        say.push({
          title: `${name}: ${Math.round(five.usedPercent)}% of its five hours used`,
          body: five.resetsAt ? `Resets ${when(five.resetsAt, now)}` : '',
        });
      now_.warned = told ? was.warned! : window;
    } else if (was.warned && was.warned !== 'no-time' && Date.parse(was.warned) > now.getTime()) {
      // The same five hours still run: a reading that dips under the mark does not warn twice.
      now_.warned = was.warned;
    }

    const windows = (u.windows ?? []).filter((w) => running(w, now));
    const full = windows.find((w) => w.usedPercent >= 100);
    const over = !!u.resetsAt && Date.parse(u.resetsAt) <= now.getTime();
    const reached = (u.state === 'limited' && !over) || !!full;
    if (reached) {
      now_.reached = {
        until: (u.state === 'limited' ? u.resetsAt : null) ?? full?.resetsAt ?? null,
      };
    } else if (was.reached) {
      const { until } = was.reached;
      // Before its time the limit has not reset: its service let it work again, and it does.
      if (!until || Date.parse(until) <= now.getTime())
        say.push({
          title: `${name} can work again`,
          body: until ? `Its limit reset ${when(until, now)}` : '',
        });
    }
    if (now_.warned || now_.reached) next[key] = now_;
  }
  return { said: next, say };
}

/**
 * The sign itself: a ring that is as full as the limit, drawn here so that no picture has to come
 * along. `size` by `size` points of four bytes each, of one grey `tone` and its cover, which is what
 * a menu bar wants. Null: an empty ring.
 */
export function ringBitmap(percent: number | null, size: number, tone = 0): Buffer {
  const out = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const outer = size / 2 - size / 16;
  const inner = outer - Math.max(2, size / 6);
  const part = Math.min(Math.max(percent ?? 0, 0), 100) / 100;
  const SUB = 3;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let cover = 0;
      for (let sy = 0; sy < SUB; sy++)
        for (let sx = 0; sx < SUB; sx++) {
          const dx = x + (sx + 0.5) / SUB - c;
          const dy = y + (sy + 0.5) / SUB - c;
          const r = Math.hypot(dx, dy);
          if (r > outer || r < inner) continue;
          // From the top, the way a clock goes.
          const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1;
          cover += turn < part ? 1 : 0.3;
        }
      const a = Math.round((cover / (SUB * SUB)) * 255);
      const i = (y * size + x) * 4;
      // Its colour counted with its cover already, as the picture is wanted.
      const v = Math.round((tone * a) / 255);
      out[i] = out[i + 1] = out[i + 2] = v;
      out[i + 3] = a;
    }
  return out;
}

/** What is kept of this in the app's own folder. */
export interface LimitsFile {
  /** The sign and the warnings. Off: the server is not asked either. */
  on: boolean;
  said: Said;
}

export function readLimitsFile(text: string | null): LimitsFile {
  try {
    const f = JSON.parse(text ?? '') as Partial<LimitsFile>;
    return {
      on: f.on !== false,
      said: f.said && typeof f.said === 'object' ? f.said : {},
    };
  } catch {
    return { on: true, said: {} };
  }
}
