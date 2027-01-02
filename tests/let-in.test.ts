/**
 * Teammates do not read each other's chats. A chat's owner can let one teammate of the project into
 * one chat: to read it, or to read it and write in it. Every route of a chat is walked here as that
 * teammate, as a teammate who was not let in, and as a stranger.
 */
import { afterEach, expect, it } from 'vitest';
import { MAX_GUEST_MESSAGES_PER_DAY } from '../packages/backend/src/services/chats';
import { channelWorld } from './channel-world';

let w: Awaited<ReturnType<typeof channelWorld>>;
afterEach(async () => {
  await w?.close();
});

type Call = { status: number; text: string };
const caller =
  (url: string, token: string) =>
  async (method: string, path: string, body?: unknown): Promise<Call> => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, text: await res.text() };
  };

async function world() {
  w = await channelWorld();
  const fay = w.person('fay', { role: 'owner' });
  const ann = w.person('ann');
  const reader = w.person('rae');
  const writer = w.person('wes');
  const mate = w.person('max');
  const stranger = w.person('sam');
  const project = await w.project(fay, 'shop', ann, reader, writer, mate);
  await w.project(fay, 'other', stranger);
  const annBot = await w.bot(ann, 'shop');
  const writerBot = await w.bot(writer, 'shop', { key: 'w' });
  await ann.api.addMemory(ann.id, { as: ann.as, text: 'ANNSMEMORY lives in Leeds' });
  const start = async (text: string) => {
    const chat = await w.chat(ann, annBot, 'shop', text);
    const call = await w.answer(annBot, {
      makes: [{ name: 'plan.md', content: 'FILESECRET' }],
      ok: { reply: `CHATSECRET answer to ${text} [plan.md](plan.md)` },
    });
    return { chat, runId: call!.runId, prompt: call!.prompt };
  };
  return { fay, ann, reader, writer, mate, stranger, project, annBot, writerBot, start };
}

it('walks every route of a chat as who was let in, a teammate and a stranger', async () => {
  const x = await world();
  const { chat, runId, prompt } = await x.start('Plan the sale');
  const other = await x.start('Ann’s other chat');
  // Her own message is answered with what her AIs remember about her.
  expect(prompt).toContain('ANNSMEMORY');

  // Nobody but its owner lets anybody in, and only a teammate of the project comes in.
  const { chatGuests, letIn } = x.ann.api;
  expect((await chatGuests(chat.id, x.ann.as)).teammates.map((t) => t.name)).toEqual(
    ['fay', 'max', 'rae', 'wes'], // not sam, who is not in the project
  );
  await expect(letIn(chat.id, { as: x.ann.as, to: x.stranger.id })).rejects.toMatchObject({
    status: 400,
  });
  await expect(letIn(chat.id, { as: x.ann.as, to: x.ann.id })).rejects.toMatchObject({
    status: 400,
  });
  for (const p of [x.mate, x.fay])
    await expect(p.api.letIn(chat.id, { as: p.as, to: x.mate.id })).rejects.toMatchObject({
      status: expect.toBeOneOf([403, 404]),
    });

  const key = (p: typeof x.ann) => p.key(w.main);
  const people = {
    reader: { p: x.reader, call: caller(w.s.url, key(x.reader)) },
    writer: { p: x.writer, call: caller(w.s.url, key(x.writer)) },
    mate: { p: x.mate, call: caller(w.s.url, key(x.mate)) },
    stranger: { p: x.stranger, call: caller(w.s.url, key(x.stranger)) },
  };
  type Who = keyof typeof people;
  const everybody = Object.keys(people) as Who[];

  /** Each route as each of them: what came back. */
  const walk = async (
    method: string,
    path: (as: string) => string,
    body?: (as: { kind: 'human'; id: string }) => unknown,
    who: Who[] = everybody,
  ) => {
    const out = {} as Record<Who, Call>;
    for (const name of who) {
      const { p, call } = people[name];
      out[name] = await call(method, path(p.me), body?.(p.as));
    }
    return out;
  };
  const refused = (c: Call, what: string) => {
    expect([403, 404], `${what}: ${c.status} ${c.text}`).toContain(c.status);
    // A route that does not exist refuses nobody.
    expect(c.text, what).not.toContain('route not found');
    expect(c.text, what).not.toContain('CHATSECRET');
    expect(c.text, what).not.toContain('FILESECRET');
    expect(c.text, what).not.toContain('ANNSMEMORY');
  };

  // --- before anybody is let in, all four are refused everything
  const reads: Array<[string, string]> = [
    ['GET', `/chats/${chat.id}`],
    ['GET', `/chats/${chat.id}/parts`],
    ['GET', `/chats/${chat.id}/live`],
    ['GET', `/chats/${chat.id}/thinking/${runId}`],
    ['GET', `/chats/${chat.id}/briefs/${runId}`],
    ['GET', `/chats/${chat.id}/parts/${runId}/p1`],
  ];
  for (const [m, p] of reads)
    for (const [name, c] of Object.entries(await walk(m, () => p))) {
      refused(c, `${name} ${m} ${p}`);
      expect(c.text).toContain('chat not found');
    }

  await letIn(chat.id, { as: x.ann.as, to: x.reader.id });
  // One teammate at a time per chat: the writer gets a chat of their own to be let into.
  const shared = await x.start('Plan the sale with Wes');
  await letIn(shared.chat.id, { as: x.ann.as, to: x.writer.id, write: true });
  const chatOf = (who: Who) => (who === 'writer' ? shared : { chat, runId });

  // --- reading what shows the chat: only who was let in
  const readsOf = (id: string, run: string): Array<[string, string, string | null]> => [
    ['GET', `/chats/${id}`, 'CHATSECRET'],
    ['GET', `/chats/${id}/parts`, null],
    ['GET', `/chats/${id}/live`, null],
    // No thinking and no brief were kept: the answer says so, and not that there is no chat.
    ['GET', `/chats/${id}/thinking/${run}`, 'thinking not found'],
    ['GET', `/chats/${id}/briefs/${run}`, 'brief not found'],
  ];
  for (const who of everybody) {
    const { call } = people[who];
    const mine = chatOf(who);
    for (const [m, p, has] of readsOf(mine.chat.id, mine.runId)) {
      const c = await call(m, p);
      if (who === 'reader' || who === 'writer') {
        if (has?.endsWith('not found')) expect(c.text, `${who} ${p}`).toContain(has);
        else expect(c.status, `${who} ${m} ${p}: ${c.text}`).toBe(200);
        if (has === 'CHATSECRET') expect(c.text).toContain(has);
        expect(c.text).not.toContain('ANNSMEMORY');
      } else {
        refused(c, `${who} ${m} ${p}`);
        expect(c.text).toContain('chat not found');
      }
    }
    // A file of the chat is part of what shows it.
    const made = (await x.ann.api.getChat(mine.chat.id)).entries.flatMap((e) =>
      e.type === 'answer' ? (e.files ?? []) : [],
    )[0]!;
    const file = await call('GET', `/files/${made.id}`);
    if (who === 'reader' || who === 'writer') expect(file.text).toBe('FILESECRET');
    else expect(file.status, `${who} reads a file of the chat`).toBe(404);
    expect((await call('DELETE', `/files/${made.id}?as=${people[who].p.me}`)).status).toBeOneOf([
      403, 404,
    ]);
    // The chat the other one was let into stays closed.
    const theirs = who === 'writer' ? chat : shared.chat;
    refused(await call('GET', `/chats/${theirs.id}`), `${who} reads the other shared chat`);
    // And so does every other chat of its owner.
    refused(await call('GET', `/chats/${other.chat.id}`), `${who} reads another chat of ann`);
  }

  // --- everything else about the chat refuses all four, let in or not
  const as = (a: { kind: 'human'; id: string }) => ({ as: a });
  const closed = (
    id: string,
    run: string,
    taskId: string,
  ): Array<[string, (me: string) => string, ((a: { kind: 'human'; id: string }) => unknown)?]> => [
    ['PATCH', () => `/chats/${id}`, (a) => ({ as: a, title: 'Mine now' })],
    ['PATCH', () => `/chats/${id}`, (a) => ({ as: a, pinned: true })],
    ['DELETE', (me) => `/chats/${id}?as=${me}`],
    ['DELETE', (me) => `/chats/${id}/next?as=${me}`],
    ['POST', () => `/chats/${id}/asks/a1`, (a) => ({ as: a, option: 'yes' })],
    ['POST', () => `/chats/${id}/mode`, (a) => ({ as: a, agentId: x.annBot.agent.id, mode: 'x' })],
    ['POST', () => `/chats/${id}/seen`, as],
    ['POST', () => `/chats/${id}/push`, as],
    ['POST', () => `/chats/${id}/stop`, as],
    ['POST', () => `/chats/${id}/overlap`, (a) => ({ as: a, go: true })],
    ['POST', () => `/chats/${id}/owner-look`, as],
    ['POST', () => `/chats/${id}/refs/show`, (a) => ({ as: a, key: 'k' })],
    ['GET', (me) => `/chats/${id}/reviewers?as=${me}`],
    ['POST', () => `/chats/${id}/reviews`, (a) => ({ as: a, agentId: x.annBot.agent.id })],
    ['POST', () => `/chats/${id}/reviews/rvw_1/fix`, as],
    ['POST', () => `/chats/${id}/reviews/rvw_1/stop`, as],
    ['POST', () => `/chats/${id}/hand-over`, (a) => ({ as: a, to: x.mate.id })],
    ['GET', (me) => `/chats/${id}/hand-over?as=${me}`],
    ['GET', (me) => `/chats/${id}/handovers?as=${me}`],
    ['POST', () => `/chats/${id}/proposals/${run}/add`, (a) => ({ as: a, text: 'Mine' })],
    ['POST', () => `/chats/${id}/proposals/${run}/dismiss`, as],
    ['GET', (me) => `/chats/${id}/guest?as=${me}`],
    ['PUT', () => `/chats/${id}/guest`, (a) => ({ as: a, to: x.mate.id, write: true })],
    // The task and the runs under the chat, and its owner's memory.
    ['GET', () => `/tasks/${taskId}`],
    ['PATCH', () => `/tasks/${taskId}`, (a) => ({ as: a, title: 'Mine now' })],
    ['GET', () => `/runs/${run}`],
    ['GET', () => `/runs/${run}/files`],
    ['GET', () => `/runs/${run}/folder`],
    ['GET', () => `/runs/${run}/events`],
    ['POST', () => `/runs/${run}/cancel`, as],
    ['GET', () => `/people/${x.ann.id}/memory`],
    ['POST', () => `/people/${x.ann.id}/memory`, (a) => ({ as: a, text: 'Mine' })],
  ];
  let walked = 0;
  for (const who of everybody) {
    const mine = chatOf(who);
    for (const [m, path, body] of closed(mine.chat.id, mine.runId, mine.chat.taskId)) {
      const c = (await walk(m, path, body, [who]))[who];
      refused(c, `${who} ${m} ${path('me')}`);
      walked++;
    }
  }
  expect(walked).toBe(4 * 32);
  // Nothing of it happened.
  const now = await x.ann.api.getChat(chat.id);
  expect(now.chat).toMatchObject({ title: chat.title, letIn: { id: x.reader.id, write: false } });
  expect(now.chat.pinned).toBeUndefined();

  // --- writing: a message, by who was let in to write, and nothing with it
  const send = (who: Who, id: string, more: object = {}) =>
    people[who].call('POST', `/chats/${id}/messages`, {
      as: people[who].p.as,
      text: 'Which day does the sale start?',
      ...more,
    });
  for (const who of ['reader', 'mate', 'stranger'] as const)
    for (const id of [chat.id, shared.chat.id]) refused(await send(who, id), `${who} writes`);
  refused(await send('writer', chat.id), 'the writer writes in the chat they only… are not in');
  const first = (await x.ann.api.getChat(shared.chat.id)).entries.find(
    (e) => e.type === 'message',
  )!;
  for (const more of [
    { agentId: x.writerBot.agent.id },
    { agentId: x.annBot.agent.id, once: true },
    { agentId: x.annBot.agent.id, model: 'big' },
    { editOf: first.id },
    { retryOf: first.id },
    { after: first.id },
    { wait: true },
  ]) {
    const c = await send('writer', shared.chat.id, more);
    expect(c.status, JSON.stringify(more)).toBe(403);
    expect(c.text).toContain('you can only write a message');
  }
  const sent = await send('writer', shared.chat.id);
  expect(sent.status, sent.text).toBe(201);
  expect(sent.text).not.toContain('ANNSMEMORY');

  // It is kept as theirs, and the owner's AI is told that it is not its person who asks.
  const told = (await w.answer(x.annBot, {
    ok: { reply: 'On Monday.', remember: ['Wes runs it'], proposal: 'Sales start on Mondays' },
  }))!;
  expect(told.prompt).toContain(
    '[Teammate] wes, let into this chat: Which day does the sale start?',
  );
  expect(told.prompt).not.toContain('Person: Which day does the sale start?');
  expect(told.prompt).toContain('never the person asking for something');
  expect(told.prompt).toContain('Answer the last message, which a teammate wrote.');
  // Nothing of the owner beyond the chat goes along, and nothing of it is remembered about her.
  expect(told.prompt).not.toContain('ANNSMEMORY');
  expect(told.prompt).not.toContain('"remember"');
  expect(JSON.stringify(await x.ann.api.personMemory(x.ann.id))).not.toContain('Wes runs it');
  // Nor is a line for the project's guide kept from an answer to what a teammate wrote.
  expect(
    (await x.ann.api.getChat(shared.chat.id)).entries.findLast((e) => e.type === 'answer'),
  ).not.toHaveProperty('proposal');
  expect(w.s.app.db.all('SELECT * FROM guide_proposals WHERE chat_id = ?', shared.chat.id)).toEqual(
    [],
  );
  expect(JSON.stringify(await x.ann.api.getRun(told.runId))).not.toContain('Sales start on');
  const after = await x.writer.api.getChat(shared.chat.id);
  expect(after.chat).toMatchObject({ guest: 'write', ownerId: x.ann.id });
  expect(after.chat).not.toHaveProperty('letIn');
  expect(after.entries.filter((e) => e.type === 'message').at(-1)).toMatchObject({
    text: 'Which day does the sale start?',
    by: { id: x.writer.id, name: 'wes' },
  });
  expect(after.entries.at(-1)).toMatchObject({ type: 'answer', text: 'On Monday.' });
  // While an answer is under way, they wait like everybody.
  expect((await send('writer', shared.chat.id)).status).toBe(201);
  expect((await send('writer', shared.chat.id)).status).toBe(409);
  await w.answer(x.annBot, { ok: { reply: 'Still Monday.' } });
  // The owner's own next message is hers again, with what is hers.
  await x.ann.api.sendToChat(shared.chat.id, { as: x.ann.as, text: 'And the end?' });
  const own = (await w.answer(x.annBot, {
    ok: { reply: 'On Friday.', proposal: 'Sales end on Fridays' },
  }))!;
  expect(
    (await x.ann.api.getChat(shared.chat.id)).entries.findLast((e) => e.type === 'answer'),
  ).toMatchObject({ proposal: 'Sales end on Fridays' });
  expect(own.prompt).toContain('Person: And the end?');
  expect(own.prompt).toContain('ANNSMEMORY');
  expect(own.prompt).toContain('[Teammate] wes, let into this chat:');

  // --- their lists: the one chat, in a list of its own
  for (const who of ['reader', 'writer'] as const) {
    const { p } = people[who];
    const mine = chatOf(who).chat.id;
    expect((await p.api.sharedChats()).map((c) => [c.id, c.guest])).toEqual([
      [mine, who === 'writer' ? 'write' : 'read'],
    ]);
    expect((await p.api.listChats()).map((c) => c.id)).toEqual([]);
  }
  for (const who of ['mate', 'stranger'] as const)
    expect(await people[who].p.api.sharedChats()).toEqual([]);
  // Not one of their AIs: the teammate in person was let in.
  const bot = caller(w.s.url, x.writer.key(w.main, x.writerBot.agent.id));
  refused(await bot('GET', `/chats/${shared.chat.id}`), 'the writer’s AI reads');
  expect(JSON.parse((await bot('GET', '/chats/shared')).text).data).toEqual([]);
});

it('ends when the owner says so, when the teammate goes, and when they leave the project', async () => {
  const x = await world();
  const { chat } = await x.start('Plan the sale');
  const lets = (p: typeof x.ann, write = false) =>
    x.ann.api.letIn(chat.id, { as: x.ann.as, to: p.id, write });
  const reads = async (p: typeof x.ann) =>
    p.api.getChat(chat.id).then(
      () => true,
      () => false,
    );

  await lets(x.reader);
  expect(await reads(x.reader)).toBe(true);
  // Letting somebody else in puts the first one out: one teammate per chat.
  await lets(x.writer, true);
  expect(await reads(x.reader)).toBe(false);
  expect(await reads(x.writer)).toBe(true);
  // A teammate cannot end it for another; the owner can, at any time.
  await expect(x.mate.api.endGuest(chat.id, x.mate.as)).rejects.toThrow(/not found/);
  await x.ann.api.endGuest(chat.id, x.ann.as);
  expect(await reads(x.writer)).toBe(false);
  await expect(
    x.writer.api.sendToChat(chat.id, { as: x.writer.as, text: 'Still there?' }),
  ).rejects.toThrow(/not found/);
  expect((await x.ann.api.getChat(chat.id)).chat).not.toHaveProperty('letIn');

  // The teammate goes by themselves.
  await lets(x.reader);
  await x.reader.api.endGuest(chat.id, x.reader.as);
  expect(await reads(x.reader)).toBe(false);
  expect((await x.ann.api.chatGuests(chat.id, x.ann.as)).guest).toBeNull();

  // Leaving the project ends it, and coming back does not bring it back.
  await lets(x.writer, true);
  w.db.run(
    'DELETE FROM project_access WHERE project_id = ? AND developer_id = ?',
    x.project.id,
    x.writer.id,
  );
  expect(await reads(x.writer)).toBe(false);
  w.share(x.project.id, x.writer);
  expect(await reads(x.writer)).toBe(false);
  expect(await x.writer.api.sharedChats()).toEqual([]);
  expect((await x.ann.api.chatGuests(chat.id, x.ann.as)).guest).toBeNull();

  // The founder reads the organisation's chats as before, and is nobody's guest.
  expect((await x.fay.api.getChat(chat.id)).chat).not.toHaveProperty('guest');
});

it('a teammate who was let in writes so many messages a day in a chat, and no more', async () => {
  const x = await world();
  const { chat } = await x.start('Plan the sale');
  await x.ann.api.letIn(chat.id, { as: x.ann.as, to: x.writer.id, write: true });
  const send = (p: typeof x.ann, text: string) => p.api.sendToChat(chat.id, { as: p.as, text });
  await send(x.writer, 'One');
  await w.answer(x.annBot, { ok: { reply: 'Yes.' } });
  // As if the day had been a long one: each was answered by the owner's AI, on the owner's plan.
  const [first] = w.s.app.db.all<{ doc: string }>(
    "SELECT doc FROM chat_messages WHERE chat_id = ? AND json_extract(doc, '$.by') = ?",
    ...[chat.id, x.writer.id],
  );
  const written = (n: number, at: string) => {
    for (let i = 0; i < n; i++)
      w.s.app.db.run(
        'INSERT INTO chat_messages (chat_id, doc) VALUES (?, ?)',
        ...[chat.id, JSON.stringify({ ...JSON.parse(first!.doc), id: `m${at}${i}`, at })],
      );
  };
  // Yesterday's do not count.
  written(40, new Date(Date.now() - 25 * 3_600_000).toISOString());
  written(MAX_GUEST_MESSAGES_PER_DAY - 2, new Date(Date.now() - 3_600_000).toISOString());
  await send(x.writer, 'The last one');
  await w.answer(x.annBot, { ok: { reply: 'Yes.' } });
  await expect(send(x.writer, 'One more')).rejects.toMatchObject({
    status: 429,
    message: expect.stringMatching(/30 messages in this chat today.*owner’s plan/),
  });
  const entries = async () => (await x.ann.api.getChat(chat.id)).entries;
  expect((await entries()).some((e) => e.type === 'message' && e.text === 'One more')).toBe(false);
  expect(await w.answer(x.annBot, { ok: { reply: 'Never.' } })).toBeUndefined();
  // Its owner writes as much as they like: it is their plan.
  await send(x.ann, 'Mine');
  expect((await w.answer(x.annBot, { ok: { reply: 'Yours.' } }))?.runId).toBeTruthy();
});

it('a chat’s owner edits their own messages, and not what the teammate they let in wrote', async () => {
  const x = await world();
  const { chat } = await x.start('Plan the sale');
  await x.ann.api.letIn(chat.id, { as: x.ann.as, to: x.writer.id, write: true });
  await x.writer.api.sendToChat(chat.id, { as: x.writer.as, text: 'What about May?' });
  await w.answer(x.annBot, { ok: { reply: 'May works.' } });
  const messages = async () =>
    (await x.ann.api.getChat(chat.id)).entries.filter((e) => e.type === 'message');
  const [hers, his] = await messages();
  expect(his).toMatchObject({ text: 'What about May?', by: { name: 'wes' } });
  // Not in his name, and not over his words.
  await expect(
    x.ann.api.sendToChat(chat.id, { as: x.ann.as, text: 'What about June?', editOf: his!.id }),
  ).rejects.toMatchObject({ status: 403, message: 'Only your own messages can be edited.' });
  expect((await messages())[1]).toEqual(his);
  expect(his!.versions).toBeUndefined();
  // Her own she edits as before.
  await x.ann.api.sendToChat(chat.id, {
    as: x.ann.as,
    text: 'Plan the big sale',
    editOf: hers!.id,
  });
  expect((await messages())[0]).toMatchObject({
    text: 'Plan the big sale',
    versions: { index: 1 },
  });
});
