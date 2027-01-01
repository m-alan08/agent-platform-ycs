/**
 * Push messages for "Needs you": the real server, and a stand-in for a browser maker's push service
 * (a local HTTP server) that keeps what it was sent. What arrives is decrypted here as a browser
 * would, with code of its own.
 */
import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
  verify,
  createPublicKey,
} from 'node:crypto';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PushMessage } from '../packages/protocol/src';
import { loadConfig } from '../packages/backend/src/config';
import { messagesOf, waitingRows } from '../packages/backend/src/services/waiting';
import {
  MAX_PUSH_TEXT,
  encryptPush,
  isPushService,
  newVapidKeys,
  validVapid,
} from '../packages/backend/src/services/web-push';
import { YcsClient } from '../packages/client/src';
import { removeMember } from '../packages/storage/src';
import { startServer } from '../packages/backend/test/helpers';
import { type ChannelWorld, channelWorld } from './channel-world';

// --- a browser: its keys, and what it reads out of a message

function browser() {
  const own = createECDH('prime256v1');
  own.generateKeys();
  const auth = randomBytes(16);
  const keys = {
    p256dh: own.getPublicKey().toString('base64url'),
    auth: auth.toString('base64url'),
  };
  /** RFC 8291, from the receiving side. */
  const read = (body: Buffer): PushMessage => {
    const salt = body.subarray(0, 16);
    const theirs = body.subarray(21, 21 + body[20]!);
    const ikm = hkdfSync(
      'sha256',
      own.computeSecret(theirs),
      auth,
      Buffer.concat([Buffer.from('WebPush: info\0'), own.getPublicKey(), theirs]),
      32,
    );
    const part = (what: string, n: number) =>
      Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(`Content-Encoding: ${what}\0`), n));
    const sealed = body.subarray(21 + theirs.length);
    const open = createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12));
    open.setAuthTag(sealed.subarray(-16));
    const text = Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]);
    expect(text.at(-1)).toBe(2);
    return JSON.parse(text.subarray(0, -1).toString()) as PushMessage;
  };
  return { keys, read };
}

// --- a push service: takes what it is sent, or says that the browser is gone

interface Sent {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
let service: Server | undefined;
let w: ChannelWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
  await new Promise((r) => (service ? service.close(r) : r(null)));
  service = undefined;
});

async function pushService() {
  const sent: Sent[] = [];
  service = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      sent.push({ path: req.url!, headers: req.headers, body: Buffer.concat(parts) });
      res.statusCode = req.url!.startsWith('/gone')
        ? 410
        : req.url!.startsWith('/down')
          ? 500
          : 201;
      res.end();
    });
  });
  await new Promise<void>((r) => service!.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  return { sent, at, to: (path: string) => sent.filter((s) => s.path === path) };
}

const vapid = { ...newVapidKeys(), subject: 'mailto:ops@agentycs.test' };
const local = (url: URL) => url.hostname === '127.0.0.1';

async function world(push: boolean = true, waitingSettleMs = 20) {
  const service = await pushService();
  w = await channelWorld(push ? { push: { ...vapid, allows: local }, waitingSettleMs } : {});
  const fay = w.person('fay', { role: 'owner' });
  const ann = w.person('ann');
  const bob = w.person('bob');
  const eve = w.person('eve'); // in the organization, not in this project
  await w.project(fay, 'open', ann, bob);
  await w.project(fay, 'other', eve);
  const annBot = await w.bot(ann, 'open');
  const chat = await w.chat(ann, annBot, 'open', 'Fix the checkout total');
  await w.answer(annBot, { ok: { reply: 'The secret is 4711.' } });
  const device = (p: { as: { kind: 'human'; id: string } }, path: string) => {
    const b = browser();
    return { ...b, path, body: { as: p.as, endpoint: service.at + path, keys: b.keys } };
  };
  return { w, service, fay, ann, bob, eve, chat, device, told: () => w!.s.app.waiting.now() };
}

describe('a push message when something waits', () => {
  it('reaches the browsers of the person it waits for, and nobody else', async () => {
    const { w, service, fay, ann, bob, eve, chat, device, told } = await world();
    expect(await bob.api.pushInfo()).toEqual({ publicKey: vapid.publicKey });
    const phone = device(bob, '/bob-phone');
    const laptop = device(bob, '/bob-laptop');
    const others = [device(ann, '/ann'), device(fay, '/fay'), device(eve, '/eve')];
    await bob.api.subscribePush(phone.body);
    await bob.api.subscribePush(laptop.body);
    await ann.api.subscribePush(others[0]!.body);
    await fay.api.subscribePush(others[1]!.body);
    await eve.api.subscribePush(others[2]!.body);
    await told();
    expect(service.sent).toEqual([]);

    const given = await ann.api.handOverChat(chat.id, {
      as: ann.as,
      to: bob.id,
      note: 'Tax is left.',
    });
    // By itself, a moment after the change.
    await vi.waitFor(() => expect(service.to('/bob-phone')).toHaveLength(1));
    await told();
    expect(service.to('/bob-laptop')).toHaveLength(1);
    expect(service.sent).toHaveLength(2);

    const got = service.to('/bob-phone')[0]!;
    const message = phone.read(got.body);
    // What bob's own row of "Needs you" shows, and nothing else.
    expect(message).toEqual({
      title: 'ann hands over',
      body: 'Fix the checkout total',
      href: '/',
      tag: given.id,
    });
    expect(JSON.stringify(message)).not.toContain('4711');
    expect(JSON.stringify(message)).not.toContain('Tax is left');
    // Nobody in between reads it: not the text, not in the address or a header.
    const seen = got.body.toString('latin1') + JSON.stringify(got.headers) + got.path;
    expect(seen).not.toContain('checkout');
    expect(seen).not.toContain('hands over');
    expect(got.headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '86400',
    });
    // Signed by this server, for this push service and no other.
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(got.headers.authorization as string)!;
    expect(key).toBe(vapid.publicKey);
    const [head, claims, signature] = token!.split('.');
    const point = Buffer.from(vapid.publicKey, 'base64url');
    const ours = createPublicKey({
      format: 'jwk',
      key: {
        ...{ kty: 'EC', crv: 'P-256' },
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key: ours, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature!, 'base64url'),
      ),
    ).toBe(true);
    const said = JSON.parse(Buffer.from(claims!, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(said).toMatchObject({ aud: service.at, sub: vapid.subject });
    expect(said.exp).toBeGreaterThan(Date.now() / 1000);
    expect(said.exp).toBeLessThanOrEqual(Date.now() / 1000 + 24 * 3600);

    // The same thing is told once, whatever else changes.
    await w.chat(ann, await w.bot(ann, 'open', { key: 'two' }), 'open', 'Something else');
    await told();
    expect(service.sent).toHaveLength(2);
  });

  it('is turned on and off by the person for their own browser only', async () => {
    const { service, ann, bob, eve, chat, device, told, w } = await world();
    const phone = device(bob, '/bob-phone');
    // For somebody else, as an AI, or without being signed in: refused.
    await expect(ann.api.subscribePush(phone.body)).rejects.toMatchObject({ status: 403 });
    const bot = await w.bot(bob, 'open', { key: 'b' });
    await expect(bot.api.subscribePush({ ...phone.body, as: bot.as })).rejects.toMatchObject({
      status: 403,
    });
    expect((await w.s.call('POST', '/push/subscriptions', phone.body)).status).toBe(401);
    expect((await w.s.call('POST', '/push/unsubscribe', phone.body)).status).toBe(401);
    // Not an address of a browser's push service, or keys that are none: refused, and not written to.
    for (const wrong of [
      { endpoint: 'https://internal.example/hook' },
      { endpoint: 'file:///etc/passwd' },
      { endpoint: 'not an address' },
      { keys: { p256dh: 'AAAA', auth: phone.keys.auth } },
      { keys: { p256dh: phone.keys.p256dh, auth: 'AAAA' } },
    ])
      await expect(bob.api.subscribePush({ ...phone.body, ...wrong })).rejects.toMatchObject({
        status: 400,
      });
    expect(w.db.all('SELECT * FROM push_subscriptions')).toEqual([]);

    await bob.api.subscribePush(phone.body);
    await bob.api.subscribePush(phone.body); // twice is once
    expect(w.db.all('SELECT * FROM push_subscriptions')).toHaveLength(1);
    // A teammate or a stranger cannot turn it off: to them it is not there.
    for (const other of [ann, eve])
      await expect(
        other.api.unsubscribePush({ as: other.as, endpoint: phone.body.endpoint }),
      ).rejects.toMatchObject({ status: 404 });
    await expect(
      ann.api.unsubscribePush({ as: bob.as, endpoint: phone.body.endpoint }),
    ).rejects.toMatchObject({ status: 403 });
    expect(w.db.all('SELECT * FROM push_subscriptions')).toHaveLength(1);

    expect(await bob.api.unsubscribePush({ as: bob.as, endpoint: phone.body.endpoint })).toEqual({
      ok: true,
    });
    await expect(
      bob.api.unsubscribePush({ as: bob.as, endpoint: phone.body.endpoint }),
    ).rejects.toMatchObject({ status: 404 });
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    await told();
    expect(service.sent).toEqual([]);
  });

  it('forgets a browser that its push service calls gone, and tries nothing twice', async () => {
    const { service, ann, bob, chat, device, told, w } = await world();
    const old = device(bob, '/gone-old-phone');
    const down = device(bob, '/down-for-now');
    const phone = device(bob, '/bob-phone');
    for (const d of [old, down, phone]) await bob.api.subscribePush(d.body);
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    await told();
    expect(service.sent.map((s) => s.path)).toEqual([
      '/gone-old-phone',
      '/down-for-now',
      '/bob-phone',
    ]);
    const left = () =>
      w.db.all<{ endpoint: string }>('SELECT endpoint FROM push_subscriptions ORDER BY rowid');
    expect(left().map((r) => new URL(r.endpoint).pathname)).toEqual([
      '/down-for-now',
      '/bob-phone',
    ]);
    // Nothing is sent a second time, also not to the one that failed.
    await told();
    await told();
    expect(service.sent).toHaveLength(3);
  });

  it('tells nothing to somebody who left the organization', async () => {
    // Looked at only when asked here: else the look a moment after the handover may come first,
    // and tell bob rightly, while he still is a member.
    const { service, ann, bob, chat, device, told, w } = await world(true, 3_600_000);
    await bob.api.subscribePush(device(bob, '/bob-phone').body);
    await told();
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    removeMember(w.db, w.main, bob.id, w.now());
    // Their browsers are forgotten with them.
    expect(w.db.all('SELECT * FROM push_subscriptions')).toEqual([]);
    await told();
    expect(service.sent).toEqual([]);
  });

  it('forgets the browsers of somebody who left another way', async () => {
    const { service, ann, bob, chat, device, told, w } = await world(true, 3_600_000);
    await bob.api.subscribePush(device(bob, '/bob-phone').body);
    await ann.api.subscribePush(device(ann, '/ann').body);
    await told();
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    w.db.run('DELETE FROM workspace_members WHERE developer_id = ?', bob.id);
    await told();
    expect(service.sent).toEqual([]);
    expect(
      w.db.all<{ developer_id: string }>('SELECT developer_id FROM push_subscriptions'),
    ).toEqual([{ developer_id: ann.id }]);
  });

  it('does not tell of what waited before it was turned on', async () => {
    const { service, ann, bob, chat, device, told } = await world();
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    await told();
    await bob.api.subscribePush(device(bob, '/bob-phone').body);
    await told();
    expect(service.sent).toEqual([]);
  });

  it('is off without keys: nothing offers it, takes a browser, or sends', async () => {
    const { service, ann, bob, chat, device, told, w } = await world(false);
    expect(await bob.api.pushInfo()).toEqual({ publicKey: null });
    await expect(bob.api.subscribePush(device(bob, '/bob-phone').body)).rejects.toMatchObject({
      status: 404,
    });
    // Also one that is left from a time with keys gets nothing.
    const kept = device(bob, '/kept');
    w.db.run(
      `INSERT INTO push_subscriptions (endpoint, developer_id, workspace_id, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ...[kept.body.endpoint, bob.id, w.main, kept.keys.p256dh, kept.keys.auth, w.now()],
    );
    await told();
    await ann.api.handOverChat(chat.id, { as: ann.as, to: bob.id });
    await told();
    expect(service.sent).toEqual([]);
  });
});

describe('on one computer without sign-in', () => {
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  afterEach(async () => {
    await s?.close();
    s?.cleanup();
    s = undefined;
  });

  it('works the same, for the person a browser was turned on for', async () => {
    const service = await pushService();
    s = await startServer(undefined, undefined, {
      push: { ...vapid, allows: local },
      waitingSettleMs: 20,
    });
    const warned = vi.spyOn(console, 'warn');
    const api = new YcsClient({ baseUrl: s.url });
    await api.createProject({ slug: 'shop', name: 'Shop' });
    const ai = async (handle: string) =>
      (
        await api.register({
          agent: {
            ...{ agentKey: `${handle}:bot`, provider: 'claude-code', displayName: 'Claude' },
            ...{ origin: 'test_client', capabilities: ['managed_runs'] },
          },
          developer: { handle },
          session: { project: 'shop' },
        })
      ).agent;
    const [anns, bobs] = [await ai('ann'), await ai('bob')];
    const [ann, bob] = [anns, bobs].map((a) => ({ kind: 'human' as const, id: a.developerId }));
    const phone = browser();
    await api.subscribePush({ as: bob!, endpoint: `${service.at}/bob`, keys: phone.keys });
    const { chat } = await api.startChat({
      ...{ as: ann!, project: 'shop', text: 'Fix the total', agentId: anns.id },
    });
    const given = await api.handOverChat(chat.id, { as: ann!, to: bob!.id });
    await vi.waitFor(() => expect(service.sent).toHaveLength(1));
    expect(phone.read(service.sent[0]!.body)).toEqual({
      ...{ title: 'ann hands over', body: 'Fix the total', href: '/', tag: given.id },
    });
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });
});

describe('the keys of the server', () => {
  const env = (more: Record<string, string>) =>
    loadConfig({ YCS_DB: '/tmp/ycs-push-test.sqlite', YCS_ISOLATED: '1', ...more });
  const set = {
    YCS_PUSH_PUBLIC_KEY: vapid.publicKey,
    YCS_PUSH_PRIVATE_KEY: vapid.privateKey,
    YCS_PUSH_SUBJECT: vapid.subject,
  };

  it('are all there or none, and a pair', () => {
    expect(env({})).not.toHaveProperty('push');
    expect(env(set).push).toEqual(vapid);
    expect(() => env({ YCS_PUSH_PUBLIC_KEY: vapid.publicKey })).toThrow(
      /also need YCS_PUSH_PRIVATE_KEY, YCS_PUSH_SUBJECT/,
    );
    const other = newVapidKeys();
    let said = '';
    try {
      env({ ...set, YCS_PUSH_PRIVATE_KEY: other.privateKey });
    } catch (e) {
      said = (e as Error).message;
    }
    expect(said).toMatch(/not a pair/);
    // What is written to a log holds no key.
    expect(said).not.toContain(other.privateKey);
    expect(() => env({ ...set, YCS_PUSH_SUBJECT: 'ops' })).toThrow(/mailto/);
    expect(validVapid(newVapidKeys())).toBe(true);
  });
});

describe('which addresses are written to', () => {
  it('are the push services of the makers of browsers, over https', () => {
    const ok = (v: string) => isPushService(new URL(v));
    expect(ok('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(ok('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(ok('https://web.push.apple.com/abc')).toBe(true);
    expect(ok('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true);
    expect(ok('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(ok('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(ok('https://evilpush.apple.com/x')).toBe(false);
    expect(ok('https://user@web.push.apple.com/x')).toBe(false);
    expect(ok('https://web.push.apple.com:8443/x')).toBe(false);
    expect(ok('https://127.0.0.1/x')).toBe(false);
    expect(ok('https://169.254.169.254/latest/meta-data')).toBe(false);
  });
});

describe('what a message says', () => {
  const chat = (more: object) =>
    ({
      ...{ id: 'chat_1', ownerId: 'me', projectId: 'p', title: 'Soup', updatedAt: 't1' },
      status: { state: 'working' },
      ...more,
    }) as never;

  it('is the row of one’s own chat that asks or stopped, never a teammate’s', () => {
    const rows = waitingRows({
      me: 'me',
      chats: [
        chat({ status: { state: 'working', asks: true } }),
        chat({ id: 'chat_2', title: 'Bread', status: { state: 'stopped', paused: true } }),
        chat({ id: 'chat_3', title: 'Done', status: { state: 'done' } }),
        chat({ id: 'chat_4', title: 'Failed', status: { state: 'failed' } }),
        chat({
          id: 'chat_5',
          ownerId: 'sam',
          title: 'Sam’s',
          status: { state: 'working', asks: true },
        }),
      ],
    });
    expect(rows.map((r) => [r.title, r.body, r.href, r.tag])).toEqual([
      ['Soup', 'Needs your answer', '/chats/chat_1', 'chat_1'],
      ['Bread', 'Stopped for a teammate’s work', '/chats/chat_2', 'chat_2'],
    ]);
  });

  it('is one message for many at once, and fits in one', () => {
    const rows = waitingRows({
      me: 'me',
      chats: [1, 2, 3, 4].map((n) =>
        chat({
          id: `chat_${n}`,
          title: 'x'.repeat(5000),
          status: { state: 'working', asks: true },
        }),
      ),
    });
    expect(messagesOf(rows)).toEqual([
      { title: '4 things need you', body: '', href: '/', tag: 'needs' },
    ]);
    expect(messagesOf(rows.slice(0, 3))).toHaveLength(3);
    expect(() => encryptPush(Buffer.alloc(MAX_PUSH_TEXT + 1), browser().keys)).toThrow(/too long/);
    expect(encryptPush(Buffer.alloc(MAX_PUSH_TEXT), browser().keys)).toHaveLength(4096);
  });
});

describe('when the server looks', () => {
  it('asks again who is a member at the moment of sending', async () => {
    const { watchWaiting } = await import('../packages/backend/src/services/waiting');
    w = await channelWorld();
    const bob = w.person('bob');
    const db = w.db;
    const devices = ['one', 'two'].map((name) => ({ name, ...browser() }));
    const subscribed = () => {
      for (const d of devices)
        db.run(
          `INSERT INTO push_subscriptions (endpoint, developer_id, workspace_id, p256dh, auth, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          ...[`https://127.0.0.1/${d.name}`, bob.id, w!.main, d.keys.p256dh, d.keys.auth, w!.now()],
        );
    };
    const member = db.get<Record<string, string | null>>(
      'SELECT * FROM workspace_members WHERE developer_id = ?',
      bob.id,
    )!;
    const leaves = () => db.run('DELETE FROM workspace_members WHERE developer_id = ?', bob.id);
    const left = () => db.all('SELECT * FROM push_subscriptions');
    const handover = (id: string) => [
      { id, from: { name: 'ann' }, title: 'Fix the total', projectId: 'project_x' },
    ];
    let during: 'read' | 'send' | undefined;
    let waits: string | undefined;
    const sent: string[] = [];
    const watch = watchWaiting({
      ...{ ctx: w.s.app.ctx, authRequired: true, settleMs: 5, dashboardUrl: '', vapid },
      // Asked as a member; gone before the answer is there.
      read: (_as, target) => {
        if (during === 'read') leaves();
        return Promise.resolve(target.startsWith('/handovers') && waits ? handover(waits) : []);
      },
      post: (url) => {
        sent.push(new URL(url).pathname);
        if (during === 'send') leaves();
        return Promise.resolve({ status: 201 });
      },
    });

    // Leaves while what waits for them is read: nothing is sent, and their browsers are forgotten.
    subscribed();
    [during, waits] = ['read', 'handover_1'];
    await watch.now();
    expect(sent).toEqual([]);
    expect(left()).toEqual([]);

    // Leaves while the first browser is told: the second is not.
    db.run(
      `INSERT INTO workspace_members (${Object.keys(member).join(', ')})
       VALUES (${Object.keys(member).map(() => '?')})`,
      ...Object.values(member),
    );
    subscribed();
    [during, waits] = ['send', 'handover_2'];
    await watch.now();
    expect(sent).toEqual(['/one']);
    expect(left()).toEqual([]);
    watch.close();
  });

  it('is not for every word of an answer, but for a question in it', async () => {
    const { watchWaiting } = await import('../packages/backend/src/services/waiting');
    const read = vi.fn(() => Promise.resolve([]));
    w = await channelWorld();
    const bob = w.person('bob');
    const phone = browser();
    w.db.run(
      `INSERT INTO push_subscriptions (endpoint, developer_id, workspace_id, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ...['https://127.0.0.1/x', bob.id, w.main, phone.keys.p256dh, phone.keys.auth, w.now()],
    );
    const watch = watchWaiting({
      ...{ ctx: w.s.app.ctx, authRequired: true, read, settleMs: 5, dashboardUrl: '' },
      ...{ vapid, post: () => Promise.resolve({ status: 201 }) },
    });
    const looked = async () => {
      await new Promise((r) => setTimeout(r, 40));
      const n = read.mock.calls.length;
      read.mockClear();
      return n;
    };
    const text = { append: { id: 'p1', field: 'text', text: 'More words' } };
    watch.changed({ type: 'chat.live' });
    watch.changed({ type: 'chat.parts', data: { runId: 'r', rev: 1, changes: [text] } });
    watch.changed({
      type: 'chat.parts',
      data: { runId: 'r', rev: 2, changes: [{ set: { kind: 'text' } }] },
    });
    expect(await looked()).toBe(0);
    watch.changed({
      type: 'chat.parts',
      data: { runId: 'r', rev: 3, changes: [{ set: { kind: 'ask' } }] },
    });
    // Once for all that changes in the same moment: questions, handovers, chats.
    watch.changed({ type: 'task.updated' });
    watch.changed({ type: 'run.updated' });
    expect(await looked()).toBe(3);
    watch.close();
    watch.changed({ type: 'task.updated' });
    expect(await looked()).toBe(0);
  });
});
