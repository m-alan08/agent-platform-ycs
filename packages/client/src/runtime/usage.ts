/**
 * How much of a plan is used, as the provider's own CLI reports it while a run works. Only
 * the percentages and reset times are read. Untrusted input: anything unexpected is no reading.
 */
import { spawn } from 'node:child_process';
import type { ReportUsageRequest } from '@ycs/protocol';
import { providerEnv } from './executor';
import { superviseTree } from './process-tree';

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
 * Claude Code's `rate_limit_event` (stream-json): the window that limits now, with `utilization` as
 * a fraction. Newer versions also give every window; those of a single other model do not count.
 */
export function usageFromClaudeEvent(event: unknown): UsageReading | null {
  const ev = event as { type?: unknown; rate_limit_info?: unknown } | null;
  if (ev?.type !== 'rate_limit_event') return null;
  const info = ev.rate_limit_info as Record<string, unknown> | null | undefined;
  if (!info || typeof info !== 'object') return null;
  const windows = Object.entries(info.unifiedWindows ?? {})
    .filter(([name]) => PLAN_WINDOW.test(name))
    .map(([, w]) => w);
  return tightest([info, ...windows], (w) => w.utilization, 100);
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
export function readCodexUsage(
  bin: string,
  o: { cwd: string; signal: AbortSignal; timeoutMs?: number },
): Promise<UsageReading | null> {
  return new Promise((resolve) => {
    if (o.signal.aborted) return resolve(null);
    const child = spawn(bin, ['app-server'], {
      cwd: o.cwd,
      env: providerEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: true,
    });
    const tree = superviseTree(child, 1000);
    let settled = false;
    const done = (r: UsageReading | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal.removeEventListener('abort', none);
      tree.stop();
      resolve(r);
    };
    const none = () => done(null);
    const timer = setTimeout(none, o.timeoutMs ?? 15_000);
    o.signal.addEventListener('abort', none, { once: true });
    child.on('error', none);
    child.on('close', none);
    child.stdin.on('error', none);
    const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s: string) => {
      const lines = (pending + s).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        let m: { id?: unknown; result?: unknown };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m?.id === 1) {
          if (!m.result) return none();
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else if (m?.id === 2) return done(usageFromCodexLimits(m.result));
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'agentycs', title: null, version: '1' }, capabilities: null },
    });
  });
}
