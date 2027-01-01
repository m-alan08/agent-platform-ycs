/** Channels: once a day, one line in each project's own channel on what its AIs did the day before. */
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../packages/protocol/src';
import { dailyWords, tellDaily } from '../packages/backend/src/services/channel-events';
import { savePullRequest } from '../packages/backend/src/services/pushes';
import { type ChannelWorld, channelWorld } from './channel-world';

let w: ChannelWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const DAY = 24 * 3_600_000;
const NONE = { chats: 0, ais: 0, opened: 0, merged: 0, answered: 0, handovers: 0 };

async function world() {
  w = await channelWorld();
  const { db } = w;
  const ctx = w.s.app.ctx;
  const ana = w.person('ana', { role: 'owner' });
  const sam = w.person('sam');
  const shop = await w.project(ana, 'shop', sam);
  const blog = await w.project(ana, 'blog', sam);
  const daily = async (projectId: string) => {
    const channel = await w!.auto(ana, projectId);
    const { posts } = await ana.api.posts(channel.id, { as: ana.me });
    return posts.filter((p) => p.event?.type === 'daily');
  };
  /** A server that was started anew remembers nothing but what is stored. */
  const tidy = (fresh = false) => tellDaily(fresh ? { ...ctx } : ctx);
  /** Rows as the server keeps them, put there directly: what led to them is tested elsewhere. */
  const question = (projectId: string, from: string, to: string, more: object = {}) =>
    db.run(
      `INSERT INTO agent_questions (id, project_id, from_owner_id, to_owner_id, state, created_at, doc)
       VALUES (?, ?, ?, ?, 'answered', ?, ?)`,
      newId('question'),
      projectId,
      from,
      to,
      w!.now(),
      JSON.stringify({ endedAt: w!.now(), ...more }),
    );
  const handover = (projectId: string, taskId: string, trigger?: string) =>
    db.run(
      'INSERT INTO handoffs (id, project_id, task_id, created_at, doc) VALUES (?, ?, ?, ?, ?)',
      newId('handoff'),
      projectId,
      taskId,
      w!.now(),
      JSON.stringify(trigger ? { trigger } : {}),
    );
  return { w, db, ctx, ana, sam, shop, blog, daily, tidy, question, handover };
}

describe('what the AIs did yesterday', () => {
  it('is one post with the numbers of its own project, and no second one', async () => {
    const x = await world();
    const anas = await x.w.bot(x.ana, 'shop');
    const sams = await x.w.bot(x.sam, 'shop', { provider: 'codex', name: 'ChatGPT' });
    const soup = await x.w.chat(x.ana, anas, 'shop', 'Secret soup');
    await x.w.answer(anas, { ok: { reply: 'Tomato.' } });
    // A second answer in the same chat is the same chat.
    await x.ana.api.sendToChat(soup.id, { as: x.ana.as, text: 'And then?' });
    await x.w.answer(anas, { ok: { reply: 'Leek.' } });
    await x.w.chat(x.sam, sams, 'shop', 'Bread');
    await x.w.answer(sams, { ok: { reply: 'Rye.' } });
    // One that nobody answered yet.
    await x.w.chat(x.sam, sams, 'shop', 'Cheese');

    x.db.run('INSERT INTO chat_branches (chat_id, name) VALUES (?, ?)', soup.id, 'b');
    const pr = { number: 7, url: 'https://github.com/a/b/pull/7' };
    savePullRequest(x.ctx, soup.id, 'b', { ...pr, state: 'open' }, 'c'.repeat(40));
    savePullRequest(x.ctx, soup.id, 'b', { ...pr, state: 'merged' }, 'c'.repeat(40));
    // Seen merged again: it was merged once.
    savePullRequest(x.ctx, soup.id, 'b', { ...pr, state: 'merged' }, 'c'.repeat(40));

    x.question(x.shop.id, x.ana.id, x.sam.id);
    // One's own chats asking each other, and one that is not over, are not counted.
    x.question(x.shop.id, x.ana.id, x.ana.id);
    x.question(x.shop.id, x.sam.id, x.ana.id, { endedAt: undefined });
    x.handover(x.shop.id, soup.taskId, 'usage_limit');
    x.handover(x.shop.id, soup.taskId);

    // Another project of the same people.
    const blogs = await x.w.bot(x.ana, 'blog', { key: 'blog' });
    const post = await x.w.chat(x.ana, blogs, 'blog', 'Post');
    await x.w.answer(blogs, { ok: { reply: 'Written.' } });
    x.handover(x.blog.id, post.taskId, 'usage_limit');
    x.handover(x.blog.id, post.taskId, 'usage_limit');

    // The same day: nothing is told of a day that is not over.
    x.tidy();
    expect(await x.daily(x.shop.id)).toEqual([]);

    x.w.advance(DAY);
    x.tidy();
    const [told, ...more] = await x.daily(x.shop.id);
    expect(more).toEqual([]);
    expect(told!.body).toBe(
      'Yesterday: 2 chats finished by 2 AIs · 1 pull request opened, 1 merged · 1 question between AIs answered · 1 handover at a limit',
    );
    expect(told!.author).toMatchObject({ kind: 'app' });
    expect(told!.event).toMatchObject({ type: 'daily', state: 'done' });
    expect((await x.daily(x.blog.id)).map((p) => p.body)).toEqual([
      'Yesterday: 1 chat finished by 1 AI · 2 handovers at a limit',
    ]);
    // Numbers only are kept: no title, no name.
    const { event, body } = x.db.get<{ event: string; body: string }>(
      `SELECT p.event, json_extract(m.doc, '$.body') AS body FROM channel_posts p JOIN messages m ON m.id = p.id
        WHERE p.event_key LIKE ?`,
      `daily:${x.shop.id}:%`,
    )!;
    expect(body).toBe(told!.body);
    expect(Object.keys(JSON.parse(event)).sort()).toEqual(
      ['ais', 'answered', 'chats', 'day', 'handovers', 'merged', 'opened', 'type'].sort(),
    );
    expect(event + body).not.toMatch(/soup|ana|sam|Claude/i);

    // Again within the hour, and after a restart.
    x.tidy();
    x.tidy(true);
    expect(await x.daily(x.shop.id)).toHaveLength(1);
    expect(await x.daily(x.blog.id)).toHaveLength(1);

    // The day after, nothing was done: no post for it.
    x.w.advance(DAY);
    x.tidy();
    expect(await x.daily(x.shop.id)).toHaveLength(1);
  }, 40_000);

  it('says nothing of a day without work', async () => {
    const x = await world();
    const anas = await x.w.bot(x.ana, 'shop');
    await x.w.chat(x.ana, anas, 'shop', 'Soup');
    x.w.advance(DAY);
    x.tidy();
    x.tidy(true);
    expect(await x.daily(x.shop.id)).toEqual([]);
    expect(await x.daily(x.blog.id)).toEqual([]);
    expect(
      x.db.get(`SELECT 1 AS x FROM channel_posts WHERE event_key LIKE 'daily:%'`),
    ).toBeUndefined();
  }, 40_000);

  it('switched off, tells nothing', async () => {
    w = await channelWorld({ channels: 'off' });
    const ana = w.person('ana', { role: 'owner' });
    await w.project(ana, 'shop');
    const anas = await w.bot(ana, 'shop');
    await w.chat(ana, anas, 'shop', 'Soup');
    await w.answer(anas, { ok: { reply: 'Tomato.' } });
    w.advance(DAY);
    tellDaily(w.s.app.ctx);
    expect(
      w.db.get(`SELECT 1 AS x FROM channel_posts WHERE event_key LIKE 'daily:%'`),
    ).toBeUndefined();
  }, 40_000);

  it('leaves out what did not happen, in one and in many', () => {
    expect(dailyWords(NONE)).toBe('');
    expect(
      dailyWords({ ...NONE, chats: 4, ais: 3, opened: 2, merged: 1, answered: 3, handovers: 1 }),
    ).toBe(
      'Yesterday: 4 chats finished by 3 AIs · 2 pull requests opened, 1 merged · 3 questions between AIs answered · 1 handover at a limit',
    );
    expect(dailyWords({ ...NONE, merged: 1 })).toBe('Yesterday: 1 pull request merged');
    expect(dailyWords({ ...NONE, merged: 2 })).toBe('Yesterday: 2 pull requests merged');
    expect(dailyWords({ ...NONE, opened: 1 })).toBe('Yesterday: 1 pull request opened');
    expect(dailyWords({ ...NONE, answered: 1 })).toBe('Yesterday: 1 question between AIs answered');
    expect(dailyWords({ ...NONE, handovers: 2 })).toBe('Yesterday: 2 handovers at a limit');
  });
});
