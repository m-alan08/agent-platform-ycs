/**
 * Replays the real dogfooding failure: core built an inbox-reminder hook while Codex built
 * another one. With claims, the second agent sees related work before starting, the first is
 * notified, and potential overlap stays distinct from a confirmed conflict.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

type Sig = { kind: string; severity: string; title: string; detail: string };
type Related = {
  task: { id: string };
  reasons: string[];
  overlapPaths: string[];
  sharedTerms: string[];
};

describe('work claims', () => {
  it('surfaces related work, notifies on overlap, and separates potential from confirmed', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const P = 'agent-platform-ycs';
    const signals = async () => (await s.call<Sig[]>('GET', `/coordination?project=${P}`)).data;

    // Core starts the reminder hook and declares scope before editing.
    const core = await s.call<{ id: string }>('POST', '/tasks', {
      project: P,
      as: ref(ids.claude),
      title: 'Inbox reminder hook for Claude Code',
      assignee: ref(ids.claude),
    });
    await s.call('PATCH', `/tasks/${core.data.id}`, { as: ref(ids.claude), state: 'in_progress' });
    expect((await signals()).some((x) => x.kind === 'unclaimed_work')).toBe(true);
    const c1 = await s.call<{ claim: { id: string; paths: string[] }; overlaps: unknown[] }>(
      'POST',
      `/tasks/${core.data.id}/claim`,
      {
        as: ref(ids.claude),
        intent: 'Pending-message reminder via ycs inbox --brief',
        paths: ['packages/client/src/cli.ts', './examples/claude-code/'],
      },
    );
    expect(c1.status).toBe(201);
    expect(c1.data.claim.paths).toEqual(['examples/claude-code/', 'packages/client/src/cli.ts']);
    expect(c1.data.overlaps).toEqual([]);
    expect((await signals()).some((x) => x.kind === 'unclaimed_work')).toBe(false);

    // Before starting, Codex asks what is related: the similar task shows up.
    const rel = await s.call<Related[]>(
      'GET',
      `/tasks/related?project=${P}&title=${encodeURIComponent('Pending inbox reminder hooks in collector')}`,
    );
    expect(rel.data[0]!.task.id).toBe(core.data.id);
    expect(rel.data[0]!.reasons).toEqual(['similar_title']);
    expect(rel.data[0]!.sharedTerms).toEqual(expect.arrayContaining(['inbox', 'reminder', 'hook']));

    // Codex goes ahead with an intersecting scope: potential overlap, core is notified.
    const codexTask = await s.call<{ id: string }>('POST', '/tasks', {
      project: P,
      as: ref(ids.codex),
      title: 'Provider lifecycle collector',
      assignee: ref(ids.codex),
    });
    const c2 = await s.call<{ overlaps: Related[]; notified: Array<{ id: string }> }>(
      'POST',
      `/tasks/${codexTask.data.id}/claim`,
      {
        as: ref(ids.codex),
        intent: 'Collector with pending reminder',
        paths: ['packages/collector/', 'examples/claude-code/settings.local.json'],
      },
    );
    expect(c2.data.overlaps.map((r) => r.task.id)).toEqual([core.data.id]);
    expect(c2.data.overlaps[0]!.overlapPaths).toEqual(['examples/claude-code/settings.local.json']);
    expect(c2.data.notified.map((n) => n.id)).toEqual([ids.claude.id]);
    const inbox = await s.call<{
      messages: Array<{ from: { kind: string }; kind: string; requiresAck: boolean; body: string }>;
    }>('GET', `/inbox?recipient=agent:${ids.claude.id}&as=agent:${ids.claude.id}&peek=true`);
    const note = inbox.data.messages.find((m) => m.from.kind === 'system')!;
    expect(note.kind).toBe('dependency');
    expect(note.requiresAck).toBe(true);
    expect(note.body).toMatch(/potential\* overlap from declared scope, not a confirmed conflict/);
    expect(note.body).toMatch(/Do not discard or overwrite/);
    let sig = await signals();
    expect(sig.find((x) => x.kind === 'scope_overlap')?.severity).toBe('warning');
    expect(sig.some((x) => x.kind === 'scope_conflict')).toBe(false);

    // Agent-reported edits do not confirm anything; observed edits inside core's claim do.
    const edit = (key: string, source: string) =>
      s.call('POST', '/events', {
        events: [
          {
            eventKey: key,
            sessionId: ids.codex.sessionId,
            occurredAt: new Date().toISOString(),
            source,
            data: { type: 'files_changed', files: ['packages/client/src/cli.ts'] },
          },
        ],
      });
    await edit('codex-reported-1', 'agent_reported');
    expect((await signals()).some((x) => x.kind === 'scope_conflict')).toBe(false);
    await edit('codex-observed-1', 'observed');
    sig = await signals();
    const conflict = sig.find((x) => x.kind === 'scope_conflict')!;
    expect(conflict.severity).toBe('action');
    expect(conflict.title).toMatch(
      /^Confirmed: Test Codex edited 1 file inside Test Claude's claimed scope/,
    );
    expect(conflict.detail).toMatch(/not that they are incompatible/);

    // Only the assignee can claim; closing the task releases its claim and clears the signals.
    const denied = await s.call('POST', `/tasks/${core.data.id}/claim`, {
      as: ref(ids.codex),
      intent: 'take over',
      paths: ['packages/client/'],
    });
    expect(denied.status).toBe(403);
    await s.call('PATCH', `/tasks/${core.data.id}`, {
      as: ref(ids.claude),
      state: 'cancelled',
      note: 'collector owns reminders',
    });
    const active = await s.call<Array<{ taskId: string }>>('GET', `/claims?project=${P}`);
    expect(active.data.map((c) => c.taskId)).toEqual([codexTask.data.id]);
    sig = await signals();
    expect(sig.some((x) => x.kind === 'scope_overlap' || x.kind === 'scope_conflict')).toBe(false);
    const detail = await s.call<{ claim: unknown }>('GET', `/tasks/${core.data.id}`);
    expect(detail.data.claim).toBeNull();
  });

  it('rejects globs and traversal in claimed paths', async () => {
    s = await startServer();
    const ids = await bootstrap(s);
    const t = await s.call<{ id: string }>('POST', '/tasks', {
      project: 'agent-platform-ycs',
      as: ref(ids.claude),
      title: 'x',
      assignee: ref(ids.claude),
    });
    for (const bad of ['packages/**', '../secrets/', '/etc/passwd'])
      expect(
        (
          await s.call('POST', `/tasks/${t.data.id}/claim`, {
            as: ref(ids.claude),
            intent: 'x',
            paths: [bad],
          })
        ).status,
      ).toBe(400);
  });
});
