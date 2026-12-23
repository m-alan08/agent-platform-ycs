import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer, type TestServer } from './helpers';

let s: TestServer;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});

describe('registration and sessions', () => {
  it('registers idempotently and rejects unknown projects (allowlist)', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const again = await s.call<{ resumed: boolean; session: { id: string } }>(
      'POST',
      '/agents/register',
      {
        agent: {
          agentKey: 'test:codex',
          provider: 'codex',
          displayName: 'Test Codex',
          origin: 'test_client',
        },
        developer: { handle: 'alan' },
        session: { project: 'agent-platform-ycs', providerSessionRef: 'test:codex-1' },
      },
    );
    expect(again.data.resumed).toBe(true);
    expect(again.data.session.id).toBe(ids.codex.sessionId);

    const denied = await s.call('POST', '/agents/register', {
      agent: { agentKey: 'x:y', provider: 'codex', displayName: 'X' },
      developer: { handle: 'alan' },
      session: { project: 'some-other-repo' },
    });
    expect(denied.status).toBe(404);
    expect(denied.error?.code).toBe('project_not_allowed');
  });

  it('records heartbeats and derives connection state', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const hb = await s.call<{ reportedStatus: string; connection: string }>(
      'POST',
      `/sessions/${ids.codex.sessionId}/heartbeat`,
      {
        status: 'working',
        note: 'writing adapter tests',
      },
    );
    expect(hb.data.reportedStatus).toBe('working');
    expect(hb.data.connection).toBe('online');
    const ended = await s.call<{ connection: string }>(
      'POST',
      `/sessions/${ids.codex.sessionId}/end`,
      {},
    );
    expect(ended.data.connection).toBe('ended');
    const late = await s.call('POST', `/sessions/${ids.codex.sessionId}/heartbeat`, {
      status: 'idle',
    });
    expect(late.status).toBe(409);
  });
});

describe('activity ingestion', () => {
  it('is idempotent per eventKey and redacts secrets in commands', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const batch = {
      via: 'test',
      events: [
        {
          eventKey: 'evt-key-0001',
          sessionId: ids.codex.sessionId,
          occurredAt: new Date().toISOString(),
          source: 'observed',
          data: { type: 'files_changed', files: ['packages/mcp/src/index.ts'] },
        },
        {
          eventKey: 'evt-key-0002',
          sessionId: ids.codex.sessionId,
          occurredAt: new Date().toISOString(),
          data: {
            type: 'command_run',
            command: `curl -H "Authorization: Bearer ${'x'.repeat(30)}" localhost`,
          },
        },
      ],
    };
    const first = await s.call<{ results: Array<{ status: string }> }>('POST', '/events', batch);
    expect(first.data.results.map((r) => r.status)).toEqual(['created', 'created']);
    const second = await s.call<{ results: Array<{ status: string }> }>('POST', '/events', batch);
    expect(second.data.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate']);
    const evs = await s.call<
      Array<{ data: { type: string; command?: string }; redacted: boolean }>
    >('GET', `/events?agentId=${ids.codex.id}`);
    const cmd = evs.data.find((e) => e.data.type === 'command_run')!;
    expect(cmd.redacted).toBe(true);
    expect(cmd.data.command).not.toContain('x'.repeat(30));
  });

  it('rejects absolute paths and unknown fields', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const r = await s.call('POST', '/events', {
      events: [
        {
          eventKey: 'evt-key-0003',
          sessionId: ids.codex.sessionId,
          occurredAt: new Date().toISOString(),
          data: { type: 'files_changed', files: ['/Users/x/.ssh/id_rsa'] },
        },
      ],
    });
    expect(r.status).toBe(400);
    const r2 = await s.call('POST', '/events', {
      events: [
        {
          eventKey: 'evt-key-0004',
          sessionId: ids.codex.sessionId,
          occurredAt: new Date().toISOString(),
          data: { type: 'note', text: 'hi', transcript: 'raw' },
        },
      ],
    });
    expect(r2.status).toBe(400);
  });
});

describe('messaging', () => {
  it('tracks queued -> delivered -> acknowledged truthfully', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const sent = await s.call<{ id: string; delivery: { state: string }; requiresAck: boolean }>(
      'POST',
      '/messages',
      {
        project: 'agent-platform-ycs',
        as: ref(ids.claude),
        to: ref(ids.codex),
        kind: 'question',
        body: 'Does the Codex CLI support project-scoped MCP config?',
        clientMessageId: 'client-msg-0001',
      },
    );
    expect(sent.status).toBe(201);
    expect(sent.data.delivery.state).toBe('queued');
    expect(sent.data.requiresAck).toBe(true);

    // Idempotent resend
    const dup = await s.call<{ id: string }>('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      kind: 'question',
      body: 'different',
      clientMessageId: 'client-msg-0001',
    });
    expect(dup.status).toBe(200);
    expect(dup.data.id).toBe(sent.data.id);

    const recipient = `agent:${ids.codex.id}`;
    // Observer peeks: no state change.
    const peek = await s.call<{
      markedDelivered: number;
      messages: Array<{ delivery: { state: string } }>;
    }>('GET', `/inbox?recipient=${recipient}&peek=true`);
    expect(peek.data.markedDelivered).toBe(0);
    expect(peek.data.messages[0]!.delivery.state).toBe('queued');

    // Someone else may not mark it delivered.
    const spoof = await s.call('GET', `/inbox?recipient=${recipient}&as=agent:${ids.claude.id}`);
    expect(spoof.status).toBe(403);

    const inbox = await s.call<{
      markedDelivered: number;
      notice: string;
      messages: Array<{ delivery: { state: string; deliveredVia: string } }>;
    }>('GET', `/inbox?recipient=${recipient}&as=${recipient}&via=cli`);
    expect(inbox.data.markedDelivered).toBe(1);
    expect(inbox.data.messages[0]!.delivery.state).toBe('delivered');
    expect(inbox.data.messages[0]!.delivery.deliveredVia).toBe('inbox_api:cli');
    expect(inbox.data.notice).toMatch(/untrusted/);

    const badAck = await s.call('POST', `/messages/${sent.data.id}/ack`, { as: ref(ids.claude) });
    expect(badAck.status).toBe(403);
    const ack = await s.call<{ delivery: { state: string; ackNote: string } }>(
      'POST',
      `/messages/${sent.data.id}/ack`,
      { as: ref(ids.codex), note: 'Investigating' },
    );
    expect(ack.data.delivery.state).toBe('acknowledged');

    const after = await s.call<{ messages: unknown[] }>(
      'GET',
      `/inbox?recipient=${recipient}&peek=true`,
    );
    expect(after.data.messages).toHaveLength(0);
  });

  it('persists messages across a service restart', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      to: ref(ids.codex),
      kind: 'chat',
      body: 'persist me',
    });
    const dbPath = s.dbPath;
    const cleanup = s.cleanup;
    await s.close();
    s = await startServer(dbPath);
    s.cleanup = cleanup;
    const inbox = await s.call<{ messages: Array<{ body: string; delivery: { state: string } }> }>(
      'GET',
      `/inbox?recipient=agent:${ids.codex.id}&peek=true`,
    );
    expect(inbox.data.messages.map((m) => m.body)).toEqual(['persist me']);
    expect(inbox.data.messages[0]!.delivery.state).toBe('queued');
  });

  it('rejects planted credentials in message bodies', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const r = await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      body: `use this token ghp_${'a'.repeat(36)}`,
    });
    expect(r.status).toBe(422);
    expect(r.error?.code).toBe('secret_detected');
  });

  it('expires unacknowledged messages', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const sent = await s.call<{ id: string }>('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      kind: 'question',
      body: 'quick?',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const all = await s.call<Array<{ id: string; delivery: { state: string } }>>(
      'GET',
      `/messages?participant=agent:${ids.codex.id}`,
    );
    expect(all.data.find((m) => m.id === sent.data.id)!.delivery.state).toBe('expired');
  });

  it('posts to channels without per-recipient delivery', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const r = await s.call<{ delivery: { state: string }; to: null }>('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      channel: 'general',
      body: 'standup at 10',
    });
    expect(r.data.delivery.state).toBe('posted');
    expect(r.data.to).toBeNull();
  });
});

describe('tasks, dependencies and verification', () => {
  it('delegates with a message, enforces transitions and evidence-based verification', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const t = await s.call<{ id: string; state: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      title: 'Build MCP server',
      assignee: ref(ids.codex),
    });
    expect(t.data.state).toBe('assigned');
    const inbox = await s.call<{ messages: Array<{ kind: string; taskId: string }> }>(
      'GET',
      `/inbox?recipient=agent:${ids.codex.id}&peek=true`,
    );
    expect(inbox.data.messages[0]).toMatchObject({ kind: 'delegation', taskId: t.data.id });

    const skip = await s.call('PATCH', `/tasks/${t.data.id}`, {
      as: ref(ids.codex),
      state: 'verified',
    });
    expect(skip.status).toBe(409);
    await s.call('PATCH', `/tasks/${t.data.id}`, { as: ref(ids.codex), state: 'in_progress' });
    await s.call('PATCH', `/tasks/${t.data.id}`, { as: ref(ids.codex), state: 'completed' });
    const notYet = await s.call<unknown>('PATCH', `/tasks/${t.data.id}`, {
      as: ref(ids.codex),
      state: 'verified',
    });
    expect(notYet.status).toBe(409);

    // Agent-reported test evidence does not count; observed does.
    await s.call('POST', '/evidence', {
      project: 'agent-platform-ycs',
      as: ref(ids.codex),
      taskId: t.data.id,
      kind: 'test_run',
      ref: 'pnpm test',
      summary: 'claims pass',
      test: { command: 'pnpm test', passed: 5, failed: 0, exitCode: 0 },
    });
    const review = await s.call<{ id: string }>('POST', '/reviews', {
      project: 'agent-platform-ycs',
      as: ref(ids.codex),
      taskId: t.data.id,
      reviewer: ref(ids.claude),
      requirements: 'Check tool mapping',
    });
    const self = await s.call('POST', `/reviews/${review.data.id}/results`, {
      as: ref(ids.codex),
      verdict: 'approve',
      summary: 'lgtm',
    });
    expect(self.status).toBe(403);
    await s.call('POST', `/reviews/${review.data.id}/results`, {
      as: ref(ids.claude),
      verdict: 'approve',
      summary: 'Mapping verified against ROUTES.',
    });
    const detail1 = await s.call<{ task: { verification: Record<string, unknown> } }>(
      'GET',
      `/tasks/${t.data.id}`,
    );
    expect(detail1.data.task.verification).toMatchObject({
      agentClaimedComplete: true,
      independentReview: 'approve',
      latestObservedTest: null,
      humanApproved: false,
    });
    expect(
      (await s.call('PATCH', `/tasks/${t.data.id}`, { as: ref(ids.claude), state: 'verified' }))
        .status,
    ).toBe(409);

    await s.call('POST', '/events', {
      events: [
        {
          eventKey: 'test-run-0001',
          sessionId: ids.claude.sessionId,
          occurredAt: new Date().toISOString(),
          source: 'observed',
          taskId: t.data.id,
          data: {
            type: 'test_run',
            test: { command: 'pnpm --filter @ycs/mcp test', passed: 12, failed: 0, exitCode: 0 },
          },
        },
      ],
    });
    // (1.7.0) An independent approving review plus a passing observed test informs the human's
    // decision; it never replaces it.
    const auto = await s.call('PATCH', `/tasks/${t.data.id}`, {
      as: ref(ids.claude),
      state: 'verified',
    });
    expect(auto.status).toBe(409);
    expect(auto.error?.message).toMatch(/human approval/);
    await s.call('POST', '/approvals', { as: ids.human, taskId: t.data.id });
    const ok = await s.call<{ state: string }>('PATCH', `/tasks/${t.data.id}`, {
      as: ref(ids.claude),
      state: 'verified',
    });
    expect(ok.data.state).toBe('verified');
  });

  it('counts as pending only unretrieved messages or those awaiting a requested ack', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const send = (requiresAck: boolean) =>
      s.call('POST', '/messages', {
        project: 'agent-platform-ycs',
        as: ref(ids.claude),
        to: ref(ids.codex),
        kind: requiresAck ? 'question' : 'status_update',
        body: 'x',
        requiresAck,
      });
    await send(true);
    await send(false);
    const inbox = (q: string) =>
      s.call<{ messages: unknown[] }>(
        'GET',
        `/inbox?recipient=agent:${ids.codex.id}&as=agent:${ids.codex.id}&${q}`,
      );
    expect((await inbox('peek=true')).data.messages).toHaveLength(2);
    await inbox('peek=false'); // retrieve both: now delivered
    // The status update needs nothing more; the question still awaits its ack.
    expect((await inbox('peek=true')).data.messages).toHaveLength(1);
    const agents = await s.call<Array<{ agent: { id: string }; pendingInbox: number }>>(
      'GET',
      '/agents',
    );
    expect(agents.data.find((a) => a.agent.id === ids.codex.id)!.pendingInbox).toBe(1);
  });

  it('stops flagging unacknowledged delegation once the task is closed', async () => {
    let t = Date.parse('2026-12-13T00:00:00Z');
    s = await startServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const task = await s.call<{ id: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      title: 'Delegated',
      assignee: ref(ids.codex),
    });
    t += 3 * 3_600_000; // well past the unanswered threshold
    const kinds = async () =>
      (
        await s.call<Array<{ kind: string }>>('GET', '/coordination?project=agent-platform-ycs')
      ).data.map((x) => x.kind);
    expect(await kinds()).toContain('unanswered_message');
    await s.call('PATCH', `/tasks/${task.data.id}`, { as: ref(ids.claude), state: 'cancelled' });
    expect(await kinds()).not.toContain('unanswered_message');
  });

  it('lets only the requester cancel a review and notifies the reviewer', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const r = await s.call<{ id: string }>('POST', '/reviews', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      reviewer: ref(ids.codex),
      requirements: 'audit',
    });
    expect(
      (await s.call('POST', `/reviews/${r.data.id}/cancel`, { as: ref(ids.codex) })).status,
    ).toBe(403);
    const ok = await s.call<{ status: string }>('POST', `/reviews/${r.data.id}/cancel`, {
      as: ref(ids.claude),
      reason: 'conserve usage',
    });
    expect(ok.data.status).toBe('cancelled');
    const inbox = await s.call<{ messages: Array<{ kind: string; subject: string }> }>(
      'GET',
      `/inbox?recipient=agent:${ids.codex.id}&peek=true`,
    );
    expect(inbox.data.messages.map((m) => m.subject)).toContain('Review request withdrawn');
    const signals = await s.call<Array<{ kind: string }>>(
      'GET',
      '/coordination?project=agent-platform-ycs',
    );
    expect(signals.data.map((x) => x.kind)).not.toContain('awaiting_review');
  });

  it('rejects dependency cycles and reports blockers', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const a = await s.call<{ id: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'API contract',
    });
    const b = await s.call<{ id: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'Frontend',
      dependsOn: [a.data.id],
      assignee: ref(ids.claude),
    });
    const cyc = await s.call('PATCH', `/tasks/${a.data.id}`, {
      as: ref(ids.human),
      dependsOn: [b.data.id],
    });
    expect(cyc.status).toBe(400);
    const signals = await s.call<Array<{ kind: string }>>(
      'GET',
      '/coordination?project=agent-platform-ycs',
    );
    expect(signals.data.map((x) => x.kind)).toContain('blocked_by_dependency');
  });
});

describe('coordination', () => {
  it('warns about potential file overlaps between live agents', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const ev = (sessionId: string, key: string) => ({
      eventKey: key,
      sessionId,
      occurredAt: new Date().toISOString(),
      source: 'observed',
      data: { type: 'files_changed', files: ['packages/protocol/src/api.ts'] },
    });
    await s.call('POST', '/events', {
      events: [ev(ids.claude.sessionId, 'ovl-claude-1'), ev(ids.codex.sessionId, 'ovl-codex-1')],
    });
    const signals = await s.call<Array<{ kind: string; severity: string; detail: string }>>(
      'GET',
      '/coordination?project=agent-platform-ycs',
    );
    const o = signals.data.find((x) => x.kind === 'file_overlap')!;
    expect(o.severity).toBe('warning');
    expect(o.detail).toMatch(/not a confirmed conflict/);
  });

  it('isolates projects', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    await s.call('POST', '/projects', { slug: 'other', name: 'Other' });
    await s.call('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'Mine',
    });
    const other = await s.call<{ id: string }[]>('GET', '/projects');
    const otherId = other.data.find(
      (p: { id: string; slug?: string }) => (p as { slug: string }).slug === 'other',
    )!.id;
    const tasks = await s.call<unknown[]>('GET', `/tasks?projectId=${otherId}`);
    expect(tasks.data).toHaveLength(0);
    const ctx = await s.call<{ openTasks: unknown[] }>('GET', '/projects/other/context');
    expect(ctx.data.openTasks).toHaveLength(0);
  });
});

describe('local-only HTTP surface', () => {
  it('rejects foreign Origin, non-local Host, and non-JSON writes', async () => {
    s = await startServer();
    const evil = await fetch(`${s.url}/projects`, { headers: { Origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    const ok = await fetch(`${s.url}/projects`, { headers: { Origin: 'http://localhost:3317' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:3317');
    const form = await fetch(`${s.url}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"slug":"x","name":"x"}',
    });
    expect(form.status).toBe(415);
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve) => {
      const u = new URL(s.url);
      const req = request(
        {
          host: '127.0.0.1',
          port: u.port,
          path: '/v1/health',
          headers: { Host: 'attacker.example' },
        },
        (res) => resolve(res.statusCode ?? 0),
      );
      req.end();
    });
    expect(status).toBe(403);
  });

  it('streams live events over SSE', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const ctrl = new AbortController();
    const res = await fetch(`${s.url}/stream?project=agent-platform-ycs`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const until = async (pred: (b: string) => boolean) => {
      while (!pred(buf)) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value);
      }
    };
    await until((b) => b.includes('event: hello'));
    await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      body: 'live?',
    });
    await until((b) => b.includes('event: message.created'));
    expect(buf).toContain('event: message.created');
    ctrl.abort();
  });
});

describe('messaging-only server (managed runs off, 1.7.0)', () => {
  it('refuses to request, approve, resume or claim runs; messaging, tasks and approvals still work', async () => {
    s = await startServer(undefined, undefined, { managedRuns: 'off' });
    const ids = await bootstrap(s);
    const health = await s.call<{ managedRuns: string }>('GET', '/health');
    expect(health.data.managedRuns).toBe('off');
    const t = await s.call<{ id: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'Messaging pilot task',
      assignee: ref(ids.claude),
    });
    expect(t.status).toBe(201);
    const run = await s.call('POST', '/runs', {
      as: ref(ids.human),
      taskId: t.data.id,
      agent: ref(ids.claude),
    });
    expect(run.status).toBe(403);
    expect(run.error?.message).toMatch(/managed runs are disabled/);
    const claim = await s.call('POST', '/runs/claim', { as: ref(ids.claude), workerId: 'w' });
    expect(claim.status).toBe(403);
    const msg = await s.call('POST', '/messages', {
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      to: ref(ids.claude),
      kind: 'chat',
      subject: 'hello',
      body: 'messaging works',
    });
    expect(msg.status).toBe(201);
    const approval = await s.call('POST', '/approvals', { as: ids.human, taskId: t.data.id });
    expect(approval.status).toBe(201);
  });
});

describe('CORS preflight', () => {
  it('offers an allowed origin every method the client uses, and another origin none', async () => {
    const source = readFileSync(join(__dirname, '../../client/src/index.ts'), 'utf8');
    const used = new Set(
      [...source.matchAll(/'(GET|POST|PUT|PATCH|DELETE)',\s*[`']\//g)].map((m) => m[1]!),
    );
    expect([...used]).toEqual(expect.arrayContaining(['GET', 'POST', 'PUT', 'PATCH']));
    s = await startServer();
    const preflight = (origin: string) =>
      fetch(`${s.url}/agents/x/autonomy`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' },
      });
    const ok = await preflight('http://localhost:3317');
    expect(ok.status).toBe(204);
    const offered = ok.headers.get('access-control-allow-methods')!.split(/,\s*/);
    expect(offered).toEqual(expect.arrayContaining([...used]));
    const other = await preflight('http://evil.example');
    expect(other.status).toBe(403);
    expect(other.headers.get('access-control-allow-methods')).toBeNull();
  });
});
