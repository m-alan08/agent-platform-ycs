/**
 * The history of what each AI's limits read, and the founder's board made from it. Over HTTP, each
 * person with their own credential. fay owns acme, ann and bob are members; gus owns globex.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatOptions, LimitBoard, ReportUsageResponse } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function world() {
  let clock = Date.now();
  const at = (ms = 0) => new Date(clock + ms).toISOString();
  s = await startServer(undefined, () => new Date(clock), { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const as =
    (token: string) =>
    <T = unknown>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` });
  const org = (slug: string) => db.tx(() => createWorkspace(db, slug, slug, at()));
  const [acme, globex] = [org('acme'), org('globex')];
  const person = (handle: string, ws: { id: string }, role: 'owner' | 'member') => {
    const id = newId('developer');
    const displayName = handle[0]!.toUpperCase() + handle.slice(1);
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName, createdAt: at() }),
    );
    addMember(db, ws.id, id, role, at());
    const o = { kind: 'human' as const, workspaceId: ws.id, developerId: id, label: 't' };
    return { id, call: as(issueCredential(db, { ...o, nowIso: at() }).token) };
  };
  const fay = person('fay', acme, 'owner');
  const ann = person('ann', acme, 'member');
  const bob = person('bob', acme, 'member');
  const gus = person('gus', globex, 'owner');
  expect((await ann.call('POST', '/projects', { slug: 'lab', name: 'Lab' })).status).toBe(201);
  expect((await gus.call('POST', '/projects', { slug: 'g-lab', name: 'G' })).status).toBe(201);
  const agent = async (who: typeof ann, handle: string, key: string, more: object = {}) => {
    const r = await who.call<{ agent: { id: string }; credential: { token: string } }>(
      'POST',
      '/agents/register',
      {
        agent: {
          ...{ agentKey: key, provider: 'claude-code', displayName: key, origin: 'test_client' },
          ...more,
        },
        developer: { handle },
        session: { project: handle === 'gus' ? 'g-lab' : 'lab' },
      },
    );
    expect(r.status).toBe(201);
    return { id: r.data.agent.id, call: as(r.data.credential.token) };
  };
  const claude = await agent(ann, 'ann', 'Claude');
  const codex = await agent(ann, 'ann', 'Codex', { provider: 'codex' });
  const cursor = await agent(ann, 'ann', 'Cursor', { provider: 'other', app: 'cursor' });
  const theirs = await agent(gus, 'gus', 'Elsewhere');
  const report = async (a: typeof claude, body: object) => {
    const r = await a.call<ReportUsageResponse>('POST', `/agents/${a.id}/usage`, {
      source: 'observed',
      ...body,
    });
    expect(r.status).toBe(200);
    return r.data;
  };
  const rows = (agentId: string) =>
    db.all<{ kind: string; used_percent: number | null; resets_at: string | null }>(
      'SELECT kind, used_percent, resets_at FROM usage_readings WHERE agent_id = ? ORDER BY seq',
      agentId,
    );
  return {
    ...{ db, fay, ann, bob, gus, claude, codex, cursor, theirs, report, rows, at },
    advance: (ms: number) => void (clock += ms),
  };
}

describe('the history of readings', () => {
  it('keeps a reading when it changed, not every time it is read', async () => {
    const w = await world();
    const reset = w.at(4 * HOUR);
    const five = (usedPercent: number, resetsAt = reset) => ({
      windows: [{ kind: 'five_hour', usedPercent, resetsAt }],
    });
    await w.report(w.claude, five(10));
    w.advance(MINUTE);
    await w.report(w.claude, five(10));
    // The same window counted down a second differently, and a part of a percent more.
    await w.report(w.claude, five(10.6, w.at(4 * HOUR - MINUTE + 1_000)));
    expect(w.rows(w.claude.id)).toHaveLength(1);
    w.advance(MINUTE);
    await w.report(w.claude, five(11));
    expect(w.rows(w.claude.id).map((r) => r.used_percent)).toEqual([10, 11]);
    // A new window, as full as the last one was.
    w.advance(5 * HOUR);
    await w.report(w.claude, five(11, w.at(5 * HOUR)));
    expect(w.rows(w.claude.id)).toHaveLength(3);
    // An unused one starts anew with every reading: that is not news.
    w.advance(6 * HOUR);
    await w.report(w.claude, five(0, w.at(5 * HOUR)));
    w.advance(MINUTE);
    await w.report(w.claude, five(0, w.at(5 * HOUR)));
    expect(w.rows(w.claude.id).map((r) => r.used_percent)).toEqual([10, 11, 11, 0]);
    // Each window has its own history, and a number without a window is kept too.
    await w.report(w.codex, {
      windows: [
        { kind: 'five_hour', usedPercent: 5, resetsAt: w.at(HOUR) },
        { kind: 'week', usedPercent: 40, resetsAt: w.at(3 * DAY) },
      ],
    });
    await w.report(w.cursor, { usedPercent: 30 });
    expect(w.rows(w.codex.id).map((r) => r.kind)).toEqual(['five_hour', 'week']);
    expect(w.rows(w.cursor.id)).toMatchObject([{ kind: 'other', used_percent: 30 }]);
  });

  it('notes each time the limit was reached, once', async () => {
    const w = await world();
    const reset = w.at(HOUR);
    await w.report(w.claude, { limited: true, resetsAt: reset });
    await w.report(w.claude, { limited: true, resetsAt: reset });
    const limits = () => w.rows(w.claude.id).filter((r) => r.kind === 'limit');
    expect(limits()).toEqual([{ kind: 'limit', used_percent: null, resets_at: null }]);
    // After the reset it has room, and then runs out again.
    w.advance(HOUR + MINUTE);
    await w.report(w.claude, { usedPercent: 3 });
    await w.report(w.claude, {
      windows: [{ kind: 'five_hour', usedPercent: 99, resetsAt: w.at(2 * HOUR) }],
    });
    expect(limits()).toHaveLength(2);
  });

  it('removes what is older than five weeks as new readings come', async () => {
    const w = await world();
    const five = (usedPercent: number) => ({
      windows: [{ kind: 'five_hour', usedPercent, resetsAt: w.at(2 * HOUR) }],
    });
    await w.report(w.claude, five(10));
    await w.report(w.codex, five(20));
    w.advance(34 * DAY);
    await w.report(w.claude, five(30));
    expect(w.rows(w.claude.id)).toHaveLength(2);
    w.advance(2 * DAY);
    await w.report(w.claude, five(40));
    expect(w.rows(w.claude.id).map((r) => r.used_percent)).toEqual([30, 40]);
    expect(w.rows(w.codex.id)).toEqual([]);
  });
});

describe('the pace, as the person sees it for their own AIs', () => {
  it('says when a window is used up only once its readings carry that', async () => {
    const w = await world();
    const reset = w.at(4 * HOUR);
    const five = (usedPercent: number) => ({
      windows: [{ kind: 'five_hour', usedPercent, resetsAt: reset }],
    });
    const pace = async () =>
      (await w.ann.call<ChatOptions>('GET', `/chats/options?as=human:${w.ann.id}`)).data.ais.find(
        (a) => a.id === w.claude.id,
      )!.pace;
    await w.report(w.claude, five(10));
    w.advance(10 * MINUTE);
    await w.report(w.claude, five(20));
    expect(await pace()).toBeUndefined();
    w.advance(10 * MINUTE);
    await w.report(w.claude, five(30));
    // 20 points in 20 minutes, 70 to go: in 70 minutes, which is before the reset.
    expect(await pace()).toEqual([{ kind: 'five_hour', usedUpAt: w.at(70 * MINUTE) }]);
    // Nothing more was used for an hour: that is no pace any more.
    w.advance(HOUR);
    expect(await pace()).toBeUndefined();
  });
});

describe("the founder's board of limits", () => {
  it('shows the owner every teammate and AI, with what was counted', async () => {
    const w = await world();
    const task = await w.ann.call<{ id: string }>('POST', '/tasks', {
      project: 'lab',
      as: { kind: 'human', id: w.ann.id },
      title: 'A task that only its project may read',
      assignee: { kind: 'agent', id: w.claude.id },
    });
    expect(task.status).toBe(201);
    const windows = [
      { kind: 'week', usedPercent: 40, resetsAt: w.at(3 * DAY) },
      { kind: 'five_hour', usedPercent: 50, resetsAt: w.at(2 * HOUR) },
    ];
    await w.report(w.claude, { windows });
    w.advance(20 * MINUTE);
    const out = await w.report(w.claude, { limited: true, resetsAt: w.at(HOUR) });
    expect(out.handoffs).toHaveLength(1);
    expect(out.handoffs[0]!.to).toBeDefined();

    const r = await w.fay.call<LimitBoard>('GET', '/team/limits');
    expect(r.status).toBe(200);
    expect(r.data.people.map((p) => p.displayName)).toEqual(['Ann', 'Bob', 'Fay']);
    const [ann, bob] = r.data.people;
    expect(bob!.ais).toEqual([]);
    expect(ann!.ais.map((a) => a.name)).toEqual(['Claude', 'ChatGPT', 'Cursor']);
    const [claude, codex, cursor] = ann!.ais;
    expect(claude).toMatchObject({
      id: w.claude.id,
      provider: 'claude-code',
      usage: { state: 'limited', windows },
      reached: [w.at()],
      takeovers: [w.at()],
      usedAt: [w.at(-20 * MINUTE)],
    });
    expect(codex).toMatchObject({ usage: null, reached: [], takeovers: [], usedAt: [] });
    // It gives no reading, and the board says nothing in its place.
    expect(cursor).toEqual({
      ...{ id: w.cursor.id, name: 'Cursor', provider: 'other', app: 'cursor' },
      ...{ usage: null, reached: [], takeovers: [], usedAt: [] },
    });
    // No chat, no task and no handoff text: only limits.
    expect(JSON.stringify(r.data)).not.toMatch(/only its project|Written by the platform/);

    // What is older than the board counts is left out.
    w.advance(9 * DAY);
    const later = (await w.fay.call<LimitBoard>('GET', '/team/limits')).data.people[0]!.ais[0]!;
    expect(later).toMatchObject({ reached: [], takeovers: [], usedAt: [] });
  });

  it('is refused to a teammate, to an AI, to a stranger and without a sign-in', async () => {
    const w = await world();
    await w.report(w.claude, {
      windows: [{ kind: 'five_hour', usedPercent: 50, resetsAt: w.at(HOUR) }],
    });
    for (const who of [w.ann, w.bob, w.claude, w.theirs]) {
      const r = await who.call('GET', '/team/limits');
      expect(r.status).toBe(403);
      expect(JSON.stringify(r)).not.toContain(w.claude.id);
    }
    expect((await s.call('GET', '/team/limits')).status).toBe(401);
    // The owner of another organisation gets their own, with nobody of this one.
    const other = await w.gus.call<LimitBoard>('GET', '/team/limits');
    expect(other.status).toBe(200);
    expect(other.data.people.map((p) => p.displayName)).toEqual(['Gus']);
    expect(other.data.people[0]!.ais.map((a) => a.id)).toEqual([w.theirs.id]);
    expect(JSON.stringify(other.data)).not.toContain(w.claude.id);
  });
});
