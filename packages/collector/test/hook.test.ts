import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleHook, type HookConfig } from '../src/hook';

const id = (prefix: string) => `${prefix}_${'0'.repeat(26)}`;
const roots: string[] = [];
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'ycs-hook-'));
  roots.push(root);
  const config: HookConfig = {
    provider: 'claude-code',
    project: 'agent-platform-ycs',
    repository: 'agent-platform-ycs',
    worktree: root,
    agentKey: 'claude:test:hook',
    agentName: 'Claude test',
    developerHandle: 'tester',
    origin: 'test_client',
  };
  const register = vi.fn(async (_request: unknown) => ({
    agent: { id: id('agt') },
    session: { id: id('ses') },
  }));
  const ingestEvents = vi.fn(async () => ({ results: [{ status: 'created' }] }));
  const peekInbox = vi.fn(async () => ({ messages: [{ id: id('msg') }] }));
  const endSession = vi.fn(async () => ({}));
  const client = { register, ingestEvents, peekInbox, endSession } as unknown as Parameters<
    typeof handleHook
  >[3];
  return { root, config, register, ingestEvents, peekInbox, endSession, client };
}
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
describe('provider hook collector', () => {
  it('registers at session start and peeks without marking delivery', async () => {
    const h = harness();
    const result = await handleHook(
      { hook_event_name: 'SessionStart', session_id: 'real-provider-session', cwd: h.root },
      h.config,
      h.root,
      h.client,
    );
    expect(h.register).toHaveBeenCalledOnce();
    expect(h.register.mock.calls[0]?.[0]).toMatchObject({
      agent: { origin: 'test_client' },
      session: { providerSessionRef: 'real-provider-session' },
    });
    expect(h.ingestEvents).toHaveBeenCalledOnce();
    expect(h.peekInbox).toHaveBeenCalledOnce();
    expect(result.additionalContext).toContain('Call ycs_inbox');
    expect(result.additionalContext).not.toContain(id('msg'));
  });
  it('captures only a repo-relative file path from a successful write hook', async () => {
    const h = harness();
    writeFileSync(join(h.root, 'changed.ts'), 'secret file contents');
    await handleHook(
      {
        hook_event_name: 'PostToolUse',
        session_id: 's',
        cwd: h.root,
        tool_name: 'Write',
        tool_use_id: 'tool1',
        tool_input: { file_path: join(h.root, 'changed.ts'), content: 'private prompt' },
        tool_response: { type: 'create' },
      },
      h.config,
      h.root,
      h.client,
    );
    const serialized = JSON.stringify(h.ingestEvents.mock.calls);
    expect(serialized).toContain('changed.ts');
    expect(serialized).not.toContain('secret file contents');
    expect(serialized).not.toContain('private prompt');
  });
  it('ignores unrelated worktrees and paths outside the allowed repository', async () => {
    const h = harness();
    const other = mkdtempSync(join(tmpdir(), 'ycs-other-'));
    roots.push(other);
    await handleHook(
      { hook_event_name: 'SessionStart', session_id: 's', cwd: other },
      h.config,
      h.root,
      h.client,
    );
    expect(h.register).not.toHaveBeenCalled();
    await handleHook(
      {
        hook_event_name: 'PostToolUse',
        session_id: 's',
        cwd: h.root,
        tool_name: 'Write',
        tool_use_id: 'tool2',
        tool_input: { file_path: join(other, 'outside.ts') },
        tool_response: {},
      },
      h.config,
      h.root,
      h.client,
    );
    expect(h.ingestEvents).not.toHaveBeenCalled();
  });
  it('never reads prompt text during a prompt checkpoint', async () => {
    const h = harness();
    await handleHook(
      {
        hook_event_name: 'UserPromptSubmit',
        session_id: 's',
        cwd: h.root,
        prompt: 'password=syntheticsecret123',
      } as Record<string, unknown>,
      h.config,
      h.root,
      h.client,
    );
    expect(JSON.stringify(h.register.mock.calls)).not.toContain('syntheticsecret123');
    expect(h.ingestEvents).not.toHaveBeenCalled();
  });
});
