/**
 * Scheduled chats: a person's own message is sent later by the server's clock, once or again and
 * again, as that person and through the same doors as a message they type. On a server with sign-in,
 * with the clock moved by the test.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_SCHEDULES, SCHEDULE_FAILURES } from '../packages/protocol/src';
import { nextTime, runSchedules } from '../packages/backend/src/services/schedules';
import { type ChannelWorld, channelWorld } from './channel-world';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let w: ChannelWorld;
afterEach(() => w?.close());

async function world() {
  w = await channelWorld();
  const fay = w.person('fay', { role: 'owner' });
  const adam = w.person('adam');
  const maya = w.person('maya');
  await w.project(fay, 'shop', adam, maya);
  const claude = await w.bot(adam, 'shop');
  const mayaBot = await w.bot(maya, 'shop');
  /** So long from now, to the minute. */
  const at = (ms: number) =>
    new Date(Math.floor((Date.parse(w.now()) + ms) / MINUTE) * MINUTE).toISOString();
  const tick = () => runSchedules(w.s.app.ctx);
  const mine = async () => (await adam.api.schedules(adam.me)).schedules;
  const chats = async () => (await adam.api.listChats()).filter((c) => c.ownerId === adam.id);
  const schedule = (more: object = {}) =>
    adam.api.createSchedule({
      ...{ as: adam.as, project: 'shop', text: 'Run the nightly checks', at: at(10 * MINUTE) },
      ...more,
    });
  return { fay, adam, maya, claude, mayaBot, at, tick, mine, chats, schedule };
}

describe('the time of day in a time zone', () => {
  const s = (repeat: 'daily' | 'weekdays' | 'weekly') =>
    ({ repeat, at: '2027-03-26T08:00:00.000Z', timeZone: 'Europe/Vienna' }) as const;
  const after = (iso: string) => new Date(iso);

  it('repeats at the same time on the clock, also when the clocks change', () => {
    // Friday 09:00 in Vienna. On Sunday the clocks go forward there.
    expect(nextTime(s('daily'), after('2027-03-26T08:00:00Z'))?.toISOString()).toBe(
      '2027-03-27T08:00:00.000Z',
    );
    expect(nextTime(s('daily'), after('2027-03-27T08:00:00Z'))?.toISOString()).toBe(
      '2027-03-28T07:00:00.000Z',
    );
    expect(nextTime(s('weekdays'), after('2027-03-26T08:00:00Z'))?.toISOString()).toBe(
      '2027-03-29T07:00:00.000Z',
    );
    expect(nextTime(s('weekly'), after('2027-03-26T08:00:00Z'))?.toISOString()).toBe(
      '2027-04-02T07:00:00.000Z',
    );
    expect(nextTime({ ...s('daily'), repeat: 'once' }, after('2027-03-26T08:00:00Z'))).toBeNull();
  });
});

describe('a message that is sent once, later', () => {
  it('starts a chat of its person at its time, not before, and is over with its answer', async () => {
    const x = await world();
    const made = await x.schedule();
    expect(made).toMatchObject({ repeat: 'once', nextAt: x.at(10 * MINUTE), failures: 0 });
    x.tick();
    expect(await x.chats()).toEqual([]);

    w.advance(11 * MINUTE);
    x.tick();
    const [chat] = await x.chats();
    expect(chat).toMatchObject({ ownerId: x.adam.id, title: 'Run the nightly checks' });
    expect(chat!.status).toMatchObject({ state: 'queued', agentId: x.claude.agent.id });
    // Its computer is off: the chat waits as any chat does, and the list says so.
    expect(await x.mine()).toMatchObject([
      { id: made.id, nextAt: null, pending: { chatId: chat!.id, offline: true } },
    ]);
    // Another turn of the clock sends nothing more.
    x.tick();
    expect(await x.chats()).toHaveLength(1);

    expect(await w.answer(x.claude)).toMatchObject({
      prompt: expect.stringContaining('Person: Run the nightly checks'),
    });
    // Answered: the list does not keep it as if it were still to be sent until the clock turns.
    expect(await x.mine()).toEqual([]);
    x.tick();
    expect(await x.mine()).toEqual([]);
    expect(await x.chats()).toHaveLength(1);
  });

  it('in one of their chats it is sent as their next message there', async () => {
    const x = await world();
    const chat = await w.chat(x.adam, x.claude, 'shop', 'Hello');
    await w.answer(x.claude);
    const made = await x.adam.api.createSchedule({
      ...{ as: x.adam.as, chatId: chat.id, text: 'And the summary please', at: x.at(HOUR) },
    });
    expect(made).toMatchObject({ chatId: chat.id, chatTitle: 'Hello' });
    w.advance(HOUR + MINUTE);
    x.tick();
    const d = await x.adam.api.getChat(chat.id);
    expect(d.entries.filter((e) => e.type === 'message').map((e) => e.text)).toEqual([
      'Hello',
      'And the summary please',
    ]);
    expect(await x.chats()).toHaveLength(1);
  });
});

describe('a message that is sent again and again', () => {
  it('goes out every day at its time, each time as a new chat', async () => {
    const x = await world();
    const made = await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    const first = Date.parse(made.at);
    w.advance(11 * MINUTE);
    x.tick();
    expect(await x.chats()).toHaveLength(1);
    expect((await x.mine())[0]!.nextAt).toBe(new Date(first + DAY).toISOString());
    await w.answer(x.claude);

    w.advance(DAY);
    x.tick();
    expect(await x.chats()).toHaveLength(2);
    expect((await x.mine())[0]).toMatchObject({
      nextAt: new Date(first + 2 * DAY).toISOString(),
      failures: 0,
    });
  });

  it('is not sent while it is paused, and goes on from then when it runs again', async () => {
    const x = await world();
    const made = await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    const paused = await x.adam.api.updateSchedule(made.id, { as: x.adam.as, paused: true });
    expect(paused).toMatchObject({ paused: true, nextAt: null });
    w.advance(2 * DAY);
    x.tick();
    expect(await x.chats()).toEqual([]);

    const again = await x.adam.api.updateSchedule(made.id, { as: x.adam.as, paused: false });
    expect(again.paused).toBeUndefined();
    // What was missed is not made up for.
    expect(Date.parse(again.nextAt!)).toBeGreaterThan(Date.parse(w.now()));
    x.tick();
    expect(await x.chats()).toEqual([]);
    w.advance(11 * MINUTE);
    x.tick();
    expect(await x.chats()).toHaveLength(1);
  });

  it('a time that the server missed by more than an hour is left out, not made up for', async () => {
    const x = await world();
    const made = await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    w.advance(5 * HOUR);
    x.tick();
    expect(await x.chats()).toEqual([]);
    expect(await x.mine()).toMatchObject([
      { failures: 0, nextAt: new Date(Date.parse(made.at) + DAY).toISOString() },
    ]);
  });

  it('does not pile up: while one send has no answer, the next time is passed over', async () => {
    const x = await world();
    await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    w.advance(11 * MINUTE);
    x.tick();
    expect(await x.chats()).toHaveLength(1);
    // The computer stays off for three days.
    for (let day = 0; day < 3; day++) {
      w.advance(DAY);
      x.tick();
    }
    expect(await x.chats()).toHaveLength(1);
    const [s] = await x.mine();
    expect(s).toMatchObject({ failures: 0, pending: { offline: true } });
    expect(s!.stopped).toBeUndefined();
    expect(Date.parse(s!.nextAt!)).toBeGreaterThan(Date.parse(w.now()));

    await w.answer(x.claude);
    w.advance(DAY);
    x.tick();
    expect(await x.chats()).toHaveLength(2);
  });

  it(`stops after ${SCHEDULE_FAILURES} times in a row without an AI with room, and says why`, async () => {
    const x = await world();
    const made = await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    await x.adam.api.reportUsage(x.claude.agent.id, {
      ...{ limited: true, resetsAt: x.at(30 * DAY), source: 'observed' },
    });
    w.advance(11 * MINUTE);
    x.tick();
    expect(await x.mine()).toMatchObject([
      { failures: 1, last: { reason: 'None of your AIs had room under its limit.' } },
    ]);
    w.advance(DAY);
    x.tick();
    expect((await x.mine())[0]).toMatchObject({ failures: 2 });
    expect((await x.mine())[0]!.stopped).toBeUndefined();
    w.advance(DAY);
    x.tick();
    expect(await x.mine()).toMatchObject([
      { id: made.id, failures: 3, stopped: true, nextAt: null },
    ]);
    // Nothing was begun, and nothing more is tried.
    w.advance(5 * DAY);
    x.tick();
    expect(await x.chats()).toEqual([]);

    // Its person starts it again: counted anew.
    const again = await x.adam.api.updateSchedule(made.id, { as: x.adam.as, paused: false });
    expect(again).toMatchObject({ failures: 0 });
    expect(again.stopped).toBeUndefined();
    expect(again.nextAt).not.toBeNull();
  });

  it('one good send between two bad ones starts the count again', async () => {
    const x = await world();
    await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    const limited = (until: number) =>
      x.adam.api.reportUsage(x.claude.agent.id, {
        ...{ limited: true, resetsAt: x.at(until), source: 'observed' },
      });
    await limited(12 * HOUR);
    w.advance(11 * MINUTE);
    x.tick();
    expect((await x.mine())[0]).toMatchObject({ failures: 1 });
    w.advance(DAY); // the limit is over
    x.tick();
    expect(await x.chats()).toHaveLength(1);
    await w.answer(x.claude);
    w.advance(DAY);
    x.tick();
    expect((await x.mine())[0]).toMatchObject({ failures: 0 });
    expect(await x.chats()).toHaveLength(2);
  });
});

describe('whose schedules they are, and what holds for them', () => {
  it('a teammate, the founder and a stranger neither see nor change them', async () => {
    const x = await world();
    const made = await x.schedule({ repeat: 'daily' });
    const other = w.org('other');
    const eve = w.person('eve', { workspaceId: other });
    for (const who of [x.maya, x.fay, eve]) {
      expect((await who.api.schedules(who.me)).schedules).toEqual([]);
      await expect(who.api.schedules(x.adam.me)).rejects.toMatchObject({ status: 403 });
      await expect(
        who.api.updateSchedule(made.id, { as: who.as, paused: true }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(who.api.deleteSchedule(made.id, who.me)).rejects.toMatchObject({ status: 404 });
      await expect(
        who.api.updateSchedule(made.id, { as: x.adam.as, paused: true }),
      ).rejects.toMatchObject({ status: 403 });
    }
    // Nobody schedules in somebody else's name, or in somebody else's chat.
    await expect(
      x.maya.api.createSchedule({
        ...{ as: x.adam.as, project: 'shop', text: 'Hi', at: x.at(HOUR) },
      }),
    ).rejects.toMatchObject({ status: 403 });
    const his = await w.chat(x.adam, x.claude, 'shop', 'Private');
    await expect(
      x.maya.api.createSchedule({ as: x.maya.as, chatId: his.id, text: 'Hi', at: x.at(HOUR) }),
    ).rejects.toMatchObject({ status: 403 });
    // Nor with an AI of somebody else.
    await expect(x.schedule({ agentId: x.mayaBot.agent.id })).rejects.toMatchObject({
      status: expect.toBeOneOf([400, 404]),
    });
    expect(await x.mine()).toMatchObject([{ id: made.id }]);
    expect((await x.mine())[0]!.paused).toBeUndefined();

    await x.adam.api.deleteSchedule(made.id, x.adam.me);
    expect(await x.mine()).toEqual([]);
  });

  it("the owner's rules hold when the time comes: an AI that is not allowed starts nothing", async () => {
    const x = await world();
    await x.schedule();
    await x.fay.api.setProjectRules('shop', { as: x.fay.as, blockedMakers: ['claude'] });
    w.advance(11 * MINUTE);
    x.tick();
    expect(await x.chats()).toEqual([]);
    const [s] = await x.mine();
    expect(s).toMatchObject({ stopped: true, failures: 1, nextAt: null });
    expect(s!.last!.reason).toMatch(/owner/i);
    // And none is scheduled with it by name.
    await expect(x.schedule({ agentId: x.claude.agent.id })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('somebody who left the project sends nothing any more', async () => {
    const x = await world();
    const { id } = (await x.adam.api.listProjects()).find((p) => p.slug === 'shop')!;
    await x.schedule({ repeat: 'daily', timeZone: 'UTC' });
    w.db.run('DELETE FROM project_access WHERE project_id = ? AND developer_id = ?', id, x.adam.id);
    w.advance(11 * MINUTE);
    x.tick();
    expect(w.db.all('SELECT id FROM chats WHERE owner_id = ?', x.adam.id)).toEqual([]);
    expect(
      w.db.get<{ n: number }>(`SELECT json_extract(doc, '$.failures') AS n FROM chat_schedules`),
    ).toEqual({ n: 1 });
  });

  it(`refuses more than ${MAX_SCHEDULES}, a time that has passed and a time zone nobody knows`, async () => {
    const x = await world();
    await expect(x.schedule({ at: x.at(-HOUR) })).rejects.toMatchObject({ status: 400 });
    await expect(x.schedule({ timeZone: 'Mars/Olympus' })).rejects.toMatchObject({ status: 400 });
    await expect(x.schedule({ text: '' })).rejects.toMatchObject({ status: 400 });
    for (let i = 0; i < MAX_SCHEDULES; i++) await x.schedule({ repeat: 'weekly' });
    await expect(x.schedule()).rejects.toMatchObject({ status: 409 });
    expect(await x.mine()).toHaveLength(MAX_SCHEDULES);
  });
});
