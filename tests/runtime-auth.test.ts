/**
 * Managed runs on an authenticated shared server: identity, workspace isolation and permission
 * boundaries hold before any remote execution is considered.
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

describe('managed runs on a shared server', () => {
  it('enforces identity, ownership, project scope and revocation', async () => {
    // A shared server has managed runs off unless its operator turns them on (1.7.0).
    s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const ownerToken = db.tx(() => {
      const ws = createWorkspace(db, 'ycs', 'YCS', now);
      const id = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        id,
        'alan',
        JSON.stringify({
          schemaVersion: 1,
          id,
          handle: 'alan',
          displayName: 'Alan',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, id, 'owner', now);
      return issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId: id,
        label: 'boot',
        nowIso: now,
      }).token;
    });
    const c = (token: string) => new YcsClient({ baseUrl: s.url, token });
    const alan = c(ownerToken);
    await alan.createProject({ slug: 'pilot', name: 'Pilot' });
    const join = async (handle: string) => {
      const inv = await alan.createInvite({});
      return (
        await new YcsClient({ baseUrl: s.url }).acceptInvite({
          code: inv.code,
          handle,
          displayName: handle,
        })
      ).token;
    };
    const bob = c(await join('bob'));
    const carol = c(await join('carol'));
    await alan.setProjectAccess('pilot', { developer: 'bob' });
    const register = async (
      h: YcsClient,
      handle: string,
      key: string,
      provider: 'claude-code' | 'codex',
    ) => {
      const r = await h.register({
        agent: { agentKey: key, provider, displayName: key },
        developer: { handle, displayName: handle },
        session: { project: 'pilot' },
      });
      return {
        id: r.agent.id,
        devId: r.developer.id,
        client: c(r.credential!.token),
        credId: r.credential!.id,
      };
    };
    const alanAgent = await register(alan, 'alan', 'claude-code:alan:managed', 'claude-code');
    const bobAgent = await register(bob, 'bob', 'codex:bob:managed', 'codex');
    const A = { kind: 'agent' as const, id: alanAgent.id };
    const B = { kind: 'agent' as const, id: bobAgent.id };
    const alanH = { kind: 'human' as const, id: alanAgent.devId };
    const bobH = { kind: 'human' as const, id: bobAgent.devId };

    const task = await alanAgent.client.createTask({
      project: 'pilot',
      as: A,
      title: 'Sandbox',
      assignee: A,
    });
    // Bob's agent asks Alan's agent to run it: allowed to ask, not to start it.
    const run = await bobAgent.client.createRun({ as: B, taskId: task.id, agent: A });
    expect(run.status).toBe('awaiting_approval');
    // Impersonation is refused: "as" must be the authenticated principal.
    await expect(bobAgent.client.claimRun({ as: A, workerId: 'evil' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(bobAgent.client.approveRun(run.id, { as: alanH })).rejects.toMatchObject({
      status: 403,
    });
    // Bob, a human in the project, is not the owner.
    await expect(bob.approveRun(run.id, { as: bobH })).rejects.toThrow(/owner/);
    // Carol is in the workspace but not the project: she cannot see or touch the run.
    await expect(carol.getRun(run.id)).rejects.toMatchObject({ status: 404 });
    await expect(carol.listRuns({ project: 'pilot' })).rejects.toMatchObject({ status: 404 }); // existence not revealed
    // Bob's agent claims only its own runs: nothing.
    expect((await bobAgent.client.claimRun({ as: B, workerId: 'bob-w' })).run).toBeNull();

    await alan.approveRun(run.id, { as: alanH });
    const claimed = (await alanAgent.client.claimRun({ as: A, workerId: 'alan-w' })).run!;
    const token = claimed.lease!.token!;
    // The lease token is a capability: other readers never see it.
    expect((await bob.getRun(run.id)).lease?.token).toBeUndefined();
    // Even with the token, another agent cannot report on the run.
    await expect(
      bobAgent.client.completeRun(run.id, { as: B, leaseToken: token, outcome: 'succeeded' }),
    ).rejects.toMatchObject({ status: 403 });
    // Revoking the managed agent's credential stops its worker at the next request.
    await alan.revokeCredential(alanAgent.credId);
    await expect(
      alanAgent.client.runHeartbeat(run.id, { as: A, leaseToken: token }),
    ).rejects.toMatchObject({ status: 401 });
    // The requester (Bob's agent) may still cancel its own request.
    expect((await bobAgent.client.cancelRun(run.id, { as: B })).cancelRequested).toBe(true);
  });
});
