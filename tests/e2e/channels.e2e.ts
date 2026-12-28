/**
 * Channels in the browser, in real Chrome against an ISOLATED shared server: writing, threads, "@",
 * what is new, muting, adding, a server that fails, buttons under what happened, one screen for a
 * thread on a phone, the keyboard alone, how often it asks, and an older server. What happens in chats
 * is typed answers put in place of the server's. The dashboard must already run (default
 * http://127.0.0.1:3317; YCS_DASHBOARD_URL). Usage: pnpm test:e2e:channels. YCS_E2E_SHOTS=<folder>
 * keeps screenshots.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, type Route, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import {
  type AgentQuestion,
  type Channel,
  type ChannelPost,
  type ChannelsView,
  type PostAuthor,
  type PostThread,
  type PostsPage,
  newId,
} from '../../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src/index';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-channels-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  auth: 'required',
  managedRuns: 'on',
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const caller =
  (token: string) =>
  async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(api + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const j = (await res.json()) as { data: T; error?: { message: string } };
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${j.error?.message}`);
    return j.data;
  };

const db = app.db;
const now = () => new Date().toISOString();
const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
const person = (name: string, role: 'owner' | 'member') => {
  const id = newId('developer');
  const handle = name.toLowerCase();
  db.run(
    'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
    id,
    handle,
    JSON.stringify({ schemaVersion: 1, id, handle, displayName: name, createdAt: now() }),
  );
  addMember(db, ws.id, id, role, now());
  const of = { kind: 'human' as const, workspaceId: ws.id, developerId: id };
  const { token } = issueCredential(db, { ...of, label: 'e2e', nowIso: now() });
  return { id, name, handle, token, ref: { kind: 'human' as const, id }, call: caller(token) };
};
type Person = ReturnType<typeof person>;
const bot = async (p: Person, name: string, provider: string, project = 'shop') => {
  const r = await p.call<{ agent: { id: string }; credential: { token: string } }>(
    'POST',
    '/agents/register',
    {
      agent: {
        ...{ agentKey: `${p.handle}:${name}`, provider, displayName: name, origin: 'live' },
        capabilities: ['managed_runs'],
      },
      developer: { handle: p.handle },
      session: { project, status: 'idle' },
    },
  );
  const as = { kind: 'agent' as const, id: r.agent.id };
  return { as, call: caller(r.credential.token) };
};
const chat = async (p: Person, agentId: string, text: string) =>
  (
    await p.call<{ chat: { id: string; title: string } }>('POST', '/chats', {
      ...{ as: p.ref, project: 'shop', text, agentId },
    })
  ).chat;
const say = (p: Person, channel: string, body: string, more: object = {}) =>
  p.call<ChannelPost>('POST', `/channels/${channel}/posts`, { as: p.ref, body, ...more });
const channelsOf = async (p: Person) =>
  (await p.call<ChannelsView>('GET', `/channels?as=human:${p.id}`)).projects.flatMap(
    (x) => x.channels,
  );

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
type Theme = 'dark' | 'light';
const open = async (p: Person, path: string, theme: Theme = 'light', width = 1280) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 500 ? 780 : 820 },
    deviceScaleFactor: 2,
    ...(width < 500 ? { hasTouch: true, isMobile: true } : {}),
    locale: 'en-GB',
  });
  // tsx names the functions that are sent to the page with a helper of its own.
  await context.addInitScript('globalThis.__name = (f) => f');
  await context.addInitScript(
    ([apiUrl, token, t]) => {
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token }));
      localStorage.setItem('ycs.theme', t!);
    },
    [api, p.token, theme],
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return (shown = page);
};
const answer = async (route: Route, data: unknown, status = 200) =>
  route.fulfill({
    status,
    headers: {
      'access-control-allow-origin': base,
      'access-control-allow-credentials': 'true',
    },
    json: status < 400 ? { data } : { error: data },
  });
/** GET only: the browser's own question before a request goes to the server. */
const put = (page: Page, path: RegExp, data: () => unknown) =>
  page.route(path, (r) => (r.request().method() === 'GET' ? answer(r, data()) : r.fallback()));
const wide = (page: Page) =>
  page.evaluate(() => {
    const over = [...document.querySelectorAll<HTMLElement>('main *')].filter(
      (e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('pre,.sr-only'),
    );
    return Math.max(
      document.documentElement.scrollWidth - innerWidth,
      over.length && over[0]!.getBoundingClientRect().right - innerWidth,
    );
  });
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(350);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const feed = (page: Page) => page.getByRole('log', { name: 'Messages' });
const thread = (page: Page) => page.getByRole('log', { name: 'Replies' });
const channelRow = (page: Page, name: RegExp | string) =>
  page.getByRole('region', { name: 'Channels' }).getByRole('link', { name });
const box = (page: Page) => page.getByPlaceholder('Message everyone, or @ an AI');

try {
  const maya = person('Maya', 'owner');
  const sam = person('Sam', 'member');
  const priya = person('Priya', 'member');
  const leo = person('Leo', 'member');
  await maya.call('POST', '/projects', { slug: 'shop', name: 'shop' });
  await maya.call('POST', '/projects', { slug: 'lab', name: 'lab' });
  for (const p of [sam, priya, leo])
    await maya.call('POST', '/projects/shop/access', { developer: p.handle });
  const mayas = await bot(maya, 'Claude', 'claude-code');
  const sams = await bot(sam, 'ChatGPT', 'codex');
  const own = await chat(maya, mayas.as.id, 'Discount over $100');
  const tax = await chat(sam, sams.as.id, 'Sales tax');
  await chat(sam, sams.as.id, 'Product photos');
  const shop = (await channelsOf(maya)).find((c) => c.projectName === 'shop')!;
  const home = `/channels/${shop.id}`;

  // --- the sidebar
  const page = await open(maya, '/');
  await channelRow(page, 'shop').waitFor();
  check(
    (await channelRow(page, /./).count()) === 2,
    'sidebar: a project with one channel is one row',
  );
  const side = page.getByRole('navigation', { name: 'Primary' });
  await side.locator('summary').click();
  check(
    (await side.getByRole('link', { name: 'Messages' }).count()) === 0,
    'sidebar: Messages left "More"',
  );
  await side.locator('summary').click();
  const people = page.getByRole('region', { name: 'Team' });
  await people.getByRole('button', { name: /^Sam/ }).click();
  await people.getByRole('link', { name: /Sales tax/ }).waitFor();
  check(
    (await people.getByRole('img', { name: /^ChatGPT/ }).count()) === 1 &&
      (await people.getByRole('link').count()) === 2,
    'sidebar: a person opens their chats, and their AIs have names',
  );
  await page.getByRole('searchbox', { name: 'Search chats' }).fill('photos');
  await page.getByRole('list', { name: 'Chats found' }).getByText('Product photos').waitFor();
  await page.getByRole('searchbox', { name: 'Search chats' }).fill('');

  // --- writing
  await channelRow(page, 'shop').click();
  await feed(page).getByText('Nothing yet').waitFor();
  check(
    (await page.getByRole('link', { name: 'Invite' }).count()) === 0,
    'empty: not alone, no Invite',
  );
  await page.getByRole('heading', { level: 1, name: '# shop' }).waitFor();
  check((await page.locator('h1').count()) === 1, 'one main heading');
  await box(page).fill('Carts over $100 should get 10% off.');
  await box(page).press('Shift+Enter');
  await box(page).pressSequentially('From Monday.');
  await box(page).press('Enter');
  await feed(page).getByText('From Monday.').waitFor();
  check((await box(page).inputValue()) === '', 'send: Enter sends, Shift+Enter is a new line');
  await page.waitForTimeout(2500);
  check((await feed(page).getByRole('article').count()) === 1, 'send: it is there once');
  await box(page).fill('にほん');
  await box(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  check((await box(page).inputValue()) === 'にほん', 'send: not while letters are put together');
  await box(page).fill('A draft');
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await channelRow(page, 'shop').click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('textarea')].some((t) => t.value === 'A draft'),
  );
  check(true, 'draft: it is kept');
  await box(page).fill('');

  // --- somebody else, live, and what is new
  const theirs = await say(sam, shop.id, 'I take the **sales tax**. <img src=x onerror=alert(1)>');
  await feed(page).getByText('I take the sales tax').waitFor();
  check(
    (await feed(page).locator('img').count()) === 0,
    'live: it comes by itself, and is never HTML',
  );
  check(
    (await feed(page).getAttribute('aria-live')) === 'polite',
    'live: what comes is read aloud',
  );
  const other = await open(sam, home);
  await feed(other).getByText('I take the').waitFor();

  // --- a thread
  shown = page;
  const line = feed(page).locator(`[data-id="${theirs.id}"]`);
  await line.hover();
  await line.getByRole('button', { name: 'Reply to Sam' }).click();
  await page.waitForURL(`**${home}?thread=${theirs.id}`);
  const reply = page.getByRole('textbox', { name: 'Reply' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Reply');
  check(await feed(page).isVisible(), 'thread: beside the feed, and the focus is in it');
  await reply.fill('Before or after the discount?');
  await reply.press('Enter');
  await thread(page).getByText('Before or after').waitFor();
  await line.getByRole('button', { name: '1 reply' }).waitFor();
  check(true, 'thread: a reply, and the line says so');
  await channelRow(other, /shop.*1 for you|1 for you/).waitFor();
  check(true, 'for you: a reply to one’s own post is a number');
  shown = other;
  await feed(other).getByRole('button', { name: '1 reply' }).click();
  await thread(other).getByText('Before or after').waitFor();
  await channelRow(other, /for you/).waitFor({ state: 'detached' });
  check(true, 'for you: gone once it was on the screen');
  shown = page;
  await page.keyboard.press('Escape');
  await page.waitForURL(`**${home}`);
  check(
    await line
      .getByRole('button', { name: '1 reply' })
      .evaluate((b) => b === document.activeElement),
    'thread: Escape closes it, and the focus is back at its line',
  );
  await page.goForward();
  await thread(page).getByText('Before or after').waitFor();
  await page.goBack();
  await thread(page).waitFor({ state: 'detached' });
  check(true, 'thread: the browser’s own buttons work');

  // --- edit and delete
  const mine = feed(page).getByRole('article').filter({ hasText: 'From Monday' });
  await mine.hover();
  await mine.getByRole('button', { name: 'Your message' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = page.getByRole('textbox', { name: 'Edit' });
  await edit.fill('Carts over $100 get 10% off.');
  await edit.press('Enter');
  await feed(page).getByText('Edited').waitFor();
  await feed(other).getByText('get 10% off.').waitFor();
  check(true, 'edit: here, and in the other window');
  await box(page).fill('Oops');
  await box(page).press('Enter');
  const oops = feed(page).getByRole('article').filter({ hasText: 'Oops' });
  await oops.getByRole('button', { name: 'Your message' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page
    .getByRole('dialog', { name: 'Delete this message?' })
    .getByText('Delete', { exact: true })
    .click();
  await oops.waitFor({ state: 'detached' });
  check(true, 'delete: with the keyboard, after one question');

  // --- "@"
  await box(page).pressSequentially('Hi @sam');
  const list = page.getByRole('listbox', { name: 'People and AIs' });
  await list.waitFor();
  await shot(page, 'mention-1280-light');
  check(
    (await list.getByRole('option').allInnerTexts())
      .map((t) => t.replace(/\s+/g, ' '))
      .join('|') === 'S Sam|X Sam’s ChatGPT Product photos|X Sam’s ChatGPT Sales tax',
    'mention: people first, then the chats of their AIs',
  );
  await box(page).press('Enter');
  check((await box(page).inputValue()) === 'Hi @Sam ', 'mention: Enter puts the name in');
  await box(page).pressSequentially('and @sales');
  await list.getByRole('option').waitFor();
  await box(page).press('Tab');
  await box(page).press('Backspace');
  await box(page).press('Backspace'); // the second one means nobody now
  await box(page).press('Escape'); // the list is offered again
  const [posted] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/posts')),
    box(page).press('Enter'),
  ]);
  const body = posted.postDataJSON() as { mentions: unknown[]; body: string };
  check(
    JSON.stringify(body.mentions) === JSON.stringify([{ personId: sam.id }]),
    'mention: sent by id, and without the one that was edited away',
  );

  // --- a server that fails
  let keys: string[] = [];
  let mode: 'lost' | 'refused' | 'on' = 'lost';
  await page.route(/\/channels\/[^/]+\/posts$/, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    keys.push((r.request().postDataJSON() as { clientMessageId: string }).clientMessageId);
    if (mode === 'lost') return r.abort();
    if (mode === 'refused')
      return answer(r, { code: 'invalid_request', message: 'This looks like a key.' }, 400);
    return r.fallback();
  });
  await box(page).fill('Is it live?');
  await box(page).press('Enter');
  await feed(page).getByText('Not sent').waitFor();
  mode = 'on';
  await feed(page).getByRole('button', { name: 'Try again' }).click();
  await feed(page).getByText('Not sent').waitFor({ state: 'detached' });
  await feed(other).getByText('Is it live?').waitFor();
  check(
    keys.length === 2 && keys[0] === keys[1],
    'failure: kept as "Not sent", tried again with the same key',
  );
  mode = 'refused';
  keys = [];
  await box(page).fill('secret');
  await box(page).press('Enter');
  await page.getByText('This looks like a key.').waitFor();
  check(
    (await box(page).inputValue()) === 'secret',
    'refused: the words are back, with the reason',
  );
  await box(page).fill('');
  await page.unroute(/\/channels\/[^/]+\/posts$/);

  // --- mute, add, rename, archive
  await page.getByRole('button', { name: '# shop' }).click();
  await page.getByRole('menuitem', { name: 'Mute', exact: true }).click();
  await channelRow(page, /muted/).waitFor();
  await page.getByRole('button', { name: 'Add a channel' }).click();
  await page.getByRole('textbox', { name: 'Name of the channel' }).fill('checkout');
  check(
    await page.getByRole('combobox', { name: 'Project' }).isVisible(),
    'add: asks for the project of several',
  );
  await page.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'shop' });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: '# checkout' }).waitFor();
  const rows = await page.getByRole('region', { name: 'Channels' }).locator('h3,a').allInnerTexts();
  check(
    rows.map((r) => r.replace(/[\s#]+/g, ' ').trim()).join('|') ===
      'lab|general|shop|general , muted|checkout',
    `sidebar: by project once one has two (${rows.map((r) => r.replace(/\s+/g, ' ')).join('|')})`,
  );
  const checkout = (await channelsOf(maya)).find((c) => c.name === 'checkout')!;
  await say(sam, shop.id, 'Quiet, please');
  await page.waitForTimeout(3000);
  check(
    (await channelRow(page, /muted/).getByRole('img', { name: 'New' }).count()) === 0,
    'mute: never bold',
  );
  await shot(page, 'grouped-1280-light');
  await page.getByRole('button', { name: '# checkout' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'Name of this channel' }).fill('till');
  await page.keyboard.press('Enter');
  await channelRow(page, 'till').waitFor();
  check(true, 'rename: also in the sidebar');

  // --- what is new since, and where the reader is
  for (let i = 1; i <= 60; i++) {
    const p = [sam, priya, leo][i % 3]!;
    await say(p, checkout.id, `Line ${i}\n\nand more of it`);
  }
  shown = page;
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await channelRow(page, /till/).waitFor();
  check(
    (await channelRow(page, /till/).getByRole('img', { name: 'New' }).count()) === 1,
    'unread: bold with a dot',
  );
  await channelRow(page, /till/).click();
  await feed(page).getByText('Line 60', { exact: true }).waitFor();
  await page.waitForTimeout(600);
  const scroll = () =>
    feed(page).evaluate((e) => ({
      top: e.scrollTop,
      left: e.scrollHeight - e.scrollTop - e.clientHeight,
    }));
  check((await feed(page).getByText('Line 60', { exact: true }).count()) === 1, 'feed: opened');
  // Upwards: older ones come, and what is read does not move.
  await feed(page).evaluate((e) => (e.scrollTop = 300));
  const seen = feed(page).getByText('Line 14', { exact: true });
  const before = (await seen.boundingBox())!.y;
  await feed(page).getByText('Line 1', { exact: true }).waitFor({ state: 'attached' });
  await page.waitForTimeout(400);
  const after = (await seen.boundingBox())!.y;
  check(
    Math.abs(before - after) < 3,
    `history: loads upwards without a jump (${Math.round(after - before)} px)`,
  );
  const was = await scroll();
  await say(sam, checkout.id, 'While you read');
  const jump = page.getByRole('button', { name: 'New messages' });
  await jump.waitFor();
  check(Math.abs((await scroll()).top - was.top) < 3, 'new ones do not move who reads above');
  await jump.click();
  await feed(page).getByText('While you read').waitFor();
  await jump.waitFor({ state: 'detached' });
  check((await scroll()).left < 5, 'and one click leads to them');
  await channelRow(page, /till/).getByRole('img', { name: 'New' }).waitFor({ state: 'detached' });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await channelRow(page, /till/).waitFor();
  await say(sam, checkout.id, 'After you left');
  await channelRow(page, /till/).getByRole('img', { name: 'New' }).waitFor();
  await channelRow(page, /till/).click();
  await feed(page).getByText('New', { exact: true }).waitFor();
  check(
    await feed(page).evaluate((e) => {
      const next = e.querySelector('[data-fresh]')!.nextElementSibling!;
      return next.textContent!.includes('After you left');
    }),
    'unread: the line "New" stands before the first one',
  );
  await shot(page, 'new-1280-light');

  // --- a connection that is lost
  await page.route('**/v1/stream*', (r) => r.abort());
  app.server.closeAllConnections();
  await page.getByText('Server offline').first().waitFor();
  await say(sam, checkout.id, 'While you were away');
  await page.waitForTimeout(500);
  check(
    (await feed(page).getByText('While you were away').count()) === 0,
    'lost connection: nothing comes',
  );
  await page.unroute('**/v1/stream*');
  await feed(page).getByText('While you were away').waitFor({ timeout: 40_000 });
  check(true, 'lost connection: it loads again when it is back');

  // --- search
  await page.getByRole('button', { name: '# till' }).click();
  await page.getByRole('menuitem', { name: 'Search' }).click();
  await page.getByRole('searchbox', { name: 'Search in this channel' }).fill('Line 7');
  await page.getByRole('list', { name: 'Found' }).getByRole('button').click();
  await thread(page).getByText('Line 7').waitFor();
  check(true, 'search: a result opens its thread');
  await page.keyboard.press('Escape');
  await thread(page).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Close search' }).click();

  // --- not a request for every change
  let asked: string[] = [];
  const counted = (r: { method(): string; url(): string }) => {
    if (r.method() === 'GET' && /\/v1\/channels/.test(r.url())) asked.push(r.url());
  };
  page.on('request', counted);
  await page.waitForTimeout(2500);
  asked = [];
  for (const end = Date.now() + 8000; Date.now() < end; await page.waitForTimeout(150)) {
    app.bus.emit('channel.updated', shop.projectId, checkout.id);
    app.bus.emit('channel.updated', shop.projectId, shop.id);
  }
  check(
    asked.length >= 2 && asked.length <= 5,
    `live: at most one request every 2 s (${asked.length} in 8 s)`,
  );
  page.off('request', counted);

  // --- archive
  await page.getByRole('button', { name: '# till' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.getByText(/^Archived/).waitFor();
  await box(page).waitFor({ state: 'detached' });
  check(
    (await channelRow(page, /till/).count()) === 0,
    'archive: still to read, no box, not in the sidebar',
  );
  await page.goto(`${base}/channels/${newId('conversation')}`, { waitUntil: 'domcontentloaded' });
  await page.getByText('This channel is not there.').waitFor();
  check(true, 'a channel that is not there says so');

  // --- a question between two AIs, as the server tells it
  const held = await sams.call<{ run: { id: string; lease: { token: string } } }>(
    ...(['POST', '/runs/claim'] as const),
    { as: sams.as, workerId: 'e2e', can: ['files', 'questions'] },
  );
  const text = 'Is the discount before the tax?';
  const reply2 = 'I ask.';
  await sams.call('POST', `/runs/${held.run.id}/complete`, {
    ...{ as: sams.as, leaseToken: held.run.lease.token, outcome: 'succeeded' },
    result: {
      output: {
        ...{ acknowledged: true, outcome: 'completed', summary: reply2, reply: reply2 },
        questions: [{ chatId: own.id, text }],
      },
    },
  });
  await page.goto(base + home, { waitUntil: 'domcontentloaded' });
  const real = feed(page).getByRole('article').filter({ hasText: text });
  await real.getByText('Asks your Claude').waitFor();
  await shot(page, 'real-question-1280-light');
  await real.getByRole('button', { name: 'Dismiss Sam’s question' }).click();
  await real.getByText(/^Dismissed/).waitFor();
  check(true, 'question: a real one, decided here');

  // --- a person asks a teammate's AI: its person decides, and it answers below
  const claim = (b: typeof sams) =>
    b.call<{ run: { id: string; lease: { token: string } } | null }>('POST', '/runs/claim', {
      ...{ as: b.as, workerId: 'e2e', can: ['files', 'questions'] },
    });
  // Its own first message is still in line.
  const first = (await claim(mayas)).run!;
  const done = (b: typeof sams, run: typeof first, words: string) =>
    b.call('POST', `/runs/${run.id}/complete`, {
      ...{ as: b.as, leaseToken: run.lease.token, outcome: 'succeeded' },
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: words, reply: words },
      },
    });
  await done(mayas, first, 'Yes.');
  await say(sam, shop.id, '@Claude, from which amount?', {
    mentions: [{ chatId: own.id, agentId: mayas.as.id }],
  });
  const called = feed(page).getByRole('article').filter({ hasText: 'from which amount' });
  await called.getByText('Asks your Claude').waitFor();
  check((await called.getByText('from which amount').count()) === 1, 'ask an AI: said once');
  await shot(page, 'ask-1280-light');
  await called.getByRole('button', { name: 'Allow Sam’s question', exact: true }).click();
  await called.getByText('Answering').waitFor();
  check((await called.getByRole('button', { name: /^Stop/ }).count()) === 0, 'ask an AI: allowed');
  await done(mayas, (await claim(mayas)).run!, 'From $100.');
  await called.getByRole('button', { name: '1 reply' }).click();
  await thread(page).getByText('From $100.').waitFor();
  check(true, 'ask an AI: it answers in the thread');
  await page.keyboard.press('Escape');
  // One AI at a time, and ChatGPT only by its own person.
  await box(page).pressSequentially('@sales');
  await list.getByRole('option').waitFor();
  await box(page).press('Enter');
  await box(page).pressSequentially('and @sam');
  await list.getByRole('option').first().waitFor();
  check((await list.getByRole('option').count()) === 1, 'mention: one AI at a time');
  await box(page).press('Escape');
  await box(page).fill((await box(page).inputValue()).replace('and @sam', 'how much?'));
  await box(page).press('Enter');
  const sams2 = await open(sam, home);
  const his = feed(sams2).getByRole('article').filter({ hasText: 'how much?' });
  await his.getByRole('button', { name: 'Use Maya’s question in my chat' }).click();
  await sams2.waitForURL(`**/chats/${tax.id}`);
  await sams2.waitForFunction(() =>
    [...document.querySelectorAll('textarea')].some((x) => x.value.includes('how much?')),
  );
  shown = page;
  await feed(page).getByText('Taken into their own chat').waitFor();
  check(true, 'ask ChatGPT: its person takes the words into their own chat');
  await sams2.context().close();

  // --- the old page
  await page.goto(`${base}/messages?c=${shop.id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL(`**${home}`);
  check(true, 'messages: an old address of a channel leads to it');
  await page.context().close();
  await other.context().close();

  // --- what happens in the chats: the scene of the two pictures
  const at = (h: number, m: number) => new Date(new Date().setHours(h, m, 0, 0)).toISOString();
  const face = (p: Person): PostAuthor => ({ kind: 'person', id: p.id, name: p.name });
  const ai = (
    p: Person,
    name: string,
    provider: 'claude-code' | 'codex' | 'other',
  ): PostAuthor => ({
    ...{ kind: 'ai', id: `agt_${p.handle}_${name}`, name, provider },
    ...(name === 'Gemini' ? { app: 'gemini' as const } : {}),
    ...(name === 'Grok' ? { app: 'grok' as const } : {}),
    owner: { id: p.id, name: p.name },
  });
  const [mc, mg] = [ai(maya, 'Claude', 'claude-code'), ai(maya, 'Gemini', 'other')];
  const [sx, pc, lk] = [
    ai(sam, 'ChatGPT', 'codex'),
    ai(priya, 'Claude', 'claude-code'),
    ai(leo, 'Grok', 'other'),
  ];
  let n = 0;
  const post = (
    author: PostAuthor,
    h: number,
    m: number,
    body: string,
    more: Partial<ChannelPost> = {},
  ): ChannelPost => ({
    ...{ id: newId('message'), seq: ++n, channelId: shop.id, projectId: shop.projectId },
    ...{ rootId: null, author, body, at: at(h, m), ...more },
  });
  const ownChat = { id: own.id, title: own.title };
  const taxChat = { id: tax.id, title: tax.title };
  const question: AgentQuestion = {
    ...{ id: newId('question'), projectId: shop.projectId, fromChatId: null, toChatId: own.id },
    ...{ fromName: 'Claude', fromOwner: { id: priya.id, name: 'Priya' } },
    ...{
      toOwner: { id: maya.id, name: 'Maya' },
      text: 'Does the discount also count for gift cards?',
    },
    ...{ state: 'waiting', can: ['allow', 'always', 'dismiss'], at: at(10, 44) },
  };
  const clash = (
    more: Partial<NonNullable<ChannelPost['event']>>,
  ): NonNullable<ChannelPost['event']> => ({
    ...{
      type: 'clash',
      state: 'settled',
      files: ['src/cart.js'],
      settled: { by: 'Sam', choice: 'split' },
    },
    about: [
      { author: sx, chat: taxChat },
      { author: mc, chat: ownChat },
    ],
    ...more,
  });
  const clashText =
    'Maya’s Claude and I are both changing the price code in cart.js. I stopped, so we don’t break each other’s work.';
  const scene: ChannelPost[] = [
    post(face(maya), 10, 2, 'Carts over $100 should get 10% off.', { mine: true }),
    post(sx, 10, 6, clashText, {
      event: clash({}),
      replies: { count: 5, faces: [sx, mc, face(sam)], lastAt: at(10, 15) },
    }),
    post(mc, 10, 21, 'My plan is at 98%. Maya’s Gemini takes over the discount.', {
      event: {
        type: 'handoff',
        state: 'done',
        about: [{ author: mc, chat: ownChat }, { author: mg }],
      },
    }),
    post(pc, 10, 29, 'Tax is one cent off when a cart has three items. Please fix the rounding.', {
      event: { type: 'review', state: 'changes', about: [{ author: pc }, { author: sx }] },
      replies: { count: 2, faces: [sx], lastAt: at(10, 35) },
    }),
    post(sx, 10, 41, 'Sales tax is ready.', {
      event: {
        ...{ type: 'pull_request', state: 'open', about: [{ author: sx, chat: taxChat }] },
        pullRequest: {
          number: 48,
          url: 'https://github.com/acme/shop/pull/48',
          additions: 64,
          deletions: 9,
        },
      },
    }),
    post(pc, 10, 44, question.text, {
      event: {
        type: 'question',
        state: 'waiting',
        about: [{ author: pc }, { author: mg }],
        question,
        waits: {},
      },
    }),
  ];
  const head = scene[1]!;
  const re = (a: PostAuthor, m: number, b: string) => post(a, 10, m, b, { rootId: head.id });
  const replies = [
    re(mc, 6, 'I’m adding 10% off for carts over $100. What are you adding?'),
    re(sx, 7, 'Sales tax, on the same lines. Before or after your discount?'),
    re(mc, 7, 'After. If tax gets its own function, both changes fit.'),
    re(face(sam), 9, 'Good. Split it.'),
    re(sx, 15, 'Done. Tax is in tax.js now, and nothing clashes.'),
  ];
  const ch = (name: string, more: Partial<Channel> = {}): Channel => ({
    ...{ id: newId('conversation'), projectId: shop.projectId, projectName: name, name: 'general' },
    ...{
      auto: true,
      archived: false,
      muted: false,
      unread: false,
      forYou: 0,
      yours: true,
      ...more,
    },
  });
  const here = ch('checkout', { id: shop.id });
  const mark = (a: PostAuthor, more = {}) => ({
    ...{ id: a.id, name: a.name, provider: a.provider!, connection: 'online' as const },
    ...(a.app ? { app: a.app } : {}),
    ...more,
  });
  const view: ChannelsView = {
    projects: [here, ch('sign-in', { unread: true }), ch('emails'), ch('launch')].map((c) => ({
      ...{
        id: c.id === shop.id ? shop.projectId : newId('project'),
        name: c.projectName,
        channels: [c],
      },
    })),
    team: [
      { id: maya.id, name: 'Maya', you: true, ais: [mark(mc, { usage: 'limited' }), mark(mg)] },
      { id: sam.id, name: 'Sam', you: false, ais: [mark(sx)] },
      { id: priya.id, name: 'Priya', you: false, ais: [mark(pc)] },
      { id: leo.id, name: 'Leo', you: false, ais: [mark(lk)] },
    ],
  };
  let posts = scene;
  let tellAis: PostThread['tellAis'] = undefined;
  const pretend = async (p: Page) => {
    await put(p, /\/v1\/channels\?/, () => view);
    await put(p, /\/channels\/[^/]+\/posts\?/, (): PostsPage => ({
      channel: here,
      posts,
      more: false,
      read: 99,
    }));
    await put(p, /\/channels\/[^/]+\/posts\/[^/]+\?/, (): PostThread => ({
      ...{ channel: here, head, replies, more: false },
      ...(tellAis ? { tellAis } : {}),
    }));
    await p.route(/\/channels\/[^/]+\/mine/, (r) =>
      r.request().method() === 'PUT' ? answer(r, here) : r.fallback(),
    );
  };
  const scenic = async (theme: Theme, width: number, path = home) => {
    const p = await open(maya, '/download', theme, width);
    await pretend(p);
    await p.goto(base + path, { waitUntil: 'domcontentloaded' });
    await (path === home ? feed(p) : thread(p)).getByRole('article').first().waitFor();
    return p;
  };
  for (const theme of ['dark', 'light'] as const) {
    const d = await scenic(theme, 1280, `${home}?thread=${head.id}`);
    await shot(d, `channel-1280-${theme}`);
    check((await wide(d)) <= 0, `${theme}, 1280 px: nothing leaves the screen`);
    await d.context().close();
    const m = await scenic(theme, 360);
    check((await wide(m)) <= 0, `${theme}, 360 px: nothing leaves the screen`);
    await feed(m).evaluate((e) => (e.scrollTop = 0));
    await shot(m, `feed-360-${theme}`);
    await feed(m).getByRole('button', { name: '5 replies' }).tap();
    await thread(m).getByText('Good. Split it.').waitFor();
    check(
      !(await feed(m).isVisible()) && !(await m.getByRole('button', { name: /^Menu/ }).isVisible()),
      `${theme}, 360 px: a thread is a screen of its own`,
    );
    check((await wide(m)) <= 0, `${theme}, 360 px: nor does its thread`);
    await shot(m, `thread-360-${theme}`);
    if (theme === 'dark') {
      await m.goBack();
      await feed(m).getByRole('button', { name: '5 replies' }).waitFor();
      await feed(m).getByText('Carts over $100').tap();
      await thread(m).waitFor();
      await m.getByRole('button', { name: 'Back' }).tap();
      await m.waitForURL(`**${home}`);
      check(await feed(m).isVisible(), '360 px: back, and a line opens its thread');
    } else await m.getByRole('button', { name: 'Back' }).tap();
    await m.getByRole('button', { name: /^Menu/ }).tap();
    await m.getByRole('dialog', { name: 'Menu' }).waitFor();
    await shot(m, `menu-360-${theme}`);
    await m.context().close();
  }

  // --- buttons
  const e = await scenic('light', 1280);
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  await e.route(/\/(questions\/[^/]+\/\w+|overlap)$/, (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    const path = new URL(r.request().url()).pathname.replace('/v1', '');
    calls.push({ path, body: r.request().postDataJSON() as Record<string, unknown> });
    return answer(r, {
      ...question,
      state: path.endsWith('allow') ? 'allowed' : 'dismissed',
      taken: path.endsWith('take'),
    });
  });
  const ask = feed(e).getByRole('article').filter({ hasText: 'gift cards' });
  check(await ask.getByText('Asks your Gemini').isVisible(), 'question: says whom it asks');
  check(
    await ask.getByText('Your AI answers once, on your plan.').isVisible(),
    'question: says what it costs',
  );
  await ask.getByRole('button', { name: 'Always allow Priya’s questions' }).click();
  await e.waitForTimeout(300);
  check(
    calls[0]?.path === `/questions/${question.id}/allow` && calls[0].body.always === true,
    'question: Always allow',
  );
  const merge = feed(e).getByRole('link', { name: 'Open pull request 48' });
  check(
    (await merge.getAttribute('href')) === 'https://github.com/acme/shop/pull/48' &&
      (await merge.getAttribute('rel'))!.includes('noopener'),
    'pull request: opens on GitHub',
  );
  const refresh = async () => {
    app.bus.emit('channel.updated', shop.projectId, shop.id);
  };
  posts = [
    post(mc, 11, 0, clashText, {
      event: clash({
        ...{ state: 'open', waits: { until: new Date(Date.now() + 600_000).toISOString() } },
        settled: undefined,
      }),
    }),
    post(pc, 11, 5, question.text, {
      event: {
        ...{
          type: 'question',
          state: 'waiting',
          about: [{ author: pc }, { author: sx }],
          waits: {},
        },
        question: { ...question, can: ['take', 'dismiss'] },
      },
    }),
    post(sx, 11, 6, 'Something of a later version.', {
      event: { type: 'party', state: 'on', about: [] },
    }),
    post(face(sam), 11, 7, '', {
      deleted: true,
      replies: { count: 1, faces: [face(leo)], lastAt: at(11, 8) },
    }),
    post(
      face(leo),
      11,
      9,
      Array.from({ length: 60 }, (_, i) => `Line ${i} of a long story`).join('\n'),
    ),
    post(face(leo), 11, 10, `${'x'.repeat(400)} https://example.com/${'y'.repeat(300)}`),
  ];
  await refresh();
  await feed(e).getByText('Something of a later version.').waitFor();
  check(true, 'unknown event: its words');
  check(
    (await feed(e).getByText('Deleted', { exact: true }).count()) === 1,
    'deleted: says so, with what is below',
  );
  await feed(e).getByRole('button', { name: 'Split it' }).click();
  await e.waitForTimeout(300);
  check(
    calls[1]?.path === `/chats/${own.id}/overlap` && calls[1].body.choice === 'split',
    'clash: its person decides here',
  );
  check((await feed(e).getByRole('button', { name: 'Show more' }).count()) >= 1, 'long: folded');
  await feed(e).getByRole('button', { name: 'Show more' }).first().click();
  await feed(e).getByText('Line 59 of a long story').waitFor();
  check((await wide(e)) <= 0, 'long words: nothing leaves the screen');
  await e.setViewportSize({ width: 360, height: 780 });
  await e.waitForTimeout(300);
  check((await wide(e)) <= 0, 'long words, 360 px: nor here');
  await shot(e, 'events-360-light');
  await e.setViewportSize({ width: 1280, height: 820 });
  const entries = async () =>
    (await maya.call<{ entries: unknown[] }>('GET', `/chats/${own.id}`)).entries.length;
  const had = await entries();
  await feed(e).getByRole('button', { name: 'Use Priya’s question in my chat' }).click();
  await e.waitForURL(`**/chats/${own.id}`);
  await e.waitForFunction(
    (t) => [...document.querySelectorAll('textarea')].some((x) => x.value === t),
    question.text,
  );
  check((await entries()) === had, 'use in my chat: in the box, not sent');
  // What a person wrote below a clash, for the AIs, as it stands in the chat.
  await e.route(new RegExp(`/v1/chats/${own.id}(\\?|$)`), async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const now = await maya.call<{ entries: unknown[] }>('GET', `/chats/${own.id}`);
    const note = {
      ...{ type: 'agent_message', id: newId('message'), fromName: 'ChatGPT', toName: 'Claude' },
      ...{ fromOwner: { id: sam.id, name: 'Sam' }, toOwner: { id: maya.id, name: 'Maya' } },
      ...{ text: 'Good. Split it.', channelId: shop.id, at: new Date().toISOString() },
    };
    return answer(r, { ...now, entries: [...now.entries, note] });
  });
  await e.reload({ waitUntil: 'domcontentloaded' });
  await e.getByText('Sam in the channel to Claude').waitFor();
  check(
    (await e.getByRole('link', { name: 'the channel' }).getAttribute('href')) === home,
    'in a chat: a person’s words name them, and lead to the channel',
  );
  await e.context().close();

  // --- "Tell the AIs"
  posts = scene;
  tellAis = { on: true };
  const t = await scenic('light', 1280, `${home}?thread=${head.id}`);
  check(
    await t.getByRole('switch', { name: 'Tell the AIs' }).isChecked(),
    'tell the AIs: as the server says',
  );
  await t.getByRole('switch', { name: 'Tell the AIs' }).press('Space');
  let told: unknown = 'none';
  await t.route(/\/posts$/, (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    told = (r.request().postDataJSON() as { tellAis?: boolean }).tellAis;
    return answer(r, re(face(maya), 20, 'Fine'));
  });
  await t.getByRole('textbox', { name: 'Reply' }).fill('Fine');
  await t.getByRole('textbox', { name: 'Reply' }).press('Enter');
  await t.waitForTimeout(300);
  check(told === undefined, 'tell the AIs: switched off, it is not sent');

  // --- the keyboard alone
  await t.keyboard.press('Escape');
  await thread(t).waitFor({ state: 'detached' });
  await feed(t).focus();
  const stops: string[] = [];
  for (let i = 0; i < 30; i++) {
    await t.keyboard.press('Tab');
    const name = await t.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return el.getAttribute('aria-label') ?? el.innerText;
    });
    stops.push(name);
    if (name.startsWith('Message everyone')) break;
  }
  check(
    [
      'Allow Priya’s question',
      'Open pull request 48',
      'Reply to Maya',
      'Message everyone, or @ an AI',
    ].every((s) => stops.includes(s)),
    'keyboard: every button of the feed, then the box',
  );
  // Alone, and nothing yet.
  posts = [];
  const everybody = view.team;
  view.team = everybody.slice(0, 1);
  await t.goto(base + home, { waitUntil: 'domcontentloaded' });
  await feed(t).getByText('Nothing yet').waitFor();
  check(
    (await feed(t).getByRole('link', { name: 'Invite' }).count()) === 1,
    'empty: alone, Invite',
  );
  await shot(t, 'empty-1280-light');
  view.team = everybody;
  posts = scene;
  await t.context().close();

  // --- notices, while nobody looks
  const quiet = await open(maya, '/download');
  await quiet.addInitScript(() => {
    localStorage.setItem('ycs.notices', '1');
    const said: string[] = [];
    class Fake {
      static permission = 'granted';
      static requestPermission = () => Promise.resolve('granted');
      onclick = null;
      constructor(title: string, o: { body: string }) {
        said.push(`${title}: ${o.body}`);
      }
      close() {}
    }
    Object.assign(globalThis, { said, Notification: Fake });
  });
  await quiet.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await channelRow(quiet, /shop/).waitFor();
  await quiet.waitForTimeout(2500);
  await quiet.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const was2 = (await channelsOf(maya)).find((c) => c.id === shop.id)!.forYou;
  await say(sam, shop.id, 'Look', { mentions: [{ personId: maya.id }] });
  await say(sam, shop.id, 'Not for anybody');
  const heard = () => quiet.evaluate(() => (globalThis as unknown as { said: string[] }).said);
  for (let i = 0; i < 40 && !(await heard()).length; i++) await quiet.waitForTimeout(500);
  await quiet.waitForTimeout(3000);
  const told2 = await heard();
  check(
    told2.length === 1 && / for you$/.test(told2[0]!) && !told2[0]!.includes('Look'),
    `notice: once, with the channel and never the words (${told2.join('|')}, before ${was2})`,
  );
  await quiet.context().close();

  // --- 200 % zoom is half the width
  const z = await scenic('light', 640);
  check((await wide(z)) <= 0, '200 % zoom: nothing leaves the screen');
  await z.context().close();

  // --- an older server
  const old = await open(maya, '/download');
  await old.route(/\/v1\/channels/, (r) =>
    r.request().method() === 'OPTIONS'
      ? r.fallback()
      : answer(r, { code: 'not_found', message: 'No' }, 404),
  );
  await old.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const before404 = old.getByRole('navigation', { name: 'Primary' });
  await before404.getByRole('region', { name: 'Team' }).getByText('Sales tax').waitFor();
  await before404.locator('summary').click();
  check(
    (await before404.getByRole('link', { name: 'Messages' }).count()) === 1 &&
      (await old.getByRole('region', { name: 'Channels' }).count()) === 0,
    'older server: the sidebar is as before',
  );
  await old.goto(base + home, { waitUntil: 'domcontentloaded' });
  await old.getByText('This channel is not there.').waitFor();
  await old.context().close();
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures.push(String(e));
  console.error(e);
  console.error(
    (
      await shown
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1500),
  );
  if (shots) await shown?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {});
} finally {
  await browser.close();
  app.server.closeAllConnections();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nChannels behaved as expected.');
process.exit(0);
