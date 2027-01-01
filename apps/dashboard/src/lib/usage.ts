import type { AgentUsage, ChatAi, ModelLimit, UsageWindow } from '@ycs/protocol';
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
 * Every limit that was read, the plan's first and then each model's own. A window that has reset says
 * nothing about the one after it and is left out. Empty: nobody has read anything yet.
 */
export function usageRows(
  ai: Pick<ChatAi, 'provider' | 'app' | 'usage'>,
  now = new Date(),
): UsageRow[] {
  const u = ai.usage;
  if (!u) return [];
  const kind = kindOf(ai);
  const order = { five_hour: 0, week: 1, other: 2 };
  const plan = (u.windows ?? [])
    .filter((w) => running(w, now))
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((w) => row(nameOf(kind, w), w, now));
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
  const known = (usage.windows ?? []).filter((w) => running(w, now)).map((w) => w.usedPercent);
  return known.length ? Math.max(...known) : usage.usedPercent;
}

/** The AI whose limits come first: the one of the open chat, else the first with a reading. */
export function shownAi<T extends Pick<ChatAi, 'id' | 'usage'>>(
  ais: T[],
  inChat?: string | null,
): T | undefined {
  return ais.find((a) => a.id === inChat) ?? ais.find((a) => a.usage) ?? ais[0];
}
