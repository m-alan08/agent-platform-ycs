/**
 * Who may see whom on a shared server (1.10.0), checked over HTTP with each person's own
 * credential. fay owns the workspace; mia manages max (also a manager, of ned) and ann; bob
 * reports to nobody. Everyone has one agent. "core" is shared with all, "lab" with ann alone.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentSession,
  AgentSummary,
  Handoff,
  Overview,
  ProjectContext,
  ReportUsageResponse,
  Task,
  TeamMember,
  TeamOverview,
  TeamWork,
} from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { Db, MIGRATIONS, addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();
const NAMES = ['fay', 'mia', 'max', 'ned', 'ann', 'bob'] as const;
type Name = (typeof NAMES)[number];

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const as = (token: string) => ({
    token,
    call: <T = unknown>(m: string, p: string, b?: unknown) =>
      s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
  });
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
  const person = (handle: string, role: 'owner' | 'member') => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
    );
    addMember(db, ws.id, id, role, now());
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: id,
      label: 't',
      nowIso: now(),
    });
    return { id, ref: { kind: 'human' as const, id }, ...as(token) };
  };
  const people = Object.fromEntries(
    NAMES.map((n) => [n, person(n, n === 'fay' ? 'owner' : 'member')]),
  ) as Record<Name, ReturnType<typeof person>>;
  const { fay, ann } = people;
  await fay.call('POST', '/projects', { slug: 'core', name: 'Core' });
  await ann.call('POST', '/projects', { slug: 'lab', name: 'Secret lab' });
  for (const n of NAMES.slice(1)) await fay.call('POST', '/projects/core/access', { developer: n });
  const agentOf = async (n: Name, project = 'core', key = `${n}:bot`) => {
    const r = await people[n].call<{
      agent: { id: string };
      session: { id: string };
      credential: { token: string };
    }>('POST', '/agents/register', {
      agent: {
        agentKey: key,
        provider: 'claude-code',
        displayName: key,
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: n },
      session: { project, status: 'working', note: `${n} secret note` },
    });
    expect(r.status).toBe(201);
    return {
      id: r.data.agent.id,
      ref: { kind: 'agent' as const, id: r.data.agent.id },
      session: r.data.session.id,
      ...as(r.data.credential.token),
    };
  };
  const bots = {} as Record<Name, Awaited<ReturnType<typeof agentOf>>>;
  for (const n of NAMES) bots[n] = await agentOf(n);
  const set = (body: object) => fay.call<TeamMember>('POST', '/members', body);
  await set({ developer: 'mia', role: 'manager' });
  await set({ developer: 'max', role: 'manager', manager: 'mia' });
  await set({ developer: 'ned', manager: 'max' });
  await set({ developer: 'ann', manager: 'mia' });
  return { db, people, bots, agentOf, set };
}

const SEES: Record<Name, Name[]> = {
  fay: ['ann', 'bob', 'fay', 'max', 'mia', 'ned'],
  mia: ['ann', 'max', 'mia', 'ned'],
  max: ['max', 'ned'],
  ned: ['ned'],
  ann: ['ann'],
  bob: ['bob'],
};

describe('team visibility', () => {
  it('shows each role exactly the people it may see, on every endpoint', async () => {
    const { people, bots } = await world();
    const handle = new Map(NAMES.map((n) => [bots[n].id, n]));
    for (const n of NAMES) {
      const sees = SEES[n];
      const { call } = people[n];
      const team = (await call<TeamOverview>('GET', '/team')).data;
      expect(
        team.people.map((p) => p.handle),
        `${n} /team`,
      ).toEqual(sees);
      expect((await call<TeamMember[]>('GET', '/members')).data.map((m) => m.handle)).toEqual(sees);

      const sessions = (await call<AgentSession[]>('GET', '/sessions')).data;
      expect([...new Set(sessions.map((x) => handle.get(x.agentId)!))].sort()).toEqual(sees);

      const lists: Array<[string, AgentSummary[]]> = [
        ['/agents', (await call<AgentSummary[]>('GET', '/agents')).data],
        ['/overview', (await call<Overview>('GET', '/overview')).data.agents],
        [
          '/context',
          (await call<ProjectContext>('GET', '/projects/core/context')).data.activeAgents,
        ],
      ];
      for (const [where, list] of lists) {
        // Everyone stays addressable, but only those in view show their work.
        expect(list, `${n} ${where}`).toHaveLength(NAMES.length);
        expect(
          list
            .filter((a) => !a.restricted)
            .map((a) => a.developer.handle)
            .sort(),
          `${n} ${where}`,
        ).toEqual(sees);
        for (const a of list.filter((x) => x.restricted)) {
          expect(a).toMatchObject({ connection: 'online', sessions: [], currentSession: null });
          expect(JSON.stringify(a)).not.toContain('secret note');
        }
      }

      for (const other of NAMES) {
        const may = sees.includes(other);
        const one = (await call<AgentSummary>('GET', `/agents/${bots[other].id}`)).data;
        expect(!one.restricted, `${n} sees ${other}`).toBe(may);
        const usage = await call('GET', `/agents/${bots[other].id}/usage`);
        expect(usage.status, `${n} usage of ${other}`).toBe(may ? 200 : 403);
      }
    }
  });

  it("gives an agent credential its own person's view only, whatever that person's role", async () => {
    const { bots } = await world();
    for (const n of ['fay', 'mia'] as const) {
      const team = (await bots[n].call<TeamOverview>('GET', '/team')).data;
      expect(team.people.map((p) => p.handle)).toEqual([n]);
      const agents = (await bots[n].call<AgentSummary[]>('GET', '/agents')).data;
      expect(agents.filter((a) => !a.restricted).map((a) => a.developer.handle)).toEqual([n]);
      expect((await bots[n].call('GET', `/agents/${bots.ned.id}/usage`)).status).toBe(403);
    }
  });

  it('lets only an owner, in person, change roles and managers', async () => {
    const { people, bots, set } = await world();
    const up = { developer: 'bob', role: 'owner' };
    for (const who of [people.mia, people.ann, bots.fay])
      expect((await who.call('POST', '/members', up)).status).toBe(403);
    // Invites stay with owners too: a manager cannot mint a role.
    expect((await people.mia.call('POST', '/auth/invites', { role: 'manager' })).status).toBe(403);
    expect((await people.fay.call('POST', '/auth/invites', { role: 'manager' })).status).toBe(201);
    expect((await set({ developer: 'fay', role: 'member' })).status).toBe(409); // last owner
    expect((await set({ developer: 'mia', manager: 'max' })).status).toBe(409); // a cycle
    expect((await set({ developer: 'mia', manager: 'mia' })).status).toBe(409);
    expect((await set({ developer: 'bob', manager: 'ann' })).status).toBe(400); // not a manager
    expect((await set({ developer: 'fay', manager: 'mia' })).status).toBe(400); // an owner
    expect((await set({ developer: 'nobody', role: 'member' })).status).toBe(404);
    expect((await set({ developer: 'bob' })).status).toBe(400);
  });

  it('applies a demotion at once and does not bring the reports back later', async () => {
    const { people, set } = await world();
    const seen = async () =>
      (await people.mia.call<TeamOverview>('GET', '/team')).data.people.map((p) => p.handle);
    await set({ developer: 'mia', role: 'member' });
    expect(await seen()).toEqual(['mia']);
    await set({ developer: 'mia', role: 'manager' });
    expect(await seen()).toEqual(['mia']);
  });

  it('shows status, task and handoffs, and hides what is in a project not shared', async () => {
    const { people, bots, agentOf } = await world();
    const ann2 = await agentOf('ann', 'lab', 'ann:lab');
    const task = async (project: string, title: string, to: object) =>
      (
        await people.ann.call<Task>('POST', '/tasks', {
          project,
          as: people.ann.ref,
          title,
          assignee: to,
        })
      ).data;
    await task('core', 'Public work', bots.ann.ref);
    const secret = await task('lab', 'Secret work', ann2.ref);
    await people.ann.call('POST', '/handoffs', {
      as: people.ann.ref,
      taskId: secret.id,
      to: ann2.ref,
      progress: 'Secret progress',
      nextAction: 'Secret next step',
    });
    await bots.ann.call('POST', `/agents/${bots.ann.id}/usage`, { usedPercent: 85 });

    const view = async (n: Name) =>
      (await people[n].call<TeamOverview>('GET', '/team')).data.people.find(
        (p) => p.handle === 'ann',
      )!;
    for (const n of ['mia', 'fay'] as const) {
      const ann = await view(n);
      expect(ann.agents[0]).toMatchObject({
        // That it is near its limit still shows, and does not hide that it works.
        status: 'working',
        connection: 'online',
        usage: { usedPercent: 85 },
        currentTask: { private: false, title: 'Public work', projectName: 'Core' },
      });
      // An owner has every project (1.11.0); a manager has those shared with them.
      if (n === 'fay') {
        expect(ann.agents[1]!.currentTask).toMatchObject({ private: false, title: 'Secret work' });
        expect(ann.recentHandoffs[0]).toMatchObject({ private: false, taskTitle: 'Secret work' });
        continue;
      }
      expect(ann.agents[1]).toMatchObject({ status: 'working', currentTask: { private: true } });
      expect(ann.recentHandoffs).toEqual([
        { private: true, id: expect.any(String), createdAt: expect.any(String) },
      ]);
      expect(JSON.stringify(ann)).not.toMatch(/secret/i);
    }
    const own = await view('ann');
    expect(own.agents[1]!.currentTask).toMatchObject({ title: 'Secret work' });
    expect(own.recentHandoffs[0]).toMatchObject({ private: false, taskTitle: 'Secret work' });
  });

  it('refuses the team page without sign-in', async () => {
    s = await startServer();
    expect((await s.call('GET', '/team')).status).toBe(403);
    expect((await s.call('GET', '/members')).status).toBe(403);
  });
});

describe('who works on what', () => {
  type Bot = Awaited<ReturnType<typeof world>>['bots']['ann'];
  type Held = { id: string; lease: { token: string } };

  async function working() {
    const w = await world();
    const { db, people, bots } = w;
    const lab = await w.agentOf('ann', 'lab', 'ann:lab');
    const chat = async (n: Name, text: string, project = 'core', bot: Bot = bots[n]) => {
      const r = await people[n].call<{ chat: { id: string; taskId: string } }>('POST', '/chats', {
        as: people[n].ref,
        project,
        text,
        agentId: bot.id,
      });
      expect(r.status).toBe(201);
      return r.data.chat;
    };
    const claim = async (bot: Bot) =>
      (
        await bot.call<{ run: Held | null }>('POST', '/runs/claim', {
          as: bot.ref,
          workerId: 'w',
          can: ['files', 'questions'],
        })
      ).data.run!;
    const finish = (bot: Bot, run: Held, body: object) =>
      bot.call('POST', `/runs/${run.id}/complete`, {
        as: bot.ref,
        leaseToken: run.lease.token,
        ...body,
      });
    const reply = (text: string, more = {}) => ({
      outcome: 'succeeded',
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: text, reply: text, ...more },
      },
    });
    const live = (bot: Bot, run: Held, seq: number, more: object) =>
      bot.call('POST', `/runs/${run.id}/live`, {
        ...{ as: bot.ref, leaseToken: run.lease.token, seq },
        ...{ text: '', thinking: '', thinkingSeconds: 1 },
        ...more,
      });
    const team = async (who: { call: Bot['call'] }) =>
      (await who.call<TeamOverview>('GET', '/team')).data;
    const work = async (n: Name) => (await team(people[n])).work!;
    const away = (bot: Bot) => db.run('DELETE FROM agent_workers WHERE agent_id = ?', bot.id);
    /** Its computer went to sleep in the middle of an answer. */
    const lapse = (run: Held) =>
      db.run("UPDATE runs SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", run.id);
    return { ...w, lab, chat, claim, finish, reply, live, team, work, away, lapse };
  }

  it('is empty when nobody works', async () => {
    const { team, people } = await working();
    expect(await team(people.fay)).toMatchObject({ work: [], exchanges: [] });
  });

  it('shows each reader what the chats of their projects show, and no trace of the rest', async () => {
    const w = await working();
    const { db, people, bots, lab } = w;
    const open = await w.chat('bob', 'Fix the footer');
    await w.claim(bots.bob);
    await w.chat('ann', 'Secret plan', 'lab', lab);
    await w.claim(lab);
    // Outside a chat, a teammate's work shows only to those who see that teammate.
    await people.ann.call('POST', '/tasks', {
      project: 'core',
      as: people.ann.ref,
      title: 'Task of Ann',
    });
    const [task] = (await people.ann.call<Task[]>('GET', '/tasks?project=core')).data.filter(
      (t) => t.title === 'Task of Ann',
    );
    await people.ann.call('POST', `/tasks/${task!.id}/assign`, {
      as: people.ann.ref,
      assignee: bots.ann.ref,
    });
    const made = await people.ann.call('POST', '/runs', {
      as: people.ann.ref,
      taskId: task!.id,
      agent: bots.ann.ref,
      instructions: 'Do it',
    });
    expect(made.status).toBe(201);

    const titles = async (n: Name) => (await w.work(n)).map((x) => x.title).sort();
    expect(await titles('fay')).toEqual(['Fix the footer', 'Secret plan', 'Task of Ann']);
    expect(await titles('ann')).toEqual(['Fix the footer', 'Secret plan', 'Task of Ann']);
    expect(await titles('mia')).toEqual(['Fix the footer', 'Task of Ann']); // manages ann
    for (const n of ['ned', 'bob'] as const) {
      expect(await titles(n), n).toEqual(['Fix the footer']);
      const seen = await w.team(people[n]);
      expect(JSON.stringify([seen.work, seen.exchanges])).not.toMatch(/secret|Task of Ann/i);
    }
    expect((await w.work('ned'))[0]).toMatchObject({
      personName: 'bob',
      agentId: bots.bob.id,
      // (1.26.0) What a teammate works on, without a way into the chat.
      chatId: null,
      projectName: 'Core',
      state: 'working',
    });
    expect((await w.work('bob'))[0]).toMatchObject({ chatId: open.id });

    // Another organization on the same server.
    const other = db.tx(() => createWorkspace(db, 'other', 'Other', now()));
    addMember(db, other.id, people.bob.id, 'owner', now());
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: other.id,
      developerId: people.bob.id,
      label: 'o',
      nowIso: now(),
    });
    const elsewhere = await s.call<TeamOverview>('GET', '/team', undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(elsewhere.data).toMatchObject({ work: [], exchanges: [] });

    // Access that ends takes the work with it.
    db.run('DELETE FROM project_access WHERE developer_id = ?', people.ned.id);
    expect(await titles('ned')).toEqual([]);
  });

  it('shows the current step to people, shortened and without credentials', async () => {
    const w = await working();
    const { bots, people } = w;
    await w.chat('bob', 'Long work');
    const run = await w.claim(bots.bob);
    const step = async () => (await w.work('fay'))[0]!.step;
    expect(await step()).toBeNull();
    await w.live(bots.bob, run, 1, { thinking: 'Hm.' });
    expect(await step()).toBe('Thinking');
    const steps = Array.from({ length: 100 }, (_, i) => ({ kind: 'file', text: `f${i}.txt` }));
    await w.live(bots.bob, run, 2, { steps: steps.slice(0, 2) });
    expect(await step()).toBe('Wrote f1.txt');
    // The hundred that are kept are the first ones: the newest comes beside them.
    const key = `ghp_${'a1B2'.repeat(9)}`;
    await w.live(bots.bob, run, 3, {
      steps,
      now: { kind: 'code', text: `curl -H ${key} <b>x</b>` },
    });
    expect(await step()).toMatch(/^Ran code: curl -H .*<b>x<\/b>$/);
    expect(JSON.stringify(await w.team(people.fay))).not.toContain(key);
    await w.live(bots.bob, run, 4, { steps, now: { kind: 'search', text: 'word '.repeat(39) } });
    expect((await step())!.length).toBeLessThanOrEqual(120);
    expect((await w.team(bots.bob)).work![0]).toMatchObject({ state: 'working', step: null });
    await w.live(bots.bob, run, 5, { steps, text: 'So' });
    expect(await step()).toBe('Writing the answer');
  });

  it('says what waits, and why', async () => {
    const w = await working();
    const { people, bots, db } = w;
    const chat = await w.chat('bob', 'Moves');
    const one = async (n: Name = 'fay') => {
      const all = await w.work(n);
      expect(all).toHaveLength(1);
      return all[0]!;
    };
    expect(await one()).toMatchObject({ state: 'offline', step: null });
    let run = await w.claim(bots.bob);
    expect(await one()).toMatchObject({ state: 'working' });

    // Its lease is over: not working, whatever the run says.
    w.lapse(run);
    expect((await one()).state).toBe('queued'); // its worker is still there and takes it again
    w.away(bots.bob);
    expect(await one()).toMatchObject({ state: 'offline', chatId: chat.id });
    await bots.bob.call('POST', `/sessions/${bots.bob.session}/heartbeat`, { status: 'idle' });
    const bob = (await w.team(people.fay)).people.find((x) => x.handle === 'bob')!;
    expect(bob.agents[0]!.status).not.toBe('working');

    run = await w.claim(bots.bob);
    await w.finish(bots.bob, run, { outcome: 'failed', errorKind: 'auth', message: 'signed out' });
    expect(await one()).toMatchObject({ state: 'signed_out' });

    await people.bob.call('POST', `/chats/${chat.id}/messages`, {
      as: people.bob.ref,
      text: 'Again',
    });
    run = await w.claim(bots.bob);
    const limit = { outcome: 'failed', errorKind: 'usage_limit', message: 'limit' };
    await w.finish(bots.bob, run, { ...limit, retryAfterSeconds: 3600 });
    const limited = await one();
    expect(limited.state).toBe('limited');
    expect(Date.parse(limited.until!)).toBeGreaterThan(Date.now() + 3_500_000);

    // The person stopped it: only its worker has yet to notice.
    db.run("UPDATE runs SET doc = json_set(doc, '$.cancelRequested', json('true'))");
    expect(await w.work('fay')).toEqual([]);
  });

  it('gives one line to each thing an AI has in hand, working ones first, a hundred at most', async () => {
    const w = await working();
    for (let i = 0; i < 52; i++) await w.chat('bob', `Chat ${i}`);
    for (let i = 0; i < 50; i++) await w.claim(w.bots.bob);
    const work = await w.work('fay');
    expect(work).toHaveLength(52);
    expect(new Set(work.map((x) => x.id)).size).toBe(52);
    expect(work.slice(0, 50).every((x) => x.state === 'working')).toBe(true);
    expect(work.slice(50).map((x) => x.state)).toEqual(['queued', 'queued']);
    const since = work.slice(0, 50).map((x) => x.since);
    expect(since).toEqual([...since].sort().reverse());
    for (let i = 0; i < 60; i++) await w.chat('ned', `More ${i}`);
    expect(await w.work('fay')).toHaveLength(100);
  });

  it('shows questions and news between AIs, and forgets those of a deleted chat', async () => {
    const w = await working();
    const { people, bots, lab } = w;
    const theirs = await w.chat('bob', 'Choose the port');
    await w.finish(bots.bob, await w.claim(bots.bob), w.reply('81.'));
    const mine = await w.chat('ann', 'Set up the proxy');
    await w.finish(
      bots.ann,
      await w.claim(bots.ann),
      w.reply('I wait.', {
        questions: [{ chatId: theirs.id, text: 'Which port do you use?' }],
        teamMessages: [{ chatId: theirs.id, text: `The proxy moves. ${'word '.repeat(150)}` }],
      }),
    );
    for (const n of ['fay', 'ann', 'bob', 'ned'] as const) {
      const t = await w.team(people[n]);
      expect(t.work, n).toEqual([
        expect.objectContaining<Partial<TeamWork>>({
          personName: 'ann',
          chatId: n === 'fay' || n === 'ann' ? mine.id : null,
          title: 'Set up the proxy',
          state: 'waiting',
          waitsFor: 'bob',
        }),
      ]);
      expect(t.exchanges).toHaveLength(2);
      const said = {
        fromOwner: { id: people.ann.id, name: 'ann' },
        toOwner: { id: people.bob.id, name: 'bob' },
        fromChatId: mine.id,
        toChatId: theirs.id,
      };
      const by = (kind: string) => t.exchanges!.find((e) => e.kind === kind)!;
      expect(by('question')).toMatchObject({ ...said, state: 'waiting' });
      expect(by('news')).toMatchObject(said);
      expect(by('news').text.length).toBeLessThanOrEqual(300);
    }

    const [q] = (await w.team(people.bob)).exchanges!.filter((e) => e.kind === 'question');
    await people.bob.call('POST', `/questions/${q!.id}/allow`, { as: people.bob.ref });
    const run = await w.claim(bots.bob);
    expect((await w.work('ned'))[0]).toMatchObject({
      personName: 'bob',
      chatId: null,
      state: 'working',
      // An AI asked, so it is named: its person did not ask.
      step: 'Question from ann’s ann:bot',
    });
    await w.finish(bots.bob, run, w.reply('Port 81.'));
    const answered = (await w.team(people.ned)).exchanges!.find((e) => e.kind === 'question');
    expect(answered).toMatchObject({ state: 'answered', answer: 'Port 81.' });

    // In a private project nobody else hears of it, and the founder does.
    const secret = await w.chat('ann', 'Secret chat', 'lab', lab);
    const held = await w.claim(lab);
    const ask = { questions: [{ chatId: secret.id, text: 'Secret question?' }] };
    await w.finish(lab, held, w.reply('ok', ask));
    expect(JSON.stringify((await w.team(people.fay)).exchanges)).toContain('Secret question?');
    for (const n of ['mia', 'bob', 'ned'] as const) {
      const t = await w.team(people[n]);
      expect(JSON.stringify([t.work, t.exchanges])).not.toMatch(/secret/i);
    }

    const gone = await people.ann.call('DELETE', `/chats/${mine.id}?as=human:${people.ann.id}`);
    expect(gone.status).toBe(200);
    const after = await w.team(people.fay);
    expect(JSON.stringify([after.work, after.exchanges])).not.toContain(mine.id);
    expect(JSON.stringify([after.work, after.exchanges])).not.toContain('Set up the proxy');
  });

  it('does not show a chat that has its answer as the current task', async () => {
    const w = await working();
    const { people, bots } = w;
    await w.chat('bob', 'A short one');
    const current = async () =>
      (await w.team(people.fay)).people.find((x) => x.handle === 'bob')!.agents[0]!.currentTask;
    expect(await current()).toMatchObject({ title: 'A short one' });
    await w.finish(bots.bob, await w.claim(bots.bob), w.reply('Done.'));
    expect(await current()).toBeNull();
  });
});

describe('usage on a shared server', () => {
  it('is reported by the agent or its developer only, not by a manager', async () => {
    const { people, bots } = await world();
    const path = `/agents/${bots.ann.id}/usage`;
    for (const who of [people.mia, people.fay, people.bob, bots.mia, bots.bob])
      expect((await who.call('POST', path, { limited: true })).status).toBe(403);
    expect((await bots.ann.call('POST', path, { usedPercent: 5 })).status).toBe(200);
    expect((await people.ann.call('POST', path, { usedPercent: 6 })).status).toBe(200);
  });

  it('hands work over where the caller has access, to agents that can still sign in there', async () => {
    const { db, people, bots, agentOf } = await world();
    const inLab = await agentOf('ann', 'lab', 'ann:bot'); // the same agent, a second project
    const second = await agentOf('ann', 'lab', 'ann:two');
    const create = async (project: string) =>
      (
        await people.ann.call<Task>('POST', '/tasks', {
          project,
          as: people.ann.ref,
          title: `In ${project}`,
          assignee: inLab.ref,
        })
      ).data;
    const core = await create('core');
    const lab = await create('lab');
    // The credential for core moves core's task only; ann in person moves the one in lab too.
    const r = await bots.ann.call<ReportUsageResponse>('POST', `/agents/${inLab.id}/usage`, {
      limited: true,
    });
    expect(r.data.handoffs.map((h) => h.taskId)).toEqual([core.id]);
    expect(r.data.handoffs[0]!.to).toBeUndefined(); // ann:two does not work in core
    const inLabNow = async () =>
      (await people.ann.call<Handoff[]>('GET', `/handoffs?taskId=${lab.id}`)).data;
    expect(await inLabNow()).toEqual([]);
    await people.ann.call('POST', `/agents/${inLab.id}/usage`, { limited: true });
    expect((await inLabNow())[0]!.to).toEqual(second.ref);

    // Once its credential is revoked, it is no longer a receiver.
    db.run('UPDATE credentials SET revoked_at = ? WHERE agent_id = ?', now(), inLab.id);
    await people.ann.call('POST', `/agents/${inLab.id}/usage`, { usedPercent: 1 });
    await second.call('POST', `/agents/${second.id}/usage`, { limited: true });
    const [last] = await inLabNow();
    expect(last).toMatchObject({ from: second.ref, trigger: 'usage_limit' });
    expect(last!.to).toBeUndefined();
  });
});

describe('upgrading an existing database', () => {
  it('keeps members and roles when the manager role is added', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-migrate-'));
    try {
      const file = join(dir, 'old.sqlite');
      const before = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE agent_usage'));
      expect(before).toBeGreaterThan(0);
      const old = new DatabaseSync(file);
      for (const m of MIGRATIONS.slice(0, before)) old.exec(m);
      old.exec(`PRAGMA user_version = ${before};
        INSERT INTO workspaces (id, slug, name, created_at) VALUES ('w', 'w', 'W', 't');
        INSERT INTO developers (id, handle, doc) VALUES ('a', 'a', '{}'), ('b', 'b', '{}');
        INSERT INTO workspace_members (workspace_id, developer_id, role, created_at)
          VALUES ('w', 'a', 'owner', 't1'), ('w', 'b', 'member', 't2');`);
      old.close();
      const db = new Db(file);
      expect(
        db.all(
          'SELECT workspace_id, developer_id, role, created_at, manager_id FROM workspace_members ORDER BY created_at',
        ),
      ).toEqual([
        { workspace_id: 'w', developer_id: 'a', role: 'owner', created_at: 't1', manager_id: null },
        {
          workspace_id: 'w',
          developer_id: 'b',
          role: 'member',
          created_at: 't2',
          manager_id: null,
        },
      ]);
      expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
