import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { type AppOptions, createApp } from '../src/app';

export interface TestServer {
  url: string;
  dbPath: string;
  call: <T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<{ status: number; data: T; error?: { code: string; message: string } }>;
  close: () => Promise<void>;
  cleanup: () => void;
}

export async function startServer(
  dbPath?: string,
  now?: () => Date,
  extra: {
    auth?: 'off' | 'required';
    publicHosts?: string[];
    trustProxy?: boolean;
    managedRuns?: 'on' | 'off';
    channels?: 'on' | 'off';
  } & Pick<AppOptions, 'push' | 'post' | 'waitingSettleMs' | 'dashboardUrl'> = {},
): Promise<TestServer & { app: ReturnType<typeof createApp> }> {
  const dir = dbPath ? null : mkdtempSync(join(tmpdir(), 'ycs-test-'));
  const path = dbPath ?? join(dir!, 'test.sqlite');
  const app = createApp({
    dbPath: path,
    dataMode: 'live',
    allowedOrigins: ['http://localhost:3317'],
    ...(now ? { now } : {}),
    ...extra,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const port = (app.server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/v1`;
  return {
    app,
    url,
    dbPath: path,
    async call(method, p, body, headers = {}) {
      const res = await fetch(url + p, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const json = (await res.json()) as {
        data?: unknown;
        error?: { code: string; message: string };
      };
      return {
        status: res.status,
        data: json.data as never,
        ...(json.error ? { error: json.error } : {}),
      };
    },
    close: () => app.close(),
    cleanup: () => {
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function bootstrap(s: TestServer) {
  await s.call('POST', '/projects', {
    slug: 'agent-platform-ycs',
    name: 'Agent Platform YCS',
    repositories: [{ name: 'agent-platform-ycs' }],
  });
  const reg = (key: string, provider: string, name: string, origin = 'test_client') =>
    s.call<{ agent: { id: string }; session: { id: string } }>('POST', '/agents/register', {
      agent: { agentKey: key, provider, displayName: name, origin },
      developer: { handle: 'alan', displayName: 'Alan' },
      session: {
        project: 'agent-platform-ycs',
        repository: 'agent-platform-ycs',
        branch: 'feat/x',
        providerSessionRef: `${key}-1`,
      },
    });
  const claude = (await reg('test:claude', 'claude-code', 'Test Claude')).data;
  const codex = (await reg('test:codex', 'codex', 'Test Codex')).data;
  const dev = (await s.call<Array<{ id: string }>>('GET', '/developers')).data[0]!;
  return {
    claude: { kind: 'agent' as const, id: claude.agent.id, sessionId: claude.session.id },
    codex: { kind: 'agent' as const, id: codex.agent.id, sessionId: codex.session.id },
    human: { kind: 'human' as const, id: dev.id },
  };
}

export const ref = (a: { kind: 'agent' | 'human'; id: string }) => ({ kind: a.kind, id: a.id });
