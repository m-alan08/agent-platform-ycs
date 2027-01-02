/**
 * "Whoever knows this path": the teammate whose chat last had changes on GitHub there, by the
 * server's own records, and a question to their AI that waits for their Allow. The real server,
 * workers and git, with the stand-in for GitHub.
 */
import { describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { sendMessage } from '../packages/messaging/src';
import { AUTO_CHANNEL } from '../packages/protocol/src';
import { MIGRATIONS } from '../packages/storage/src';
import { type Step, s, world } from './fixtures/on-github';

const write = (path: string, reply = 'Done.'): Step => ({
  ok: { reply, writeFile: { path, content: `${path}\n` } },
});

/** Adam with a chat of his own, and Maya whose AI changed `src/cart.ts` and pushed it. */
async function team() {
  const w = await world();
  const maya = await w.joins('maya');
  const mac = await w.computer('mac', w.adam);
  const hers = await w.computer('hers', maya);
  const place = { project: w.project, repository: 'shop' };
  const chatOf = async (
    who: typeof maya,
    ai: typeof hers,
    text: string,
    ...steps: Step[]
  ): Promise<string> => {
    const { chat } = await who.me.startChat({ ...place, as: who.as, agentId: ai.id, text });
    await ai.work(steps.length ? steps : [{ ok: { reply: 'Done.' } }]);
    return chat.id;
  };
  const theirs = await chatOf(
    maya,
    hers,
    'Tidy the cart\nHer secret plan: sell it.',
    write('src/cart.ts'),
  );
  const mine = await chatOf(w.adam, mac, 'Show the total');
  const knows = (path: string, who = w.adam, chat = mine) =>
    who.me.whoKnows(chat, `human:${who.as.id}`, path);
  const runs = async () => (await w.adam.me.listRuns({ project: w.project })).length;
  return { ...w, maya, mac, hers, place, chatOf, theirs, mine, knows, runs };
}

describe('whoever knows a path', () => {
  it('is the teammate whose chat last pushed changes there, and only their name is said', async () => {
    const t = await team();
    const her = { id: t.maya.as.id, name: 'maya' };
    // Exactly this, and nothing of her chat.
    expect(await t.knows('src/cart.ts')).toEqual({ path: 'src/cart.ts', person: her });
    expect(JSON.stringify(await t.knows('src/cart.ts'))).not.toContain('secret');
    // A folder, with or without its slash, and as somebody might type it.
    expect((await t.knows('src')).person).toEqual(her);
    expect((await t.knows('src/')).person).toEqual(her);
    expect((await t.knows('./src/cart.ts')).person).toEqual(her);
    // A name that only begins the same is another file.
    expect(await t.knows('src/cart')).toEqual({ path: 'src/cart', person: null });
    expect((await t.knows('sr')).person).toBeNull();
    // Nobody is known: said plainly.
    expect(await t.knows('docs/readme.md')).toEqual({ path: 'docs/readme.md', person: null });
    await expect(t.knows('../etc/passwd')).rejects.toMatchObject({ status: 400 });
    await expect(t.knows('')).rejects.toMatchObject({ status: 400 });
  });

  it('is never the one who asks, and the newest of the others', async () => {
    const t = await team();
    // Adam himself changed it after her.
    await t.chatOf(t.adam, t.mac, 'Round the total', write('src/cart.ts'));
    expect((await t.knows('src/cart.ts')).person?.name).toBe('maya');
    // For Maya it is Adam, not herself.
    expect((await t.knows('src/cart.ts', t.maya, t.theirs)).person?.name).toBe('adam');
    // A third person after both.
    const carol = await t.joins('carol');
    const box = await t.computer('box', carol);
    await t.chatOf(carol, box, 'Add a coupon', write('src/cart.ts'));
    await t.chatOf(carol, box, 'Count the coupons', write('src/coupon.ts'));
    expect((await t.knows('src/cart.ts')).person?.name).toBe('carol');
    expect((await t.knows('src/coupon.ts', t.maya, t.theirs)).person?.name).toBe('carol');
  });

  it('is nobody who left the project, and nobody whose changes never reached GitHub', async () => {
    const t = await team();
    const carol = await t.joins('carol');
    const box = await t.computer('box', carol);
    await t.chatOf(carol, box, 'Add a coupon', write('src/cart.ts'));
    await t.chatOf(carol, box, 'Count the coupons', write('src/coupon.ts'));
    expect((await t.knows('src/coupon.ts')).person?.name).toBe('carol');
    const { db } = s.app;
    // What she changed is known, but not that it is on GitHub.
    const pushed =
      'UPDATE run_pushes SET state = ? WHERE state = ? AND chat_id IN (SELECT id FROM chats WHERE owner_id = ?)';
    db.run(pushed, 'failed', 'pushed', carol.as.id);
    expect((await t.knows('src/coupon.ts')).person).toBeNull();
    expect((await t.knows('src/cart.ts')).person?.name).toBe('maya');
    db.run(pushed, 'pushed', 'failed', carol.as.id);
    expect((await t.knows('src/cart.ts')).person?.name).toBe('carol');
    // She is no longer in the project: not named, not asked.
    db.run('DELETE FROM project_access WHERE developer_id = ?', carol.as.id);
    db.run("UPDATE workspace_members SET role = 'member' WHERE developer_id = ?", carol.as.id);
    expect((await t.knows('src/coupon.ts')).person).toBeNull();
    expect((await t.knows('src/cart.ts')).person?.name).toBe('maya');
    await expect(
      t.adam.me.askWhoKnows(t.mine, {
        ...{ as: t.adam.as, path: 'src/coupon.ts', personId: carol.as.id },
        text: 'Why a coupon?',
      }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Nobody') as string });
  });

  it('is told only to the person of the chat', async () => {
    const t = await team();
    const me = `human:${t.adam.as.id}`;
    // A teammate cannot read the chat, so to them there is none. Nor in its person's name.
    await expect(t.knows('src/cart.ts', t.maya, t.mine)).rejects.toMatchObject({ status: 404 });
    await expect(t.maya.me.whoKnows(t.mine, me, 'src/cart.ts')).rejects.toMatchObject({
      status: expect.toBeOneOf([403, 404]) as number,
    });
    const ask = { path: 'src/cart.ts', personId: t.maya.as.id, text: 'Why?' };
    await expect(t.maya.me.askWhoKnows(t.mine, { ...ask, as: t.maya.as })).rejects.toMatchObject({
      status: 404,
    });
    await expect(t.maya.me.askWhoKnows(t.mine, { ...ask, as: t.adam.as })).rejects.toMatchObject({
      status: expect.toBeOneOf([403, 404]) as number,
    });
    const nobody = new YcsClient({ baseUrl: s.url, token: 'ycs_nobody' });
    await expect(nobody.whoKnows(t.mine, me, 'src/cart.ts')).rejects.toMatchObject({ status: 401 });
    await expect(nobody.askWhoKnows(t.mine, { ...ask, as: t.adam.as })).rejects.toMatchObject({
      status: 401,
    });
    expect(await t.maya.me.questions(`human:${t.maya.as.id}`)).toEqual([]);
  });

  it('is asked through their Allow: nothing runs before it, and nothing goes on after it', async () => {
    const t = await team();
    const before = await t.runs();
    const ask = { as: t.adam.as, path: 'src/cart.ts', text: 'Why is the total rounded here?' };
    // Whom he was shown is whom he asks.
    await expect(
      t.adam.me.askWhoKnows(t.mine, { ...ask, personId: t.adam.as.id }),
    ).rejects.toMatchObject({ status: 409 });
    const q = await t.adam.me.askWhoKnows(t.mine, { ...ask, personId: t.maya.as.id });
    expect(q).toMatchObject({
      ...{ state: 'waiting', text: ask.text, fromChatId: t.mine, fromName: 'adam' },
      toOwner: { id: t.maya.as.id, name: 'maya' },
    });
    // No plan of hers is spent: no answer was asked of any AI.
    expect(await t.runs()).toBe(before);
    expect((await t.hers.work()).calls).toEqual([]);
    // He sees that it waits for her; her chat's text is nowhere in his.
    const mine = await t.adam.me.getChat(t.mine);
    expect(mine.entries.at(-1)).toMatchObject({ type: 'question', id: q.id, state: 'waiting' });
    expect(mine.chat.waitsFor).toEqual({ name: 'maya', why: 'question' });
    expect(JSON.stringify(mine)).not.toContain('secret');
    // One question to her at a time from this chat.
    await expect(
      t.adam.me.askWhoKnows(t.mine, { ...ask, personId: t.maya.as.id }),
    ).rejects.toMatchObject({ status: 409 });

    // She is asked, allows it, and her AI answers from the chat that changed the file.
    const [hers] = await t.maya.me.questions(`human:${t.maya.as.id}`);
    expect(hers).toMatchObject({
      id: q.id,
      text: ask.text,
      can: expect.arrayContaining(['allow']) as string[],
    });
    await t.maya.me.allowQuestion(q.id, { as: t.maya.as });
    expect(await t.runs()).toBe(before + 1);
    const ex = await t.hers.work([{ ok: { reply: 'Because of the tax.' } }]);
    expect(ex.calls[0]!.prompt).toContain('Why is the total rounded here?');
    const after = await t.adam.me.getChat(t.mine);
    expect(after.entries.at(-1)).toMatchObject({
      ...{ type: 'reply', received: true, text: 'Because of the tax.' },
      owner: { name: 'maya' },
    });
    // He asked himself, so he reads it himself: his own AI is not started by the answer.
    expect((await t.mac.work()).calls).toEqual([]);
    expect(await t.runs()).toBe(before + 1);
    // With his next message his AI is told what she answered.
    await t.adam.me.sendToChat(t.mine, { as: t.adam.as, text: 'Then keep it' });
    const next = await t.mac.work([{ ok: { reply: 'Kept.' } }]);
    expect(next.calls[0]!.prompt).toContain('Because of the tax.');
  });

  it('stands in the project’s channel as the person’s own question, not as their AI’s', async () => {
    const t = await team();
    const ask = { as: t.adam.as, path: 'src/cart.ts', personId: t.maya.as.id, text: 'Why round?' };
    const q = await t.adam.me.askWhoKnows(t.mine, ask);
    // As she reads it, whose AI is asked.
    const me = `human:${t.maya.as.id}`;
    const channel = (await t.maya.me.channels(me)).projects[0]!.channels[0]!;
    const post = (await t.maya.me.posts(channel.id, { as: me })).posts.find(
      (p) => p.event?.type === 'question' && p.event.question?.id === q.id,
    )!;
    // He wrote it himself: no AI of his asked anything.
    expect(post.author).toMatchObject({ kind: 'person', id: t.adam.as.id, name: 'adam' });
    expect(post.event!.about[0]!.author).toMatchObject({ kind: 'person', name: 'adam' });
    // Whom it is for is still her AI.
    expect(post.event!.about[1]!.author).toMatchObject({ kind: 'ai', owner: { name: 'maya' } });
    expect(post.event!.waits).toEqual({});
  });

  it('is read by who asked, who is asked and the owner, and by nobody else in the project', async () => {
    const t = await team();
    // Adam owns the organization. Carol asks Maya's AI; Dave is in the project and has no part.
    const carol = await t.joins('carol');
    const box = await t.computer('box', carol);
    const dave = await t.joins('dave');
    const his = await t.computer('his', dave);
    const asking = await t.chatOf(carol, box, 'Add a coupon');
    const [ASKED, ANSWERED] = ['ZEBRAQUESTION', 'ZEBRAANSWER'];
    const sent: unknown[] = [];
    s.app.bus.subscribe((e) => sent.push(e));
    const q = await carol.me.askWhoKnows(asking, {
      ...{ as: carol.as, path: 'src/cart.ts', personId: t.maya.as.id },
      text: `Why is the total rounded, ${ASKED}?`,
    });

    type Person = typeof carol;
    const read = (p: Promise<unknown>) =>
      p.then(
        (x) => JSON.stringify(x),
        (e: { status?: number }) => `refused ${e.status}`,
      );
    /** Everything this person can ask the server for, route by route. */
    const routes = async (who: Person): Promise<Record<string, string>> => {
      const me = `human:${who.as.id}`;
      const channels = (await who.me.channels(me)).projects.flatMap((p) => p.channels);
      const posts = (
        await Promise.all(channels.map((c) => who.me.posts(c.id, { as: me })))
      ).flatMap((page) => page.posts);
      const runs = await who.me.listRuns({ project: t.project });
      return {
        channel: JSON.stringify(posts),
        threads: (
          await Promise.all(posts.map((p) => read(who.me.thread(p.channelId, p.id, { as: me }))))
        ).join(),
        found: (
          await Promise.all(
            [ASKED, ANSWERED].flatMap((word) => [
              read(who.me.searchChannels(word)),
              read(who.me.searchChats(word)),
              ...channels.map((c) => read(who.me.posts(c.id, { as: me, q: word }))),
            ]),
          )
        ).join(),
        team: await read(who.me.team()),
        week: await read(who.me.teamWeek()),
        messages: await read(who.me.listMessages({ projectId: t.project })),
        runs: JSON.stringify(runs),
        run: (await Promise.all(runs.map((r) => read(who.me.getRun(r.id))))).join(),
        waiting: await read(who.me.questions(me)),
        chats: [
          await read(who.me.listChats()),
          await read(who.me.getChat(asking)),
          await read(who.me.getChat(t.theirs)),
        ].join(),
      };
    };
    const holding = (all: Record<string, string>, word: string) =>
      Object.keys(all).filter((route) => all[route]!.includes(word));

    // While it waits for her.
    expect(holding(await routes(dave), ASKED)).toEqual([]);
    await t.maya.me.allowQuestion(q.id, { as: t.maya.as });
    await t.hers.work([{ ok: { reply: `Because of the tax, ${ANSWERED}.` } }]);
    expect((await carol.me.getChat(asking)).entries.at(-1)).toMatchObject({
      ...{ type: 'reply', received: true },
      text: `Because of the tax, ${ANSWERED}.`,
    });

    // Answered: nothing of either, by any route, for the one who has no part.
    const daves = await routes(dave);
    expect(holding(daves, ASKED)).toEqual([]);
    expect(holding(daves, ANSWERED)).toEqual([]);
    // Nor in what is sent as it happens, which every member of the project gets.
    expect(JSON.stringify(sent)).not.toMatch(/ZEBRA/);
    // Nor in what his own AI is told about the others' chats.
    await dave.me.startChat({ ...t.place, as: dave.as, agentId: his.id, text: 'Count the carts' });
    const told = (await his.work([{ ok: { reply: 'Counted.' } }])).calls[0]!.prompt;
    expect(told).not.toMatch(/ZEBRA/);
    // He is told that she asked, and whose AI: as for every other thing between chats.
    const me = `human:${dave.as.id}`;
    const channel = (await dave.me.channels(me)).projects[0]!.channels[0]!;
    const post = (await dave.me.posts(channel.id, { as: me })).posts.find(
      (p) => p.event?.type === 'question' && p.author.id === carol.as.id,
    )!;
    expect(post).toMatchObject({
      body: "carol asked maya's AI.",
      author: { kind: 'person', name: 'carol' },
      event: { type: 'question', state: 'answered' },
    });
    expect(post.event!.question).toBeUndefined();
    expect(post.event!.about.map((a) => a.chat)).toEqual([undefined, undefined]);
    expect(post.replies).toBeUndefined();

    // Who asked, whose AI answered, and the owner of the organization read both.
    for (const who of [carol, t.maya, t.adam]) {
      const theirs = await routes(who);
      expect(holding(theirs, ASKED)).toEqual(expect.arrayContaining(['channel', 'team', 'chats']));
      expect(holding(theirs, ANSWERED)).toEqual(expect.arrayContaining(['team', 'chats']));
      expect((await who.me.team()).exchanges!.find((x) => x.id === q.id)).toMatchObject({
        ...{ kind: 'question', state: 'answered', fromName: 'carol' },
        answer: `Because of the tax, ${ANSWERED}.`,
      });
    }
    // The answer stands in the two chats, and not a second time in the channel, for anybody.
    expect(holding(await routes(t.adam), ANSWERED)).not.toContain('threads');
  });

  it('keeps for the project what an AI asked by itself', async () => {
    const t = await team();
    const dave = await t.joins('dave');
    await t.adam.me.sendToChat(t.mine, { as: t.adam.as, text: 'Ask about the cart' });
    await t.mac.work([
      {
        ok: { reply: 'I ask.', questions: [{ chatId: t.theirs, text: 'Is ZEBRAROBOT rounded?' }] },
      },
    ]);
    const me = `human:${dave.as.id}`;
    const channel = (await dave.me.channels(me)).projects[0]!.channels[0]!;
    const posts = (await dave.me.posts(channel.id, { as: me })).posts;
    expect(posts.find((p) => p.event?.type === 'question')).toMatchObject({
      body: 'Is ZEBRAROBOT rounded?',
      event: { question: { text: 'Is ZEBRAROBOT rounded?' } },
    });
    expect(JSON.stringify((await dave.me.team()).exchanges)).toContain('ZEBRAROBOT');
  });

  it('takes out of the channel the answers that stood there before', async () => {
    const t = await team();
    const ask = { as: t.adam.as, path: 'src/cart.ts', personId: t.maya.as.id, text: 'Why round?' };
    const q = await t.adam.me.askWhoKnows(t.mine, ask);
    await t.maya.me.allowQuestion(q.id, { as: t.maya.as });
    await t.hers.work([{ ok: { reply: 'ZEBRAANSWER' } }]);
    // As a server before this wrote it: the answer as a post in the thread of the question.
    const { ctx, db } = s.app;
    const head = db.get<{ id: string }>(
      'SELECT id FROM channel_posts WHERE event_key = ?',
      `question:${q.id}`,
    )!;
    const { message } = sendMessage(ctx, {
      ...{ project: t.project, channel: AUTO_CHANNEL, via: 'system:channel' },
      ...{ as: { kind: 'system', id: 'system' }, kind: 'status_update' },
      ...{ body: 'ZEBRAANSWER', inReplyTo: head.id },
    });
    db.run('UPDATE channel_posts SET event_key = ? WHERE id = ?', `answer:${q.id}`, message.id);
    const carol = await t.joins('carol');
    expect(JSON.stringify(await carol.me.searchChannels('ZEBRAANSWER'))).toContain('ZEBRAANSWER');
    db.raw.exec(MIGRATIONS.at(-1)!);
    expect(await carol.me.searchChannels('ZEBRAANSWER')).toEqual([]);
    expect(db.get('SELECT 1 AS x FROM messages WHERE id = ?', message.id)).toBeUndefined();
    expect(db.get('SELECT 1 AS x FROM channel_posts WHERE id = ?', message.id)).toBeUndefined();
    // The question itself stays where it stood.
    expect(db.get('SELECT 1 AS x FROM channel_posts WHERE id = ?', head.id)).toBeDefined();
  });

  it('says so when that person takes no questions', async () => {
    const t = await team();
    await t.maya.me.updatePersonMemory(t.maya.as.id, { as: t.maya.as, questions: false });
    const ask = { as: t.adam.as, path: 'src/cart.ts', personId: t.maya.as.id, text: 'Why?' };
    await expect(t.adam.me.askWhoKnows(t.mine, ask)).rejects.toMatchObject({
      status: 409,
      message: 'maya takes no questions.',
    });
  });
});
