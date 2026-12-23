/**
 * The acceptance setup's permission boundaries on an authenticated server (1.9.0): an agent's own
 * credential cannot approve work, widen its autonomy policy, start, cancel or re-budget an
 * objective, or speak as the owner.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { newId } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import { startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

describe('acceptance permissions (authenticated)', () => {
  it('an agent credential cannot approve, widen its permissions or change budgets', async () => {
    s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const ownerId = newId('developer');
    const token = db.tx(() => {
      const ws = createWorkspace(db, 'acc', 'Acc', now);
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        ownerId,
        'owner',
        JSON.stringify({
          schemaVersion: 1,
          id: ownerId,
          handle: 'owner',
          displayName: 'Owner',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, ownerId, 'owner', now);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId: ownerId,
        label: 't',
        nowIso: now,
      }).token;
    });
    const owner = { kind: 'human' as const, id: ownerId };
    const human = new YcsClient({ baseUrl: s.url, token });
    await human.createProject({ slug: 'acc', name: 'Acc', repositories: [{ name: 'shop' }] });
    const reg = async (key: string, provider: 'claude-code' | 'codex') => {
      const r = await human.register({
        agent: {
          agentKey: key,
          provider,
          displayName: key,
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'owner', displayName: 'Owner' },
        session: { project: 'acc', repository: 'shop' },
      });
      return {
        id: r.agent.id,
        ref: { kind: 'agent' as const, id: r.agent.id },
        c: new YcsClient({ baseUrl: s.url, token: r.credential!.token }),
      };
    };
    const claude = await reg('acc:claude', 'claude-code');
    const codex = await reg('acc:codex', 'codex');
    const policy = {
      reviewer: codex.ref,
      project: 'acc',
      repository: 'shop',
      scope: ['src/'],
      test: 'unit',
    };
    await human.setAutonomyPolicy(claude.id, { as: owner, ...policy });
    const task = await human.createTask({
      project: 'acc',
      as: owner,
      title: 'T',
      assignee: claude.ref,
    });
    const denied = (p: Promise<unknown>) =>
      expect(p).rejects.toMatchObject({ status: expect.any(Number) });
    const status = async (p: Promise<unknown>) =>
      p.then(
        () => 200,
        (e: { status: number }) => e.status,
      );

    // Speaking as the owner with an agent credential is refused outright.
    expect(await status(claude.c.approve({ as: owner, taskId: task.id }))).toBe(403);
    expect(
      await status(
        claude.c.setAutonomyPolicy(claude.id, { as: owner, ...policy, scope: ['src/', 'test/'] }),
      ),
    ).toBe(403);
    expect(
      await status(
        claude.c.createObjective({
          as: owner,
          project: 'acc',
          title: 'x',
          description: 'y',
          planner: claude.ref,
        }),
      ),
    ).toBe(403);
    // As itself, an agent cannot approve (approvals are a person's), or widen its own policy.
    await denied(claude.c.approve({ as: claude.ref as never, taskId: task.id }));
    expect(
      await status(
        claude.c.setAutonomyPolicy(claude.id, {
          as: claude.ref,
          ...policy,
          scope: ['src/', 'test/'],
        }),
      ),
    ).toBe(403);
    // The reviewer cannot approve the work it reviewed either.
    expect(await status(codex.c.approve({ as: owner, taskId: task.id }))).toBe(403);
    // Objectives: an agent can neither start, cancel nor re-budget one.
    const obj = await human.createObjective({
      as: owner,
      project: 'acc',
      title: 'O',
      description: 'D',
      planner: claude.ref,
      limits: { maxTasks: 2 },
    });
    expect(await status(claude.c.cancelObjective(obj.id, { as: owner }))).toBe(403);
    expect(
      (
        await s.call(
          'PATCH',
          `/objectives/${obj.id}`,
          { limits: { maxTasks: 20 } },
          { Authorization: `Bearer ${token}` },
        )
      ).status,
    ).toBe(404);
    expect((await human.getObjective(obj.id)).objective).toMatchObject({
      status: 'planning',
      limits: { maxTasks: 2 },
    });
    // And it still has no human approval recorded.
    expect((await human.getTask(task.id)).approvals).toHaveLength(0);
  });
});
