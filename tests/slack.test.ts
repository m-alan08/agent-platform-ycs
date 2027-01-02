/**
 * A project's Slack channel: the real server, with a stand-in where it would write to Slack. Slack
 * is outside of who may read what, so what is posted there is looked at letter by letter.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tellDaily } from '../packages/backend/src/services/channel-events';
import type { Post } from '../packages/backend/src/services/outbound';
import { isSlackWebhook, slackDaily, slackWeekly } from '../packages/backend/src/services/slack';
import { startServer } from '../packages/backend/test/helpers';
import { type ChannelWorld, channelWorld } from './channel-world';

let w: ChannelWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
  vi.restoreAllMocks();
});

const HOOK = [
  'https://hooks.slack.com',
  'services',
  'T00000000',
  'B00000000',
  'XXXXXXXXXXXXXXXXXXXXXXXX',
].join('/');
const OTHER = [
  'https://hooks.slack.com',
  'services',
  'T11111111',
  'B11111111',
  'YYYYYYYYYYYYYYYYYYYYYYYY',
].join('/');
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;
/** From now until the Monday after today at `hour` o'clock (UTC): today lies in the week before it. */
const toMonday = (hour: number) => {
  const d = new Date();
  const days = (8 - d.getUTCDay()) % 7 || 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, hour) - d.getTime();
};

async function world() {
  const posted: Array<{ url: string; text: string }> = [];
  let answers = 200;
  const post: Post = async (url, init) => {
    posted.push({ url, text: (JSON.parse(init.body as string) as { text: string }).text });
    if (answers === 0) throw new Error(`connect ECONNREFUSED ${url}`);
    return { status: answers };
  };
  w = await channelWorld({ post, dashboardUrl: 'https://agentycs.test', waitingSettleMs: 20 });
  const fay = w.person('fay', { role: 'owner', name: 'Fay <!channel>' });
  const ann = w.person('ann');
  const bob = w.person('bob');
  const shop = await w.project(fay, 'shop', ann, bob);
  const annBot = await w.bot(ann, 'shop');
  const chat = await w.chat(ann, annBot, 'shop', 'Secret soup');
  await w.answer(annBot, { ok: { reply: 'Tomato.' } });
  return {
    ...{ w, fay, ann, bob, shop, chat, posted },
    slack: (status: number) => void (answers = status),
    told: () => w!.s.app.waiting.now(),
    texts: () => posted.map((p) => p.text),
  };
}

describe('connecting a project to Slack', () => {
  it('is the owner’s alone, and the address is never given back', async () => {
    const { w, fay, ann, shop, posted } = await world();
    const set = { as: ann.as, webhookUrl: HOOK };
    // A member, an AI, somebody of another organization: refused, also to read whether there is one.
    await expect(ann.api.setSlackLink('shop', set)).rejects.toMatchObject({ status: 403 });
    await expect(ann.api.slackLink('shop')).rejects.toMatchObject({ status: 403 });
    await expect(ann.api.setSlackLink('shop', { ...set, as: fay.as })).rejects.toMatchObject({
      status: 403,
    });
    const eve = w.person('eve', { role: 'owner', workspaceId: w.org('other') });
    await expect(eve.api.slackLink('shop')).rejects.toMatchObject({ status: 404 });
    await expect(eve.api.setSlackLink('shop', { ...set, as: eve.as })).rejects.toMatchObject({
      status: 404,
    });
    expect((await w.s.call('GET', '/projects/shop/slack')).status).toBe(401);
    expect(posted).toEqual([]);
    expect(await fay.api.slackLink('shop')).toEqual({ connected: false, needs: false });
    await expect(fay.api.setSlackLink('shop', { as: fay.as, needs: true })).rejects.toMatchObject({
      status: 409,
    });

    const logs = ['log', 'warn', 'error', 'info'].map((k) =>
      vi.spyOn(console, k as 'log').mockImplementation(() => {}),
    );
    const link = await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    expect(link).toEqual({ connected: true, needs: false, at: expect.any(String) as string });
    // Said once there, so that the owner sees that it works.
    expect(posted).toEqual([{ url: HOOK, text: 'Agentycs posts here for shop.' }]);

    // No answer of the server holds it: not this route, not the project, not a stream of events.
    const secret = HOOK.split('/').at(-1)!;
    for (const path of [
      '/projects/shop/slack',
      '/projects',
      '/projects/shop/rules',
      '/me',
      `/channels?as=${fay.me}`,
    ]) {
      const res = await fetch(w.s.url + path, {
        headers: { Authorization: `Bearer ${fay.key(w.main)}` },
      });
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).not.toContain(secret);
    }
    expect(JSON.stringify(w.s.app.bus.since(0))).not.toContain(secret);
    expect(JSON.stringify(link)).not.toContain('hooks.slack.com');
    // Kept for this project only.
    expect(w.db.all('SELECT project_id, webhook_url FROM slack_links')).toEqual([
      { project_id: shop.id, webhook_url: HOOK },
    ]);
    expect(logs.flatMap((l) => l.mock.calls).join(' ')).not.toContain(secret);

    // Disconnected: gone, and nothing is said any more.
    expect(await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: null })).toEqual({
      connected: false,
      needs: false,
    });
    expect(w.db.all('SELECT * FROM slack_links')).toEqual([]);
  });

  it('takes nothing but a Slack webhook address, and writes nowhere else', async () => {
    const { fay, posted } = await world();
    const wrong = [
      'http://hooks.slack.com/services/T0/B0/X',
      'https://hooks.slack.com.evil.example/services/T0/B0/X',
      'https://evil.example/services/T0/B0/X',
      'https://hooks.slack.com@evil.example/services/T0/B0/X',
      'https://user:pw@hooks.slack.com/services/T0/B0/X',
      'https://hooks.slack.com:8443/services/T0/B0/X',
      'https://hooks.slack.com/services/T0/B0/X?to=https://evil.example',
      'https://hooks.slack.com/',
      'https://hooks.slack.com/api/chat.postMessage',
      'https://hooks.slack.com/services/../../api',
      'https://127.0.0.1/services/T0/B0/X',
      'http://169.254.169.254/latest/meta-data/',
      'file:///etc/passwd',
      'secret-typed-by-mistake',
      '',
    ];
    for (const webhookUrl of wrong) {
      expect(isSlackWebhook(webhookUrl), webhookUrl).toBe(false);
      const refused = await fay.api
        .setSlackLink('shop', { as: fay.as, webhookUrl })
        .catch((e) => e);
      expect(refused, webhookUrl).toMatchObject({ status: 400 });
      // What was typed is not repeated: it may be a secret of another kind.
      if (!'https://hooks.slack.com/services/'.startsWith(webhookUrl))
        expect((refused as Error).message).not.toContain(webhookUrl);
    }
    expect(isSlackWebhook(HOOK)).toBe(true);
    expect(posted).toEqual([]);
    expect(await fay.api.slackLink('shop')).toEqual({ connected: false, needs: false });
  });

  it('says "did not answer" when Slack does not take it, and gives up without a loop', async () => {
    const { w, fay, shop, posted, slack } = await world();
    const ctx = w.s.app.ctx;
    slack(404);
    expect(await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK })).toMatchObject({
      connected: true,
      failed: true,
    });
    expect(posted).toHaveLength(1);
    slack(0); // nobody there at all
    const again: Post = async (url, init) => {
      posted.push({ url, text: String(init.body) });
      throw new Error('no route to host');
    };
    for (let i = 0; i < 6; i++) await slackDaily(ctx, again, shop.id, 'Yesterday: 1 chat');
    // One try each, and after three in a row none.
    expect(posted).toHaveLength(3);
    expect(await fay.api.slackLink('shop')).toMatchObject({ connected: true, failed: true });
    // The address saved anew starts anew.
    slack(200);
    expect(await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: OTHER })).toEqual({
      connected: true,
      needs: false,
      at: expect.any(String) as string,
    });
    expect(posted.at(-1)!.url).toBe(OTHER);
  });
});

describe('what is posted to Slack', () => {
  it('is the line of the day, once', async () => {
    const { w, fay, texts, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    await w.project(fay, 'blog'); // has no Slack channel
    posted.length = 0;
    const ctx = w.s.app.ctx;
    // Today nothing is told of today.
    const daily = (fresh = false) =>
      tellDaily(
        fresh ? { ...ctx } : ctx,
        (projectId, words) =>
          void slackDaily(
            ctx,
            async (url, init) => {
              posted.push({
                url,
                text: (JSON.parse(init.body as string) as { text: string }).text,
              });
              return { status: 200 };
            },
            projectId,
            words,
          ),
      );
    daily();
    expect(texts()).toEqual([]);
    w.advance(DAY);
    daily();
    await vi.waitFor(() => expect(texts()).toEqual(['Yesterday: 1 chat finished by 1 AI']));
    // Asked again, also by a server that was started anew: it was said.
    daily();
    daily(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(posted).toEqual([{ url: HOOK, text: 'Yesterday: 1 chat finished by 1 AI' }]);
    // Counts only: no name, no title, no text.
    expect(texts().join()).not.toMatch(/soup|Tomato|ann|Claude/i);
  });

  it('is posted by the server itself when a new day has come', async () => {
    const { w, fay, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    posted.length = 0;
    // The server is off over midnight, and looks at yesterday when it starts.
    await w.s.close();
    const next = await startServer(w.s.dbPath, () => new Date(Date.now() + DAY), {
      ...{ auth: 'required', managedRuns: 'on' },
      post: async (url, init) => {
        posted.push({ url, text: (JSON.parse(init.body as string) as { text: string }).text });
        return { status: 200 };
      },
    });
    try {
      await vi.waitFor(() =>
        expect(posted).toEqual([{ url: HOOK, text: 'Yesterday: 1 chat finished by 1 AI' }]),
      );
    } finally {
      await next.close();
    }
  });

  it('says that something waits for somebody only when the owner switched it on, and never what', async () => {
    const { w, fay, ann, bob, chat, texts, posted, told } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    posted.length = 0;
    const first = await ann.api.handOverChat(chat.id, {
      as: ann.as,
      to: bob.id,
      note: 'Salt is left.',
    });
    await told();
    // Off until the owner says so.
    expect(texts()).toEqual([]);
    await bob.api.dismissHandover(first.id, { as: bob.as });

    // Not a member's to switch on.
    await expect(ann.api.setSlackLink('shop', { as: ann.as, needs: true })).rejects.toMatchObject({
      status: 403,
    });
    expect(await fay.api.setSlackLink('shop', { as: fay.as, needs: true })).toMatchObject({
      connected: true,
      needs: true,
    });
    await told();
    expect(texts()).toEqual([]);

    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id, note: 'Salt is left.' });
    // By itself, a moment after the change.
    await vi.waitFor(() => expect(texts()).toHaveLength(1));
    await told();
    expect(posted).toEqual([
      { url: HOOK, text: 'bob has something waiting in <https://agentycs.test|Agentycs>' },
    ]);
    // Neither the chat's title, nor the note, nor who gave it.
    expect(texts().join()).not.toMatch(/soup|Salt|Tomato|ann|hands/i);

    // The same thing again, and more for the same person within minutes: not said again.
    await told();
    const other = await w.chat(ann, await w.bot(ann, 'shop', { key: 'two' }), 'shop', 'Bread');
    await ann.api.handOverChat(other.id, { as: ann.as, to: bob.id });
    await told();
    expect(texts()).toHaveLength(1);
    w.advance(11 * 60_000);
    const third = await w.chat(ann, await w.bot(ann, 'shop', { key: 'three' }), 'shop', 'Cheese');
    await ann.api.handOverChat(third.id, { as: ann.as, to: bob.id });
    await told();
    expect(texts()).toHaveLength(2);

    // A name cannot call everybody in the channel.
    const fays = await w.chat(bob, await w.bot(bob, 'shop', { key: 'b' }), 'shop', 'Rye');
    await bob.api.handOverChat(fays.id, { as: bob.as, to: fay.id });
    await told();
    expect(texts().at(-1)).toBe(
      'Fay &lt;!channel&gt; has something waiting in <https://agentycs.test|Agentycs>',
    );

    // Switched off again: nothing more.
    await fay.api.setSlackLink('shop', { as: fay.as, needs: false });
    w.advance(11 * 60_000);
    const last = await w.chat(ann, await w.bot(ann, 'shop', { key: 'four' }), 'shop', 'Ham');
    await ann.api.handOverChat(last.id, { as: ann.as, to: bob.id });
    await told();
    expect(texts()).toHaveLength(3);
  });

  it('is at most so many lines an hour for one project', async () => {
    const { w, fay, shop, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    const ctx = w.s.app.ctx;
    const ok: Post = async (url) => (posted.push({ url, text: '' }), { status: 200 });
    for (let i = 0; i < 50; i++) await slackDaily(ctx, ok, shop.id, 'Yesterday: 1 chat');
    expect(posted).toHaveLength(20);
    w.advance(61 * 60_000);
    await slackDaily(ctx, ok, shop.id, 'Yesterday: 1 chat');
    expect(posted).toHaveLength(21);
  });
});

describe('the line of the week', () => {
  it('is said once on Monday morning: the repository and counts, nothing else', async () => {
    const { w, fay, shop, texts, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    await w.project(fay, 'blog'); // has no Slack channel
    posted.length = 0;
    const ctx = w.s.app.ctx;
    const ok: Post = async (url, init) => {
      posted.push({ url, text: (JSON.parse(init.body as string) as { text: string }).text });
      return { status: 200 };
    };
    // Not in the week that still runs, and not before the morning.
    await slackWeekly(ctx, ok);
    w.advance(toMonday(7));
    await slackWeekly(ctx, ok);
    expect(texts()).toEqual([]);
    w.advance(2 * HOUR);
    await slackWeekly(ctx, ok);
    expect(posted).toEqual([{ url: HOOK, text: 'Last week in shop: 1 chat finished by 1 AI' }]);
    // Asked again, also by a server that was started anew, and after the owner changed a switch.
    await slackWeekly(ctx, ok);
    await slackWeekly({ ...ctx }, ok);
    await fay.api.setSlackLink('shop', { as: fay.as, needs: true });
    w.advance(5 * HOUR);
    await slackWeekly(ctx, ok);
    expect(texts()).toHaveLength(1);
    // No person, no AI, no title, no text.
    expect(texts().join()).not.toMatch(/soup|Tomato|ann|fay|Claude/i);
    expect(w.db.all('SELECT project_id FROM slack_links')).toEqual([{ project_id: shop.id }]);

    // Tuesday is not the day, and a week in which nothing happened has no line.
    w.advance(DAY);
    await slackWeekly(ctx, ok);
    w.advance(6 * DAY);
    await slackWeekly(ctx, ok);
    expect(texts()).toHaveLength(1);
  });

  it('counts pull requests of the week and those open for more than three days', async () => {
    const { w, fay, shop, chat, texts, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    posted.length = 0;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const pull = (name: string, pr: object) =>
      w.db.run(
        'INSERT INTO chat_branches (chat_id, name, pull_request) VALUES (?, ?, ?)',
        ...[chat.id, name, JSON.stringify({ number: 1, url: 'https://github.test/1', ...pr })],
      );
    pull('merged', { state: 'merged', openedAt: at(-HOUR), mergedAt: at(0) });
    pull('stuck', { state: 'open', openedAt: at(toMonday(9) - 4 * DAY) });
    pull('new', { state: 'open', openedAt: at(toMonday(1)) });
    w.advance(toMonday(9));
    const ok: Post = async (url, init) => {
      posted.push({ url, text: (JSON.parse(init.body as string) as { text: string }).text });
      return { status: 200 };
    };
    await slackWeekly(w.s.app.ctx, ok);
    expect(texts()).toEqual([
      'Last week in shop: 1 chat finished by 1 AI · 1 pull request merged · 1 pull request open for more than 3 days',
    ]);
    expect(shop.name).toBe('shop');
  });

  it('is not sent to a channel that stopped answering', async () => {
    const { w, fay, shop, posted, slack } = await world();
    slack(404);
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    const ctx = w.s.app.ctx;
    const no: Post = async (url) => (posted.push({ url, text: '' }), { status: 404 });
    for (let i = 0; i < 2; i++) await slackDaily(ctx, no, shop.id, 'x');
    posted.length = 0;
    w.advance(toMonday(9));
    await slackWeekly(ctx, no);
    expect(posted).toEqual([]);
  });

  it('is posted by the server itself on a Monday', async () => {
    const { w, fay, posted } = await world();
    await fay.api.setSlackLink('shop', { as: fay.as, webhookUrl: HOOK });
    posted.length = 0;
    await w.s.close();
    const ahead = toMonday(9);
    const next = await startServer(w.s.dbPath, () => new Date(Date.now() + ahead), {
      ...{ auth: 'required', managedRuns: 'on' },
      post: async (url, init) => {
        posted.push({ url, text: (JSON.parse(init.body as string) as { text: string }).text });
        return { status: 200 };
      },
    });
    try {
      await vi.waitFor(() =>
        expect(posted.filter((p) => p.text.startsWith('Last week'))).toEqual([
          { url: HOOK, text: 'Last week in shop: 1 chat finished by 1 AI' },
        ]),
      );
    } finally {
      await next.close();
    }
  });
});
