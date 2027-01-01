/**
 * Chats from an AI's own app (1.19.0): what its worker reads there becomes messages and answers here,
 * once, in the right place, and stays away when its person removes it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FollowTurnRequest } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import { reapExpiredRuns } from '../packages/backend/src/services/runs';
import { currentUsage } from '../packages/backend/src/services/usage';
import { startServer } from '../packages/backend/test/helpers';

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});
const REPO = 'shop-web';

async function setup() {
  const s = await startServer();
  ends.push(async () => {
    await s.close();
    s.cleanup();
  });
  const client = new YcsClient({ baseUrl: s.url });
  const {
    project: { id: project },
  } = await client.createProject({
    slug: 'shop',
    name: 'Shop',
    repositories: [{ name: REPO }],
  });
  const { agent } = await client.register({
    agent: {
      agentKey: 'Claude',
      provider: 'other',
      displayName: 'Claude',
      origin: 'test_client',
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'adam', displayName: 'Adam' },
    session: { project: 'shop', repository: REPO, providerSessionRef: 'x' },
  });
  const as = { kind: 'agent' as const, id: agent.id };
  const me = { kind: 'human' as const, id: agent.developerId };
  const began = Date.now() - 600_000;
  const at = (n: number) => new Date(began + n * 1000).toISOString();
  const follow = (id: string, more: Partial<FollowTurnRequest['turn']> = {}, session = 'ses-1') =>
    client.followTurn(agent.id, {
      as,
      app: 'claude',
      session,
      project,
      repository: REPO,
      turn: { id, text: `Do ${id}`, at: at(0), ...more },
      workerId: 'w',
      leaseSeconds: 30,
    });
  const answer = async (t: Awaited<ReturnType<typeof follow>>, text: string, n: number) => {
    if (t.state !== 'go') throw new Error(t.state);
    await client.reportParts(t.runId, {
      as,
      leaseToken: t.leaseToken,
      seq: 1,
      changes: [{ set: { id: 'a', kind: 'text', text, at: at(n) } }],
    });
    await client.completeRun(t.runId, {
      as,
      leaseToken: t.leaseToken,
      outcome: 'succeeded',
      endedAt: at(n),
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: text, reply: text },
      },
    });
    return t;
  };
  const texts = async (id: string, version?: string) =>
    (await client.getChat(id, version)).entries.flatMap((e) =>
      e.type === 'message' || e.type === 'answer' ? [e.text] : [],
    );
  return { s, client, agent, as, me, follow, answer, texts, at };
}

describe('a chat in the AI’s own app', () => {
  it('appears with its messages and answers, at their times, and is claimed by nobody', async () => {
    const x = await setup();
    const one = await x.follow('t1', { after: null });
    if (one.state !== 'go') throw new Error(one.state);
    let chat = (await x.client.getChat(one.chatId)).chat;
    expect(chat).toMatchObject({ title: 'Do t1', repository: REPO, from: { app: 'claude' } });
    expect(chat.status).toMatchObject({ state: 'working', elsewhere: true });
    expect((await x.client.claimRun({ as: x.as, workerId: 'w2', can: ['own'] })).run).toBeNull();
    await expect(x.client.sendToChat(one.chatId, { as: x.me, text: 'And?' })).rejects.toThrow(
      'It is still answering in its own app.',
    );
    await expect(x.client.stopChat(one.chatId, { as: x.me })).rejects.toThrow('own app');
    await x.answer(one, 'Done one.', 5);
    await x.answer(await x.follow('t2', { after: 't1', at: x.at(10) }), 'Done two.', 15);
    expect(await x.texts(one.chatId)).toEqual(['Do t1', 'Done one.', 'Do t2', 'Done two.']);
    const { entries } = await x.client.getChat(one.chatId);
    expect(entries.map((e) => e.at)).toEqual([x.at(0), x.at(5), x.at(10), x.at(15)]);
    chat = (await x.client.getChat(one.chatId)).chat;
    expect(chat.status.state).toBe('done');
    // Read again after a restart: nothing twice.
    expect(await x.follow('t1', { after: null })).toMatchObject({ state: 'done' });
    expect(await x.client.listChats()).toHaveLength(1);
  });

  it.each([
    ['before it', 1, 'limited'],
    ['after it', 20, 'ok'],
  ])(
    'shows that a limit is over when it was asked %s, not when it was read',
    async (_, n, state) => {
      const x = await setup();
      await x.client.reportUsage(x.agent.id, { limited: true });
      // The report came at second 10 by the clock of the server, which reads the answer much later.
      for (const table of ['agent_usage', 'project_usage'])
        x.s.app.db.run(`UPDATE ${table} SET doc = json_set(doc, '$.reportedAt', ?)`, x.at(10));
      await x.answer(await x.follow('t1', { after: null, at: x.at(n) }), 'Done.', 30);
      expect(currentUsage(x.s.app.ctx, x.agent.id)?.state).toBe(state);
    },
  );

  it('goes on when its worker comes back, and shows as stopped meanwhile', async () => {
    const x = await setup();
    const one = await x.follow('t1');
    if (one.state !== 'go') throw new Error(one.state);
    x.s.app.ctx.db.run(
      `UPDATE runs SET lease_expires_at = '2020-01-01T00:00:00.000Z',
         doc = json_set(doc, '$.lease.expiresAt', '2020-01-01T00:00:00.000Z')`,
    );
    expect((await x.client.getChat(one.chatId)).chat.status.state).toBe('stopped');
    expect((await x.client.claimRun({ as: x.as, workerId: 'w2', can: ['own'] })).run).toBeNull();
    // Its computer may sleep longer than any lease: it is not given up in between.
    expect(reapExpiredRuns(x.s.app.ctx)).toEqual([]);
    const again = await x.follow('t1');
    expect(again).toMatchObject({ state: 'go', runId: one.runId });
    await x.answer(again, 'There.', 9);
    expect(await x.texts(one.chatId)).toEqual(['Do t1', 'There.']);
  });

  it('keeps both versions when its person went back in the app', async () => {
    const x = await setup();
    const one = await x.answer(await x.follow('t1', { after: null }), 'One.', 1);
    await x.answer(await x.follow('t2', { after: 't1', at: x.at(2) }), 'Two.', 3);
    await x.answer(await x.follow('t3', { after: 't1', at: x.at(4) }), 'Three.', 5);
    expect(await x.texts(one.chatId)).toEqual(['Do t1', 'One.', 'Do t3', 'Three.']);
    const { entries } = await x.client.getChat(one.chatId);
    const m = entries.findLast((e) => e.type === 'message');
    expect(m?.type === 'message' && m.versions?.ids).toHaveLength(2);
  });

  it('goes on in the same session when they write here', async () => {
    const x = await setup();
    const one = await x.answer(await x.follow('t1'), 'One.', 1);
    await x.client.sendToChat(one.chatId, { as: x.me, text: 'And now here' });
    const { run } = await x.client.claimRun({ as: x.as, workerId: 'w', can: ['own', 'files'] });
    expect(run?.own).toMatchObject({ text: 'And now here', session: 'ses-1' });
    expect(run?.own?.news).toBeUndefined();
  });

  it('does not come back once it was removed', async () => {
    const x = await setup();
    const one = await x.follow('t1');
    if (one.state !== 'go') throw new Error(one.state);
    await x.client.deleteChat(one.chatId, `human:${x.me.id}`);
    expect(await x.follow('t1')).toEqual({ state: 'removed' });
    expect(await x.follow('t2')).toEqual({ state: 'removed' });
    expect(await x.client.listChats()).toEqual([]);
  });

  it('refuses a repository that is not connected, and hides credentials', async () => {
    const x = await setup();
    await expect(
      x.client.followTurn(x.agent.id, {
        as: x.as,
        app: 'claude',
        session: 's',
        project: x.agent.id.replace('agt', 'prj'),
        repository: 'private',
        turn: { id: 't', text: 'x', at: x.at(0) },
        workerId: 'w',
      }),
    ).rejects.toThrow();
    const key = `sk-ant-api03-${'a'.repeat(95)}`;
    const one = await x.follow('t1', { text: `Use ${key} there` });
    if (one.state !== 'go') throw new Error(one.state);
    expect(JSON.stringify(x.s.app.ctx.db.all('SELECT doc FROM chat_messages'))).not.toContain(key);
    expect(JSON.stringify(x.s.app.ctx.db.all('SELECT doc FROM runs'))).not.toContain(key);
  });
});
