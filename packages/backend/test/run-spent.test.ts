/**
 * What a run used, said later by a worker that does not have it any more: it is added to the run's record,
 * however the run ended, and nothing else about the run can be changed that way.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type Run, type RunUsage, newId } from '@ycs/protocol';
import { addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

async function world() {
  let t = Date.parse('2026-12-14T09:00:00Z');
  s = await startServer(undefined, () => new Date(t));
  const ids = await bootstrap(s);
  const [claude, codex, human] = [ref(ids.claude), ref(ids.codex), ref(ids.human)];
  const task = await s.call('POST', '/tasks', {
    ...{ project: P, as: human, title: 'Write a haiku', assignee: claude },
  });
  const asked = await s.call<Run>('POST', '/runs', {
    ...{ as: human, taskId: (task.data as { id: string }).id, agent: claude },
    budget: { maxTokens: 100 },
  });
  const claim = async () =>
    (
      await s.call<{ run: Run | null }>('POST', '/runs/claim', {
        ...{ as: claude, workerId: 'w', leaseSeconds: 60 },
      })
    ).data.run;
  const { id } = asked.data;
  return {
    ...{ claude, codex, human, id, claim },
    advance: (ms: number) => (t += ms),
    run: async () => (await s.call<Run>('GET', `/runs/${id}`)).data,
    act: (what: string) => s.call<Run>('POST', `/runs/${id}/${what}`, { as: human }),
    say: (token: string, usage: RunUsage, as = claude) =>
      s.call('POST', `/runs/${id}/spent`, { as, lease: hash(token), usage }),
    beat: (token: string) =>
      s.call<{ budgetExceeded?: boolean }>('POST', `/runs/${id}/heartbeat`, {
        ...{ as: claude, leaseToken: token, leaseSeconds: 60 },
      }),
  };
}

describe('what a run used, said later', () => {
  it('counts for a run that was cancelled, and changes nothing else about it', async () => {
    const w = await world();
    const { token } = (await w.claim())!.lease!;
    w.advance(61_000);
    await w.act('cancel');
    const before = await w.run();
    expect(before.status).toBe('cancelled');
    // Even one that was past its budget: it was cancelled, and stays that.
    expect((await w.say(token!, { tokens: 101, steps: 2 })).status).toBe(200);
    expect(await w.run()).toEqual({ ...before, usage: { tokens: 101, steps: 2 } });
    const events = async () =>
      (await s.call<Array<{ event: string }>>('GET', `/runs/${w.id}/events`)).data.filter(
        (e) => e.event === 'run.spent',
      ).length;
    expect(await events()).toBe(1);
    // Once more, or less than that, is no news.
    expect((await w.say(token!, { tokens: 101 })).status).toBe(200);
    expect((await w.say(token!, { tokens: 5, steps: 1 })).status).toBe(200);
    expect((await w.run()).usage).toEqual({ tokens: 101, steps: 2 });
    expect(await events()).toBe(1);
  });

  it('holds a run that goes on to its budget: at its next sign of life', async () => {
    const w = await world();
    const first = (await w.claim())!.lease!.token!;
    w.advance(61_000);
    const second = (await w.claim())!.lease!.token!;
    await w.say(first, { tokens: 100 });
    expect((await w.beat(second)).data.budgetExceeded).toBeUndefined();
    await w.say(first, { tokens: 101 });
    expect((await w.run()).status).toBe('running');
    expect((await w.beat(second)).data).toMatchObject({ budgetExceeded: true });
  });

  it('and before it is given out again', async () => {
    const w = await world();
    const { token } = (await w.claim())!.lease!;
    await w.act('pause');
    await w.say(token!, { tokens: 101 });
    expect((await w.run()).status).toBe('paused');
    await w.act('resume');
    expect(await w.claim()).toBeNull();
    expect(await w.run()).toMatchObject({
      ...{ status: 'failed', lastError: { kind: 'budget_exceeded' }, usage: { tokens: 101 } },
    });
  });

  it('is taken only from who had the run, and gives no right to it', async () => {
    const w = await world();
    const run = (await w.claim())!;
    const token = run.lease!.token!;
    expect((await w.say('another', { tokens: 7 })).status).toBe(409);
    expect((await w.say(token, { tokens: 7 }, w.codex)).status).toBe(403);
    expect((await w.run()).usage).toBeUndefined();
    // What is kept for this is no lease, and is shown to nobody.
    expect((await w.beat(hash(token))).status).toBe(409);
    const stored = s.app.db.get<{ doc: string }>('SELECT doc FROM runs WHERE id = ?', w.id)!;
    expect(JSON.parse(stored.doc)).toMatchObject({ leases: [hash(token)] });
    const seen = [run, await w.run(), (await w.act('pause')).data];
    seen.push((await s.call<Run[]>('GET', `/runs?project=${P}`)).data[0]!);
    for (const r of seen) {
      expect(r.id).toBe(w.id);
      expect(r).not.toHaveProperty('leases');
    }
  });

  it('is taken for the last twenty attempts: one that waits for a limit is tried every hour', async () => {
    const w = await world();
    s.app.db.run("UPDATE runs SET doc = json_set(doc, '$.maxAttempts', 30)");
    const tokens: string[] = [];
    for (let i = 0; i < 21; i++) {
      tokens.push((await w.claim())!.lease!.token!);
      w.advance(61_000);
    }
    expect((await w.say(tokens[0]!, { tokens: 7 })).status).toBe(409);
    expect((await w.say(tokens[1]!, { tokens: 7 })).status).toBe(200);
    expect((await w.say(tokens[20]!, { tokens: 8 })).status).toBe(200);
  });

  it('is not taken with a credential for another project', async () => {
    s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
    const { db } = s.app;
    const now = new Date().toISOString();
    const id = newId('developer');
    const human = db.tx(() => {
      const ws = createWorkspace(db, 'acme', 'Acme', now);
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        ...[id, 'alan'],
        JSON.stringify({ schemaVersion: 1, id, handle: 'alan', displayName: 'A', createdAt: now }),
      );
      addMember(db, ws.id, id, 'owner', now);
      const who = { kind: 'human' as const, workspaceId: ws.id, developerId: id };
      return issueCredential(db, { ...who, label: 't', nowIso: now }).token;
    });
    const call = <T>(token: string, path: string, body: unknown) =>
      s.call<T>('POST', path, body, { Authorization: `Bearer ${token}` });
    const register = async (project: string) => {
      await call(human, '/projects', { slug: project, name: project });
      const r = await call<{ agent: { id: string }; credential: { token: string } }>(
        human,
        '/agents/register',
        {
          agent: {
            ...{ agentKey: 'alan:bot', provider: 'codex', displayName: 'Bot' },
            ...{ origin: 'test_client', capabilities: ['managed_runs'] },
          },
          developer: { handle: 'alan' },
          session: { project },
        },
      );
      return { as: { kind: 'agent', id: r.data.agent.id }, token: r.data.credential.token };
    };
    const [core, lab] = [await register('core'), await register('lab')];
    const owner = { kind: 'human', id };
    const task = await call<{ id: string }>(human, '/tasks', {
      ...{ project: 'lab', as: owner, title: 'In lab', assignee: lab.as },
    });
    await call(human, '/runs', { as: owner, taskId: task.data.id, agent: lab.as });
    const { run } = (
      await call<{ run: Run }>(lab.token, '/runs/claim', {
        ...{ as: lab.as, workerId: 'w', leaseSeconds: 60 },
      })
    ).data;
    const body = { as: lab.as, lease: hash(run.lease!.token!), usage: { tokens: 7 } };
    expect((await call(core.token, `/runs/${run.id}/spent`, body)).status).toBe(404);
    expect((await call(lab.token, `/runs/${run.id}/spent`, body)).status).toBe(200);
  });
});
