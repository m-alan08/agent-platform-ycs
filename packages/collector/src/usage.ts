import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import type { YcsClient } from '@ycs/client';
import { type ReportUsageRequest, USAGE_NEAR_PERCENT } from '@ycs/protocol';
import type { HookConfig } from './hook';

/**
 * Claude Code gives its status line the share of each plan limit used, on subscription plans and
 * after the first answer. Untrusted input: only those numbers are read. The tightest window counts.
 * The numbers are those of the last answer, so a window that has reset since is left out.
 */
export function usageFromStatusLine(input: unknown, now = Date.now()): ReportUsageRequest | null {
  const limits = (input as { rate_limits?: unknown } | null)?.rate_limits;
  if (!limits || typeof limits !== 'object') return null;
  let best: { used: number; resetsAt?: string } | null = null;
  for (const name of ['five_hour', 'seven_day'] as const) {
    const w = (limits as Record<string, unknown>)[name] as
      { used_percentage?: unknown; resets_at?: unknown } | undefined;
    const used = w?.used_percentage;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) continue;
    const at = w?.resets_at;
    if (typeof at === 'number' && at > 0 && at * 1000 <= now) continue;
    if (best && best.used >= used) continue;
    best = {
      used: Math.min(used, 100),
      ...(typeof at === 'number' && at > 0 && at < 1e11
        ? { resetsAt: new Date(at * 1000).toISOString() }
        : {}),
    };
  }
  if (!best) return null;
  return {
    usedPercent: best.used,
    ...(best.resetsAt ? { resetsAt: best.resetsAt } : {}),
    source: 'observed',
  };
}

/** Report the usage of this worktree's agent. Returns the text to show, always. */
export async function handleStatusLine(
  input: unknown,
  config: HookConfig,
  client: Pick<YcsClient, 'listAgents' | 'reportUsage'>,
  knownAgentId?: string,
): Promise<string> {
  const usage = usageFromStatusLine(input);
  if (!usage) return 'YCS';
  const text = `YCS · ${Math.floor(usage.usedPercent!)}% of plan limit used`;
  const cwd = (input as { cwd?: unknown }).cwd;
  if (typeof cwd !== 'string') return text;
  const allowed = realpathSync(config.worktree);
  const here = realpathSync(cwd);
  if (here !== allowed && !here.startsWith(allowed + sep)) return text;
  const agentId =
    knownAgentId ??
    (await client.listAgents({ provider: config.provider })).find(
      (a) => a.agent.agentKey === config.agentKey,
    )?.agent.id;
  // Registration is the session hook's job.
  if (!agentId) return text;
  const r = await client.reportUsage(agentId, usage);
  if (r.usage.state === 'limited') return `${text} · open tasks handed over`;
  return usage.usedPercent! >= USAGE_NEAR_PERCENT ? `${text} · write a handoff (ycs inbox)` : text;
}
