/** Reconnection: proxy 502s while the backend restarts, a real restart, and lost responses. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../backend/src/app';
import { bootstrap, ref, startServer } from '../../backend/test/helpers';
import { YcsClient } from '../src/index';

let dir = '';
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
const json = (status: number, data: unknown) =>
  new Response(
    JSON.stringify(status < 400 ? { data } : { error: { code: 'x', message: 'bad gateway' } }),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  );

describe('client reconnection', () => {
  it('retries reads through proxy 502s but never retries non-idempotent writes', async () => {
    let calls = 0;
    const flaky = (async () =>
      ++calls < 3 ? json(502, null) : json(200, { ok: true })) as unknown as typeof fetch;
    expect(
      await new YcsClient({ baseUrl: 'http://127.0.0.1:1/v1', fetch: flaky }).request(
        'GET',
        '/health',
      ),
    ).toEqual({ ok: true });
    expect(calls).toBe(3);
    calls = 0;
    const writes = (async () => (++calls, json(502, null))) as unknown as typeof fetch;
    await expect(
      new YcsClient({ baseUrl: 'http://127.0.0.1:1/v1', fetch: writes }).request('POST', '/tasks', {
        title: 'x',
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('survives a real backend restart and de-duplicates a send whose response was lost', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-reconnect-'));
    const db = join(dir, 'ycs.sqlite');
    const s = await startServer(db);
    const ids = await bootstrap(s);
    const port = Number(new URL(s.url).port);
    await s.close();

    // Restart on the same port and database while the client is already retrying.
    let restarted: ReturnType<typeof createApp> | undefined;
    setTimeout(() => {
      restarted = createApp({ dbPath: db, allowedOrigins: [] } as unknown as Parameters<
        typeof createApp
      >[0]);
      restarted.server.listen(port, '127.0.0.1');
    }, 400);
    const client = new YcsClient({ baseUrl: s.url, retries: 3 });
    const agents = await client.listAgents();
    expect(agents.map((a) => a.agent.id).sort()).toEqual([ids.claude.id, ids.codex.id].sort());

    // The first attempt reaches the server, then the response is lost; the retry must not duplicate.
    let first = true;
    const lossy = (async (input: string, init: RequestInit) => {
      const r = await fetch(input, init);
      if (first && init.method === 'POST') {
        first = false;
        throw new TypeError('socket hang up');
      }
      return r;
    }) as unknown as typeof fetch;
    const c2 = new YcsClient({ baseUrl: s.url, fetch: lossy });
    const sent = await c2.sendMessage({
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      to: ref(ids.codex),
      body: 'exactly once',
      clientMessageId: 'reconnect-1',
    } as Parameters<YcsClient['sendMessage']>[0]);
    const all = await c2.listMessages({ project: 'agent-platform-ycs' } as Parameters<
      YcsClient['listMessages']
    >[0]);
    expect(all.filter((m) => m.body === 'exactly once').map((m) => m.id)).toEqual([sent.id]);
    await new Promise<void>((r) => restarted!.server.close(() => r()));
    await restarted!.close?.();
  });
});
