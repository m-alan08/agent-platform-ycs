/**
 * How much of a plan is used, as the provider's own CLI reports it while a run works. Only
 * the percentages and reset times are read. Untrusted input: anything unexpected is no reading.
 */
import type { ReportUsageRequest } from '@ycs/protocol';
import { type AskOptions, askCodex } from './ask';

export type UsageReading = Pick<ReportUsageRequest, 'usedPercent' | 'resetsAt'>;

/** The tightest window counts. `scale` turns the provider's number into a percentage. */
function tightest(
  windows: unknown[],
  used: (w: Record<string, unknown>) => unknown,
  scale: number,
): UsageReading | null {
  let best: { usedPercent: number; resetsAt?: string } | null = null;
  for (const w of windows) {
    if (!w || typeof w !== 'object') continue;
    const n = used(w as Record<string, unknown>);
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) continue;
    const usedPercent = Math.min(100, Math.round(n * scale * 100) / 100);
    if (best && best.usedPercent >= usedPercent) continue;
    const at = (w as Record<string, unknown>).resetsAt;
    best = {
      usedPercent,
      ...(typeof at === 'number' && at > 0 && at < 1e11 // Unix time in seconds
        ? { resetsAt: new Date(at * 1000).toISOString() }
        : {}),
    };
  }
  return best;
}

/** The plan's own windows, however a version of Claude Code spells them. */
const PLAN_WINDOW = /^(five_?hour|seven_?day|5h|7d)$/i;

/**
 * A window of the model in use alone, such as "seven_day_<name>". Only when the name is part of that
 * model's own: anything unclear is a limit of the whole plan.
 */
export function isModelWindow(window: unknown, model: string | undefined): boolean {
  const name = typeof window === 'string' ? /^seven_day_([a-z]{3,})$/.exec(window)?.[1] : null;
  return !!name && !!model && partsOf(model).includes(name);
}
const partsOf = (model: string) =>
  model
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((p) => !['claude', 'gpt'].includes(p));

/** The same from the provider's words: "You've reached your <name> limit". */
export const isModelLimitText = (text: string, model: string | undefined) =>
  !!model &&
  [...text.toLowerCase().matchAll(/\b([a-z]{3,})(?: weekly| usage)? limit\b/g)].some((m) =>
    partsOf(model).includes(m[1]!),
  );

/**
 * Claude Code's `rate_limit_event` (stream-json): the window that limits now, with `utilization` as
 * a fraction. Newer versions also give every window; those of a single model do not count.
 */
export function usageFromClaudeEvent(event: unknown, model?: string): UsageReading | null {
  const ev = event as { type?: unknown; rate_limit_info?: unknown } | null;
  if (ev?.type !== 'rate_limit_event') return null;
  const info = ev.rate_limit_info as Record<string, unknown> | null | undefined;
  if (!info || typeof info !== 'object') return null;
  const own = isModelWindow(info.rateLimitType, model);
  const windows = Object.entries(info.unifiedWindows ?? {})
    .filter(([name]) => PLAN_WINDOW.test(name))
    .map(([, w]) => w);
  return tightest([...(own ? [] : [info]), ...windows], (w) => w.utilization, 100);
}

/** The answer of Codex's app server to `account/rateLimits/read`. */
export function usageFromCodexLimits(result: unknown): UsageReading | null {
  const limits = (result as { rateLimits?: Record<string, unknown> } | null)?.rateLimits;
  if (!limits || typeof limits !== 'object') return null;
  return tightest([limits.primary, limits.secondary], (w) => w.usedPercent, 1);
}

/**
 * `codex exec` does not say how much is used; Codex's app server does, with the same saved login.
 * It is started for one question and stopped. It asks no model, so it uses nothing of the plan.
 * Null on any problem.
 */
export const readCodexUsage = (bin: string, o: AskOptions): Promise<UsageReading | null> =>
  askCodex(bin, o, { method: 'account/rateLimits/read' }, usageFromCodexLimits);
