import type { AgentUsage, ChatAi, ModelLimit, UsagePace, UsageWindow } from '@ycs/protocol';
import { when } from './chats';
import { kindOf } from './ai-faces';

/** From here on a limit is near, and from here on it is as good as reached: as Gemini's program draws them. */
export const NEAR = 80;
export const FULL = 95;

export type Tone = 'calm' | 'near' | 'full';
export interface UsageRow {
  /** As the AI's own service names the limit. */
  label: string;
  /** Used, 0 to 100. Null: only that the limit was reached is known. */
  percent: number | null;
  /** "Resets 3:45 PM", or nothing where nobody said when. */
  resets: string;
  tone: Tone;
  /** "Used up about 3:10 PM at this pace": the server's estimate, where it has one. */
  pace?: string;
  /** "45% left, resets in 5 h": much of it is unused and the reset is close. */
  left?: string;
}

export const toneOf = (percent: number | null): Tone =>
  percent === null || percent >= FULL ? 'full' : percent >= NEAR ? 'near' : 'calm';

type Kind = ReturnType<typeof kindOf>;
const SPANS = { day: 'Daily limit', month: 'Monthly limit' } as const;

/** The plan's own limits, in the words of the service they belong to. */
function nameOf(kind: Kind, w: UsageWindow): string {
  if (w.kind === 'five_hour')
    return kind === 'claude' ? 'Current session' : kind === 'codex' ? '5h limit' : '5-hour limit';
  if (w.kind === 'week') return kind === 'claude' ? 'Weekly · All models' : 'Weekly limit';
  return w.span ? SPANS[w.span] : 'Limit';
}

const SHORT = { five_hour: '5h', week: 'Weekly', other: '' } as const;
const titled = (name: string) =>
  /[A-Z]/.test(name) ? name : name.replace(/^./, (c) => c.toUpperCase());
/** "Weekly · Opus": a limit of one model alone. */
const modelName = (m: ModelLimit) =>
  [m.kind === 'other' && m.span ? SPANS[m.span].split(' ')[0] : SHORT[m.kind], titled(m.model)]
    .filter(Boolean)
    .join(' · ');

const running = (w: UsageWindow, now: Date) =>
  !w.resetsAt || Date.parse(w.resetsAt) > now.getTime();
const row = (label: string, w: UsageWindow, now: Date): UsageRow => ({
  label,
  percent: Math.round(w.usedPercent),
  resets: w.resetsAt ? `Resets ${when(w.resetsAt, now)}` : '',
  tone: toneOf(w.usedPercent),
});

/**
 * A limit of the plan that has reset since it was read: what was used then is gone, and nothing is
 * known to be used since. It stays, as the service still has that limit.
 */
const fresh = (label: string, w: UsageWindow, now: Date): UsageRow => ({
  label,
  percent: 0,
  resets: `Reset ${when(w.resetsAt!, now)}`,
  tone: 'calm',
});

/** An estimate for this very limit that still lies ahead, and before the limit resets. */
function paceOf(w: UsageWindow, pace: UsagePace[] | undefined, now: Date): { pace?: string } {
  const p = pace?.find((x) => x.kind === w.kind && x.span === w.span);
  const at = p ? Date.parse(p.usedUpAt) : NaN;
  const ahead = at > now.getTime() && !!w.resetsAt && at < Date.parse(w.resetsAt);
  return ahead && w.usedPercent < 100
    ? { pace: `Used up about ${when(p!.usedUpAt, now)} at this pace` }
    : {};
}

const MINUTE = 60_000;
/** From how long before its reset a limit is looked at: an hour of the five, a day of the week. */
const SOON: Partial<Record<UsageWindow['kind'], number>> = {
  five_hour: 60 * MINUTE,
  week: 24 * 60 * MINUTE,
};
/** More than this share unused is a lot. */
const MUCH_LEFT = 40;

/**
 * That much of a limit is unused shortly before it resets. Only said of a reading taken within that
 * same time, of an AI whose service takes work: an older one says nothing of what is left now. It
 * starts nothing.
 */
export function leftOf(w: UsageWindow, usage: AgentUsage, now: Date): { left?: string } {
  const soon = SOON[w.kind];
  const t = now.getTime();
  const ms = w.resetsAt ? Date.parse(w.resetsAt) - t : NaN;
  const left = Math.round(100 - w.usedPercent);
  if (!soon || !(ms > 0 && ms <= soon) || !(left > MUCH_LEFT)) return {};
  if (usage.state === 'limited' || usage.refused || !(Date.parse(usage.reportedAt) >= t - soon))
    return {};
  const inTime =
    ms < 60 * MINUTE ? `${Math.ceil(ms / MINUTE)} min` : `${Math.floor(ms / (60 * MINUTE))} h`;
  return { left: `${left}% left, resets in ${inTime}` };
}

/**
 * Every limit that was read: the five hours first, then the plan's others, then each model's own. A
 * limit of the plan that has reset stays, empty; a model's is left out. Empty: nobody has read
 * anything yet.
 */
export function usageRows(
  ai: Pick<ChatAi, 'provider' | 'app' | 'usage' | 'pace'>,
  now = new Date(),
): UsageRow[] {
  const u = ai.usage;
  if (!u) return [];
  const kind = kindOf(ai);
  const order = { five_hour: 0, week: 1, other: 2 };
  // At its limit nothing is left to use up: an estimate beside "Limit reached" would say otherwise.
  const pace = u.state === 'limited' ? undefined : ai.pace;
  const plan = [...(u.windows ?? [])]
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((w) => {
      if (!running(w, now)) return fresh(nameOf(kind, w), w, now);
      const paced = paceOf(w, pace, now);
      // One or the other: "used up before the reset" and "much is left" do not go together.
      return { ...row(nameOf(kind, w), w, now), ...(paced.pace ? paced : leftOf(w, u, now)) };
    });
  const models = (u.models ?? [])
    .filter((m) => running(m, now))
    .map((m) => row(modelName(m), m, now));
  const reached: UsageRow[] =
    u.state === 'limited' && !plan.some((r) => r.tone === 'full')
      ? [
          {
            label: 'Limit reached',
            percent: null,
            resets: u.resetsAt ? `Resets ${when(u.resetsAt, now)}` : '',
            tone: 'full',
          },
        ]
      : [];
  if (!plan.length && !reached.length && u.usedPercent !== null)
    plan.push(
      row('Limit', { kind: 'other', usedPercent: u.usedPercent, resetsAt: u.resetsAt }, now),
    );
  return [...reached, ...plan, ...models];
}

/** What the ring beside the name shows: the fullest limit of the plan. Null: nothing is known. */
export function ringOf(usage: AgentUsage | null, now = new Date()): number | null {
  if (!usage) return null;
  if (usage.state === 'limited') return 100;
  const known = (usage.windows ?? []).map((w) => (running(w, now) ? w.usedPercent : 0));
  return known.length ? Math.max(...known) : usage.usedPercent;
}

/** The AI whose limits come first: the one of the open chat, else the first with a reading. */
export function shownAi<T extends Pick<ChatAi, 'id' | 'usage'>>(
  ais: T[],
  inChat?: string | null,
): T | undefined {
  return ais.find((a) => a.id === inChat) ?? ais.find((a) => a.usage) ?? ais[0];
}
