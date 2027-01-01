/**
 * (1.30.0) A person gives a chat's work to a teammate: the teammate takes it into a chat of their own,
 * or dismisses it, and the first chat stays private.
 */
import { afterEach, expect, it } from 'vitest';
import { channelWorld } from './channel-world';

let w: Awaited<ReturnType<typeof channelWorld>>;
afterEach(async () => {
  await w?.close();
});

async function world() {
  w = await channelWorld();
  const fay = w.person('fay', { role: 'owner' });
  const ann = w.person('ann');
  const bob = w.person('bob');
  const eve = w.person('eve'); // in the organization, not in this project
  await w.project(fay, 'open', ann, bob);
  await w.project(fay, 'other', eve);
  const annBot = await w.bot(ann, 'open');
  const bobBot = await w.bot(bob, 'open', { key: 'b' });
  const chat = await w.chat(ann, annBot, 'open', 'Fix the checkout total');
  await w.answer(annBot, { ok: {} } as never);
  return { fay, ann, bob, eve, annBot, bobBot, chat };
}

it('goes to the teammate, who takes it into a chat of their own', async () => {
  const { ann, bob, chat } = await world();
  const given = await ann.api.handOverChat(chat.id, {
    as: ann.as,
    to: bob.id,
    note: 'Rounding is done, tax is left.',
  });
  expect(given).toMatchObject({ state: 'waiting', title: 'Fix the checkout total', branch: null });
  expect(given.chatId).toBeUndefined();
  // Twice is once.
  await expect(ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id })).rejects.toThrow(
    /have not decided/,
  );

  const waiting = await bob.api.handovers(`human:${bob.id}`);
  expect(waiting.map((h) => h.id)).toEqual([given.id]);
  expect(waiting[0]).toMatchObject({
    from: { id: ann.id },
    note: 'Rounding is done, tax is left.',
  });

  const taken = await bob.api.takeHandover(given.id, { as: bob.as });
  expect(taken.state).toBe('taken');
  const mine = await bob.api.getChat(taken.chatId!);
  expect(mine.chat.ownerId).toBe(bob.id);
  const first = mine.entries.find((e) => e.type === 'message')!;
  expect(first.text).toContain('hands this work over to me: “Fix the checkout total”');
  expect(first.text).toContain('Rounding is done, tax is left.');
  expect(first.text).toContain('Fix the checkout total'); // how the first chat ended
  // A second click starts no second chat.
  expect((await bob.api.takeHandover(given.id, { as: bob.as })).chatId).toBe(taken.chatId);
  expect(await bob.api.handovers(`human:${bob.id}`)).toEqual([]);
  // The first chat is still only its person's.
  await expect(bob.api.getChat(chat.id)).rejects.toThrow();
});

it('can be dismissed, and then given again', async () => {
  const { ann, bob, chat } = await world();
  const given = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  expect((await bob.api.dismissHandover(given.id, { as: bob.as })).state).toBe('dismissed');
  expect(await bob.api.handovers(`human:${bob.id}`)).toEqual([]);
  await expect(bob.api.takeHandover(given.id, { as: bob.as })).rejects.toThrow(/over/);
  expect((await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id })).state).toBe('waiting');
});

it('is only the chat’s person’s to give, only to somebody in the project, and only the taker’s to decide', async () => {
  const { fay, ann, bob, eve, chat } = await world();
  // Not a teammate, not even the founder, who can read it.
  await expect(bob.api.handOverChat(chat.id, { as: bob.as, to: fay.id })).rejects.toThrow();
  await expect(fay.api.handOverChat(chat.id, { as: fay.as, to: bob.id })).rejects.toThrow(
    /only the person whose chat/,
  );
  await expect(ann.api.handOverChat(chat.id, { as: ann.as, to: ann.id })).rejects.toThrow(
    /yours already/,
  );
  await expect(ann.api.handOverChat(chat.id, { as: ann.as, to: eve.id })).rejects.toThrow();
  const given = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  // Nobody else sees it or decides it: not the giver, not the founder.
  expect(await ann.api.handovers(`human:${ann.id}`)).toEqual([]);
  expect(await fay.api.handovers(`human:${fay.id}`)).toEqual([]);
  await expect(ann.api.takeHandover(given.id, { as: ann.as })).rejects.toThrow();
  await expect(fay.api.dismissHandover(given.id, { as: fay.as })).rejects.toThrow();
  expect((await bob.api.handovers(`human:${bob.id}`)).length).toBe(1);
});

// --- a preview, a receipt and "waiting on a teammate"

const firstOf = async (
  p: { api: { getChat: (id: string) => Promise<{ entries: unknown[] }> } },
  id: string,
) =>
  ((await p.api.getChat(id)).entries as Array<{ type: string; text: string }>).find(
    (e) => e.type === 'message',
  )!.text;

it('shows its giver what goes over, and that is what goes over', async () => {
  const { ann, bob, chat } = await world();
  const preview = await ann.api.handoverPreview(chat.id, ann.me);
  expect(preview).toMatchObject({ title: 'Fix the checkout total', branch: null });
  expect(preview.said).toContain('Fix the checkout total');
  const given = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  const taken = await bob.api.takeHandover(given.id, { as: bob.as });
  const text = await firstOf(bob, taken.chatId!);
  expect(text.endsWith(`This is how ann's chat ended:\n\n${preview.said}`)).toBe(true);
});

it('sends what its giver made of it: shortened, with what did not work, or without the chat', async () => {
  const { ann, bob, chat } = await world();
  const given = await ann.api.handOverChat(chat.id, {
    as: ann.as,
    to: bob.id,
    said: 'Only this line.',
    tried: 'Rounding in the browser\nA second tax table',
  });
  const taken = await bob.api.takeHandover(given.id, { as: bob.as });
  const text = await firstOf(bob, taken.chatId!);
  expect(text.endsWith("This is how ann's chat ended:\n\nOnly this line.")).toBe(true);
  expect(text).toContain(
    'ann says this was tried and did not work:\nRounding in the browser\nA second tax table',
  );
  expect(text).not.toContain((await ann.api.handoverPreview(chat.id, ann.me)).said);

  // None of the chat at all.
  const bare = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id, said: '' });
  const second = await firstOf(bob, (await bob.api.takeHandover(bare.id, { as: bob.as })).chatId!);
  expect(second.endsWith('ann sent nothing of their chat along.')).toBe(true);

  // Too long, or with something that looks like a secret: its giver is told, nothing is sent.
  await expect(
    ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id, said: 'x'.repeat(6001) }),
  ).rejects.toThrow();
  const key = `AKIA${'ABCDEFGHIJKLMNOP'}`;
  for (const more of [{ said: `key ${key}` }, { tried: `key ${key}` }, { note: `key ${key}` }])
    await expect(
      ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id, ...more }),
    ).rejects.toMatchObject({ code: 'secret_detected' });
  expect(await bob.api.handovers(bob.me)).toEqual([]);
});

it('keeps the preview and what was given from a chat to its own person', async () => {
  const { fay, ann, bob, eve, chat } = await world();
  const given = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  for (const other of [bob, eve, fay]) {
    // As themselves, and under the giver's name.
    await expect(other.api.handoverPreview(chat.id, other.me)).rejects.toThrow();
    await expect(other.api.handoverPreview(chat.id, ann.me)).rejects.toThrow();
    await expect(other.api.handoversFrom(chat.id, other.me)).rejects.toThrow();
    await expect(other.api.handoversFrom(chat.id, ann.me)).rejects.toThrow();
  }
  // Nobody but the giver takes it back: not the taker, not the founder.
  for (const other of [bob, eve, fay])
    await expect(other.api.takeBackHandover(given.id, { as: other.as })).rejects.toThrow();
  expect((await bob.api.handovers(bob.me)).length).toBe(1);
});

it('tells its giver what became of it, and never where it went', async () => {
  const { ann, bob, chat } = await world();
  const mine = async () => (await ann.api.listChats()).find((c) => c.id === chat.id)!;
  expect((await mine()).waitsFor).toBeUndefined();
  const first = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  expect(await ann.api.handoversFrom(chat.id, ann.me)).toMatchObject([
    { id: first.id, state: 'waiting', to: { id: bob.id } },
  ]);
  expect((await mine()).waitsFor).toEqual({ name: 'bob', why: 'handover' });
  // The teammate is not told that somebody waits for them on a chat they cannot read.
  expect((await bob.api.listChats()).find((c) => c.id === chat.id)?.waitsFor).toBeUndefined();

  await bob.api.dismissHandover(first.id, { as: bob.as });
  expect((await ann.api.handoversFrom(chat.id, ann.me))[0]).toMatchObject({ state: 'dismissed' });
  expect((await ann.api.handoversFrom(chat.id, ann.me))[0]!.decidedAt).toBeTruthy();
  expect((await mine()).waitsFor).toBeUndefined();

  const second = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  const taken = await bob.api.takeHandover(second.id, { as: bob.as });
  const told = await ann.api.handoversFrom(chat.id, ann.me);
  expect(told.map((h) => h.state)).toEqual(['taken', 'dismissed']);
  expect(JSON.stringify(told)).not.toContain(taken.chatId!);
  expect((await mine()).waitsFor).toBeUndefined();
  await expect(ann.api.takeBackHandover(second.id, { as: ann.as })).rejects.toThrow(/took it/);
});

it('can be taken back while it waits', async () => {
  const { ann, bob, chat } = await world();
  const given = await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
  const back = await ann.api.takeBackHandover(given.id, { as: ann.as });
  expect(back.state).toBe('withdrawn');
  expect(back.chatId).toBeUndefined();
  expect(await bob.api.handovers(bob.me)).toEqual([]);
  await expect(bob.api.takeHandover(given.id, { as: bob.as })).rejects.toThrow(/over/);
  expect((await bob.api.dismissHandover(given.id, { as: bob.as })).state).toBe('withdrawn');
  expect((await ann.api.listChats()).find((c) => c.id === chat.id)!.waitsFor).toBeUndefined();
  // Twice is once, and it can be given again.
  expect((await ann.api.takeBackHandover(given.id, { as: ann.as })).state).toBe('withdrawn');
  expect((await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id })).state).toBe('waiting');
});
