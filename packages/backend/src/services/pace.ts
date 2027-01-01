/**
 * What each AI's limits read over time, and from it when a limit is used up at the pace of now.
 * The readings are the worker's, stamped with the server's clock. The estimate is arithmetic on them
 * and is given only where they carry it: nothing here guesses, calls a model or moves a task.
 */
import { type AgentUsage, type UsagePace, type UsageWindow } from '@ycs/protocol';
import { type Ctx } from '@ycs/storage';

/** One reading of one limit. */
export interface Reading {
  usedPercent: number;
  resetsAt: string | null;
  readAt: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Readings older than this are removed. A month's limit still has its whole window. */
export const READINGS_KEPT_MS = 35 * 24 * HOUR;
/** Two reset times this close are the same window: services count down from "in N seconds". */
const SAME_WINDOW_MS = 5 * MINUTE;
/** A limit that counts hours is judged by the last hour and a half, and only while it is in use. */
const SHORT = { back: 90 * MINUTE, span: 10 * MINUTE, fresh: 30 * MINUTE };
/** One that counts days is judged by the whole window, once that holds a day and a night. */
const LONG = { back: READINGS_KEPT_MS, span: 24 * HOUR, fresh: Infinity };
/** Fewer readings, or a rise smaller than this, say nothing about a pace. */
const MIN_READINGS = 3;
const MIN_RISE = 2;
/** A percent that falls by more than this is a new count: a reset, or a correction by its service. */
const FELL = 1;

type Window = Pick<UsageWindow, 'kind' | 'usedPercent' | 'resetsAt' | 'span'>;

/** How a limit is judged. Null: how long it runs is not known, so nothing can be said. */
const ruleOf = (w: Pick<UsageWindow, 'kind' | 'span'>) =>
  w.kind === 'five_hour' || w.span === 'day'
    ? SHORT
    : w.kind === 'week' || w.span === 'month'
      ? LONG
      : null;

/**
 * When the window `w`, as it reads now, is used up if its use goes on as its readings went. Null
 * unless all of this holds: the window runs and says when it resets, at least three readings of this
 * very window lie behind `now` without the count falling between them, they span long enough and
 * rose enough, the last of them is recent where the limit counts hours, and the time found is before
 * the reset.
 */
export function usedUpAt(readings: Reading[], w: Window, now: Date): Date | null {
  const rule = ruleOf(w);
  const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  const t = now.getTime();
  if (!rule || !(reset > t) || !(w.usedPercent < 100)) return null;
  const past = readings
    .map((r) => ({ ...r, at: Date.parse(r.readAt) }))
    // One stamped after now says that a clock moved: it is no evidence of what happened since.
    .filter((r) => r.at <= t && r.at >= t - rule.back && Number.isFinite(r.usedPercent))
    .sort((a, b) => a.at - b.at);
  // From the newest back, as far as it is the same window and the same count.
  const tail: typeof past = [];
  let next = w.usedPercent;
  for (const r of past.reverse()) {
    const same = !!r.resetsAt && Math.abs(Date.parse(r.resetsAt) - reset) <= SAME_WINDOW_MS;
    if (!same || r.usedPercent > next + FELL) break;
    tail.push(r);
    next = r.usedPercent;
  }
  const [newest, first] = [tail[0], tail.at(-1)];
  if (!newest || !first || tail.length < MIN_READINGS) return null;
  const elapsed = t - first.at;
  const rise = w.usedPercent - first.usedPercent;
  if (t - newest.at > rule.fresh || elapsed < rule.span || rise < MIN_RISE) return null;
  const at = t + ((100 - w.usedPercent) * elapsed) / rise;
  return at < reset ? new Date(at) : null;
}

interface Row {
  used_percent: number | null;
  resets_at: string | null;
  read_at: string;
}

const last = (ctx: Ctx, agentId: string, kind: string, span: string | null) =>
  ctx.db.get<Row>(
    `SELECT used_percent, resets_at, read_at FROM usage_readings
      WHERE agent_id = ? AND kind = ? AND span IS ? ORDER BY seq DESC LIMIT 1`,
    agentId,
    kind,
    span,
  );

/** Whether a reading says something that the one before did not. */
function news(before: Row | undefined, w: UsageWindow): boolean {
  if (!before || before.used_percent === null) return true;
  if (Math.floor(before.used_percent) !== Math.floor(w.usedPercent)) return true;
  // An unused window starts anew with every reading.
  if (w.usedPercent === 0) return false;
  if (!before.resets_at || !w.resetsAt) return before.resets_at !== w.resetsAt;
  return Math.abs(Date.parse(before.resets_at) - Date.parse(w.resetsAt)) > SAME_WINDOW_MS;
}

/**
 * Keep what was read of an AI's limits at `at`: a row for each window that changed by a whole percent
 * or began anew, and one of kind `limit` when the AI reached its limit with this reading. What is
 * older than five weeks goes.
 */
export function recordReadings(
  ctx: Ctx,
  agentId: string,
  windows: UsageWindow[],
  at: Date,
  reached = false,
): void {
  const add = (kind: string, span: string | null, percent: number | null, resets: string | null) =>
    ctx.db.run(
      'INSERT INTO usage_readings (agent_id, kind, span, used_percent, resets_at, read_at) VALUES (?, ?, ?, ?, ?, ?)',
      agentId,
      kind,
      span,
      percent,
      resets,
      at.toISOString(),
    );
  let wrote = reached;
  for (const w of windows) {
    const span = w.span ?? null;
    if (!news(last(ctx, agentId, w.kind, span), w)) continue;
    add(w.kind, span, w.usedPercent, w.resetsAt && new Date(w.resetsAt).toISOString());
    wrote = true;
  }
  if (reached) add('limit', null, null, null);
  if (wrote)
    ctx.db.run(
      'DELETE FROM usage_readings WHERE read_at < ?',
      new Date(at.getTime() - READINGS_KEPT_MS).toISOString(),
    );
}

/** The readings of one limit of an AI that can still bear on its pace at `now`, oldest first. */
export function readingsOf(
  ctx: Ctx,
  agentId: string,
  w: Pick<UsageWindow, 'kind' | 'span'>,
  now: Date,
): Reading[] {
  const rule = ruleOf(w);
  if (!rule) return [];
  return ctx.db
    .all<Row>(
      `SELECT used_percent, resets_at, read_at FROM usage_readings
        WHERE agent_id = ? AND kind = ? AND span IS ? AND read_at >= ?
        ORDER BY seq DESC LIMIT 500`,
      agentId,
      w.kind,
      w.span ?? null,
      new Date(now.getTime() - rule.back).toISOString(),
    )
    .reverse()
    .map((r) => ({ usedPercent: r.used_percent!, resetsAt: r.resets_at, readAt: r.read_at }));
}

/**
 * For each limit of the plan that runs: when it is used up at the pace of now, where that can be
 * told. Whoever decides what to do at a limit may ask this too; it decides nothing itself.
 */
export function paceOf(ctx: Ctx, agentId: string, usage: AgentUsage | null): UsagePace[] {
  if (!usage?.windows?.length) return [];
  const now = ctx.now();
  return usage.windows.flatMap((w) => {
    const at = usedUpAt(readingsOf(ctx, agentId, w, now), w, now);
    return at
      ? [{ kind: w.kind, ...(w.span ? { span: w.span } : {}), usedUpAt: at.toISOString() }]
      : [];
  });
}
