/**
 * How much of a plan is used, as the provider's own CLI reports it while a run works. Only
 * the percentages and reset times are read. Untrusted input: anything unexpected is no reading.
 */
import { tmpdir } from 'node:os';
import type { ReportUsageRequest, UsageWindow } from '@ycs/protocol';
import { type AskOptions, askCli, askCodex } from './ask';

export type UsageReading = Pick<
  ReportUsageRequest,
  'usedPercent' | 'resetsAt' | 'windows' | 'allowed'
>;

const dateOf = (at: unknown) =>
  typeof at === 'number' && at > 0 && at < 1e11 // Unix time in seconds
    ? new Date(at * 1000).toISOString()
    : typeof at === 'string' && Number.isFinite(Date.parse(at))
      ? new Date(at).toISOString()
      : null;

/** `used` as a percentage. Null: no number. */
function windowOf(kind: UsageWindow['kind'], used: unknown, resetsAt: unknown): UsageWindow | null {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null;
  return {
    kind,
    usedPercent: Math.min(100, Math.round(used * 100) / 100),
    resetsAt: dateOf(resetsAt),
  };
}

/** Servers before 1.16.0 read only the tightest one. */
function reading(list: Array<UsageWindow | null>, allowed?: boolean | null): UsageReading | null {
  const windows = list.filter((w) => w !== null).slice(0, 10);
  if (!windows.length) return allowed === false ? { allowed } : null;
  const top = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return {
    usedPercent: top.usedPercent,
    ...(top.resetsAt ? { resetsAt: top.resetsAt } : {}),
    windows,
    ...(typeof allowed === 'boolean' ? { allowed } : {}),
  };
}

/** The plan's own windows, however a version of Claude Code spells them. */
const kindOf = (name: unknown): UsageWindow['kind'] | null =>
  typeof name !== 'string'
    ? null
    : /^(five_?hour|5h)$/i.test(name)
      ? 'five_hour'
      : /^(seven_?day|7d)$/i.test(name)
        ? 'week'
        : null;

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
 * a fraction. Newer versions also give every window; those of a single model do not count. A refusal
 * counts also where paid credits would go on: nobody pays more without having chosen it.
 */
export function usageFromClaudeEvent(event: unknown, model?: string): UsageReading | null {
  const ev = event as { type?: unknown; rate_limit_info?: unknown } | null;
  if (ev?.type !== 'rate_limit_event') return null;
  const info = ev.rate_limit_info as Record<string, unknown> | null | undefined;
  if (!info || typeof info !== 'object') return null;
  const type = info.rateLimitType;
  const kind = kindOf(type);
  const counts = type !== 'overage' && !isModelWindow(type, model);
  const percent = (w: { utilization?: unknown }) =>
    typeof w.utilization === 'number' ? w.utilization * 100 : null;
  const all = Object.entries(info.unifiedWindows ?? {}).flatMap(([name, w]) => {
    const k = kindOf(name);
    return k && w && typeof w === 'object' ? [windowOf(k, percent(w), w.resetsAt)] : [];
  });
  const own =
    counts && !all.some((w) => w?.kind === kind)
      ? windowOf(kind ?? 'other', percent(info), info.resetsAt)
      : null;
  // Its own yes says nothing about the included plan, as credits may be paying for it.
  const refused = info.status === 'rejected' && counts;
  return reading([own, ...all], refused ? false : undefined);
}

/** What Claude Code's `/usage` reports. Its form may change, so anything unexpected is no reading. */
export function usageFromClaudeReport(message: unknown): UsageReading | null {
  const limits = (
    message as { usage_report?: { rate_limits?: { limits?: unknown } | null } } | null
  )?.usage_report?.rate_limits?.limits;
  const kinds: Record<string, UsageWindow['kind']> = { session: 'five_hour', weekly_all: 'week' };
  return reading(
    (Array.isArray(limits) ? limits : []).map((row) => {
      const kind = kinds[String((row as { kind?: unknown } | null)?.kind)];
      return kind ? windowOf(kind, row.percent, row.resets_at) : null;
    }),
  );
}

/** Asks Claude Code itself, not a model: nothing of the plan is used. Null on any problem. */
export const readClaudeUsage = (bin: string, o: AskOptions): Promise<UsageReading | null> =>
  askCli(
    bin,
    [
      ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      ...['--restricted', '--strict-mcp-config', '--no-session-persistence'],
    ],
    { cwd: tmpdir(), ...o },
    (send) => send({ type: 'user', message: { role: 'user', content: '/usage' } }),
    (m) =>
      'usage_report' in m ? usageFromClaudeReport(m) : m.type === 'result' ? null : undefined,
  );

/** The answer of Codex's app server to `account/rateLimits/read`. */
export function usageFromCodexLimits(result: unknown): UsageReading | null {
  const r = result as {
    rateLimits?: Record<string, unknown>;
    ordinaryUsageAllowed?: unknown;
  } | null;
  const limits = r?.rateLimits;
  if (!limits || typeof limits !== 'object') return null;
  const windows = [limits.primary, limits.secondary].map((w) => {
    if (!w || typeof w !== 'object') return null;
    const { usedPercent, windowDurationMins: minutes, resetsAt } = w as Record<string, unknown>;
    // Which one is first differs by plan, so only the length says what it is.
    const kind = minutes === 300 ? 'five_hour' : minutes === 10_080 ? 'week' : 'other';
    return windowOf(kind, usedPercent, resetsAt);
  });
  const said = r.ordinaryUsageAllowed;
  return reading(
    windows,
    typeof said === 'boolean' ? said : limits.rateLimitReachedType ? false : null,
  );
}

/**
 * `codex exec` does not say how much is used; Codex's app server does, with the same saved login.
 * It is started for one question and stopped. It asks no model, so it uses nothing of the plan.
 * Null on any problem.
 */
export const readCodexUsage = (bin: string, o: AskOptions): Promise<UsageReading | null> =>
  askCodex(bin, o, { method: 'account/rateLimits/read' }, usageFromCodexLimits);

/**
 * What `/usage` says in Google's program: a list of model families, each with what is LEFT of its
 * windows, in UTC. Its own models count, which is what a chat uses unless the person picks another.
 */
export function usageFromGemini(text: unknown): UsageReading | null {
  if (typeof text !== 'string') return null;
  const families = text.split(/^#+ *Quota\b.*$/m)[1]?.split(/^- +/m) ?? [];
  const own =
    families.find((f) => /^\W*gemini/i.test(f)) ?? families.find((f) => /%/.test(f)) ?? '';
  const row = /^\s+- +([^:\n]+): +([\d.]+)% *(?:\(resets ([\d-]+) ([\d:]+) UTC\))?/gm;
  return reading(
    [...own.matchAll(row)].map(([, name, left, day, time]) =>
      windowOf(
        /\b5[ -]?h/i.test(name!) ? 'five_hour' : /week/i.test(name!) ? 'week' : 'other',
        100 - Number(left),
        day && `${day}T${time}Z`,
      ),
    ),
  );
}

/** What Grok's program answers to `x.ai/billing`. A field that is zero is left out there. */
export function usageFromGrok(result: unknown): UsageReading | null {
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const c = obj(obj(result).config);
  const period = obj(c.currentPeriod);
  if (!period.end && !c.billingPeriodEnd) return null;
  const [used, limit] = [obj(c.used).val ?? 0, obj(c.monthlyLimit).val];
  const percent =
    c.creditUsagePercent ??
    (typeof used === 'number' && typeof limit === 'number' && limit > 0 ? (used / limit) * 100 : 0);
  return reading([
    windowOf(
      /WEEKLY/.test(String(period.type)) ? 'week' : 'other',
      percent,
      period.end ?? c.billingPeriodEnd,
    ),
  ]);
}
