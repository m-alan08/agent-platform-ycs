/**
 * What a pause changes about a run and what it does not: a stop stays a stop, and what a person paused
 * or approved is theirs to extend. And who reads what went wrong with a worker.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { type CreateRunRequest, newId } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import { bootstrap, ref, startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

async function setup() {
  s = await startServer();
  const ids = await bootstrap(s);
  const client = new YcsClient({ baseUrl: s.url });
  const [ai, person] = [ref(ids.claude), ref(ids.human)];
  /** The AI asks for a run of its own, and its person approves it. */
  const asked = async (more: Partial<CreateRunRequest> = {}) => {
    const task = await client.createTask({
      project: 'agent-platform-ycs',
      as: person,
      title: 'Sandbox',
      assignee: ai,
    });
    const run = await client.createRun({ as: ai, taskId: task.id, agent: ai, ...more });
    if (run.status === 'awaiting_approval') await client.approveRun(run.id, { as: person });
    return run.id;
  };
  const claim = async () => (await client.claimRun({ as: ai, workerId: 'w' })).run;
  return { client, ai, person, asked, claim };
}

describe('a paused run', () => {
  it.each(['person', 'ai'] as const)('was not asked to stop: a stop holds (%s)', async (who) => {
    const x = await setup();
    const id = await x.asked();
    const token = (await x.claim())!.lease!.token!;
    await x.client.cancelRun(id, { as: x.person });
    await expect(x.client.pauseRun(id, { as: x[who] })).rejects.toThrow('asked to stop');
    expect(await x.client.runHeartbeat(id, { as: x.ai, leaseToken: token })).toMatchObject({
      cancelRequested: true,
    });
    await x.client.completeRun(id, { as: x.ai, leaseToken: token, outcome: 'succeeded' });
    expect((await x.client.getRun(id)).status).toBe('cancelled');
  });

  it('waits for a person when a person paused it', async () => {
    const x = await setup();
    const id = await x.asked();
    await x.claim();
    await x.client.pauseRun(id, { as: x.person });
    await expect(x.client.resumeRun(id, { as: x.ai })).rejects.toMatchObject({ status: 403 });
    expect(await x.claim()).toBeNull();
    await x.client.resumeRun(id, { as: x.person });
    expect((await x.claim())?.id).toBe(id);
    // What the AI paused itself, it may take up again.
    await x.client.pauseRun(id, { as: x.ai });
    expect((await x.client.resumeRun(id, { as: x.ai })).status).toBe('queued');
  });

  it('has as many attempts as before, unless its owner says so', async () => {
    const x = await setup();
    const id = await x.asked({ maxAttempts: 2 });
    for (const attempt of [1, 2]) {
      expect((await x.claim())?.attempts).toBe(attempt);
      await x.client.pauseRun(id, { as: x.ai });
      if (attempt < 2) await x.client.resumeRun(id, { as: x.ai });
    }
    await expect(x.client.resumeRun(id, { as: x.ai })).rejects.toMatchObject({ status: 403 });
    await x.client.resumeRun(id, { as: x.person });
    expect((await x.claim())?.attempts).toBe(3);
  });
});

describe('what went wrong with a worker', () => {
  it('is not told to a credential for some projects: it may be from another one', async () => {
    s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const org = db.tx(() => createWorkspace(db, 'acme', 'acme', now));
    const as = (token: string) => new YcsClient({ baseUrl: s.url, token });
    const developerId = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      developerId,
      'ann',
      JSON.stringify({
        ...{ schemaVersion: 1, id: developerId, handle: 'ann', displayName: 'ann' },
        createdAt: now,
      }),
    );
    const { token } = db.tx(() => {
      addMember(db, org.id, developerId, 'owner', now);
      return issueCredential(db, {
        ...{ kind: 'human', workspaceId: org.id, developerId },
        ...{ label: 't', nowIso: now },
      });
    });
    const ann = as(token);
    await ann.createProject({ slug: 'lab', name: 'Lab' });
    await ann.createProject({ slug: 'home', name: 'Home' });
    // Its credential is for the project it was registered in.
    const registered = (project: string) =>
      ann.register({
        agent: { agentKey: 'ann:bot', provider: 'codex', displayName: 'bot' },
        developer: { handle: 'ann', displayName: 'ann' },
        session: { project },
      });
    const r = await registered('lab');
    const bot = as(r.credential!.token);
    const me = { kind: 'agent' as const, id: r.agent.id };
    const task = await bot.createTask({ project: 'lab', as: me, title: 'T', assignee: me });
    const { id, status } = await bot.createRun({ as: me, taskId: task.id, agent: me });
    if (status === 'awaiting_approval')
      await ann.approveRun(id, { as: { kind: 'human', id: developerId } });
    const { run } = await bot.claimRun({ as: me, workerId: 'mac' });
    await bot.completeRun(id, {
      ...{ as: me, leaseToken: run!.lease!.token! },
      ...{ outcome: 'failed', errorKind: 'bad_output', message: 'no plan.md' },
    });
    expect((await ann.listWorkerHealth())[0]).toMatchObject({ lastError: 'no plan.md' });
    const elsewhere = as((await registered('home')).credential!.token);
    const [mine] = await elsewhere.listWorkerHealth();
    expect(mine).toMatchObject({ agentId: me.id, status: 'healthy' });
    expect(mine).not.toHaveProperty('lastError');
    expect(mine).not.toHaveProperty('lastErrorAt');
  });
});
