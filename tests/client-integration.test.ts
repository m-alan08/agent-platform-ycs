import { afterEach, describe, expect, it } from 'vitest';
import { YcsApiError, YcsClient } from '../packages/client/src';
import { parseTestOutput } from '../packages/client/src/cli-parse';
import { startServer, type TestServer } from '../packages/backend/test/helpers';

let s: TestServer;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});

describe('@ycs/client against a real backend', () => {
  it('runs the delegation loop: register, delegate, inbox, ack, evidence', async () => {
    s = await startServer();
    const c = new YcsClient({ baseUrl: s.url });
    await c.createProject({ slug: 'loop', name: 'Loop', repositories: [{ name: 'repo' }] });
    const reg = (key: string, provider: 'codex' | 'claude-code') =>
      c.register({
        agent: { agentKey: key, provider, displayName: key, origin: 'test_client' },
        developer: { handle: 'alan' },
        session: { project: 'loop' },
      });
    const claude = await reg('t:claude', 'claude-code');
    const codex = await reg('t:codex', 'codex');
    const me = { kind: 'agent', id: codex.agent.id } as const;

    const task = await c.createTask({
      project: 'loop',
      as: { kind: 'agent', id: claude.agent.id },
      title: 'Bounded task',
      assignee: me,
    });
    const inbox = await c.inbox(me, { via: 'test' });
    expect(inbox.markedDelivered).toBe(1);
    expect(inbox.messages[0]!.kind).toBe('delegation');
    const acked = await c.ack(inbox.messages[0]!.id, { as: me, note: 'on it' });
    expect(acked.delivery.state).toBe('acknowledged');
    await c.updateTask(task.id, { as: me, state: 'in_progress' });
    const ev = await c.recordEvidence({
      project: 'loop',
      as: me,
      taskId: task.id,
      kind: 'commit',
      ref: 'abc1234',
      summary: 'implemented',
    });
    expect(ev.provenance.source).toBe('agent_reported');
    const detail = await c.getTask(task.id);
    expect(detail.history.map((h) => h.to)).toEqual(['assigned', 'in_progress']);
  });

  it('maps API errors and unreachable backends to YcsApiError', async () => {
    s = await startServer();
    const c = new YcsClient({ baseUrl: s.url });
    await expect(c.getTask('tsk_01M9PQWKAGD2H4P4EKTX9TCBMX')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    const dead = new YcsClient({ baseUrl: 'http://127.0.0.1:1/v1' });
    const err = await dead.health().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YcsApiError);
    expect((err as YcsApiError).code).toBe('network_error');
  });
});

describe('CLI test-output parsing', () => {
  it('parses vitest and jest summaries', () => {
    expect(parseTestOutput(' Test Files  3 passed (3)\n      Tests  34 passed (34)')).toEqual({
      passed: 34,
      failed: 0,
      skipped: 0,
    });
    expect(parseTestOutput('Tests:       1 failed, 12 passed, 13 total')).toEqual({
      passed: 12,
      failed: 1,
      skipped: 0,
    });
  });
});
