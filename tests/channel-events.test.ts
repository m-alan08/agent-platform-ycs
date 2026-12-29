/** Channels, phase 2: what happens in chats is told once, in the project's channel, and nothing private. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelPost } from '../packages/protocol/src';
import { postRow } from '../packages/messaging/src';
import { TransactionLost } from '../packages/storage/src';
import { savePullRequest } from '../packages/backend/src/services/pushes';
import { settleClashes } from '../packages/backend/src/services/chats';
import { OTHER, REPO, team, until } from './fixtures/two-people';
import { type ChannelWorld, channelWorld } from './channel-world';

let w: ChannelWorld | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await w?.close();
  w = undefined;
});

const FILE = 'src/long.ts';
type Team = Awaited<ReturnType<typeof team>>;
type Who = Team['adam'];
const channelOf = async (p: Who) =>
  (await p.client.channels(`human:${p.as.id}`)).projects[0]!.channels[0]!;
const feed = async (p: Who): Promise<ChannelPost[]> =>
  (await p.client.posts((await channelOf(p)).id, { as: `human:${p.as.id}` })).posts;
const clashes = async (p: Who) => (await feed(p)).filter((x) => x.event?.type === 'clash');

describe('two chats on the same lines', () => {
  const lookMs = 100;
  async function clash(t: Team) {
    const his = await t.adam.ask('Opening hours');
    const first = await t.adam.begins();
    first.puts(FILE, 10, 'his 10', 'his 11', 'his 12');
    await until(async () => (await t.client.listClaims('shop')).length);
    const hers = await t.maya.ask('Shipping costs');
    const second = await t.maya.begins();
    second.puts(FILE, 12, 'hers 12');
    return { his, first, hers, second };
  }

  it('are one post, that its person can settle and everybody can follow (E10, E28, F6)', async () => {
    const t = await team({ lookMs, signIn: true });
    const { his, first, hers } = await clash(t);
    const [post] = await until(async () => {
      const c = await clashes(t.maya);
      return c[0]?.event?.waits && c;
    });
    expect(await clashes(t.maya)).toHaveLength(1);
    expect(post!.event).toMatchObject({ state: 'open', files: [FILE], repository: REPO });
    expect(post!.event!.about.map((a) => a.chat!.id).sort()).toEqual([his, hers].sort());
    expect(post!.event!.about.map((a) => a.chat!.title).sort()).toEqual([
      'Opening hours',
      'Shipping costs',
    ]);
    // Only she can decide.
    expect((await clashes(t.adam))[0]!.event!.waits).toBeUndefined();
    expect([(await channelOf(t.maya)).forYou, (await channelOf(t.adam)).forYou]).toEqual([1, 0]);
    // It says who stopped and who decides, and the channel leads her there.
    expect(post!.body).toMatch(/changed the same lines in \S+\. .+ stopped until you decide\.$/);
    expect((await clashes(t.adam))[0]!.body).toMatch(/ stopped until maya decides\.$/);
    expect((await channelOf(t.maya)).next).toBe(post!.id);
    expect(await channelOf(t.adam)).toMatchObject({ unread: false });
    expect((await channelOf(t.adam)).next).toBeUndefined();
    const { id } = await channelOf(t.maya);
    const thread = await t.adam.client.thread(id, post!.id, { as: `human:${t.adam.as.id}` });
    expect(thread.tellAis).toEqual({ on: true });

    await t.maya.client.answerOverlap(hers, { as: t.maya.as, choice: 'leave' });
    const settled = (await clashes(t.adam))[0]!;
    expect(settled.id).toBe(post!.id);
    expect(settled.event).toMatchObject({
      state: 'settled',
      settled: { by: 'maya', choice: 'leave' },
    });
    expect((await channelOf(t.maya)).forYou).toBe(0);
    await expect(
      t.maya.client.answerOverlap(hers, { as: t.maya.as, choice: 'leave' }),
    ).rejects.toThrow('not waiting for you any more');

    // She takes hers back: they no longer meet. When they do again, it goes on in the same thread.
    const again = await t.maya.begins();
    again.puts(FILE, 12, 'line 12');
    again.ends();
    await t.maya.over(hers);
    await until(async () => (await clashes(t.maya))[0]!.event!.state === 'over');
    await t.maya.say(hers, 'Once more');
    (await t.maya.begins()).puts(FILE, 11, 'hers 11');
    await until(async () => (await clashes(t.maya))[0]!.event!.state === 'open');
    expect((await clashes(t.maya)).map((p) => p.id)).toEqual([post!.id]);
    expect((await clashes(t.maya))[0]!.event!.settled).toBeUndefined();
    first.ends();
  }, 40_000);

  it('are another post when they begin again after a day, and end when nobody goes on', async () => {
    let ahead = 0;
    const t = await team({ lookMs, now: () => new Date(Date.now() + ahead) });
    const { his, first, hers } = await clash(t);
    const [post] = await until(async () => {
      const c = await clashes(t.maya);
      return c[0]?.event?.waits && c;
    });
    // The other one takes its lines back: she need not wait or decide any more.
    first.puts(FILE, 10, 'line 10', 'line 11', 'line 12');
    const again = await t.maya.begins();
    expect((await channelOf(t.maya)).forYou).toBe(0);
    expect((await clashes(t.maya))[0]!.event!.state).toBe('over');
    first.ends();
    again.ends();
    await Promise.all([t.adam.over(his), t.maya.over(hers)]);
    ahead = 25 * 3_600_000;
    await t.adam.say(his, 'Once more');
    (await t.adam.begins()).puts(FILE, 12, 'his 12');
    await t.maya.say(hers, 'Once more');
    (await t.maya.begins()).puts(FILE, 11, 'hers 11', 'hers 12');
    const [, two] = await until(async () => {
      const c = await clashes(t.maya);
      return c.length === 2 && c;
    });
    expect([two!.id === post!.id, two!.event!.state]).toEqual([false, 'open']);
    // Both are done, and a week goes by: nothing reports it, and yet it is over.
    const ended = async () => {
      for (const p of [t.adam, t.maya]) for (const x of p.ai.turns) x.ends();
      const all = await Promise.all([t.adam.look(his), t.maya.look(hers)]);
      if (all[0].pause) await t.adam.client.stopChat(his, { as: t.adam.as });
      if (all[1].pause) await t.maya.client.stopChat(hers, { as: t.maya.as });
      return all.every((d) => ['done', 'stopped'].includes(d.chat.status.state));
    };
    await until(ended);
    ahead += 8 * 24 * 3_600_000;
    settleClashes(t.s.app.ctx);
    expect((await clashes(t.maya))[1]!.event!.state).toBe('over');
  }, 40_000);

  it('ask nobody any more when the chat that waits is stopped', async () => {
    const t = await team({ lookMs });
    const { first, hers } = await clash(t);
    await until(async () => (await clashes(t.maya))[0]?.event?.waits);
    expect((await channelOf(t.maya)).forYou).toBe(1);
    await t.maya.client.stopChat(hers, { as: t.maya.as });
    expect((await clashes(t.maya))[0]!.event!.waits).toBeUndefined();
    expect((await channelOf(t.maya)).forYou).toBe(0);
    expect(t.s.app.db.all('SELECT * FROM chat_pauses')).toEqual([]);
    first.ends();
  }, 40_000);

  it('are told without buttons when the other one has finished (E55), and are over when merged', async () => {
    const t = await team({ lookMs });
    const his = await t.adam.ask('Opening hours');
    const first = await t.adam.begins();
    first.puts(FILE, 12, 'his 12');
    first.ends();
    await t.adam.over(his);
    await t.maya.ask('Shipping costs');
    const second = await t.maya.begins();
    second.puts(FILE, 10, 'hers 10', 'hers 11', 'hers 12');
    const [post] = await until(async () => {
      const c = await clashes(t.maya);
      return c.length && c;
    });
    expect(post!.event!.waits).toBeUndefined();
    const url = 'https://github.com/a/b/pull/1';
    savePullRequest(t.s.app.ctx, his, 'any', { number: 1, url, state: 'merged' }, 'c'.repeat(40));
    expect((await clashes(t.maya))[0]!.event!.state).toBe('over');
    const pull = (await feed(t.maya)).find((p) => p.event?.type === 'pull_request');
    expect(pull!.event).toMatchObject({ state: 'merged', pullRequest: { number: 1 } });
    second.ends();
  }, 40_000);

  it('are quiet for other lines, other repositories, and chats without one (E6, E7, E12)', async () => {
    const t = await team({ lookMs });
    await t.adam.ask('Opening hours');
    (await t.adam.begins()).puts(FILE, 2, 'his 2');
    await until(async () => (await t.client.listClaims('shop')).length);
    await t.maya.ask('Opening hours');
    const near = await t.maya.begins();
    near.puts(FILE, 30, 'hers 30');
    await until(async () => (await t.client.listClaims('shop')).length === 2);
    near.ends();
    await t.maya.ask('Opening hours', OTHER);
    const other = await t.maya.begins();
    other.puts(FILE, 2, 'hers 2');
    await new Promise((r) => setTimeout(r, 800));
    other.ends();
    await t.maya.ask('Opening hours', null);
    (await t.maya.begins()).ends();
    expect(await feed(t.adam)).toEqual([]);
  }, 40_000);

  it('leave nothing of a deleted chat but what people wrote (E18)', async () => {
    const t = await team({ lookMs });
    const { first, hers } = await clash(t);
    const [post] = await until(async () => {
      const c = await clashes(t.maya);
      return c.length && c;
    });
    const { id } = await channelOf(t.adam);
    const as = `human:${t.adam.as.id}`;
    await t.adam.client.post(id, { as: t.adam.as, body: 'I take it', inReplyTo: post!.id });
    await t.maya.client.deleteChat(hers, `human:${t.maya.as.id}`);
    const thread = await t.adam.client.thread(id, post!.id, { as });
    expect(thread.head).toMatchObject({ deleted: true, body: '' });
    expect(thread.head.event).toBeUndefined();
    expect(thread.replies.map((r) => r.body)).toEqual(['I take it']);
    expect(JSON.stringify([thread, await feed(t.adam)])).not.toContain('Shipping');
    const { db } = t.s.app;
    expect(db.all('SELECT * FROM channel_post_chats WHERE chat_id = ?', hers)).toEqual([]);
    first.ends();
  }, 40_000);
});

async function acme() {
  w = await channelWorld();
  const fay = w.person('fay', { name: 'Fay', role: 'owner' });
  const sam = w.person('sam', { name: 'Sam' });
  const ana = w.person('ana', { name: 'Ana' });
  const shop = await w.project(fay, 'shop', sam, ana);
  const general = await w.auto(sam, shop.id);
  const sams = await w.bot(sam, 'shop');
  const anas = await w.bot(ana, 'shop');
  const posts = async (p = fay) => (await p.api.posts(general.id, { as: p.me })).posts;
  return { w, fay, sam, ana, shop, general, sams, anas, posts };
}

describe('questions between teammates’ AIs', () => {
  it('stand once, with their state and the answer in the thread (E10, E26)', async () => {
    const { w, fay, sam, ana, general, sams, anas, posts } = await acme();
    const theirs = await w.chat(ana, anas, 'shop', 'Soup');
    await w.answer(anas, { ok: { reply: 'Yes.' } });
    const mine = await w.chat(sam, sams, 'shop', 'Menu');
    const questions = [{ chatId: theirs.id, text: 'Which soup?' }];
    await w.answer(sams, { ok: { reply: 'I ask.', questions } });
    const [q] = await posts(ana);
    expect(q).toMatchObject({
      body: 'Which soup?',
      author: { kind: 'ai', owner: { name: 'Sam' } },
      event: {
        type: 'question',
        state: 'waiting',
        waits: {},
        about: [{ chat: { id: mine.id } }, { chat: { id: theirs.id } }],
      },
    });
    for (const p of [fay, sam]) expect((await posts(p))[0]!.event!.waits).toBeUndefined();
    expect((await w.auto(ana, general.projectId)).forYou).toBe(1);
    await ana.api.allowQuestion(q!.event!.question!.id, { as: ana.as });
    expect((await w.auto(ana, general.projectId)).forYou).toBe(0);
    await w.answer(anas, { ok: { reply: 'Tomato.' } });
    const [now, ...rest] = await posts();
    expect(rest).toEqual([]);
    expect(now).toMatchObject({ id: q!.id, event: { state: 'answered' }, replies: { count: 1 } });
    const { replies } = await fay.api.thread(general.id, now!.id, { as: fay.me });
    expect(replies[0]).toMatchObject({ body: 'Tomato.', author: { owner: { name: 'Ana' } } });
    await ana.api.deleteChat(theirs.id, ana.me);
    expect(await posts()).toEqual([]);
  });

  it('of one person’s own chats stay there (E12)', async () => {
    const { w, sam, sams, posts } = await acme();
    const a = await w.chat(sam, sams, 'shop', 'One');
    await w.answer(sams);
    await w.chat(sam, sams, 'shop', 'Two');
    await w.answer(sams, {
      ok: { reply: 'I ask.', questions: [{ chatId: a.id, text: 'And you?' }] },
    });
    expect(await posts()).toEqual([]);
  });
});

describe('limits and reviews', () => {
  it('a chat that changes hands is one line a day, work elsewhere none (E13, E14)', async () => {
    const { w, sam, sams, posts } = await acme();
    const other = await w.bot(sam, 'shop', { key: 'two', name: 'Gemini', provider: 'other' });
    await w.chat(sam, sams, 'shop', 'My secret plan');
    const limit = {
      error: 'usage_limit' as const,
      message: 'usage limit reached',
      retryAfterSeconds: 7200,
    };
    await w.answer(sams, limit);
    const [p] = await posts();
    expect(p).toMatchObject({
      body: "I reached my limit. Sam's Gemini goes on with “My secret plan”.",
      event: {
        type: 'handoff',
        about: [{ author: { id: sams.agent.id } }, { author: { id: other.agent.id } }],
      },
    });
    // What is stored names no title.
    expect(postRow(w.s.app.ctx, p!.id)!.event).not.toContain('secret');
    const task = await sam.api.createTask({
      ...{ project: 'shop', as: sam.as, title: 'Elsewhere', assignee: sams.as },
    });
    await sam.api.updateTask(task.id, { as: sam.as, state: 'in_progress' });
    await sam.api.reportUsage(sams.agent.id, { limited: true });
    expect(await posts()).toHaveLength(1);
  });

  it('a review is one line from request to verdict, without its text (E13, E14)', async () => {
    const { ana, sams, anas, posts } = await acme();
    const ask = () =>
      sams.api.createReview({
        ...{ project: 'shop', as: sams.as, reviewer: anas.as, requirements: 'The hidden brief' },
      });
    const r = await ask();
    expect((await posts())[0]).toMatchObject({
      body: "I asked Ana's Claude to check my work.",
      event: { type: 'review', state: 'open', reviewId: r.id },
    });
    await anas.api.submitReviewResult(r.id, {
      ...{ as: anas.as, verdict: 'request_changes', summary: 'The hidden summary' },
      findings: [{ severity: 'major', summary: 'The hidden finding' }],
    });
    const all = await posts(ana);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      body: 'Your Claude checked my work and wants a change.',
      event: { state: 'changes' },
    });
    expect(JSON.stringify(all)).not.toContain('hidden');
  });

  it('that find no room take the whole step back, not half of it', async () => {
    const { w } = await acme();
    const { db } = w.s.app;
    db.raw.exec('CREATE TABLE filler (x TEXT)');
    const pages = db.raw.prepare('PRAGMA page_count').get() as { page_count: number };
    db.raw.exec(`PRAGMA max_page_count = ${pages.page_count + 12}`);
    const body = 'x'.repeat(7_000);
    const step = () =>
      db.tx(() => {
        db.run('INSERT INTO filler (x) VALUES (?)', 'before');
        for (let i = 0; i < 20; i++)
          db.attempt(() => db.run('INSERT INTO filler (x) VALUES (?)', body));
      });
    expect(step).toThrow(TransactionLost);
    expect(db.all('SELECT x FROM filler')).toEqual([]);
    db.raw.exec('PRAGMA max_page_count = 100000');
    db.tx(() => db.run('INSERT INTO filler (x) VALUES (?)', 'after'));
    expect(db.all('SELECT x FROM filler')).toHaveLength(1);
  });

  it('that cannot be told stop nothing (E53)', async () => {
    const { w, sams, anas, posts } = await acme();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    w.db.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON channel_posts BEGIN
      SELECT RAISE(ABORT, 'no room'); END`);
    const r = await sams.api.createReview({
      ...{ project: 'shop', as: sams.as, reviewer: anas.as, requirements: 'Look' },
    });
    expect(r.status).toBe('requested');
    expect(warn.mock.calls.join()).toContain('channel: no room');
    expect(await posts()).toEqual([]);
    expect(w.db.all(`SELECT id FROM messages WHERE state = 'posted'`)).toEqual([]);
  });
});
