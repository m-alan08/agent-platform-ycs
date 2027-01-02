/**
 * "Whoever knows this path": the teammate whose chat last had changes on GitHub there, by the
 * server's own records, and a question to their AI that waits for their Allow. The real server,
 * workers and git, with the stand-in for GitHub.
 */
import { describe, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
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
    const carol = await t.joins('carol');
    const me = `human:${carol.as.id}`;
    const channel = (await carol.me.channels(me)).projects[0]!.channels[0]!;
    const post = (await carol.me.posts(channel.id, { as: me })).posts.find(
      (p) => p.event?.type === 'question' && p.event.question?.id === q.id,
    )!;
    // He wrote it himself: no AI of his asked anything.
    expect(post.author).toMatchObject({ kind: 'person', id: t.adam.as.id, name: 'adam' });
    expect(post.event!.about[0]!.author).toMatchObject({ kind: 'person', name: 'adam' });
    // Whom it is for is still her AI.
    expect(post.event!.about[1]!.author).toMatchObject({ kind: 'ai', owner: { name: 'maya' } });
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
