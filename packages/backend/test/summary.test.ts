/** Coordination summary: who should act on what, and why, from records only (protocol 1.4.0). */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap, ref, startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});
const P = 'agent-platform-ycs';
type Item = {
  id: string;
  kind: string;
  responsible: { id: string } | null;
  action: string;
  why: string;
  taskId?: string;
};
type Summary = {
  items: Item[];
  task?: {
    decisions: Array<{ title: string; support: string; linked: boolean }>;
    failedApproaches: Array<{ text: string; source: string }>;
  };
};

describe('coordination summary', () => {
  it('names who should act on each blocker, review, fix, overlap and unanswered request', async () => {
    let offset = 0;
    s = await startServer(undefined, () => new Date(Date.now() + offset));
    const ids = await bootstrap(s);
    const [core, cdx, human] = [ref(ids.claude), ref(ids.codex), ref(ids.human)];
    const task = async (as: typeof core, title: string, extra: Record<string, unknown> = {}) =>
      (await s.call<{ id: string }>('POST', '/tasks', { project: P, as, title, ...extra })).data.id;

    // Blocked: the MCP task waits on a protocol task owned by core.
    const proto = await task(human, 'Protocol summary types', { assignee: core });
    const mcp = await task(human, 'MCP summary tool', { assignee: cdx, dependsOn: [proto] });
    // A review pending on codex; a request_changes with an open major fix for core.
    const impl = await task(human, 'Dashboard inbox', { assignee: core });
    await s.call('PATCH', `/tasks/${impl}`, { as: core, state: 'in_progress' });
    const rev = await s.call<{ id: string }>('POST', '/reviews', {
      project: P,
      as: core,
      taskId: impl,
      reviewer: cdx,
      requirements: 'Check the inbox',
      commit: 'a'.repeat(40),
    });
    await s.call('POST', `/reviews/${rev.data.id}/results`, {
      as: cdx,
      verdict: 'request_changes',
      summary: 'One gap',
      findings: [{ severity: 'major', summary: 'Ack button ignores errors' }],
    });
    const pending = await task(human, 'Hook docs', { assignee: cdx });
    await s.call('PATCH', `/tasks/${pending}`, { as: cdx, state: 'in_progress' });
    const rev2 = await s.call<{ id: string }>('POST', '/reviews', {
      project: P,
      as: cdx,
      taskId: pending,
      reviewer: core,
      requirements: 'Check the docs',
    });
    // Overlap: codex claims after core; codex is expected to follow up.
    await s.call('POST', `/tasks/${impl}/claim`, {
      as: core,
      intent: 'inbox page',
      paths: ['apps/dashboard/'],
    });
    await s.call('PATCH', `/tasks/${mcp}`, { as: cdx, state: 'in_progress' });
    await s.call('POST', `/tasks/${mcp}/claim`, {
      as: cdx,
      intent: 'summary tool',
      paths: ['apps/dashboard/src/lib/api.ts', 'packages/mcp/'],
    });
    // A failed approach and a relevant decision for the MCP task's briefing.
    await s.call('POST', '/handoffs', {
      as: cdx,
      taskId: mcp,
      progress: 'Started',
      nextAction: 'Wire the tool',
      failedApproaches: ['Polling /summary every minute: violates the no-polling rule'],
      reassign: false,
    });
    await s.call('POST', '/decisions', {
      project: P,
      as: core,
      kind: 'architecture',
      title: 'MCP summary tool reads the summary endpoint',
      body: 'Deterministic, no inference.',
      tags: ['mcp'],
    });

    offset = 15 * 60_000; // delegations and the overlap notice are now 15 minutes unacknowledged
    const all = (await s.call<Summary>('GET', `/summary?project=${P}&task=${mcp}`)).data;
    const of = (kind: string) => all.items.filter((x) => x.kind === kind);

    expect(of('blocked')[0]).toMatchObject({ taskId: mcp, responsible: { id: ids.claude.id } });
    expect(of('changes_requested')[0]).toMatchObject({ responsible: { id: ids.claude.id } });
    expect(of('changes_requested')[0]!.why).toContain('Ack button ignores errors');
    expect(of('review_pending').find((x) => x.taskId === pending)?.responsible?.id).toBe(
      ids.claude.id,
    );
    expect(of('overlap')[0]).toMatchObject({ taskId: mcp, responsible: { id: ids.codex.id } });
    expect(of('overlap')[0]!.action).toContain(`ycs task coordinate ${mcp} --with ${impl}`);
    expect(of('unanswered').map((x) => x.responsible?.id)).toContain(ids.claude.id);
    // Most urgent first.
    expect(all.items[0]!.kind).toBe('blocked');

    // Per participant: only what codex is expected to do.
    const mine = (await s.call<Summary>('GET', `/summary?project=${P}&for=agent:${ids.codex.id}`))
      .data;
    expect(mine.items.length).toBeGreaterThan(0);
    expect(mine.items.every((x) => x.responsible?.id === ids.codex.id)).toBe(true);
    expect(mine.items.some((x) => x.kind === 'review_pending' && x.taskId === pending)).toBe(false);

    // A newer request for the same task and reviewer supersedes the older pending one.
    const rev3 = await s.call<{ id: string }>('POST', '/reviews', {
      project: P,
      as: cdx,
      taskId: pending,
      reviewer: core,
      requirements: 'Check the docs again (supersedes the first request)',
    });
    const after = (await s.call<Summary>('GET', `/summary?project=${P}`)).data.items.filter(
      (x) => x.kind === 'review_pending' && x.taskId === pending,
    );
    expect(after.map((x) => x.id)).toEqual([`review:${rev3.data.id}`]);
    expect(rev2.data.id).not.toBe(rev3.data.id);

    // Briefing: the decision and the failed approach, with support labels.
    expect(all.task!.decisions.map((d) => d.title)).toContain(
      'MCP summary tool reads the summary endpoint',
    );
    expect(all.task!.decisions[0]!.support).toBe('no evidence');
    expect(all.task!.failedApproaches[0]).toMatchObject({ source: 'handoff' });
    expect(rev2.status).toBe(201);
  });
});
