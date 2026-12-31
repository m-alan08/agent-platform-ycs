/**
 * Two reads also write: fetching one's inbox marks its messages delivered, and an agent's read of a
 * project's context is recorded. A page of another site, open in a browser on the same computer, can
 * make that browser send a GET here without any right to read the answer. It must not mark anything.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Message } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const P = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>>;
let who: Awaited<ReturnType<typeof bootstrap>>;
beforeEach(async () => {
  s = await startServer(); // local mode: no sign-in
  who = await bootstrap(s);
  const sent = await s.call('POST', '/messages', {
    ...{ project: P, as: ref(who.codex), to: ref(who.claude), body: 'Look at this.' },
  });
  expect(sent.status).toBe(201);
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});

const me = () => `agent:${who.claude.id}`;
type Inbox = { messages: Message[] };
const inbox = (headers?: Record<string, string>) =>
  s.call<Inbox>('GET', `/inbox?as=${me()}&recipient=${me()}`, undefined, headers);
const peek = async () =>
  (await s.call<Inbox>('GET', `/inbox?recipient=${me()}&peek=true&include=all`)).data.messages.map(
    (m) => m.delivery.state,
  );
const context = (headers?: Record<string, string>) =>
  s.call('GET', `/projects/${P}/context?for=${me()}`, undefined, headers);
const reads = () => s.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM context_reads')!.n;

/** What a browser adds by itself to a request that a page of another site made it send. */
const OTHER_PAGES: Array<[string, Record<string, string>]> = [
  ['an image on another site', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' }],
  ['a link from another site', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }],
  [
    'a page on another port of this computer',
    { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' },
  ],
];

describe.each(OTHER_PAGES)('%s', (_name, headers) => {
  it('does not mark an inbox as delivered', async () => {
    const r = await inbox(headers);
    expect(r.status).toBe(403);
    expect(await peek()).toEqual(['queued']);
  });

  it('does not record that an agent read the context', async () => {
    const before = reads();
    expect((await context(headers)).status).toBe(403);
    expect(reads()).toBe(before);
  });

  it('may still be shown what marks nothing', async () => {
    const peeked = await s.call('GET', `/inbox?recipient=${me()}&peek=true`, undefined, headers);
    expect(peeked.status).toBe(200);
    expect((await s.call('GET', `/projects/${P}/context`, undefined, headers)).status).toBe(200);
    expect(await peek()).toEqual(['queued']);
  });
});

describe('the programs and pages that are meant to', () => {
  it('a command line, which sends none of these headers', async () => {
    const before = reads();
    expect((await context()).status).toBe(200);
    expect(reads()).toBe(before + 1);
    expect((await inbox()).status).toBe(200);
    expect(await peek()).toEqual(['delivered']);
  });

  it('the dashboard, which names its own address', async () => {
    const origin = 'http://localhost:3317'; // as the test server is started
    const headers = { Origin: origin, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' };
    expect((await inbox(headers)).status).toBe(200);
    expect(await peek()).toEqual(['delivered']);
  });

  it('a page of this server itself, and an address typed by hand', async () => {
    expect((await context({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
    expect((await inbox({ 'Sec-Fetch-Site': 'none' })).status).toBe(200);
  });
});
