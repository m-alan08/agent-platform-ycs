/**
 * How much of a plan is used, as the provider's own CLI reports it while a run works. Only
 * the percentages and reset times are read. Untrusted input: anything unexpected is no reading.
 */
import { tmpdir } from 'node:os';
import type { ModelLimit, ReportUsageRequest, UsageWindow } from '@ycs/protocol';
import { type AskOptions, askCli, askCodex } from './ask';

export type UsageReading = Pick<
  ReportUsageRequest,
  'usedPercent' | 'resetsAt' | 'windows' | 'allowed' | 'models'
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

const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

const spanned = (w: UsageWindow | null, span: UsageWindow['span']): UsageWindow | null =>
  w && span && w.kind === 'other' ? { ...w, span } : w;

/** A model's name as its service writes it, without what surrounds it. Null: no name. */
const modelName = (name: unknown) => {
  const said = typeof name === 'string' ? name.replace(/[*_`]/g, '').trim().slice(0, 40) : '';
  return said || null;
};

/** The limit of one model alone. Null: no number or no name. */
function modelLimit(name: unknown, window: UsageWindow | null): ModelLimit | null {
  const model = modelName(name);
  return window && model ? { ...window, model } : null;
}

/**
 * Servers before 1.16.0 read only the tightest one. The limits of single models go along for those
 * from 1.29.0 on, and decide nothing: alone they are no reading.
 */
function reading(
  list: Array<UsageWindow | null>,
  allowed?: boolean | null,
  ofModels: Array<ModelLimit | null> = [],
): UsageReading | null {
  const windows = list.filter((w) => w !== null).slice(0, 10);
  if (!windows.length) return allowed === false ? { allowed } : null;
  const top = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const models = ofModels.filter((m) => m !== null).slice(0, 20);
  return {
    usedPercent: top.usedPercent,
    ...(top.resetsAt ? { resetsAt: top.resetsAt } : {}),
    windows,
    ...(models.length ? { models } : {}),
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
  const name = modelOfWindow(window);
  return !!name && !!model && partsOf(model).includes(name);
}
/** "opus" of "seven_day_opus". Null: a window of the whole plan, or none. */
const modelOfWindow = (window: unknown) =>
  (typeof window === 'string' ? /^seven_day_([a-z]{3,})$/.exec(window)?.[1] : null) ?? null;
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
  const single = Object.entries(info.unifiedWindows ?? {}).flatMap(([name, w]) =>
    w && typeof w === 'object'
      ? [modelLimit(modelOfWindow(name), windowOf('week', percent(w), w.resetsAt))]
      : [],
  );
  const mine = modelOfWindow(type);
  if (mine && !counts && !single.some((m) => m?.model === mine))
    single.push(modelLimit(mine, windowOf('week', percent(info), info.resetsAt)));
  // Its own yes says nothing about the included plan, as credits may be paying for it.
  const refused = info.status === 'rejected' && counts;
  return reading([own, ...all], refused ? false : undefined, single);
}

/** What Claude Code's `/usage` reports. Its form may change, so anything unexpected is no reading. */
export function usageFromClaudeReport(message: unknown): UsageReading | null {
  const limits = (
    message as { usage_report?: { rate_limits?: { limits?: unknown } | null } } | null
  )?.usage_report?.rate_limits?.limits;
  const kinds: Record<string, UsageWindow['kind']> = { session: 'five_hour', weekly_all: 'week' };
  const rows = (Array.isArray(limits) ? limits : []).filter(
    (row): row is Record<string, unknown> => !!row && typeof row === 'object',
  );
  return reading(
    rows.map((row) => {
      const kind = kinds[String(row.kind)];
      return kind ? windowOf(kind, row.percent, row.resets_at) : null;
    }),
    undefined,
    // A weekly limit of one model: named in the kind ("weekly_opus"), or beside it.
    rows.map((row) => {
      const named = /^weekly_([a-z]{3,})$/.exec(String(row.kind))?.[1];
      if (!named || named === 'all') return null;
      const name = named === 'scoped' ? obj(obj(row.scope).model).display_name : named;
      return modelLimit(name, windowOf('week', row.percent, row.resets_at));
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
  const windowsOf = (of: Record<string, unknown>) =>
    [of.primary, of.secondary].map((w) => {
      if (!w || typeof w !== 'object') return null;
      const { usedPercent, windowDurationMins: minutes, resetsAt } = w as Record<string, unknown>;
      // Which one is first differs by plan, so only the length says what it is.
      const kind = minutes === 300 ? 'five_hour' : minutes === 10_080 ? 'week' : 'other';
      const span = minutes === 1_440 ? 'day' : minutes === 43_200 ? 'month' : undefined;
      return spanned(windowOf(kind, usedPercent, resetsAt), span);
    });
  // Limits beside the plan's own, each with a name: those of a single model.
  const byId = Object.entries(obj((r as { rateLimitsByLimitId?: unknown }).rateLimitsByLimitId));
  const single = byId.flatMap(([id, snapshot]) => {
    const one = obj(snapshot);
    const name = one.limitName ?? one.normalModelSlug;
    return id === limits.limitId || one.limitId === limits.limitId || !name
      ? []
      : windowsOf(one).map((w) => modelLimit(name, w));
  });
  const said = r.ordinaryUsageAllowed;
  return reading(
    windowsOf(limits),
    typeof said === 'boolean' ? said : limits.rateLimitReachedType ? false : null,
    single,
  );
}

/**
 * `codex exec` does not say how much is used; Codex's app server does, with the same saved login.
 * It is started for one question and stopped. It asks no model, so it uses nothing of the plan.
 * Null on any problem.
 */
export const readCodexUsage = (bin: string, o: AskOptions): Promise<UsageReading | null> =>
  askCodex(bin, o, { method: 'account/rateLimits/read' }, usageFromCodexLimits);

/** "UTC", "EST", "GMT+1": the zone as Google's program writes it behind a time. */
const zoneNow = (at: Date) =>
  new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;

/**
 * "2027-01-01 08:49 EST": Google's program writes the time of the computer it runs on, which is this
 * one. Undefined where the zone is neither this computer's nor one that every computer knows: no time
 * is better than a wrong one.
 */
export function timeOfGemini(day: string, time: string, zone = 'UTC'): string | undefined {
  const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : undefined);
  if (/^(utc|gmt|z)$/i.test(zone)) return iso(Date.parse(`${day}T${time}Z`));
  const here = new Date(`${day}T${time}`);
  if (Number.isFinite(here.getTime()) && zoneNow(here) === zone) return here.toISOString();
  return iso(Date.parse(`${day} ${time} ${zone}`));
}

/**
 * What `/usage` says in Google's program: a list of model families, each with what is LEFT of its
 * windows ("Five Hour Limit Remaining: 100% (resets 2027-01-01 08:49 EST)"). Its own models count,
 * which is what a chat uses unless the person picks another.
 */
export function usageFromGemini(text: unknown): UsageReading | null {
  if (typeof text !== 'string') return null;
  const families = text.split(/^#+ *Quota\b.*$/m)[1]?.split(/^- +/m) ?? [];
  const own =
    families.find((f) => /^\W*gemini/i.test(f)) ?? families.find((f) => /%/.test(f)) ?? '';
  const row = /^\s+- +([^:\n]+): +([\d.]+)% *(?:\(resets ([\d-]+) ([\d:]+)(?: +([^)\s]+))?\))?/gm;
  const rowsOf = (family: string) =>
    [...family.matchAll(row)].map(([, name, left, day, time, zone]) =>
      spanned(
        windowOf(
          /\b(5|five)[ -]?h/i.test(name!) ? 'five_hour' : /week/i.test(name!) ? 'week' : 'other',
          100 - Number(left),
          day && time && timeOfGemini(day, time, zone),
        ),
        /\b(daily|day)\b/i.test(name!) ? 'day' : /\bmonth/i.test(name!) ? 'month' : undefined,
      ),
    );
  return reading(
    rowsOf(own),
    undefined,
    // The other families, each under the name its heading gives it.
    families
      .filter((f) => f !== own)
      .flatMap((f) => rowsOf(f).map((w) => modelLimit(f.split('\n')[0], w))),
  );
}

/** What Grok's program answers to `x.ai/billing`. A field that is zero is left out there. */
export function usageFromGrok(result: unknown): UsageReading | null {
  const c = obj(obj(result).config);
  const period = obj(c.currentPeriod);
  if (!period.end && !c.billingPeriodEnd) return null;
  const [used, limit] = [obj(c.used).val ?? 0, obj(c.monthlyLimit).val];
  const percent =
    c.creditUsagePercent ??
    (typeof used === 'number' && typeof limit === 'number' && limit > 0 ? (used / limit) * 100 : 0);
  return reading([
    spanned(
      windowOf(
        /WEEKLY/.test(String(period.type)) ? 'week' : 'other',
        percent,
        period.end ?? c.billingPeriodEnd,
      ),
      /DAILY/.test(String(period.type))
        ? 'day'
        : /MONTHLY/.test(String(period.type)) || (!period.type && c.monthlyLimit)
          ? 'month'
          : undefined,
    ),
  ]);
}
