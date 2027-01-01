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
