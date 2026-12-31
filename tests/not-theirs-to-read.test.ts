/**
 * What a credential may read that is not its own: a founder's AI is not the founder, and a teammate in
 * a project is not the owner of each chat in it.
 */
import { afterEach, expect, it } from 'vitest';
import { channelWorld } from './channel-world';

let w: Awaited<ReturnType<typeof channelWorld>>;
afterEach(async () => {
  await w?.close();
});
const caller = (url: string, token: string) => async (m: string, p: string) => {
  const res = await fetch(url + p, { method: m, headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, text: await res.text() };
};
type Cred = { developerId: string; kind: string; agentId: string | null };
const creds = (text: string) => (JSON.parse(text) as { data: Cred[] }).data;

it('a founder’s AI lists the keys of its own person, not those of the organization', async () => {
  w = await channelWorld();
  const fay = w.person('fay', { role: 'owner' });
  const ann = w.person('ann');
  await w.project(fay, 'open', ann);
  const fayBot = await w.bot(fay, 'open');
  const asBot = await caller(w.s.url, fay.key(w.main, fayBot.agent.id))('GET', '/auth/credentials');
  expect(asBot.status).toBe(200);
  expect(creds(asBot.text).length).toBeGreaterThan(0);
  expect(creds(asBot.text).filter((c) => c.developerId !== fay.id)).toEqual([]);
  // The founder in person still sees every key, and a member their own.
  const asFay = await caller(w.s.url, fay.key(w.main))('GET', '/auth/credentials');
  expect(creds(asFay.text).some((c) => c.developerId === ann.id && c.kind === 'human')).toBe(true);
  const asAnn = await caller(w.s.url, ann.key(w.main))('GET', '/auth/credentials');
  expect(creds(asAnn.text).length).toBeGreaterThan(0);
  expect(creds(asAnn.text).filter((c) => c.developerId !== ann.id)).toEqual([]);
});

it('the folder an AI works in for a chat is for that AI and the chat’s owner, not for the project', async () => {
  w = await channelWorld();
  const fay = w.person('fay', { role: 'owner' });
  const ann = w.person('ann');
  const bob = w.person('bob');
  await w.project(ann, 'open', bob, fay);
  const annBot = await w.bot(ann, 'open');
  const bobBot = await w.bot(bob, 'open', { key: 'b' });
  const chat = await w.chat(ann, annBot, 'open', 'draft it');
  await w.answer(annBot, {
    ok: { writeFile: { path: 'notes/secret.env', content: 'SECRETFOLDER token=abc' } },
  } as never);
  await ann.api.sendToChat(chat.id, { as: ann.as, text: 'More', agentId: annBot.agent.id });
  await w.answer(annBot, { ok: {} } as never);
  const runId = (await ann.api.getChat(chat.id)).entries.findLast((e) => e.type === 'answer')!.id;
  const get = (key: string) => caller(w.s.url, key)('GET', `/runs/${runId}/folder`);
  // A teammate who may read the chat, their AI, and the founder: none of them.
  for (const key of [bob.key(w.main), bob.key(w.main, bobBot.agent.id), fay.key(w.main)]) {
    const got = await get(key);
    expect(got.status).toBe(404);
    expect(got.text).not.toContain('SECRETFOLDER');
  }
  // The AI whose folder it is, and the person it works for.
  for (const key of [ann.key(w.main, annBot.agent.id), ann.key(w.main)]) {
    const got = await get(key);
    expect(got.status).toBe(200);
    expect(got.text).toContain('SECRETFOLDER token=abc');
  }
});
