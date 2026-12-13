/**
 * A real `ycs worker` process is killed (SIGKILL) while executing; a second process recovers the
 * run after the lease expires. Simulated provider (labelled); real processes, real backend.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

const CLI = join(__dirname, '..', 'packages', 'client', 'bin', 'ycs.mjs');
const run = promisify(execFile);
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
let child: ChildProcess | undefined;
afterEach(async () => {
  child?.kill('SIGKILL');
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('worker process crash', () => {
  it('a SIGKILLed worker loses nothing and duplicates nothing', async () => {
    let t = Date.parse('2026-12-14T10:00:00Z');
    s = await startServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });
    dir = mkdtempSync(join(tmpdir(), 'ycs-crash-'));
    const sessionFile = join(dir, 'session.json');
    writeFileSync(
      sessionFile,
      JSON.stringify({
        apiUrl: s.url,
        project: 'agent-platform-ycs',
        projectId: 'prj_x',
        agentId: ids.claude.id,
        agentKey: 'claude:alan:core',
        sessionId: ids.claude.sessionId,
        developerId: ids.human.id,
        provider: 'claude-code',
        displayName: 'Claude (test)',
        registeredAt: new Date(t).toISOString(),
      }),
    );
    const task = await client.createTask({
      project: 'agent-platform-ycs',
      as: ref(ids.human),
      title: 'Sandbox task',
      assignee: ref(ids.claude),
    });
    const r = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
    });
    expect(r.status).toBe('queued');
    const env = (steps: unknown) => ({
      ...process.env,
      YCS_API_URL: s.url,
      YCS_SESSION_FILE: sessionFile,
      YCS_SIMULATED_STEPS: JSON.stringify(steps),
    });
    const args = [
      CLI,
      'worker',
      '--executor',
      'simulated',
      '--once',
      '--lease',
      '10',
      '--workdir',
      join(dir, 'runs'),
    ];

    // Worker 1: the provider "hangs"; we kill the process once it holds the lease.
    child = spawn(process.execPath, args, { env: env([{ hangMs: 60_000 }]), stdio: 'ignore' });
    for (let i = 0; i < 300 && (await client.getRun(r.id)).status !== 'running'; i++)
      await new Promise((res) => setTimeout(res, 20));
    expect((await client.getRun(r.id)).lease?.workerId).toMatch(/:\d+$/);
    child.kill('SIGKILL');
    await new Promise((res) => child!.once('exit', res));

    // Worker 2 can only take over after the lease expires (server clock).
    t += 11_000;
    const { stdout } = await run(process.execPath, args, {
      env: env([{ ok: { reply: 'recovered' } }]),
    });
    expect(stdout).toMatch(/succeeded/);
    const after = await client.getRun(r.id);
    expect(after).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(after.history.map((h) => h.to)).toEqual(['queued', 'running', 'running', 'succeeded']);
    const msgs = (await client.listMessages({ taskId: task.id })).filter((m) =>
      m.subject?.startsWith('Run '),
    );
    expect(msgs).toHaveLength(1);
    expect((await client.getTask(task.id)).task.state).toBe('completed');
  }, 30_000);
});
