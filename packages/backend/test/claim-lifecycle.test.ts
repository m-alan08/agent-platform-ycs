/**
 * Claim lifecycle (protocol 1.4.0): agreements silence repeat warnings, scope updates notify only
 * about new intersections, ownership moves only by explicit transfer, inactive owners surface.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
type Sig = { kind: string; title: string };
type Msg = {
  from: { kind: string };
  kind: string;
  subject?: string;
  requiresAck: boolean;
  taskId?: string;
};

describe('claim lifecycle', () => {
  it('coordinates, updates scope quietly, transfers explicitly and flags inactive owners', async () => {
    let offset = 0;
    const clock = () => new Date(Date.now() + offset);
    s = await startServer(undefined, clock);
    const ids = await bootstrap(s);
    const signals = async () => (await s.call<Sig[]>('GET', `/coordination?project=${P}`)).data;
    const inbox = async (id: string) =>
      (
        await s.call<{ messages: Msg[] }>(
          'GET',
          `/inbox?recipient=agent:${id}&peek=true&include=all`,
        )
      ).data.messages;
    const mk = async (who: typeof ids.claude, title: string) => {
      const t = await s.call<{ id: string }>('POST', '/tasks', {
        project: P,
        as: ref(who),
        title,
        assignee: ref(who),
        notifyAssignee: false,
      });
      await s.call('PATCH', `/tasks/${t.data.id}`, { as: ref(who), state: 'in_progress' });
      return t.data.id;
    };
    const claim = (who: typeof ids.claude, task: string, paths: string[]) =>
      s.call<{ notified: unknown[]; suppressed?: unknown[] }>('POST', `/tasks/${task}/claim`, {
        as: ref(who),
        intent: 'work',
        paths,
      });

    const core = await mk(ids.claude, 'Dashboard inbox page');
    const cdx = await mk(ids.codex, 'MCP claim tools');
    await claim(ids.claude, core, ['apps/dashboard/', 'packages/client/src/index.ts']);
    const first = await claim(ids.codex, cdx, ['packages/mcp/', 'packages/client/src/index.ts']);
    expect(first.data.notified).toHaveLength(1);

    // Same intersection after a scope update: no second notification.
    const again = await claim(ids.codex, cdx, [
      'packages/mcp/src/',
      'packages/client/src/index.ts',
    ]);
    expect(again.data.notified).toHaveLength(0);
    expect(again.data.suppressed).toHaveLength(1);
    // A new intersection is worth a message.
    const wider = await claim(ids.codex, cdx, [
      'packages/mcp/',
      'packages/client/src/index.ts',
      'apps/dashboard/src/lib/',
    ]);
    expect(wider.data.notified).toHaveLength(1);
    expect((await inbox(ids.claude.id)).filter((m) => m.from.kind === 'system')).toHaveLength(2);
    expect((await signals()).some((x) => x.kind === 'scope_overlap')).toBe(true);

    // The owners agree; either may record it. Warnings stop, and survive further scope updates.
    const self = await s.call('POST', `/tasks/${cdx}/claim/coordinate`, {
      as: ref(ids.codex),
      withTask: cdx,
      note: 'x',
    });
    expect(self.status).toBe(400);
    const agreed = await s.call('POST', `/tasks/${cdx}/claim/coordinate`, {
      as: ref(ids.codex),
      withTask: core,
      note: 'Codex adds client methods; core only consumes them',
    });
    expect(agreed.status).toBe(200);
    expect((await signals()).some((x) => x.kind === 'scope_overlap')).toBe(false);
    const after = await claim(ids.codex, cdx, [
      'packages/mcp/',
      'packages/client/src/index.ts',
      'apps/dashboard/src/lib/',
      'docs/mcp.md',
    ]);
    expect(after.data.notified).toHaveLength(0);
    expect((await signals()).some((x) => x.kind === 'scope_overlap')).toBe(false);

    // Ownership: a non-owner cannot take the task; the owner (or a human) transfers it explicitly.
    const grab = await s.call('POST', `/tasks/${core}/transfer`, {
      as: ref(ids.codex),
      to: ref(ids.codex),
      note: 'I will do it',
    });
    expect(grab.status).toBe(403);
    expect((grab as { error?: { message: string } }).error?.message).toMatch(/ask the owner first/);

    // Inactive owner: 3 hours without any recorded activity from core, and no live session.
    offset = 3 * 60 * 60_000;
    const inactive = (await signals()).filter((x) => x.kind === 'inactive_owner');
    expect(inactive.map((x) => x.title).join(' ')).toMatch(
      /inactive for 3h .*Dashboard inbox page/,
    );

    const moved = await s.call<{ assignee: { id: string }; state: string }>(
      'POST',
      `/tasks/${core}/transfer`,
      {
        as: ref(ids.human),
        to: ref(ids.codex),
        note: 'Core is paused; Codex continues',
      },
    );
    expect(moved.status).toBe(200);
    expect(moved.data.assignee.id).toBe(ids.codex.id);
    expect(moved.data.state).toBe('assigned');
    const detail = await s.call<{ claim: { owner: { id: string }; paths: string[] } }>(
      'GET',
      `/tasks/${core}`,
    );
    expect(detail.data.claim.owner.id).toBe(ids.codex.id); // scope moved with the task
    expect(detail.data.claim.paths).toContain('apps/dashboard/');
    const delegation = (await inbox(ids.codex.id)).find(
      (m) => m.taskId === core && m.kind === 'delegation',
    );
    expect(delegation?.requiresAck).toBe(true);
    const told = (await inbox(ids.claude.id)).find(
      (m) => m.taskId === core && m.kind === 'status_update',
    );
    expect(told?.subject).toMatch(/transferred/);
    // Codex now owns both claims: no overlap between its own tasks.
    expect((await signals()).some((x) => x.kind === 'scope_overlap')).toBe(false);
  });
});
