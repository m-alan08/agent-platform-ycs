import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HookConfig } from '../src/hook';
import { handleHook } from '../src/hook';
import { handleStatusLine, usageFromStatusLine } from '../src/usage';

const agentId = `agt_${'0'.repeat(26)}`;
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })));

function harness(state = 'ok') {
  const root = mkdtempSync(join(tmpdir(), 'ycs-usage-'));
  roots.push(root);
  const config: HookConfig = {
    provider: 'claude-code',
    project: 'p1',
    repository: 'p1',
    worktree: root,
    agentKey: 'claude:test',
    agentName: 'Claude test',
    developerHandle: 'tester',
    origin: 'test_client',
  };
  const reportUsage = vi.fn(async () => ({ usage: { state }, warnedTaskIds: [], handoffs: [] }));
  const listAgents = vi.fn(async () => [{ agent: { id: agentId, agentKey: 'claude:test' } }]);
  const register = vi.fn(async () => ({
    agent: { id: agentId },
    session: { id: `ses_${'0'.repeat(26)}` },
  }));
  const client = { reportUsage, listAgents, register } as never;
  return { root, config, reportUsage, client };
}

const NOW = 1_797_990_000_000;

describe('Claude Code status line', () => {
  it('reads the tightest window and ignores everything else', () => {
    expect(
      usageFromStatusLine(
        {
          rate_limits: {
            five_hour: { used_percentage: 23.5, resets_at: 1_798_000_000 },
            seven_day: { used_percentage: 81.2, resets_at: 1_798_400_000 },
          },
          transcript_path: '/secret',
        },
        NOW,
      ),
    ).toEqual({
      usedPercent: 81.2,
      resetsAt: new Date(1_798_400_000_000).toISOString(),
      source: 'observed',
    });
    for (const bad of [
      null,
      {},
      { rate_limits: 'x' },
      { rate_limits: { five_hour: { used_percentage: '90' } } },
      { rate_limits: { five_hour: null } },
    ])
      expect(usageFromStatusLine(bad)).toBeNull();
  });

  it('skips a window that has reset since: its number is about the previous one', () => {
    const rate_limits = {
      five_hour: { used_percentage: 97, resets_at: NOW / 1000 - 60 },
      seven_day: { used_percentage: 40, resets_at: NOW / 1000 + 60 },
    };
    expect(usageFromStatusLine({ rate_limits }, NOW)).toMatchObject({ usedPercent: 40 });
    const { five_hour } = rate_limits;
    expect(usageFromStatusLine({ rate_limits: { five_hour } }, NOW)).toBeNull();
  });

  it('reports for this worktree only, and always prints a line', async () => {
    const h = harness('limited');
    const input = { cwd: h.root, rate_limits: { five_hour: { used_percentage: 96 } } };
    expect(await handleStatusLine(input, h.config, h.client)).toContain('96%');
    expect(h.reportUsage).toHaveBeenCalledWith(agentId, { usedPercent: 96, source: 'observed' });
    await handleStatusLine({ ...input, cwd: tmpdir() }, h.config, h.client);
    expect(h.reportUsage).toHaveBeenCalledTimes(1);
    expect(await handleStatusLine({ cwd: h.root }, h.config, h.client)).toBe('YCS');
  });
});

describe('StopFailure hook', () => {
  it('reports a rate limit and nothing for other failures', async () => {
    const h = harness();
    const input = { hook_event_name: 'StopFailure', session_id: 's1', cwd: h.root };
    await handleHook({ ...input, error: 'server_error' }, h.config, h.root, h.client);
    expect(h.reportUsage).not.toHaveBeenCalled();
    await handleHook({ ...input, error: 'rate_limit' }, h.config, h.root, h.client);
    expect(h.reportUsage).toHaveBeenCalledWith(
      agentId,
      expect.objectContaining({ limited: true, source: 'observed' }),
    );
  });
});
