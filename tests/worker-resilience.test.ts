/** A worker runs unattended: one bad answer from the backend must not end it. */
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, Task } from '../packages/protocol/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';
import { YcsApiError, YcsClient } from '../packages/client/src';
import { SimulatedExecutor, type WorkerOptions, runWorker } from '../packages/client/src/runtime';

let s: Awaited<ReturnType<typeof startServer>> | undefined;
let dir = '';
afterEach(async () => {
  await s?.close();
  s?.cleanup();
  s = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

/** A backend with `n` queued runs, and a client whose requests `spoil` may answer instead. */
async function setup(n: number, spoil: (path: string, body: string) => Response | undefined) {
  dir = mkdtempSync(join(tmpdir(), 'ycs-resilience-'));
  s = await startServer();
  const who = await bootstrap(s);
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    const task = await s.call<Task>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(who.human),
      title: `Task ${i}`,
      assignee: ref(who.claude),
    });
    const run = await s.call<Run>('POST', '/runs', {
      as: ref(who.human),
      taskId: task.data.id,
      agent: ref(who.claude),
    });
    expect(run.data.status).toBe('queued');
    runs.push(run.data);
  }
  const client = new YcsClient({
    baseUrl: s.url,
    fetch: async (url, init) =>
      spoil(new URL(String(url)).pathname, String(init?.body ?? '')) ?? fetch(url, init),
  });
  const log: string[] = [];
  const idle = (over: Partial<WorkerOptions>) =>
    runWorker({
      client,
      agentId: who.claude.id,
      workerId: 'w',
      executor: new SimulatedExecutor(),
      workRoot: dir,
      ...over,
    });
  const work = () =>
    runWorker({
      client,
      agentId: who.claude.id,
      workerId: 'w',
      executor: new SimulatedExecutor(),
      workRoot: dir,
      idleMs: 5,
      idleMaxMs: 20,
      exitWhenIdle: true,
      maxRuns: n,
      log: (l) => log.push(l),
    });
  const status = async (r: Run) => (await s!.call<Run>('GET', `/runs/${r.id}`)).data.status;
  return { runs, idle, work, status, log };
}
const broken = (status: number, code: string) =>
  new Response(JSON.stringify({ error: { code, message: 'something went wrong' } }), { status });

describe('an unattended worker', () => {
  it('waits when the backend fails internally on a claim', async () => {
    let left = 2;
    const t = await setup(1, (path) =>
      path.endsWith('/runs/claim') && left-- > 0 ? broken(500, 'internal_error') : undefined,
    );
    expect(await t.work()).toMatchObject({ succeeded: 1 });
  });

  it('keeps asking at the same pace, however long there was nothing to do', async () => {
    let claims = 0;
    const t = await setup(0, (path) => {
      if (path.endsWith('/runs/claim')) claims++;
      return undefined;
    });
    await t.idle({ idleMs: 20, idleMaxMs: 60_000, signal: AbortSignal.timeout(1_000) });
    expect(claims).toBeGreaterThan(8);
  });

  it('repeats a result that the backend failed to store', async () => {
    let left = 1;
    const t = await setup(1, (path) =>
      path.endsWith('/complete') && left-- > 0 ? broken(500, 'internal_error') : undefined,
    );
    expect(await t.work()).toMatchObject({ succeeded: 1 });
    expect(await t.status(t.runs[0]!)).toBe('succeeded');
  });

  it('goes on to the next run when a result is refused', async () => {
    let first = '';
    const t = await setup(2, (path) => {
      if (!path.endsWith('/complete')) return undefined;
      first ||= path;
      return path === first ? broken(400, 'validation_error') : undefined;
    });
    expect(await t.work()).toMatchObject({ claimed: 2, succeeded: 1, abandoned: 1 });
    expect(t.log.join('\n')).toMatch(/something went wrong/);
  });
});

describe('the client', () => {
  it('reports an answer that breaks off as a network error, and reads again', async () => {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests++;
      if (requests > 1) return void res.end(JSON.stringify({ data: { ok: true } }));
      res.writeHead(200, { 'Content-Length': '1000' });
      res.write('{"data":');
      setTimeout(() => res.destroy(), 20);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    try {
      expect(await new YcsClient({ baseUrl }).health()).toEqual({ ok: true });
      requests = 0;
      const e = await new YcsClient({ baseUrl, retries: 0 }).health().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(YcsApiError);
      expect((e as YcsApiError).code).toBe('network_error');
    } finally {
      server.close();
    }
  });
});
