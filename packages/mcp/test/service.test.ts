import { YcsApiError, YcsClient } from '@ycs/client';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMember, createWorkspace, issueCredential } from '../../storage/src';
import { newId } from '@ycs/protocol';
import { startServer } from '../../backend/test/helpers';
import { describe, expect, it, vi } from 'vitest';
import {
  clientTransport,
  toolDefinitions,
  toolErrorMessage,
  YcsTools,
  type Transport,
} from '../src/service';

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
function harness(withCredential = false) {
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
        ...(withCredential
          ? {
              credential: {
                id: id('crd'),
                token: 'ycs_a_synthetic_test_token_abcdefghijklmnopqrstuvwxyz',
                projectScope: [id('prj')],
              },
            }
          : {}),
      };
    return { ok: true };
  });
  const setToken = vi.fn();
  return { tools: new YcsTools({ request, setToken } as Transport), request, setToken };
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
  it('recovers an existing identity before an inbox call', async () => {
    const request = vi.fn(async (_method: string, _path: string) => []);
    const resume = vi.fn(async () => ({
      agentId: id('agt'),
      sessionId: id('ses'),
      projectId: id('prj'),
      provider: 'codex',
    }));
    const tools = new YcsTools({ request, resume } as Transport);
    await tools.call('ycs_inbox', {});
    expect(resume).toHaveBeenCalledOnce();
    expect(request.mock.lastCall?.[1]).toContain(`recipient=agent%3A${id('agt')}`);
  });
  it('keeps identity unavailable if recovery cannot verify it', async () => {
    const request = vi.fn();
    const tools = new YcsTools({ request, resume: async () => undefined } as Transport);
    await expect(tools.call('ycs_inbox', {})).rejects.toThrow('ycs_register');
    expect(request).not.toHaveBeenCalled();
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

  it('advertises protocol fields and omits server-filled actor and transport fields', () => {
    const send = toolDefinitions.find((tool) => tool.name === 'ycs_send_message')!;
    const request = send.inputSchema.properties.request as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(request.properties).toHaveProperty('body');
    expect(request.properties).toHaveProperty('to');
    expect(request.properties).not.toHaveProperty('as');
    expect(request.properties).not.toHaveProperty('via');
    expect(request.required).toContain('body');
    const inbox = toolDefinitions.find((tool) => tool.name === 'ycs_inbox')!;
    expect(inbox.inputSchema.properties).toHaveProperty('include');
    expect(inbox.inputSchema.properties).toHaveProperty('limit');
  });
  it('advertises claim tools without unused required ids', () => {
    for (const name of ['ycs_claim', 'ycs_release_claim']) {
      const schema = toolDefinitions.find((tool) => tool.name === name)!.inputSchema;
      expect(schema.required).not.toContain('id');
      expect(schema.properties).not.toHaveProperty('id');
      expect(schema.required).toContain('taskId');
    }
  });
  it('reads coordination signals only for the registered project and labels them untrusted', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    expect(await tools.call('ycs_coordination', {})).toMatchObject({ untrustedContent: true });
    expect(request).toHaveBeenLastCalledWith('GET', `/coordination?project=${id('prj')}`);
    expect(toolDefinitions.find((tool) => tool.name === 'ycs_coordination')).toBeDefined();
    expect(toolDefinitions.find((tool) => tool.name === 'ycs_report_usage')).toBeDefined();
  });
  it('reports only its own usage, and never as observed', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    await tools.call('ycs_report_usage', { request: { usedPercent: 85 } });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      `/agents/${id('agt')}/usage`,
      expect.objectContaining({ usedPercent: 85 }),
    );
    await expect(
      tools.call('ycs_report_usage', { request: { usedPercent: 85, source: 'observed' } }),
    ).rejects.toThrow('observed');
  });
  it('maps task and review tools with the registered actor', async () => {
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    await tools.call('ycs_create_task', {
      request: { project: 'agent-platform-ycs', title: 'Check delivery' },
    });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/tasks',
      expect.objectContaining({
        as: { kind: 'agent', id: id('agt') },
        via: 'mcp:codex',
      }),
    );
    await tools.call('ycs_assign_task', {
      id: id('tsk'),
      request: {
        assignee: { kind: 'agent', id: id('agt') },
      },
    });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      `/tasks/${id('tsk')}/assign`,
      expect.anything(),
    );
    await tools.call('ycs_request_review', {
      request: {
        project: 'agent-platform-ycs',
        reviewer: { kind: 'agent', id: id('agt') },
        requirements: 'Independent check',
      },
    });
    expect(request).toHaveBeenLastCalledWith('POST', '/reviews', expect.anything());
  });
  it('advertises typed work claims and binds claim operations to the registered agent', async () => {
    const claim = toolDefinitions.find((tool) => tool.name === 'ycs_claim')!;
    expect(claim.inputSchema.required).toEqual(
      expect.arrayContaining(['taskId', 'intent', 'paths']),
    );
    expect(claim.inputSchema.properties).not.toHaveProperty('as');
    const { tools, request } = harness();
    await tools.call('ycs_register', { request: registration });
    await expect(
      tools.call('ycs_claim', { taskId: id('tsk'), intent: '', paths: [] }),
    ).rejects.toThrow();
    await tools.call('ycs_claim', {
      taskId: id('tsk'),
      intent: 'Implement MCP claim tools',
      paths: ['packages/mcp/'],
      as: { kind: 'human', id: id('dev') },
    });
    expect(request).toHaveBeenLastCalledWith('POST', `/tasks/${id('tsk')}/claim`, {
      as: { kind: 'agent', id: id('agt') },
      via: 'mcp:codex',
      intent: 'Implement MCP claim tools',
      paths: ['packages/mcp/'],
    });
    request.mockResolvedValueOnce({ overlaps: [{ task: { id: id('tsk') } }] } as never);
    expect(
      await tools.call('ycs_claim', {
        taskId: id('tsk'),
        intent: 'Implement MCP claim tools',
        paths: ['packages/mcp/'],
      }),
    ).toMatchObject({ coordinationNotice: expect.stringContaining('POTENTIAL') });
    await tools.call('ycs_related_tasks', { title: 'MCP claim', paths: ['packages/mcp/'] });
    expect(request.mock.lastCall?.[1]).toContain(`project=${id('prj')}`);
    await tools.call('ycs_claims', {});
    expect(request.mock.lastCall?.[1]).toContain('active=true');
    await tools.call('ycs_release_claim', { taskId: id('tsk'), reason: 'Done' });
    expect(request).toHaveBeenLastCalledWith('POST', `/tasks/${id('tsk')}/claim/release`, {
      as: { kind: 'agent', id: id('agt') },
      via: 'mcp:codex',
      reason: 'Done',
    });
  });
  it('keeps API error codes and marks agent listings untrusted', async () => {
    const { tools } = harness();
    await tools.call('ycs_register', { request: registration });
    expect(await tools.call('ycs_list_agents', {})).toMatchObject({ untrustedContent: true });
    expect(toolErrorMessage(new YcsApiError(409, 'invalid_transition', 'bad state'))).toContain(
      'invalid_transition: bad state',
    );
  });

  it('keeps issued credentials in process state and out of MCP results', async () => {
    const { tools, setToken } = harness(true);
    const result = await tools.call('ycs_register', { request: registration });
    expect(setToken).toHaveBeenCalledWith('ycs_a_synthetic_test_token_abcdefghijklmnopqrstuvwxyz');
    expect(JSON.stringify(result)).not.toContain('ycs_a_synthetic_test_token');
  });
  it('loads only a matching local agent session token and rejects remote destinations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-mcp-'));
    const file = join(dir, 'session.json');
    const local = 'http://127.0.0.1:4317/v1';
    writeFileSync(
      file,
      JSON.stringify({
        apiUrl: local,
        token: 'ycs_a_synthetic_test_token_abcdefghijklmnopqrstuvwxyz',
      }),
      { mode: 0o600 },
    );
    const fetcher = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubEnv('YCS_SESSION_FILE', file);
    vi.stubEnv('YCS_WORKTREE', dir);
    vi.stubEnv('YCS_TOKEN', undefined);
    vi.stubGlobal('fetch', fetcher);
    try {
      await clientTransport(local).request('GET', '/health');
      expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({
        Authorization: 'Bearer ycs_a_synthetic_test_token_abcdefghijklmnopqrstuvwxyz',
      });
      expect(() => clientTransport('https://unconfigured.example/v1')).toThrow(
        'not a trusted YCS server',
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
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

it('refuses a developer token; works with the agent credential a human registration issued', async () => {
  const server = await startServer(undefined, undefined, { auth: 'required' });
  const db = server.app.db;
  const now = new Date().toISOString();
  try {
    const developerToken = db.tx(() => {
      const ws = createWorkspace(db, 'test-workspace', 'Test Workspace', now);
      const developerId = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        developerId,
        'alan',
        JSON.stringify({
          schemaVersion: 1,
          id: developerId,
          handle: 'alan',
          displayName: 'Alan',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, developerId, 'owner', now);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId,
        label: 'synthetic test',
        nowIso: now,
      }).token;
    });
    await new YcsClient({ baseUrl: server.url, token: developerToken }).createProject({
      slug: 'agent-platform-ycs',
      name: 'Agent Platform YCS',
      repositories: [],
    });
    // An MCP-connected model must never act as the human.
    vi.stubEnv('YCS_SESSION_FILE', join(tmpdir(), 'ycs-mcp-none.json'));
    vi.stubEnv('YCS_TOKEN', developerToken);
    expect(() => clientTransport(server.url)).toThrow('agent credential');
    // The human registers the agent once (as `ycs register` does), which issues its credential.
    const issued = await new YcsClient({
      baseUrl: server.url,
      token: developerToken,
    }).register(registration as Parameters<YcsClient['register']>[0]);
    const sessionDir = mkdtempSync(join(tmpdir(), 'ycs-mcp-recovery-'));
    const sessionPath = join(sessionDir, 'session.json');
    writeFileSync(
      sessionPath,
      JSON.stringify({
        apiUrl: server.url,
        project: issued.project.slug,
        projectId: issued.project.id,
        agentId: issued.agent.id,
        agentKey: issued.agent.agentKey,
        sessionId: issued.session.id,
        developerId: issued.developer.id,
        provider: issued.agent.provider,
        displayName: issued.agent.displayName,
        registeredAt: now,
        token: issued.credential!.token,
      }),
      { mode: 0o600 },
    );
    vi.stubEnv('YCS_SESSION_FILE', sessionPath);
    vi.stubEnv('YCS_WORKTREE', sessionDir);
    vi.stubEnv('YCS_TOKEN', issued.credential!.token);
    const restarted = new YcsTools(clientTransport(server.url));
    expect(await restarted.call('ycs_inbox', {})).toMatchObject({ untrustedContent: true });
    const altered = JSON.parse(readFileSync(sessionPath, 'utf8')) as { agentId: string };
    altered.agentId = id('agt');
    writeFileSync(sessionPath, JSON.stringify(altered), { mode: 0o600 });
    await expect(new YcsTools(clientTransport(server.url)).call('ycs_inbox', {})).rejects.toThrow(
      'ycs_register',
    );
    altered.agentId = issued.agent.id;
    writeFileSync(sessionPath, JSON.stringify(altered), { mode: 0o600 });
    const tools = new YcsTools(clientTransport(server.url));
    const created = await tools.call('ycs_register', { request: registration });
    expect(JSON.stringify(created)).not.toContain('ycs_a_');
    expect(JSON.parse(readFileSync(sessionPath, 'utf8'))).toMatchObject({
      agentId: issued.agent.id,
      projectId: issued.project.id,
    });
    expect(statSync(sessionPath).mode & 0o077).toBe(0);
    expect(await new YcsTools(clientTransport(server.url)).call('ycs_inbox', {})).toMatchObject({
      untrustedContent: true,
    });
    expect(await tools.call('ycs_inbox', {})).toMatchObject({ untrustedContent: true });
    const task = (await tools.call('ycs_create_task', {
      request: {
        project: 'agent-platform-ycs',
        title: 'Claim MCP integration',
        assignee: { kind: 'agent', id: issued.agent.id },
      },
    })) as { id: string };
    const claim = await tools.call('ycs_claim', {
      taskId: task.id,
      intent: 'Implement claim tools',
      paths: ['packages/mcp/'],
    });
    expect(claim).toMatchObject({ data: { claim: { taskId: task.id } } });
    expect(claim).not.toHaveProperty('coordinationNotice');
    expect(await tools.call('ycs_claims', {})).toMatchObject({
      data: [expect.objectContaining({ taskId: task.id })],
    });
    expect(await tools.call('ycs_related_tasks', { paths: ['packages/mcp/'] })).toMatchObject({
      untrustedContent: true,
    });
    expect(
      await tools.call('ycs_release_claim', { taskId: task.id, reason: 'Test complete' }),
    ).toMatchObject({ releasedAt: expect.any(String) });
    await new YcsClient({ baseUrl: server.url, token: developerToken }).revokeCredential(
      issued.credential!.id,
    );
    await expect(
      new YcsTools(clientTransport(server.url)).call('ycs_inbox', {}),
    ).rejects.toMatchObject({ status: 401 });
    rmSync(sessionDir, { recursive: true, force: true });
  } finally {
    vi.unstubAllEnvs();
    await server.close();
    server.cleanup();
  }
});
