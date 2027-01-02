/**
 * Push messages, as far as it is decided without a browser: whether the switch is there, what the
 * page's worker shows of a message, and that the server tells of the same rows with the same words
 * as the page's own notices.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { AgentQuestion, ChatHandover, ChatListItem } from '@ycs/protocol';
import { waitingRows } from '../../../packages/backend/src/services/waiting';
import { blockingRows } from '../src/lib/need-notices';
import { isIos, keyBytes, placeIn, pushNow, sameBytes } from '../src/lib/push';

const can = {
  ...{ key: 'BKey', app: false, ios: false, standalone: false, able: true },
  ...{ permission: 'default' as const, subscribed: false },
};

describe('the switch for push messages', () => {
  it('is not there without the server’s keys, in the app, or where the browser cannot', () => {
    expect(pushNow({ ...can, key: null })).toBe('impossible');
    expect(pushNow({ ...can, key: null, ios: true })).toBe('impossible');
    expect(pushNow({ ...can, app: true })).toBe('impossible');
    expect(pushNow({ ...can, able: false })).toBe('impossible');
  });

  it('says on an iPhone that the page belongs on the Home Screen first, and only there', () => {
    // Safari in a tab has no push messages at all.
    expect(pushNow({ ...can, ios: true, able: false })).toBe('home-screen');
    expect(pushNow({ ...can, ios: true, standalone: true })).toBe('off');
    expect(pushNow({ ...can, ios: false, standalone: false })).toBe('off');
  });

  it('is on only with the person’s yes and a subscription', () => {
    expect(pushNow({ ...can, permission: 'granted' })).toBe('off');
    expect(pushNow({ ...can, subscribed: true })).toBe('off');
    expect(pushNow({ ...can, permission: 'granted', subscribed: true })).toBe('on');
    expect(pushNow({ ...can, permission: 'denied', subscribed: true })).toBe('refused');
  });

  it('knows an iPhone and an iPad, which calls itself a Mac', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    expect(isIos({ userAgent: iphone })).toBe(true);
    expect(isIos({ userAgent: mac, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: mac, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' })).toBe(false);
  });

  it('gives the browser the server’s key as bytes', () => {
    const bytes = keyBytes('BP_-AAEC');
    expect([...bytes]).toEqual([...Buffer.from('BP_-AAEC', 'base64url')]);
    expect(sameBytes(bytes.buffer, keyBytes('BP_-AAEC'))).toBe(true);
    expect(sameBytes(bytes.buffer, keyBytes('BP_-AAED'))).toBe(false);
    expect(sameBytes(bytes.buffer, keyBytes('BP_-'))).toBe(false);
    expect(sameBytes(null, bytes)).toBe(true);
  });

  it('opens only places inside these pages', () => {
    expect(placeIn('/chats/chat_1')).toBe('/chats/chat_1');
    expect(placeIn('/')).toBe('/');
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      'javascript:alert(1)',
      '',
      7,
      null,
    ])
      expect(placeIn(bad)).toBe('/');
  });
});

// --- the server's rows and the page's own notices

const question = (more: Partial<AgentQuestion>) =>
  ({
    ...{ id: 'question_1', projectId: 'project_1', text: 'Which port does it listen on?' },
    ...{
      fromName: 'Claude',
      fromOwner: { id: 'ana', name: 'Ana' },
      toOwner: { id: 'me', name: 'Me' },
    },
    state: 'waiting',
    ...more,
  }) as AgentQuestion;
const chat = (id: string, ownerId: string, status: object, more: object = {}) =>
  ({
    ...{
      id,
      ownerId,
      projectId: 'project_1',
      title: `Chat ${id}`,
      updatedAt: '2027-01-01T10:00:00Z',
    },
    ...{ status: { state: 'working', ...status }, ...more },
  }) as ChatListItem;

const askedBack = {
  ...{ number: 7, url: 'https://github.com/a/b/pull/7', state: 'open', asksYou: true },
  checks: { state: 'failing', failing: ['test'] },
};

describe('what the server tells of', () => {
  const now = {
    me: 'me',
    questions: [
      question({}),
      question({ id: 'question_2', toChatId: 'chat_9', text: 'x'.repeat(900) } as never),
      question({ id: 'question_3', post: { channelId: 'channel_1' } } as never),
      question({ id: 'question_4', fromOwner: { id: 'me', name: 'Me' } } as never),
    ],
    handovers: [
      { id: 'handover_1', projectId: 'project_1', title: 'Fix the total', note: 'Private note' },
    ].map((h) => ({ ...h, from: { id: 'ana', name: 'Ana' } }) as unknown as ChatHandover),
    chats: [
      chat('a', 'me', { asks: true }),
      chat('b', 'me', { state: 'stopped', paused: true }),
      chat('c', 'me', { state: 'done' }, { unread: true }),
      chat('d', 'me', { state: 'failed' }),
      chat('e', 'me', { state: 'unavailable', computer: 'signed_out' }),
      chat('f', 'ana', { asks: true }),
      chat('g', 'ana', { state: 'stopped', paused: true }),
      chat('h', 'me', { state: 'done' }, { pullRequest: askedBack }),
      chat('i', 'ana', { state: 'done' }, { pullRequest: askedBack }),
      chat('j', 'me', { state: 'working' }, { pullRequest: askedBack }),
    ],
  };

  it('is the same rows with the same words as the page’s own notices', () => {
    const page = blockingRows(now);
    const server = waitingRows(now);
    expect(server.map(({ key, title, body, href }) => ({ key, title, body, href }))).toEqual(page);
    expect(page.map((r) => r.key)).toEqual([
      ...['question_1', 'question_2', 'question_3', 'question_4', 'handover_1'],
      ...['a:asks:2027-01-01T10:00:00Z', 'b:asks:2027-01-01T10:00:00Z'],
      'h:asks:2027-01-01T10:00:00Z',
    ]);
    expect(page.at(-1)).toMatchObject({ body: 'Needs your answer', href: '/chats/h' });
    // Nothing of a teammate's chat, no note that the row does not show, and no endless text.
    const said = JSON.stringify(server);
    expect(said).not.toMatch(/Chat f|Chat g|Private note/);
    expect(Math.max(...server.map((r) => r.body.length))).toBe(200);
    // A message replaces the page's own notice of the same thing.
    expect(server.map((r) => r.tag)).toEqual([
      ...['question_1', 'question_2', 'question_3', 'question_4', 'handover_1', 'a', 'b', 'h'],
    ]);
  });
});

// --- the page's worker, run as a browser would

function worker() {
  const heard: Record<string, (e: never) => void> = {};
  const shown = vi.fn(() => Promise.resolve());
  const clients = {
    claim: vi.fn(),
    openWindow: vi.fn(() => Promise.resolve()),
    matchAll: vi.fn((): Promise<unknown[]> => Promise.resolve([])),
  };
  const self = {
    addEventListener: (type: string, fn: (e: never) => void) => void (heard[type] = fn),
    skipWaiting: vi.fn(),
    registration: { showNotification: shown },
    clients,
  };
  runInNewContext(readFileSync(join(__dirname, '../public/sw.js'), 'utf8'), { self });
  const send = async (type: string, event: object) => {
    const waits: Array<Promise<unknown>> = [];
    heard[type]!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) } as never);
    await Promise.all(waits);
  };
  return { shown, clients, send };
}

describe('the page’s worker', () => {
  it('shows what the server sent, and always something', async () => {
    const { shown, send } = worker();
    const message = {
      title: 'Ana hands over',
      body: 'Fix the total',
      href: '/',
      tag: 'handover_1',
    };
    await send('push', { data: { json: () => message } });
    expect(shown).toHaveBeenLastCalledWith('Ana hands over', {
      ...{ body: 'Fix the total', icon: '/icon-192.png' },
      ...{ data: { href: '/' }, tag: 'handover_1' },
    });
    // Nothing readable, or nothing at all: still a notice, or the browser takes the permission away.
    await send('push', { data: { json: () => JSON.parse('{') as unknown } });
    await send('push', { data: null });
    await send('push', { data: { json: () => ({ title: 7, href: 'https://evil.example' }) } });
    expect(shown).toHaveBeenCalledTimes(4);
    expect(shown).toHaveBeenLastCalledWith('Agentycs', {
      ...{ body: '', icon: '/icon-192.png', data: { href: '/' } },
    });
  });

  it('opens the row’s place on a tap: in the page that is open, or a new one', async () => {
    const { clients, send } = worker();
    const tap = (href: unknown) => ({ notification: { close: vi.fn(), data: { href } } });
    await send('notificationclick', tap('/chats/chat_1'));
    expect(clients.openWindow).toHaveBeenLastCalledWith('/chats/chat_1');
    await send('notificationclick', tap('//evil.example/x'));
    expect(clients.openWindow).toHaveBeenLastCalledWith('/');

    const page = { visibilityState: 'visible', postMessage: vi.fn(), focus: vi.fn() };
    clients.matchAll.mockResolvedValue([{ visibilityState: 'hidden' }, page]);
    await send('notificationclick', tap('/chats/chat_2'));
    expect(page.postMessage).toHaveBeenCalledWith({ type: 'agentycs:open', href: '/chats/chat_2' });
    expect(page.focus).toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledTimes(2);
  });
});
