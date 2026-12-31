import { request } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailureLimiter } from '../src/auth-http';
import { EventBus } from '../src/bus';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
beforeEach(async () => {
  s = await startServer();
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});

describe('a request body over the limit', () => {
  it.each([1_000_100, 8_000_000])('of %d bytes is answered, not cut off', async (size) => {
    const r = await s.call('POST', '/projects', { name: 'x'.repeat(size) });
    expect(r.status).toBe(413);
    expect(r.error).toMatchObject({ code: 'payload_too_large' });
    expect((await s.call('GET', '/health')).status).toBe(200);
  });

  it('does not keep an endless upload open', async () => {
    const { port } = new URL(s.url);
    let sent = 0;
    const status = await new Promise<number | undefined>((resolve) => {
      let answer: number | undefined;
      const req = request({
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: '/v1/projects',
        headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
      });
      req.on('response', (res) => ((answer = res.statusCode), res.resume()));
      const chunk = Buffer.alloc(256_000, 'x');
      const timer = setInterval(() => {
        sent += chunk.length;
        req.write(chunk);
      }, 5);
      const end = () => (clearInterval(timer), resolve(answer));
      req.on('error', end);
      req.on('close', end);
    });
    expect(status).toBe(413);
    expect(sent).toBeLessThan(400_000_000);
  }, 20_000);
});

describe('a query parameter that cannot be read', () => {
  const get = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(s.url + path, init);
    return { status: res.status, ...((await res.json()) as { error?: { code: string } }) };
  };

  it.each(['since=abc', 'limit=abc', 'limit=1.5', 'since=1e999'])(
    'is refused as the caller’s mistake: run events with %s',
    async (query) => {
      const r = await get(`/runs/run_none/events?${query}`);
      expect(r.status).toBe(400);
      expect(r.error).toMatchObject({ code: 'validation_error' });
    },
  );

  it('still reads run events with numbers, and with none', async () => {
    for (const query of ['', '?since=2&limit=10', '?since=&limit='])
      expect((await get(`/runs/run_none/events${query}`)).status).toBe(200);
  });

  it.each(['{', '%5B1%5D'])(
    'is refused as the caller’s mistake: a file’s refs=%s',
    async (refs) => {
      const r = await get(`/runs/run_none/files?as=agent:agt_none&name=a.txt&refs=${refs}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: 'x',
      });
      expect(r.status).toBe(400);
      expect(r.error).toMatchObject({ code: 'validation_error' });
    },
  );
});

describe('a request id', () => {
  const id = (res: Response) => res.headers.get('x-request-id') ?? '';

  it('is on every answer, and differs from one request to the next', async () => {
    const ok = await fetch(`${s.url}/health`);
    const missing = await fetch(`${s.url}/nowhere`);
    const refused = await fetch(`${s.url}/health`, { headers: { Origin: 'http://evil.test' } });
    expect([ok.status, missing.status, refused.status]).toEqual([200, 404, 403]);
    for (const res of [ok, missing, refused]) expect(id(res)).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set([ok, missing, refused].map(id)).size).toBe(3);
  });

  it('is in the log line of an error nobody expected, with what was asked', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(s.app.db, 'all').mockImplementation(() => {
      throw new Error('disk on fire');
    });
    const res = await fetch(`${s.url}/projects?secret=1`);
    const lines = log.mock.calls.map((c) => String(c[0]));
    vi.restoreAllMocks();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: { code: 'internal_error', message: 'internal error' },
    });
    expect(id(res)).not.toBe('');
    const line = lines.find((l) => l.includes(id(res)));
    expect(line).toContain('GET /v1/projects');
    expect(line).not.toContain('secret');
  });
});

describe('resuming the event stream', () => {
  it('replays everything held when the id comes from before a restart', () => {
    const bus = new EventBus();
    bus.emit('task.updated', 'p', 'a');
    bus.emit('task.updated', 'p', 'b');
    expect(bus.since(1).map((e) => e.entityId)).toEqual(['b']);
    expect(bus.since(2)).toEqual([]);
    // The numbering starts again with the process: 500 was never handed out by this one.
    expect(bus.since(500).map((e) => e.entityId)).toEqual(['a', 'b']);
  });

  it('does not reset the reader’s place with its greeting', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${s.url}/stream`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('event: hello'))
      text += new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    expect(text).not.toMatch(/^id:/m);
  });
});

describe('the failed-login limiter', () => {
  it('forgets addresses whose window has passed', () => {
    const l = new FailureLimiter(2, 1000);
    for (let i = 0; i < 5000; i++) l.fail(`10.0.${i >> 8}.${i & 255}`, 0);
    l.fail('10.9.9.9', 5000);
    l.fail('10.9.9.9', 5000);
    expect(l.size).toBe(1);
    expect(l.blocked('10.9.9.9', 5500)).toBe(true);
    expect(l.blocked('10.0.0.1', 5500)).toBe(false);
  });
});
