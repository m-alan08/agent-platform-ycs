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
    for (let i = 0; i < 1500 && (await client.getRun(r.id)).status !== 'running'; i++)
      await new Promise((res) => setTimeout(res, 20));
    // Kill the worker itself (the pid it registered in the lease), not just the bin launcher.
    const workerPid = Number((await client.getRun(r.id)).lease!.workerId.split(':').pop());
    expect(workerPid).toBeGreaterThan(0);
    expect(workerPid).not.toBe(child.pid);
    process.kill(workerPid, 'SIGKILL');
    await new Promise((res) => child!.once('exit', res)); // the launcher follows its child
    expect(() => process.kill(workerPid, 0)).toThrow(); // really gone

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

  it('three concurrent worker processes execute six runs exactly once each', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });
    dir = mkdtempSync(join(tmpdir(), 'ycs-conc-'));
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
        registeredAt: new Date().toISOString(),
      }),
    );
    const runIds: string[] = [];
    const taskIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const t = await client.createTask({
        project: 'agent-platform-ycs',
        as: ref(ids.human),
        title: `Concurrent sandbox task ${i}`,
        assignee: ref(ids.claude),
      });
      taskIds.push(t.id);
      runIds.push(
        (await client.createRun({ as: ref(ids.human), taskId: t.id, agent: ref(ids.claude) })).id,
      );
    }
    const env = {
      ...process.env,
      YCS_API_URL: s.url,
      YCS_SESSION_FILE: sessionFile,
      // Each worker's first run outlasts the others' start-up, so the runs really are contended.
      YCS_SIMULATED_STEPS: JSON.stringify([{ hangMs: 4000 }, { ok: {} }]),
    };
    // Each worker runs until nothing is claimable (no --once: --workdir only).
    const worker = (n: number) =>
      run(
        process.execPath,
        [
          CLI,
          'worker',
          '--executor',
          'simulated',
          '--workdir',
          join(dir, 'runs'),
          '--worker-id',
          `w${n}`,
          '--json',
        ],
        { env: { ...env, YCS_WORKER_EXIT_WHEN_IDLE: '1' } },
      );
    const outs = await Promise.all([worker(1), worker(2), worker(3)]);
    const stats = outs.map(
      (o) =>
        JSON.parse(o.stdout.slice(o.stdout.indexOf('{'))) as { claimed: number; succeeded: number },
    );
    expect(stats.reduce((a, x) => a + x.succeeded, 0)).toBe(6);
    expect(stats.reduce((a, x) => a + x.claimed, 0)).toBe(6);
    for (const id of runIds) {
      const r = await client.getRun(id);
      expect(r).toMatchObject({ status: 'succeeded', attempts: 1 });
    }
    for (const t of taskIds) {
      const replies = (await client.listMessages({ taskId: t })).filter((m) =>
        m.subject?.startsWith('Run '),
      );
      expect(replies).toHaveLength(1);
    }
    // More than one worker took part (the work was actually shared).
    const by = new Set(
      (await Promise.all(runIds.map((id) => client.getRun(id)))).map(
        (r) => r.history.find((h) => h.to === 'running')!.by,
      ),
    );
    expect(by.size).toBeGreaterThan(1);
  }, 60_000);

  it('stopping the launcher (SIGTERM) stops the worker and its provider; the run resumes elsewhere', async () => {
    let t = Date.parse('2026-12-14T11:00:00Z');
    s = await startServer(undefined, () => new Date(t));
    const ids = await bootstrap(s);
    const client = new YcsClient({ baseUrl: s.url });
    dir = mkdtempSync(join(tmpdir(), 'ycs-term-'));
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
      title: 'Term',
      assignee: ref(ids.claude),
    });
    const r = await client.createRun({
      as: ref(ids.human),
      taskId: task.id,
      agent: ref(ids.claude),
    });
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
    child = spawn(process.execPath, args, { env: env([{ hangMs: 60_000 }]), stdio: 'ignore' });
    for (let i = 0; i < 1500 && (await client.getRun(r.id)).status !== 'running'; i++)
      await new Promise((res) => setTimeout(res, 20));
    const workerPid = Number((await client.getRun(r.id)).lease!.workerId.split(':').pop());
    const started = Date.now();
    child.kill('SIGTERM'); // the launcher, as a service manager or `kill` would
    await new Promise((res) => child!.once('exit', res));
    expect(Date.now() - started).toBeLessThan(10_000); // did not wait out the 60 s provider turn
    await new Promise((res) => setTimeout(res, 200));
    expect(() => process.kill(workerPid, 0)).toThrow(); // the worker itself is gone, not orphaned
    expect((await client.getRun(r.id)).status).toBe('running'); // left to lease expiry, not failed
    t += 11_000;
    const { stdout } = await run(process.execPath, args, { env: env([{ ok: {} }]) });
    expect(stdout).toMatch(/succeeded/);
    expect(await client.getRun(r.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
  }, 60_000);
});
