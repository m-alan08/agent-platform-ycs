/** Channels, phase 1: who sees them, posts, threads, what is new, and the update of a real database. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../packages/protocol/src';
import {
  Db,
  MIGRATIONS,
  beforeUpdatePath,
  forgetBeforeUpdate,
  removeMember,
} from '../packages/storage/src';
import { YcsClient } from '../packages/client/src';
import { bootstrap, startServer } from '../packages/backend/test/helpers';
import { type ChannelWorld, channelWorld } from './channel-world';

let w: ChannelWorld | undefined;
let done: Array<() => unknown> = [];
afterEach(async () => {
  await w?.close();
  w = undefined;
  for (const f of done) await f();
  done = [];
});

async function team() {
  w = await channelWorld();
  const fay = w.person('fay', { name: 'Fay', role: 'owner' });
  const sam = w.person('sam', { name: 'Sam' });
  const ana = w.person('ana', { name: 'Ana' });
  const shop = await w.project(fay, 'shop', sam, ana);
  const api = await w.project(fay, 'api', sam);
  const general = await w.auto(sam, shop.id);
  const say = (p: typeof sam, body: string, more = {}, id = general.id) =>
    p.api.post(id, { as: p.as, body, ...more });
  return { w, fay, sam, ana, shop, api, general, say };
}
const status = (n: number) => ({ status: n });

describe('which channels there are', () => {
  it('every project has one by itself; two projects may use one name (E1, E45)', async () => {
    const { sam, shop, api } = await team();
    const before = await sam.api.channels(sam.me);
    expect(before.projects.map((p) => [p.name, p.channels.length])).toEqual([
      ['api', 1],
      ['shop', 1],
    ]);
    const make = (project: string, name: string) =>
      sam.api.createChannel({ as: sam.as, project, name });
    const a = await make(shop.id, 'Design');
    const b = await make(api.id, '# design ');
    expect(a.id).not.toBe(b.id);
    for (const name of ['', '   ', '\u200b', 'x'.repeat(41)])
      await expect(make(shop.id, name)).rejects.toMatchObject(status(400));
    for (const name of ['design', 'ＤＥＳＩＧＮ', 'General'])
      await expect(make(shop.id, name)).rejects.toMatchObject(status(409));
    expect((await make(shop.id, 'デザイン')).name).toBe('デザイン');
    expect((await make(shop.id, 'design!')).name).toBe('design!');
    const names = (await sam.api.channels(sam.me)).projects[1]!.channels.map((c) => c.name);
    expect(names).toEqual(['general', 'Design', 'design!', 'デザイン']);
  });

  it('shows the repository as it is called now, at the same address (E3)', async () => {
    const { w, sam, shop, general } = await team();
    w.db.run(`UPDATE projects SET github_full_name = 'acme/store' WHERE id = ?`, shop.id);
    const now = await w.auto(sam, shop.id);
    expect(now).toMatchObject({ id: general.id, projectName: 'store', auto: true });
  });

  it('is renamed, put away and brought back by who added it or an owner (E46)', async () => {
    const { fay, sam, ana, shop, general, say } = await team();
    const c = await sam.api.createChannel({ as: sam.as, project: shop.id, name: 'launch' });
    const change = (p: typeof sam, body: object, id = c.id) =>
      p.api.updateChannel(id, { as: p.as, ...body });
    await expect(change(ana, { name: 'mine' })).rejects.toMatchObject(status(403));
    await expect(change(fay, { archived: true }, general.id)).rejects.toMatchObject(status(409));
    expect((await change(sam, { name: 'Start' })).name).toBe('Start');
    await say(sam, 'Friday', {}, c.id);
    expect((await change(fay, { archived: true })).archived).toBe(true);
    expect((await sam.api.channels(sam.me)).projects[1]!.channels).toHaveLength(1);
    expect((await ana.api.posts(c.id, { as: ana.me })).posts).toHaveLength(1);
    await expect(say(sam, 'late', {}, c.id)).rejects.toMatchObject(status(409));
    await change(sam, { archived: false });
    await say(sam, 'again', {}, c.id);
  });

  it('can be switched off, and nothing is lost (E42)', async () => {
    const { w, sam, say } = await team();
    await say(sam, 'kept');
    const token = sam.key(w.main);
    await w.s.close();
    const off = await startServer(w.s.dbPath, undefined, { auth: 'required', channels: 'off' });
    done.push(() => off.close());
    const api = new YcsClient({ baseUrl: off.url, token });
    await expect(api.channels(sam.me)).rejects.toMatchObject(status(404));
    expect(off.app.db.all('SELECT id FROM channel_posts')).toHaveLength(1);
  });

  it('works on one computer without sign-in (E50)', async () => {
    const s = await startServer();
    done.push(async () => (await s.close(), s.cleanup()));
    await bootstrap(s);
    const dev = s.app.db.get<{ id: string }>('SELECT id FROM developers LIMIT 1')!;
    const api = new YcsClient({ baseUrl: s.url });
    const as = { kind: 'human' as const, id: dev.id };
    const { projects, team } = await api.channels(`human:${dev.id}`);
    expect(team[0]).toMatchObject({ id: dev.id, you: true });
    const c = projects[0]!.channels[0]!;
    await api.post(c.id, { as, body: 'hello' });
    expect((await api.posts(c.id, { as: `human:${dev.id}` })).posts[0]).toMatchObject({
      body: 'hello',
      mine: true,
    });
  });
});

describe('who sees what', () => {
  it('nothing of a project that is not theirs, whatever they ask for (E2, E51)', async () => {
    const { w, fay, sam, ana, api, general, say } = await team();
    const other = await w.auto(sam, api.id);
    const secret = await sam.api.post(other.id, { as: sam.as, body: 'only for api' });
    const list = await ana.api.channels(ana.me);
    expect(list.projects.map((p) => p.name)).toEqual(['shop']);
    expect(JSON.stringify(list)).not.toContain(other.id);
    const tries = [
      () => ana.api.posts(other.id, { as: ana.me }),
      () => ana.api.thread(other.id, secret.id, { as: ana.me }),
      // Its own channel in the address, a post of another one behind it.
      () => ana.api.thread(general.id, secret.id, { as: ana.me }),
      () => ana.api.editPost(general.id, secret.id, { as: ana.as, body: 'x' }),
      () => ana.api.deletePost(general.id, secret.id, ana.me),
      () => ana.api.post(other.id, { as: ana.as, body: 'x' }),
      () => ana.api.post(general.id, { as: ana.as, body: 'x', inReplyTo: secret.id }),
      () => ana.api.channelMine(other.id, { as: ana.as, read: 1 }),
      () => ana.api.updateChannel(other.id, { as: ana.as, name: 'x' }),
      () => ana.api.createChannel({ as: ana.as, project: api.id, name: 'x' }),
    ];
    for (const t of tries) await expect(t()).rejects.toMatchObject(status(404));
    expect((await ana.api.posts(general.id, { as: ana.me, q: 'only' })).posts).toEqual([]);
    // A direct message is no post, and cannot be read or changed here.
    const bot = await w.bot(sam, 'shop');
    const direct = await sam.api.sendMessage({
      ...{ project: 'shop', as: sam.as, to: bot.as, body: 'psst' },
    });
    for (const p of [sam, fay]) {
      await expect(p.api.thread(general.id, direct.id, { as: p.me })).rejects.toMatchObject(
        status(404),
      );
      await expect(p.api.posts(direct.conversationId, { as: p.me })).rejects.toMatchObject(
        status(404),
      );
    }
    // Nobody else's eyes, and no AI's.
    await expect(ana.api.posts(general.id, { as: sam.me })).rejects.toMatchObject(status(403));
    await expect(bot.api.posts(general.id, { as: `agent:${bot.agent.id}` })).rejects.toMatchObject(
      status(403),
    );
    await say(ana, 'fine');
  });

  it('ends with their access; what they wrote stays with their name (E4, E15, E16)', async () => {
    const { w, fay, sam, ana, shop, general, say } = await team();
    await say(ana, 'from Ana');
    w.db.run(`UPDATE projects SET github_state = 'suspended' WHERE id = ?`, shop.id);
    w.db.run(`UPDATE project_access SET source = 'github' WHERE project_id = ?`, shop.id);
    expect((await sam.api.channels(sam.me)).projects.map((p) => p.name)).toEqual(['api']);
    w.db.run(`UPDATE projects SET github_state = 'ok' WHERE id = ?`, shop.id);
    expect((await sam.api.channels(sam.me)).projects).toHaveLength(2);
    w.db.run('DELETE FROM project_access WHERE developer_id = ?', ana.id);
    await expect(ana.api.posts(general.id, { as: ana.me })).rejects.toMatchObject(status(404));
    removeMember(w.db, w.main, ana.id, w.now());
    await expect(ana.api.channels(ana.me)).rejects.toMatchObject(status(401));
    const { posts } = await sam.api.posts(general.id, { as: sam.me });
    expect(posts[0]).toMatchObject({ body: 'from Ana', author: { name: 'Ana (ana)' } });
    expect((await sam.api.channels(sam.me)).team.map((p) => p.name)).toEqual(['Sam', 'Fay']);
    // An owner has every project, also one nobody shared with them.
    expect((await fay.api.channels(fay.me)).projects).toHaveLength(2);
  });

  it('is told apart by organization (E17)', async () => {
    const { w, sam, say } = await team();
    await say(sam, 'acme only');
    const rival = w.org('rival');
    const eve = w.person('eve', { name: 'Eve', role: 'owner', workspaceId: rival });
    const theirs = await w.project(eve, 'rocket');
    const samThere = sam.joins(rival, 'member');
    w.share(theirs.id, sam);
    const there = await samThere.channels(sam.me);
    expect(there.projects.map((p) => p.name)).toEqual(['rocket']);
    expect(there.team.map((p) => p.name)).toEqual(['Sam', 'Eve']);
    const here = await sam.api.channels(sam.me);
    expect(here.projects.map((p) => p.name)).toEqual(['api', 'shop']);
    expect(JSON.stringify(here)).not.toContain('Eve');
    await expect(
      samThere.post(there.projects[0]!.channels[0]!.id, {
        ...{
          as: sam.as,
          body: 'hi',
          mentions: [{ personId: (await sam.api.channels(sam.me)).team[1]!.id }],
        },
      }),
    ).rejects.toMatchObject(status(400));
  });

  it('names nobody can hide behind (E31)', async () => {
    const { w, sam, shop, general } = await team();
    const more = [
      w.person('samy', { name: 'S\u200bam' }),
      w.person('bot9', { name: 'Agentycs\u202e' }),
      w.person('none', { name: '\u2066\u2069' }),
      w.person('dots', { name: 'Sam\u2800' }),
      w.person('like', { name: 'Fay (fay)' }),
      w.person('left', { name: 'Kim' }),
    ];
    w.share(shop.id, ...more);
    for (const p of more) await p.api.post(general.id, { as: p.as, body: p.handle });
    const { posts } = await sam.api.posts(general.id, { as: sam.me });
    expect(posts.map((p) => p.author.name)).toEqual([
      ...['Sam (samy)', 'Agentycs (bot9)', 'none', 'Sam (dots)', 'Fay (fay) (like)', 'Kim'],
    ]);
    // Who has left cannot be taken for somebody of the same name who is here.
    w.db.tx(() => removeMember(w.db, w.main, more.at(-1)!.id, w.now()));
    const after = await sam.api.posts(general.id, { as: sam.me });
    expect(after.posts.at(-1)!.author.name).toBe('Kim (left)');
    expect((await sam.api.channels(sam.me)).team[0]!.name).toBe('Sam (sam)');
  });
});

describe('posts', () => {
  it('are sent once, and only as text that may be shown (E32, E34, E47)', async () => {
    const { w, sam, api, general, say } = await team();
    const key = 'try-0001';
    const one = await say(sam, 'Hello', { clientMessageId: key });
    expect((await say(sam, 'Hello', { clientMessageId: key })).id).toBe(one.id);
    const other = await w.auto(sam, api.id);
    await expect(say(sam, 'Hello', { clientMessageId: key }, other.id)).rejects.toMatchObject(
      status(409),
    );
    for (const body of ['', ' \n', 'x'.repeat(8001)])
      await expect(say(sam, body)).rejects.toMatchObject(status(400));
    const token = `ghp_${'a1B2'.repeat(9)}`;
    await expect(say(sam, `use ${token}`)).rejects.toMatchObject(status(422));
    await expect(
      sam.api.editPost(general.id, one.id, { as: sam.as, body: token }),
    ).rejects.toMatchObject(status(422));
    for (let i = 1; i < 60; i++) await say(sam, `${i}`);
    await expect(say(sam, 'too much')).rejects.toMatchObject(status(429));
    w.advance(3_600_001);
    await say(sam, 'later');
    const { posts, more } = await sam.api.posts(general.id, { as: sam.me, limit: 20 });
    expect([posts.length, more, posts.at(-1)!.body]).toEqual([20, true, 'later']);
    const older = await sam.api.posts(general.id, { as: sam.me, before: posts[0]!.seq });
    expect(older.posts.at(-1)!.seq).toBeLessThan(posts[0]!.seq);
    expect([older.posts.length, older.more]).toEqual([41, false]);
  });

  it('that were sent, and deleted since, are not sent again and still count (E34, E47)', async () => {
    const { sam, ana, general, say } = await team();
    const head = await say(ana, 'Head');
    const answer = { inReplyTo: head.id, clientMessageId: 'try-0002' };
    const one = await say(sam, 'Yes', answer);
    await ana.api.deletePost(general.id, head.id, ana.me);
    expect((await say(sam, 'Yes', answer)).id).toBe(one.id);
    await sam.api.deletePost(general.id, one.id, sam.me);
    await expect(say(sam, 'Yes', answer)).rejects.toMatchObject(status(409));
    for (let i = 1; i < 60; i++) {
      const p = await say(sam, `${i}`);
      await sam.api.deletePost(general.id, p.id, sam.me);
    }
    await expect(say(sam, 'too much')).rejects.toMatchObject(status(429));
  });

  it('show the subject that `ycs post` gave them, once', async () => {
    const { sam, general } = await team();
    const more = { project: 'shop', as: sam.as, channel: 'general' };
    await sam.api.sendMessage({ ...more, subject: 'Release', body: 'On Friday' });
    const [p] = (await sam.api.posts(general.id, { as: sam.me })).posts;
    expect(p!.body).toBe('Release\n\nOn Friday');
    const now = await sam.api.editPost(general.id, p!.id, { as: sam.as, body: p!.body });
    expect(now.body).toBe(p!.body);
  });

  it('make threads; an answer to an answer joins its head (E52)', async () => {
    const { sam, ana, general, say } = await team();
    const head = await say(sam, 'Who takes the cart?');
    const first = await say(ana, 'Me', { inReplyTo: head.id });
    const second = await say(sam, 'Good', { inReplyTo: first.id });
    expect(second.rootId).toBe(head.id);
    const { posts } = await ana.api.posts(general.id, { as: ana.me });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.replies).toMatchObject({
      count: 2,
      faces: [{ name: 'Sam' }, { name: 'Ana' }],
    });
    const t = await ana.api.thread(general.id, second.id, { as: ana.me });
    expect([t.head.id, ...t.replies.map((r) => r.body)]).toEqual([head.id, 'Me', 'Good']);
    expect((await ana.api.posts(general.id, { as: ana.me, q: 'goo' })).posts[0]).toMatchObject({
      rootId: head.id,
    });
    expect((await ana.api.posts(general.id, { as: ana.me, q: '%' })).posts).toEqual([]);
  });

  it('are changed and deleted by who wrote them; answers keep their place (E19, E20)', async () => {
    const { w, fay, sam, ana, general, say } = await team();
    const head = await say(sam, 'Old');
    const reply = await say(ana, 'Answer', { inReplyTo: head.id });
    const edit = (p: typeof sam, id: string, body: string, mentions: object[] = []) =>
      p.api.editPost(general.id, id, { as: p.as, body, mentions: mentions as never });
    await expect(edit(ana, head.id, 'x')).rejects.toMatchObject(status(403));
    const now = await edit(sam, head.id, 'New for @Ana', [{ personId: ana.id }]);
    expect(now).toMatchObject({ body: 'New for @Ana', editedAt: expect.any(String) });
    expect((await w.auto(ana, general.projectId)).forYou).toBe(1);
    expect((await w.auto(fay, general.projectId)).forYou).toBe(0);
    await expect(ana.api.deletePost(general.id, head.id, ana.me)).rejects.toMatchObject(
      status(403),
    );
    await sam.api.deletePost(general.id, head.id, sam.me);
    await sam.api.deletePost(general.id, head.id, sam.me); // a second window
    const t = await ana.api.thread(general.id, head.id, { as: ana.me });
    expect(t.head).toMatchObject({ deleted: true, body: '' });
    expect(t.replies.map((r) => r.body)).toEqual(['Answer']);
    expect((await w.auto(ana, general.projectId)).forYou).toBe(0);
    await expect(say(sam, 'x', { inReplyTo: head.id })).rejects.toMatchObject(status(409));
    expect(JSON.stringify(w.db.all('SELECT doc FROM messages'))).not.toContain('New for');
    await fay.api.deletePost(general.id, reply.id, fay.me);
    expect((await ana.api.posts(general.id, { as: ana.me })).posts).toEqual([]);
  });

  it('call only people who can read them (E29)', async () => {
    const { ana, sam, api, shop, w, say } = await team();
    const there = await w.auto(sam, api.id);
    const call = (personId: string) => ({ mentions: [{ personId }] });
    await expect(say(sam, '@Ana', call(ana.id), there.id)).rejects.toMatchObject(status(400));
    await expect(say(sam, '@?', call(newId('developer')))).rejects.toMatchObject(status(400));
    await say(sam, '@Ana @Ana', { mentions: [...call(ana.id).mentions, ...call(ana.id).mentions] });
    expect((await w.auto(ana, shop.id)).forYou).toBe(1);
    // Taken back before they looked, except where they hear of it anyway.
    const { posts } = await sam.api.posts(await w.auto(sam, shop.id).then((c) => c.id), {
      as: sam.me,
    });
    const last = posts.at(-1)!;
    const edit = (id: string, body: string) =>
      sam.api.editPost(last.channelId, id, { as: sam.as, body });
    await edit(last.id, 'nobody');
    expect((await w.auto(ana, shop.id)).forYou).toBe(0);
    await say(ana, 'I am here', { inReplyTo: last.id });
    const reply = await say(sam, '@Ana', { ...call(ana.id), inReplyTo: last.id });
    await edit(reply.id, 'nobody');
    expect((await w.auto(ana, shop.id)).forYou).toBe(1);
  });

  it('call only AIs of this organization, of people who are still there (E17, E29)', async () => {
    const { w, sam, ana, shop, say } = await team();
    const bot = await w.bot(ana, 'shop');
    const chat = await w.chat(ana, bot, 'shop', 'Soup');
    const call = (agentId: string) => ({ mentions: [{ chatId: chat.id, agentId }] });
    const other = w.org('rival');
    w.db.run('UPDATE agents SET workspace_id = ? WHERE id = ?', other, bot.agent.id);
    await expect(say(sam, '@', call(bot.agent.id))).rejects.toMatchObject(status(400));
    w.db.run('UPDATE agents SET workspace_id = ? WHERE id = ?', w.main, bot.agent.id);
    w.db.run('DELETE FROM project_access WHERE developer_id = ?', ana.id);
    await expect(say(sam, '@', call(bot.agent.id))).rejects.toMatchObject(status(400));
    w.share(shop.id, ana);
    await say(sam, '@', call(bot.agent.id));
  });

  it('of an AI go to channels that exist, and call nobody (D11)', async () => {
    const { w, sam, ana, general } = await team();
    const bot = await w.bot(sam, 'shop');
    const send = (channel: string) =>
      bot.api.sendMessage({ project: 'shop', as: bot.as, channel, body: '@Ana look' });
    await expect(send('news')).rejects.toMatchObject(status(403));
    await send('general');
    const { posts } = await ana.api.posts(general.id, { as: ana.me });
    expect(posts[0]!.author).toMatchObject({ kind: 'ai', owner: { name: 'Sam' } });
    expect(await w.auto(ana, general.projectId)).toMatchObject({ unread: false, forYou: 0 });
  });
});

describe('what is new', () => {
  it('is kept per person, never goes backwards, and answers wait until they were seen (E36)', async () => {
    const { w, sam, ana, fay, general, say } = await team();
    const at = (p: typeof sam) => w.auto(p, general.projectId);
    const head = await say(sam, 'One');
    const two = await say(sam, 'Two');
    expect(await at(ana)).toMatchObject({ unread: true, forYou: 0 });
    expect((await at(sam)).unread).toBe(false); // one's own
    const mine = (p: typeof sam, body: object) =>
      p.api.channelMine(general.id, { as: p.as, ...body });
    expect((await mine(ana, { read: two.seq })).unread).toBe(false);
    expect((await mine(ana, { read: head.seq })).unread).toBe(false);
    await mine(ana, { read: 9999 });
    const reply = await say(ana, 'Answer', { inReplyTo: head.id });
    // Reading the channel does not open the thread.
    expect(await mine(sam, { read: reply.seq })).toMatchObject({ unread: false, forYou: 1 });
    const { posts } = await sam.api.posts(general.id, { as: sam.me });
    expect(posts.map((p) => !!p.forYou)).toEqual([true, false]);
    expect((await mine(sam, { seen: [reply.id] })).forYou).toBe(0);
    expect((await at(fay)).forYou).toBe(0);
    await say(sam, 'Three');
    expect(await mine(ana, { muted: true })).toMatchObject({ muted: true, unread: true });
  });

  it('begins with their access for somebody who joins later (E39)', async () => {
    const { w, sam, general, say } = await team();
    await say(sam, 'Old news');
    w.advance(1000);
    const joe = w.person('joe', { name: 'Joe' });
    w.share(general.projectId, joe);
    expect((await w.auto(joe, general.projectId)).unread).toBe(false);
    w.advance(1000);
    await say(sam, 'New');
    expect((await w.auto(joe, general.projectId)).unread).toBe(true);
  });

  it('is not what was written while somebody had no access (E39)', async () => {
    const { w, sam, ana, general, say } = await team();
    const head = await say(ana, 'Mine');
    await ana.api.channelMine(general.id, { as: ana.as, read: head.seq });
    w.db.run('DELETE FROM project_access WHERE developer_id = ?', ana.id);
    w.advance(1000);
    await say(sam, 'Away');
    await say(sam, 'To you', { inReplyTo: head.id });
    w.advance(1000);
    w.share(general.projectId, ana);
    expect(await w.auto(ana, general.projectId)).toMatchObject({ unread: false, forYou: 0 });
    w.advance(1000);
    await say(sam, 'Back', { inReplyTo: head.id });
    // An answer in a thread is loud for who wrote there, and for nobody else.
    expect(await w.auto(ana, general.projectId)).toMatchObject({ unread: false, forYou: 1 });
  });

  it('is never numbered twice, also after compacting (E37)', async () => {
    const { w, sam, general, say } = await team();
    await say(sam, 'a');
    const last = await say(sam, 'b');
    await sam.api.deletePost(general.id, last.id, sam.me);
    const dir = mkdtempSync(join(tmpdir(), 'ycs-numbers-'));
    done.push(() => rmSync(dir, { recursive: true, force: true }));
    w.db.raw.prepare('VACUUM INTO ?').run(join(dir, 'copy.sqlite'));
    const copy = new DatabaseSync(join(dir, 'copy.sqlite'));
    copy.exec(`INSERT INTO channel_posts (id, conversation_id, sender, created_at)
      SELECT 'x', conversation_id, sender, created_at FROM channel_posts LIMIT 1`);
    const n = copy.prepare(`SELECT seq FROM channel_posts WHERE id = 'x'`).get() as { seq: number };
    copy.close();
    expect(n.seq).toBeGreaterThan(last.seq);
    expect((await say(sam, 'c')).seq).toBeGreaterThan(last.seq);
  });
});

describe('the update of a database from before', () => {
  const at = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE channel_posts'));
  function old() {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-channels-'));
    done.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'old.sqlite');
    const d = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, at)) d.exec(m);
    d.exec(`PRAGMA user_version = ${at}`);
    d.exec(`INSERT INTO developers (id, handle, doc) VALUES ('dev_1', 'sam', '{}');
      INSERT INTO projects (id, slug, created_at, doc) VALUES ('prj_1', 'shop', '1', '{}');
      INSERT INTO conversations (id, project_id, kind, key, doc) VALUES
        ('cnv_g', 'prj_1', 'channel', 'general', '{}'), ('cnv_n', 'prj_1', 'channel', 'news', '{}'),
        ('cnv_d', 'prj_1', 'direct', 'a|b', '{}');`);
    const put = (id: string, conv: string, minute: number, inReplyTo?: string) =>
      d
        .prepare(
          `INSERT INTO messages (id, project_id, conversation_id, sender, correlation_id, state, created_at, doc)
           VALUES (?, 'prj_1', ?, 'human:dev_1', 'c', 'posted', ?, ?)`,
        )
        .run(id, conv, `2026-12-01T10:${minute}`, JSON.stringify({ id, inReplyTo }));
    return { d, path, put };
  }

  it('keeps posts and threads, counts them as read, and leaves a copy (E39, E40, E52, E54)', () => {
    const { d, path, put } = old();
    put('direct', 'cnv_d', 10);
    put('head', 'cnv_g', 11);
    put('to-direct', 'cnv_g', 12, 'direct');
    put('news', 'cnv_n', 13, 'head');
    put('reply', 'cnv_g', 14, 'head');
    put('deep', 'cnv_g', 15, 'reply');
    put('gone', 'cnv_g', 16, 'msg_gone');
    d.close();
    const db = new Db(path);
    const roots = db.all('SELECT id, root_id FROM channel_posts ORDER BY seq');
    expect(roots.map((r) => [r.id, r.root_id])).toEqual([
      ['head', null],
      ['to-direct', null],
      ['news', null],
      ['reply', 'head'],
      ['deep', 'head'],
      ['gone', null],
    ]);
    expect(db.all('SELECT seq FROM channel_reads').map((r) => r.seq)).toEqual([6, 6]);
    db.close();
    const copy = beforeUpdatePath(path, at);
    expect(statSync(copy).mode & 0o077).toBe(0);
    const back = new DatabaseSync(copy);
    expect(back.prepare('PRAGMA user_version').get()).toEqual({ user_version: at });
    expect(back.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 7 });
    back.close();
    forgetBeforeUpdate(path, Date.now() - 1000);
    expect(existsSync(copy)).toBe(true);
    utimesSync(copy, 1, 1);
    forgetBeforeUpdate(path, Date.now() - 1000);
    expect([existsSync(copy), existsSync(path)]).toEqual([false, true]);
  });

  it('tells a click for one question from a teammate who is always allowed', () => {
    const { d, path } = old();
    const ask = (id: string, from: string, state: string, doc: object) =>
      d
        .prepare(
          `INSERT INTO agent_questions (id, project_id, from_owner_id, to_owner_id, state, created_at, doc)
           VALUES (?, 'prj_1', ?, 'dev_1', ?, '1', ?)`,
        )
        .run(id, from, state, JSON.stringify(doc));
    d.exec(`INSERT INTO workspaces (id, slug, name, created_at) VALUES ('wsp_1', 'acme', 'Acme', '1');
      UPDATE projects SET workspace_id = 'wsp_1';
      INSERT INTO developers (id, handle, doc) VALUES ('dev_2', 'ana', '{}'), ('dev_3', 'max', '{}');
      INSERT INTO question_always (workspace_id, owner_id, teammate_id, created_at)
        VALUES ('wsp_1', 'dev_1', 'dev_2', '1');`);
    ask('click', 'dev_3', 'allowed', { text: 'a' });
    ask('waits', 'dev_3', 'waiting', { text: 'b' });
    ask('by-itself', 'dev_3', 'allowed', { text: 'c', automatic: true });
    ask('always', 'dev_2', 'allowed', { text: 'd' });
    d.close();
    const db = new Db(path);
    expect(
      db.all(`SELECT id FROM agent_questions WHERE json_extract(doc, '$.clicked')`),
    ).toMatchObject([{ id: 'click' }]);
    db.close();
  });

  it('is as quick for one long thread, each answering the one before', () => {
    const { d, path, put } = old();
    d.exec('BEGIN');
    for (let i = 0; i < 4_000; i++) put(`m${i}`, 'cnv_g', 10, i ? `m${i - 1}` : undefined);
    d.exec('COMMIT');
    d.close();
    const begun = performance.now();
    const db = new Db(path);
    expect(performance.now() - begun).toBeLessThan(3_000);
    expect(db.get(`SELECT count(*) AS n FROM channel_posts WHERE root_id = 'm0'`)!.n).toBe(3_999);
    db.close();
  }, 60_000);

  it('works without any post, and does not begin when no copy can be made (E54)', () => {
    const { d, path } = old();
    d.close();
    // Something that cannot be replaced lies where the copy would go.
    const blocked = beforeUpdatePath(path, at);
    mkdirSync(join(blocked, 'full'), { recursive: true });
    expect(() => new Db(path)).toThrow();
    // What was begun does not take the room that is missing.
    expect(readdirSync(join(blocked, '..')).filter((f) => f.includes('part'))).toEqual([]);
    const same = new DatabaseSync(path);
    expect(same.prepare('PRAGMA user_version').get()).toEqual({ user_version: at });
    same.close();
    rmSync(blocked, { recursive: true });
    const db = new Db(path);
    expect(db.all('SELECT * FROM channel_reads')).toEqual([]);
    db.close();
  });
});
