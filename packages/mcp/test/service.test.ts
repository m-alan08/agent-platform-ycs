import { describe, expect, it, vi } from 'vitest';
import { YcsTools, type Transport } from '../src/service';

const id = (prefix: string) => `${prefix}_${'0'.repeat(26)}`;
const registration = {
  agent: {
    agentKey: 'codex:alan:integrations',
    provider: 'codex',
    displayName: 'Codex',
    origin: 'test_client',
  },
  developer: { handle: 'alan' },
  session: { project: 'agent-platform-ycs' },
};
function harness() {
  const request = vi.fn(async (method: string, path: string, _body?: unknown) => {
    if (path === '/agents/register')
      return {
        agent: {
          id: id('agt'),
          provider: 'codex',
          agentKey: 'codex:alan:integrations',
          developerId: id('dev'),
          displayName: 'Codex',
          origin: 'test_client',
          capabilities: [],
          schemaVersion: 1,
          createdAt: '2026-12-12T00:00:00Z',
        },
        developer: {
          id: id('dev'),
          handle: 'alan',
          displayName: 'Alan',
          schemaVersion: 1,
          createdAt: '2026-12-12T00:00:00Z',
        },
        session: {
          id: id('ses'),
          agentId: id('agt'),
          projectId: id('prj'),
          reportedStatus: 'idle',
          connection: 'offline',
          schemaVersion: 1,
          startedAt: '2026-12-12T00:00:00Z',
          lastHeartbeatAt: '2026-12-12T00:00:00Z',
        },
        project: {
          id: id('prj'),
          slug: 'agent-platform-ycs',
          name: 'YCS',
          schemaVersion: 1,
          createdAt: '2026-12-12T00:00:00Z',
        },
        resumed: false,
      };
    return { ok: true };
  });
  return { tools: new YcsTools({ request } as Transport), request };
}
describe('YCS MCP tools', () => {
  it('rejects malformed registration before transport', async () => {
    const { tools, request } = harness();
    await expect(tools.call('ycs_register', { request: {} })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('requires registration for acting tools', async () => {
    const { tools } = harness();
    await expect(tools.call('ycs_inbox', {})).rejects.toThrow('ycs_register');
  });
  it('maps inbox to self and marks delivery only through inbox', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    await tools.call('ycs_inbox', {});
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      expect.stringContaining(`recipient=agent%3A${id('agt')}`),
    );
    expect(request.mock.lastCall?.[1]).toContain(`as=agent%3A${id('agt')}`);
    expect(request.mock.lastCall?.[1]).toContain('via=mcp%3Acodex');
    expect(request.mock.lastCall?.[1]).toContain('peek=false');
  });
  it('rejects planted credentials before sending', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    await expect(
      tools.call('ycs_send_message', {
        request: {
          project: 'agent-platform-ycs',
          to: { kind: 'agent', id: id('agt') },
          body: 'password=syntheticsecret123',
        },
      }),
    ).rejects.toThrow('secret_detected');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('maps backend errors through the transport', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    request.mockRejectedValueOnce(new Error('conflict: duplicate'));
    await expect(tools.call('ycs_list_agents', {})).rejects.toThrow('conflict');
  });
  it('prevents MCP claims of observed evidence', async () => {
    const { tools } = harness();
    await tools.call('ycs_register', { request: registration });
    await expect(
      tools.call('ycs_record_evidence', {
        request: {
          project: 'agent-platform-ycs',
          kind: 'note',
          ref: 'test',
          summary: 'claim',
          source: 'observed',
        },
      }),
    ).rejects.toThrow('observed provenance');
  });
});
