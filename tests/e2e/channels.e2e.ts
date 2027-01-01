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
import { type Locator, type Page, type Route, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import {
  type AgentQuestion,
  type Channel,
  type ChannelPost,
  type ChannelsView,
  type Joining,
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
const sectionOf = (page: Page, name: string) =>
  page
    .getByRole('region', { name: 'Channels' })
    .locator('div:has(> div > h3)')
    .filter({ has: page.locator('h3').getByText(name, { exact: true }) });
/** What a person sees of the sections: headings, then the rows that are not on their way out. */
const sections = async (page: Page) =>
  (
    await page
      .getByRole('region', { name: 'Channels' })
      .locator('h3 button, li a:not([inert] *)')
      .allInnerTexts()
  )
    .map((r) => r.replace(/[\s#]+/g, ' ').trim())
    .join('|');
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
  const shopRow = sectionOf(page, 'shop').getByRole('link', { name: 'general' });
  await shopRow.waitFor();
  check(
    (await sections(page)) === 'lab|general|shop|general',
    `sidebar: each project is a section, also with one channel (${await sections(page)})`,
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
  await page.getByRole('list', { name: 'Found' }).getByText('Product photos').waitFor();
  await page.getByRole('searchbox', { name: 'Search chats' }).fill('');

  // --- writing
  await shopRow.click();
  await feed(page).getByText('write to each other here').waitFor();
  check(
    (await page.getByText('Invite', { exact: true }).count()) === 0,
    'empty: not alone, no Invite',
  );
  await page.getByRole('heading', { level: 1, name: '# general' }).waitFor();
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
  await shopRow.click();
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
  await channelRow(other, /shop.*1 for you/).waitFor();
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
  // The search beside the chats finds what stands in a channel too (1.27.0).
  await other.getByRole('searchbox', { name: 'Search chats' }).fill('10% off');
  await other
    .getByRole('list', { name: 'Found' })
    .getByRole('link', { name: /10% off/ })
    .waitFor();
  await other.getByRole('searchbox', { name: 'Search chats' }).fill('');
  check(true, 'search: a message of a channel is found beside the chats');
  check(true, 'edit: here, and in the other window');
  await box(page).fill('Oops');
  await box(page).press('Enter');
  const oops = feed(page).getByRole('article').filter({ hasText: 'Oops' });
  await oops.getByRole('button', { name: 'Your message' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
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
      .join('|') === 'S Sam|Sam’s ChatGPT|Sam’s ChatGPT Product photos|Sam’s ChatGPT Sales tax',
    'mention: people first, then their AIs, then the chats of those',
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
  await page.getByRole('button', { name: '# general' }).click();
  await page.getByRole('menuitem', { name: 'Mute', exact: true }).click();
  await channelRow(page, /muted/).waitFor();
  await page.getByRole('button', { name: 'Add a channel', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name of the channel' }).fill('checkout');
  check(
    await page.getByRole('combobox', { name: 'Project' }).isVisible(),
    'add: asks for the project of several',
  );
  await page.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'shop' });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: '# checkout' }).waitFor();
  check(
    (await sections(page)) === 'lab|general|shop|general , muted|checkout',
    `sidebar: a new channel stands in its section (${await sections(page)})`,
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
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  for (let i = 1; i <= 60; i++) {
    const p = [sam, priya, leo][i % 3]!;
    await say(p, checkout.id, `Line ${i}\n\nand more of it`);
  }
  shown = page;
  await page.reload({ waitUntil: 'domcontentloaded' });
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
  const claim = (b: typeof sams, can = ['files', 'questions']) =>
    b.call<{ run: { id: string; lease: { token: string } } | null }>('POST', '/runs/claim', {
      ...{ as: b.as, workerId: 'e2e', can },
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
  check(
    await called.getByText('Your Claude answers once, on your plan.').isVisible(),
    'question: names the AI that would answer',
  );
  await shot(page, 'ask-1280-light');
  await called.getByRole('button', { name: 'Allow Sam’s question', exact: true }).click();
  // Allowed is not at work: the post says so until a computer has taken it.
  await called.getByText('Starting…').waitFor();
  check((await called.getByRole('button', { name: /^Stop/ }).count()) === 0, 'ask an AI: allowed');
  const taken = (await claim(mayas)).run!;
  await called.getByText('Answering…').waitFor();
  check(true, 'ask an AI: at work only once a computer has it');
  await done(mayas, taken, 'From $100.');
  await called.getByRole('button', { name: '1 reply' }).click();
  await thread(page).getByText('From $100.').waitFor();
  check(true, 'ask an AI: it answers in the thread');
  await page.keyboard.press('Escape');
  // One AI at a time. A ChatGPT whose program cannot answer questions is only for its own person.
  await done(sams, (await claim(sams, ['files'])).run!, 'Yes.');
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
  // One that can answer does when its person allows it, on their plan.
  await claim(sams);
  await say(maya, shop.id, '@ChatGPT, which rate?', {
    mentions: [{ chatId: tax.id, agentId: sams.as.id }],
  });
  await sams2.goto(base + home, { waitUntil: 'domcontentloaded' });
  const rate = feed(sams2).getByRole('article').filter({ hasText: 'which rate?' });
  await rate.getByText('Your ChatGPT answers once, on your plan.').waitFor();
  check(
    (await rate.getByRole('button', { name: 'Always allow Maya’s questions' }).count()) === 1,
    'ask ChatGPT: once or always, like any other',
  );
  await rate.getByRole('button', { name: 'Allow Maya’s question', exact: true }).click();
  await rate.getByText('Starting…').waitFor();
  await done(sams, (await claim(sams)).run!, 'Eight percent.');
  await rate.getByRole('button', { name: '1 reply' }).waitFor();
  check(true, 'ask ChatGPT: it answers in the thread');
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
    post(mc, 10, 21, 'I reached my limit. Your Gemini goes on with “Discount over $100”.', {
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
    post(sx, 10, 41, '“Sales tax” is ready.', {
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
    check(
      (await feed(d).locator('a[href^="/chats/"]').count()) === 0 &&
        (await thread(d)
          .getByRole('link', { name: /Open chat/ })
          .count()) === 2,
      `${theme}: the chats are named in the thread only`,
    );
    const pr = await feed(d)
      .getByText('open', { exact: true })
      .evaluateAll((all) => all.map((x) => [x.textContent, x.clientWidth]));
    check(
      pr.every(([word, width]) => word !== 'open' || Number(width) <= 1),
      `${theme}: a pull request does not say that it is open`,
    );
    const quote = await feed(d)
      .locator('.hang')
      .evaluateAll((all) => all.every((x) => getComputedStyle(x).textIndent === '0px'));
    check(quote, `${theme}: a quotation mark at the start is not cut off`);
    await d.context().close();
    const m = await scenic(theme, 360);
    check((await wide(m)) <= 0, `${theme}, 360 px: nothing leaves the screen`);
    await feed(m).evaluate((e) => (e.scrollTop = 0));
    await shot(m, `feed-360-${theme}`);
    await feed(m).getByRole('button', { name: '5 replies' }).tap();
    await thread(m).getByText('Good. Split it.').waitFor();
    await m.waitForTimeout(600); // it slides in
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
  await feed(e).getByRole('button', { name: 'Split the work' }).click();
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
  await feed(t).getByText('write to each other here').waitFor();
  const invite = feed(t).getByRole('button', { name: 'Invite' });
  check((await invite.count()) === 1, 'empty: alone, Invite');
  await shot(t, 'empty-1280-light');

  // --- the people of a channel
  const panel = (p: Page) => p.getByRole('dialog', { name: 'People' });
  const peopleButton = (p: Page) => p.getByRole('main').getByRole('button', { name: /^\d+ pe/ });
  const page1 = (name: string) => `https://github.com/${name}/settings/access`;
  let joining: Joining | null = { repository: null };
  let asks = 0;
  const pretendJoining = (p: Page) =>
    p.route(/\/projects\/[^/]+\/joining$/, (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      asks++;
      return joining ? answer(r, joining) : answer(r, { code: 'not_found', message: 'No' }, 404);
    });
  const named = (p: Page) =>
    p.evaluate(
      () =>
        document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent,
    );
  await pretendJoining(t);
  await invite.focus();
  await t.keyboard.press('Enter');
  await panel(t).getByText('Only you', { exact: true }).waitFor();
  await panel(t).getByText('not connected to GitHub').waitFor();
  check(
    (await panel(t).getByRole('button', { name: 'Add people' }).getAttribute('aria-expanded')) ===
      'true' &&
      (await panel(t).getByRole('button', { name: 'Copy link' }).isVisible()) &&
      (await panel(t)
        .getByRole('link', { name: /GitHub/ })
        .count()) === 0,
    'people F4, E1, E3: Invite opens the list at "Add people", also without a repository',
  );
  await shot(t, 'people-alone-1280-light');
  await t.keyboard.press('Escape');
  await panel(t).waitFor({ state: 'detached' });
  check((await named(t)) === 'Invite', 'people E16: Escape gives the focus back to Invite');
  check(
    (await peopleButton(t).getAttribute('aria-label')) === '1 person',
    'people: one is a person',
  );
  await t.context().close();
  posts = scene;

  const long = 'Maximiliane-Alexandra von und zu Hohenlohe-Langenburg the Third';
  const elsewhere = newId('developer');
  view.team = [
    ...everybody,
    { id: newId('developer'), name: long, you: false, ais: [] },
    // Not in this project.
    { id: elsewhere, name: 'Not Here', you: false, projectIds: [newId('project')], ais: [] },
  ];
  for (const [width, theme] of [
    [1280, 'light'],
    [1280, 'dark'],
    [360, 'light'],
    [360, 'dark'],
  ] as const) {
    const at = `${width}-${theme}`;
    joining = {
      repository: {
        ...{ name: 'acme/checkout', accessUrl: page1('acme/checkout') },
        waiting: ['bob-builder', 'a-login-that-is-as-long-as-github-lets-it-be'],
      },
    };
    const p = await scenic(theme, width);
    await pretendJoining(p);
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const button = peopleButton(p);
    check((await button.getAttribute('aria-label')) === '5 people', `people F1: how many (${at})`);
    await button.focus();
    asks = 0;
    await p.keyboard.press('Enter');
    await panel(p).getByRole('heading', { name: '5 people' }).waitFor();
    const lines = await panel(p)
      .getByRole('listitem')
      .evaluateAll((all) =>
        all.map((e) =>
          [
            e.querySelector('[title]')!.textContent,
            ...[...e.querySelectorAll('[role=img]')].map((i) => i.getAttribute('aria-label')),
          ].join('|'),
        ),
      );
    check(
      lines[0] === 'Maya|Claude, at its limit|Gemini' &&
        lines[1] === 'Sam|ChatGPT' &&
        lines.at(-1) === long &&
        !lines.some((l) => l.includes('Not Here')),
      `people F1: everybody of this project, with their AIs (${at}: ${lines.join(' / ')})`,
    );
    check(asks === 0, `people: GitHub is not asked before somebody wants to add (${at})`);
    await shot(p, `people-${at}`);
    await panel(p).getByRole('button', { name: 'Add people' }).focus();
    await p.keyboard.press('Enter');
    await panel(p).getByText('bob-builder').waitFor();
    const add = panel(p).getByRole('link', { name: 'Add on GitHub' });
    check(
      (await add.getAttribute('href')) === page1('acme/checkout') &&
        (await add.getAttribute('target')) === '_blank',
      `people F2: who has access and is not here, and the page on GitHub (${at})`,
    );
    check(
      (await panel(p).getByRole('link', { name: 'Connect an AI' }).getAttribute('href')) ===
        '/connect',
      `people F3: Connect an AI (${at})`,
    );
    await panel(p).getByRole('button', { name: 'Copy link' }).click();
    await panel(p).getByRole('button', { name: 'Copied' }).waitFor();
    check(
      (await p.evaluate(() => navigator.clipboard.readText())) === `${base}${home}`,
      `people F2: the link to this channel is copied (${at})`,
    );
    await p.waitForTimeout(700);
    const rect = (await panel(p).boundingBox())!;
    const size = p.viewportSize()!;
    check(
      width === 360
        ? rect.x === 0 && rect.width === 360 && Math.abs(rect.y + rect.height - size.height) < 1
        : rect.x > 640 && rect.x + rect.width <= 1280 && rect.y < 100,
      `people E16: ${width === 360 ? 'a sheet' : 'below its button'} (${at})`,
    );
    check(
      (await panel(p).evaluate(
        (d) =>
          d.scrollWidth <= d.clientWidth &&
          [...d.querySelectorAll('*')].every(
            (e) => e.getBoundingClientRect().right <= innerWidth + 1,
          ),
      )) && (await wide(p)) <= 0,
      `people E16: long names stay inside (${at})`,
    );
    await shot(p, `people-adding-${at}`);
    await p.keyboard.press('Escape');
    await panel(p).waitFor({ state: 'detached' });
    check((await named(p)) === '5 people', `people E16: Escape gives the focus back (${at})`);
    await button.click();
    await panel(p).waitFor();
    check(
      (await panel(p).getByRole('button', { name: 'Add people' }).getAttribute('aria-expanded')) ===
        'false',
      `people: opened again it is the list (${at})`,
    );
    await p.mouse.click(20, 200);
    await panel(p).waitFor({ state: 'detached' });
    check(true, `people: a click beside it closes it (${at})`);
    await p.context().close();
  }
  {
    // Sixty people, GitHub without an answer, and a server that does not know the question.
    view.team = [
      ...everybody,
      ...Array.from({ length: 56 }, (_, i) => ({
        ...{ id: newId('developer'), name: `Person ${i + 1}`, you: false, ais: [] },
      })),
    ];
    joining = {
      repository: { name: 'acme/web', accessUrl: page1('acme/web') },
    };
    const p = await scenic('light', 360);
    await pretendJoining(p);
    await peopleButton(p).click();
    await panel(p).getByRole('heading', { name: '60 people' }).waitFor();
    const everyone = panel(p).getByRole('group', { name: 'Everyone' });
    await everyone.focus();
    await p.keyboard.press('End');
    await p.waitForTimeout(600);
    check(
      (await everyone.evaluate((e) => e.scrollHeight > e.clientHeight && e.scrollTop > 0)) &&
        (await panel(p).getByText('Person 56').isVisible()) &&
        (await panel(p).getByRole('button', { name: 'Add people' }).isVisible()),
      'people E1: sixty scroll, also by keyboard, and adding stays in reach',
    );
    await panel(p).getByRole('button', { name: 'Add people' }).click();
    await panel(p).getByRole('link', { name: 'Add on GitHub' }).waitFor();
    check(
      (await panel(p).getByText('not here yet').count()) === 0,
      'people E2: the button without names when GitHub says none',
    );
    await shot(p, 'people-sixty-360-light');
    joining = null;
    await panel(p).getByRole('button', { name: 'Close' }).click();
    await panel(p).waitFor({ state: 'detached' });
    await peopleButton(p).click();
    await panel(p).getByRole('button', { name: 'Add people' }).click();
    await panel(p).locator('[aria-busy=false]').waitFor();
    check(
      (await panel(p).getByRole('button', { name: 'Copy link' }).isVisible()) &&
        (await panel(p).getByRole('alert').count()) === 0 &&
        (await panel(p).getByText('not connected to GitHub').count()) === 0,
      'people N3: an older server: the link stays, and nothing is claimed',
    );
    await p.context().close();
    view.team = everybody;
  }
  {
    // Not the founder, on the server as it is.
    const p = await open(sam, home);
    const asked: string[] = [];
    p.on('request', (r) => void (r.url().endsWith('/joining') && asked.push(r.url())));
    await peopleButton(p).click();
    await panel(p).getByRole('button', { name: 'Copy link' }).waitFor();
    check(
      (await panel(p).getByRole('heading', { name: '4 people' }).count()) === 1 &&
        (await panel(p).getByText('Add people').count()) === 0 &&
        (await panel(p).getByRole('link', { name: 'Connect an AI' }).count()) === 1 &&
        !asked.length,
      'people N1: a member has the list and the link, and nothing about who has not joined',
    );
    await shot(p, 'people-member-1280-light');
    await p.evaluate(() => {
      Clipboard.prototype.writeText = () => Promise.reject(new Error('blocked'));
    });
    await panel(p).getByRole('button', { name: 'Copy link' }).click();
    const field = panel(p).getByRole('textbox', { name: 'Link to this channel' });
    await field.waitFor();
    check(
      (await field.inputValue()) === `${base}${home}` &&
        (await field.evaluate((e: HTMLInputElement) => e.selectionEnd === e.value.length)),
      'people: with the clipboard blocked the link is there, selected',
    );
    await p.context().close();
  }

  // --- an AI that has no chat here
  {
    await maya.call('POST', '/projects', { slug: 'app', name: 'app' });
    await maya.call('POST', '/projects/app/access', { developer: priya.handle });
    const its = (await channelsOf(maya)).find((c) => c.projectName === 'app')!;
    const p = await open(maya, `/channels/${its.id}`);
    await feed(p).getByText('write to each other here').waitFor();
    const list = p.getByRole('listbox', { name: 'People and AIs' });
    // It connects while the page is open.
    await bot(priya, 'Gemini', 'other', 'app');
    const from = Date.now();
    const there = p.getByRole('region', { name: 'Team' }).getByRole('img', { name: /^Gemini/ });
    await there.waitFor({ timeout: 8_000 });
    check(Date.now() - from < 5_000, 'team: an AI that connects shows within 5 s');
    await bot(maya, 'Grok', 'other', 'app');
    await p.waitForTimeout(2_500);
    await box(p).pressSequentially('@');
    await list.getByRole('option').first().waitFor();
    const names = (await list.getByRole('option').allInnerTexts()).join('|').replaceAll('\n', ' ');
    check(
      /Priya.*Maya’s Grok.*Priya’s Gemini/.test(names) && !names.includes('Maya’s Claude'),
      `mention: every AI of this project without a chat, one’s own first (${names})`,
    );
    await box(p).pressSequentially('Gemi');
    await box(p).press('Enter');
    await box(p).pressSequentially('what is this?');
    await shot(p, 'ai-without-chat-1280');
    await box(p).press('Enter');
    await feed(p).getByText('what is this?').waitFor();
    const q = await open(priya, `/channels/${its.id}`);
    await feed(q).getByRole('button', { name: 'Allow Maya’s question', exact: true }).waitFor();
    await shot(q, 'ai-without-chat-asked');
    // From any other page the question leads to where it was asked.
    await q.goto(base, { waitUntil: 'domcontentloaded' });
    await q.getByRole('region', { name: 'Questions' }).getByRole('link').click();
    await q.waitForURL(`**/channels/${its.id}`);
    check(true, 'question: from the sidebar to where it was asked');
    await feed(q).getByRole('button', { name: 'Allow Maya’s question', exact: true }).click();
    await feed(q)
      .getByRole('button', { name: 'Allow Maya’s question', exact: true })
      .waitFor({ state: 'detached' });
    check(!(await q.getByText('Asked in app').count()), 'chats: none is made for it');
    for (const x of [p, q]) await x.context().close();
  }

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
  await channelRow(quiet, /general/)
    .first()
    .waitFor();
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

  // --- what was broken once, each on a page and in a channel of its own
  const attempt = async (msg: string, f: () => Promise<boolean>) => {
    try {
      check(await f(), msg);
    } catch (e) {
      check(false, `${msg} (${String(e).split('\n')[0]})`);
      if (shots) await shown?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {});
    }
    if (shown && !shown.isClosed()) await shown.context().close();
  };
  let made = 0;
  const fresh = () => {
    // One may write 60 times an hour. These are some hours later.
    db.run("UPDATE channel_sends SET created_at = '2020-01-01T00:00:00.000Z'");
    return maya.call<Channel>('POST', '/channels', {
      ...{ as: maya.ref, project: shop.projectId, name: `case ${++made}` },
    });
  };
  const enter = async (c: { id: string }, p = maya, theme: Theme = 'light') => {
    const at = await open(p, `/channels/${c.id}`, theme);
    at.setDefaultTimeout(8000);
    await box(at).waitFor();
    return at;
  };
  const POSTS = /\/channels\/[^/]+\/posts$/;
  const onSend = (p: Page, f: (r: Route, key: string) => Promise<unknown>) =>
    p.route(POSTS, (r) =>
      r.request().method() === 'POST'
        ? f(r, (r.request().postDataJSON() as { clientMessageId: string }).clientMessageId)
        : r.fallback(),
    );
  const write = async (p: Page, text: string) => {
    await box(p).fill(text);
    await box(p).press('Enter');
  };
  const focusOn = (p: Page) =>
    p.evaluate(() => {
      const el = document.activeElement!;
      return el === document.body ? 'nothing' : (el.getAttribute('aria-label') ?? el.tagName);
    });
  const refuse = (r: Route) =>
    answer(r, { code: 'invalid_request', message: 'This looks like a key.' }, 400);

  await attempt('the same words twice: the one that failed stays', async () => {
    const p = await enter(await fresh());
    let n = 0;
    await onSend(p, async (r) => {
      if (++n === 2) return r.abort();
      await new Promise((ok) => setTimeout(ok, 700)); // both are on their way
      return r.fallback();
    });
    await write(p, 'Yes');
    await write(p, 'Yes');
    await p.waitForTimeout(3500);
    return (
      (await feed(p).getByText('Not sent').count()) === 1 &&
      (await feed(p).getByText('Yes', { exact: true }).count()) === 2
    );
  });
  await attempt(
    'refused while they were in another channel: still there, with the reason',
    async () => {
      const c = await fresh();
      const p = await enter(c);
      await onSend(p, async (r) => {
        await new Promise((ok) => setTimeout(ok, 1500));
        return refuse(r);
      });
      await write(p, 'my secret');
      await channelRow(p, /general/)
        .last()
        .click();
      await p.waitForURL(`**${home}`);
      await p.goBack();
      await feed(p).getByText('Not sent. This looks like a key.').waitFor();
      return feed(p).getByText('my secret').isVisible();
    },
  );
  await attempt('not sent: also after the page was loaded again, with the same key', async () => {
    const p = await enter(await fresh());
    const keys: string[] = [];
    let lost = true;
    await onSend(p, (r, key) => (keys.push(key), lost ? r.abort() : r.fallback()));
    await write(p, 'Keep me');
    await feed(p).getByText('Not sent').waitFor();
    await p.reload({ waitUntil: 'domcontentloaded' });
    await feed(p).getByText('Not sent').waitFor();
    lost = false;
    await feed(p).getByRole('button', { name: 'Try again' }).click();
    await feed(p).getByText('Not sent').waitFor({ state: 'detached' });
    await p.waitForTimeout(2500);
    return (
      keys.length === 2 && keys[0] === keys[1] && (await feed(p).getByText('Keep me').count()) === 1
    );
  });
  await attempt('without sign-in: what Ann wrote is not Bob’s', async () => {
    const free = createApp({
      ...{ dbPath: join(dir, 'free.sqlite'), dataMode: 'live', allowedOrigins: [base] },
      auth: 'off',
    });
    await new Promise<void>((ok) => free.server.listen(0, '127.0.0.1', ok));
    const to = `http://127.0.0.1:${(free.server.address() as AddressInfo).port}/v1`;
    try {
      const post = async <T>(path: string, body: unknown) =>
        (
          (await (
            await fetch(to + path, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            })
          ).json()) as { data: T }
        ).data;
      await post('/projects', { slug: 'home', name: 'home' });
      const ids: string[] = [];
      for (const handle of ['ann', 'bob'])
        ids.push(
          (
            await post<{ agent: { developerId: string } }>('/agents/register', {
              agent: {
                ...{ agentKey: handle, provider: 'other', displayName: handle, origin: 'live' },
                capabilities: ['managed_runs'],
              },
              developer: { handle },
              session: { project: 'home', status: 'idle' },
            })
          ).agent.developerId,
        );
      const [ann, bob] = ids;
      const p = await open(maya, '/download');
      p.setDefaultTimeout(8000);
      await p.context().addInitScript(
        ([apiUrl, id]) => {
          localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token: '' }));
          if (!localStorage.getItem('ycs.me')) localStorage.setItem('ycs.me', id!);
        },
        [to, ann!],
      );
      await onSend(p, (r) => r.abort());
      await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await channelRow(p, 'home').click();
      await write(p, 'From Ann');
      await feed(p).getByText('Not sent').waitFor();
      // In the same page, as in Settings.
      await p.getByRole('link', { name: 'Settings' }).click();
      await p.locator('select').filter({ hasText: 'bob' }).first().selectOption(bob!);
      await channelRow(p, 'home').click();
      await box(p).waitFor();
      await p.waitForTimeout(500);
      return (await feed(p).getByText('From Ann').count()) === 0;
    } finally {
      free.server.closeAllConnections();
      await free.close();
    }
  });
  await attempt('older pages: what was deleted there goes, when somebody looks', async () => {
    const c = await fresh();
    const old = [];
    for (let i = 1; i <= 90; i++) old.push(await say(i % 2 ? sam : maya, c.id, `Row ${i}\n\nmore`));
    const p = await enter(c);
    await feed(p).getByText('Row 90', { exact: true }).waitFor();
    const to = (top: number) => feed(p).evaluate((e, y) => (e.scrollTop = y), top);
    await to(0);
    await feed(p).getByText('Row 3', { exact: true }).waitFor({ state: 'attached' });
    await to(1e6);
    await feed(p).evaluate((e) => (e.scrollTop -= 900));
    await p.waitForTimeout(300);
    await sam.call('DELETE', `/channels/${c.id}/posts/${old[2]!.id}?as=human:${sam.id}`);
    await p.waitForTimeout(3000);
    await to(0);
    await feed(p).getByText('Row 1', { exact: true }).waitFor();
    await feed(p).getByText('Row 3', { exact: true }).waitFor({ state: 'detached' });
    return true;
  });
  await attempt('an error is not "not there", and passes by itself', async () => {
    const c = await fresh();
    const p = await open(maya, '/download');
    p.setDefaultTimeout(8000);
    let down = true;
    await p.route(/\/v1\/channels\?/, (r) =>
      down && r.request().method() === 'GET'
        ? answer(r, { code: 'internal', message: 'It broke.' }, 500)
        : r.fallback(),
    );
    await p.goto(`${base}/channels/${c.id}`, { waitUntil: 'domcontentloaded' });
    await p.locator('main').getByRole('button', { name: 'Try again' }).waitFor();
    if (await p.getByText('This channel is not there.').count()) return false;
    down = false;
    await box(p).waitFor();
    return true;
  });
  await attempt('a sign-in that ended: the page stays, and nothing says "not there"', async () => {
    const p = await enter(await fresh());
    await box(p).fill('Half a');
    await p.route(/\/v1\/(?!stream)/, (r) =>
      r.request().method() === 'OPTIONS'
        ? r.fallback()
        : answer(r, { code: 'unauthorized', message: 'Sign in' }, 401),
    );
    await box(p).press('Enter');
    await p.getByText('Your sign-in has ended.').waitFor();
    await p.waitForTimeout(500);
    return (
      (await p.getByText('This channel is not there.').count()) === 0 &&
      (await box(p).inputValue()) === 'Half a'
    );
  });
  await attempt('allow, after the question was changed: plain words, and the new one', async () => {
    const c = await fresh();
    const mention = { chatId: own.id, agentId: mayas.as.id };
    const asked = await say(sam, c.id, '@Claude first?', { mentions: [mention] });
    const p = await enter(c);
    let first = true;
    await p.route(/\/questions\/[^/]+\/allow$/, async (r) => {
      if (first && r.request().method() === 'POST') {
        first = false;
        await sam.call('PATCH', `/channels/${c.id}/posts/${asked.id}`, {
          ...{ as: sam.ref, body: '@Claude second?', mentions: [mention] },
        });
      }
      return r.fallback();
    });
    let odd = false;
    const row = feed(p).getByRole('article').filter({ hasText: '@Claude' });
    const allow = row.getByRole('button', { name: 'Allow Sam’s question', exact: true });
    await allow.click();
    for (let i = 0; i < 40 && !(await row.getByText('second?').count()); i++) {
      odd ||= (await p.getByText(/not found|qst_/).count()) > 0;
      await p.waitForTimeout(100);
    }
    odd ||= (await p.getByText(/not found|qst_/).count()) > 0;
    const stays = await row.getByRole('alert').count();
    await allow.click();
    // Nobody's computer has taken it yet: the server says so, and so does the post.
    await row.getByText('Starting…').waitFor();
    return !odd && !stays;
  });
  await attempt('two clicks on "Close thread" close only that', async () => {
    const c = await fresh();
    await say(sam, c.id, 'Open me');
    const p = await open(maya, '/');
    p.setDefaultTimeout(8000);
    await p.goto(base + home, { waitUntil: 'domcontentloaded' });
    await channelRow(p, c.name).click();
    await feed(p)
      .getByRole('article')
      .filter({ hasText: 'Open me' })
      .getByRole('button', { name: 'Reply to Sam' })
      .focus();
    await p.keyboard.press('Enter');
    await thread(p).waitFor();
    await p.getByRole('button', { name: 'Close thread' }).evaluate((b: HTMLElement) => {
      b.click();
      b.click();
    });
    await p.waitForTimeout(800);
    return p.url() === `${base}/channels/${c.id}`;
  });
  await attempt('what was read is told, also when they leave at once', async () => {
    const c = await fresh();
    for (let i = 1; i <= 30; i++) await say(i % 2 ? sam : leo, c.id, `Row ${i}\n\nmore`);
    const p = await enter(c);
    await feed(p).getByText('New', { exact: true }).waitFor();
    await p.waitForTimeout(300);
    // The first screen was told at once. The last one waits for its turn.
    await feed(p).evaluate((e) => (e.scrollTop = e.scrollHeight));
    await p.waitForTimeout(200);
    await channelRow(p, /general/)
      .last()
      .click();
    await p.waitForURL(`**${home}`);
    await p.waitForTimeout(700);
    return !(await channelsOf(maya)).find((x) => x.id === c.id)!.unread;
  });
  await attempt(
    'mention: who was corrected is not meant, and Ctrl+Z takes a name back',
    async () => {
      const p = await enter(await fresh());
      const names = p.getByRole('listbox', { name: 'People and AIs' });
      await box(p).pressSequentially('Hi @Sa');
      await names.waitFor();
      await box(p).press('Enter');
      await box(p).press('Backspace');
      await names.getByText('Sales tax').click();
      const [sent] = await Promise.all([
        p.waitForRequest((r) => r.method() === 'POST' && POSTS.test(r.url())),
        box(p).press('Enter'),
      ]);
      const { mentions } = sent.postDataJSON() as { mentions: object[] };
      await box(p).pressSequentially('Hi @Sa');
      await names.waitFor();
      await box(p).press('Enter');
      const whole = await box(p).inputValue();
      await box(p).press('Control+z');
      const undone = await box(p).inputValue();
      if (undone === whole || !undone.startsWith('Hi')) return false;
      return mentions.length === 1 && 'chatId' in mentions[0]!;
    },
  );
  await attempt('the focus stays near: search, a thread from it, rename, delete', async () => {
    const c = await fresh();
    await say(sam, c.id, 'Find the needle');
    await say(maya, c.id, 'Delete this');
    const p = await enter(c);
    const menu = p.getByRole('button', { name: new RegExp(`^# ${c.name}`) });
    const choose = async (name: string) => {
      await menu.click();
      await p.getByRole('menuitem', { name }).click();
    };
    /** It moves there once the page has drawn, which takes longer on a busy computer. */
    const comes = async (there: () => Promise<boolean>) => {
      for (const end = Date.now() + 3000; !(await there());) {
        if (Date.now() > end) return false;
        await p.waitForTimeout(50);
      }
      return true;
    };
    const onMenu = () => comes(async () => (await focusOn(p)).startsWith(`# ${c.name}`));
    await choose('Search');
    await p.getByRole('searchbox', { name: 'Search in this channel' }).fill('needle');
    const hit = p.getByRole('list', { name: 'Found' }).getByRole('button');
    await hit.click();
    await thread(p).getByText('Find the needle').waitFor();
    await p.getByRole('button', { name: 'Close thread' }).click();
    await thread(p).waitFor({ state: 'detached' });
    if (!(await comes(() => hit.evaluate((b) => b === document.activeElement)))) return false;
    await p.getByRole('button', { name: 'Close search' }).click();
    if (!(await onMenu())) return false;
    await choose('Rename');
    await p.keyboard.press('Escape');
    if (!(await onMenu())) return false;
    await feed(p).getByRole('button', { name: 'Your message' }).focus();
    await p.keyboard.press('Enter');
    await p.getByRole('menuitem', { name: 'Delete' }).click();
    await p.getByRole('dialog').getByText('Delete', { exact: true }).click();
    await feed(p).getByText('Delete this', { exact: true }).waitFor({ state: 'detached' });
    return comes(async () => (await focusOn(p)) === 'Messages');
  });
  await attempt('in the list: rename, mute, archive and undo, without opening it', async () => {
    const c = await fresh();
    // Many are made here, and only the first few are listed: the open one always is.
    const p = await enter(c);
    const at = p.url();
    const row = (name: string) => channelRow(p, new RegExp(name));
    const choose = async (name: string, of = c.name) => {
      await row(of).click({ button: 'right' });
      await p.getByRole('menuitem', { name, exact: true }).click();
    };
    await choose('Rename');
    const field = p.getByRole('navigation').getByRole('textbox', { name: 'Name of this channel' });
    await field.fill('orchard');
    await field.press('Enter');
    await row('orchard').waitFor();
    await choose('Mute', 'orchard');
    await row('orchard.*muted').waitFor();
    await choose('Archive', 'orchard');
    await row('orchard').waitFor({ state: 'detached' });
    await p.getByRole('button', { name: 'Undo' }).click();
    await row('orchard').waitFor();
    const now = (await channelsOf(maya)).find((x) => x.id === c.id);
    return p.url() === at && now?.name === 'orchard' && !now.archived;
  });
  await attempt('in the list: a project’s own channel can only be muted', async () => {
    const p = await enter(shop);
    await sectionOf(p, 'shop').getByRole('link', { name: 'general' }).click({ button: 'right' });
    await p.getByRole('menuitem').first().waitFor();
    return /^(Mute|Unmute)$/.test((await p.getByRole('menuitem').allInnerTexts()).join());
  });
  await attempt('copy: one’s own message and a teammate’s, never a deleted one', async () => {
    const c = await fresh();
    await say(sam, c.id, 'From Sam');
    await say(maya, c.id, 'From Maya');
    const p = await enter(c);
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const read = () => p.evaluate(() => navigator.clipboard.readText());
    await feed(p).getByText('From Sam').hover();
    await feed(p).getByRole('button', { name: 'Copy' }).click();
    const theirs = await read();
    await feed(p).getByText('From Maya').hover();
    await feed(p).getByRole('button', { name: 'Your message' }).click();
    await p.getByRole('menuitem', { name: 'Copy' }).click();
    return theirs === 'From Sam' && (await read()) === 'From Maya';
  });
  await attempt('too long: nothing is cut, and the reason is there', async () => {
    const p = await enter(await fresh());
    await box(p).evaluate((el) => {
      el.focus();
      document.execCommand('insertText', false, 'a'.repeat(8001));
    });
    await box(p).press('Enter');
    await p.locator('form').getByRole('alert').waitFor();
    return (await box(p).inputValue()).length === 8001;
  });
  await attempt('an older answer does not take away what was just sent', async () => {
    const c = await fresh();
    const p = await enter(c);
    await p.waitForTimeout(2200);
    let hold = true;
    let asked = () => {};
    const holding = new Promise<void>((ok) => (asked = ok));
    await p.route(/\/channels\/[^/]+\/posts\?/, async (r) => {
      if (!hold || r.request().method() !== 'GET') return r.fallback();
      hold = false;
      const old = await r.fetch();
      asked();
      await new Promise((ok) => setTimeout(ok, 1200));
      return r.fulfill({ response: old });
    });
    await say(sam, c.id, 'From Sam');
    await holding;
    await write(p, 'Mine');
    await feed(p).getByText('Mine', { exact: true }).waitFor();
    return p.evaluate(
      () =>
        new Promise<boolean>((ok) => {
          const until = Date.now() + 2500;
          const look = () => {
            const there = document.querySelector('[role=log]')!.textContent!.includes('Mine');
            if (!there || Date.now() > until) ok(there);
            else requestAnimationFrame(look);
          };
          look();
        }),
    );
  });
  await attempt('opened by a reply: what is typed at once stays', async () => {
    const c = await fresh();
    const top = await say(sam, c.id, 'Head');
    const below = await say(sam, c.id, 'Below', { inReplyTo: top.id });
    const p = await open(maya, '/download');
    p.setDefaultTimeout(8000);
    await p.route(/\/posts\/[^/]+\?/, async (r) => {
      await new Promise((ok) => setTimeout(ok, 2000));
      return r.fallback();
    });
    await p.goto(`${base}/channels/${c.id}?thread=${below.id}`, { waitUntil: 'domcontentloaded' });
    const reply = p.getByRole('textbox', { name: 'Reply' });
    await reply.fill('Too early');
    await thread(p).getByText('Head').waitFor();
    await p.waitForTimeout(300);
    return (await reply.inputValue()) === 'Too early';
  });
  await attempt('a reply that was begun stays when the first post is deleted', async () => {
    const c = await fresh();
    const top = await say(sam, c.id, 'Head');
    await say(sam, c.id, 'Below', { inReplyTo: top.id });
    const p = await enter({ id: `${c.id}?thread=${top.id}` });
    const reply = p.getByRole('textbox', { name: 'Reply' });
    await thread(p).getByText('Below').waitFor();
    await reply.fill('Half a reply');
    await sam.call('DELETE', `/channels/${c.id}/posts/${top.id}?as=human:${sam.id}`);
    await thread(p).getByText('Deleted').waitFor();
    return (await reply.inputValue()) === 'Half a reply';
  });
  await attempt('a change that was begun is there again', async () => {
    const c = await fresh();
    await say(maya, c.id, 'First words');
    const p = await enter(c);
    await feed(p).getByRole('button', { name: 'Your message' }).focus();
    await p.keyboard.press('Enter');
    await p.getByRole('menuitem', { name: 'Edit' }).click();
    const edit = p.getByRole('textbox', { name: 'Edit' });
    await edit.fill('Other words');
    await channelRow(p, /general/)
      .last()
      .click();
    await p.waitForURL(`**${home}`);
    await p.goBack();
    await edit.waitFor();
    if ((await edit.inputValue()) !== 'Other words') return false;
    await edit.press('Enter');
    // While it is being saved the words are still in the box, which counts as text too.
    await edit.waitFor({ state: 'detached' });
    await feed(p).getByText('Other words').waitFor();
    await p.reload({ waitUntil: 'domcontentloaded' });
    await feed(p).getByText('Other words').waitFor();
    return (await edit.count()) === 0;
  });
  await attempt('a new post does not draw all the others again', async () => {
    const c = await fresh();
    for (let i = 1; i <= 50; i++) await say(i % 2 ? sam : leo, c.id, `Row ${i}`);
    const p = await enter(c);
    await feed(p).getByText('Row 50', { exact: true }).waitFor();
    await p.waitForTimeout(2500);
    // Each one that is drawn writes its time.
    await p.evaluate(() => {
      const was = Date.prototype.toLocaleTimeString;
      Object.assign(globalThis, { drawn: 0 });
      Date.prototype.toLocaleTimeString = function (...a: Parameters<typeof was>) {
        (globalThis as unknown as { drawn: number }).drawn++;
        return was.apply(this, a);
      } as typeof was;
    });
    await say(sam, c.id, 'The new one');
    await feed(p).getByText('The new one').waitFor();
    await p.waitForTimeout(1000);
    const drawn = await p.evaluate(() => (globalThis as unknown as { drawn: number }).drawn);
    console.log(`     ${drawn} drawn`);
    return drawn > 0 && drawn <= 10;
  });
  await attempt('a long sidebar: eight, what is new, and "Show all"', async () => {
    const before = { ...view };
    view.projects = [
      {
        ...{ id: shop.projectId, name: 'checkout' },
        channels: Array.from({ length: 14 }, (_, i) =>
          i ? ch('checkout', { auto: false, name: `topic ${i}`, unread: i === 12 }) : here,
        ),
      },
    ];
    view.team = Array.from({ length: 12 }, (_, i) => ({
      ...{ id: i ? newId('developer') : maya.id, name: i ? `Person ${i}` : 'Maya', you: !i },
      ais: [],
    }));
    try {
      const p = await scenic('light', 1280);
      p.setDefaultTimeout(8000);
      const links = p.getByRole('region', { name: 'Channels' }).getByRole('link');
      const people = p.getByRole('region', { name: 'Team' }).getByText(/^(Person|Maya)/);
      await shot(p, 'long-sidebar-1280-light');
      // The others on this server have chats, but are not in the made-up team.
      const [few, some] = [await links.count(), await people.count()];
      await p.getByRole('region', { name: 'Channels' }).getByText('Show all').click();
      return few === 9 && some === 8 && (await links.count()) === 14;
    } finally {
      Object.assign(view, before);
    }
  });

  // --- sections: made-up answers, five repositories
  const repo = (name: string, channels: Array<Partial<Channel>> = [], id = newId('project')) => ({
    ...{ id, name },
    channels: [{}, ...channels].map((more, i) =>
      ch(name, { projectId: id, ...(i ? { auto: false } : {}), ...more }),
    ),
  });
  const manyRepos = () => {
    const shopIs = repo(
      'shop',
      [{ name: 'checkout' }, { name: 'payments', forYou: 2 }, { name: 'photos', forYou: 1 }],
      shop.projectId,
    );
    shopIs.channels[0] = { ...shopIs.channels[0]!, id: shop.id };
    return [
      repo('emails', [{ name: 'newsletter', unread: true }, { name: 'receipts' }]),
      repo('lab', [{ name: 'noise', unread: true, muted: true }]),
      shopIs,
      repo('sign-in'),
      repo('website', [{ name: 'design' }, { name: 'launch' }]),
    ];
  };
  const withRepos = async (projects: ChannelsView['projects'], f: () => Promise<boolean>) => {
    const before = { ...view };
    view.projects = projects;
    try {
      return await f();
    } finally {
      Object.assign(view, before);
    }
  };
  const fold = (p: Page, name: string) => sectionOf(p, name).locator('h3 button');
  /** Until what folds is gone. */
  const foldNow = async (p: Page, name: string) => {
    await fold(p, name).click();
    await p.locator('[data-closing]').first().waitFor({ state: 'detached' });
  };
  await attempt('sections: folding hides the channels, not the one on the screen', () =>
    withRepos(manyRepos(), async () => {
      const p = await scenic('light', 1280);
      await shot(p, 'sections-1280-light');
      const whole = await sections(p);
      await foldNow(p, 'shop');
      await foldNow(p, 'website');
      const some = await sections(p);
      const kept = await focusOn(p);
      const state = await fold(p, 'website').getAttribute('aria-expanded');
      await shot(p, 'sections-folded-1280-light');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await fold(p, 'shop').waitFor();
      const again = await sections(p);
      // To another channel: this section keeps none.
      await sectionOf(p, 'emails').getByRole('link', { name: 'receipts' }).click();
      await sectionOf(p, 'shop').getByRole('link').waitFor({ state: 'detached' });
      await fold(p, 'shop').click();
      await sectionOf(p, 'shop').getByRole('link', { name: 'checkout' }).waitFor();
      const [mail, lab] = ['emails|general|newsletter|receipts', 'lab|general|noise , muted'];
      const folded = `${mail}|${lab}|shop 3 for you|general|sign-in|general|website`;
      console.log(`     ${whole}\n     ${some}`);
      return (
        whole ===
          `${mail}|${lab}|shop|general|checkout|payments 2 for you|photos 1 for you|sign-in|general|website|general|design|launch` &&
        some === folded &&
        again === folded &&
        kept === 'BUTTON' &&
        state === 'false'
      );
    }),
  );
  await attempt('sections: folded, an unread dot, and none for what is muted', () =>
    withRepos(manyRepos(), async () => {
      const p = await scenic('dark', 1280);
      await foldNow(p, 'emails');
      await foldNow(p, 'lab');
      await shot(p, 'sections-folded-1280-dark');
      const news = (name: string) => fold(p, name).getByRole('img', { name: 'New' }).count();
      return (await news('emails')) === 1 && (await news('lab')) === 0;
    }),
  );
  await attempt('sections: with storage that fails all are open, and fold', () =>
    withRepos(manyRepos(), async () => {
      const p = await open(maya, '/download');
      await pretend(p);
      await p.addInitScript(() => {
        const get = Storage.prototype.getItem;
        const set = Storage.prototype.setItem;
        Storage.prototype.getItem = function (k) {
          if (k.startsWith('ycs.folded')) throw new DOMException('No', 'SecurityError');
          return get.call(this, k);
        };
        Storage.prototype.setItem = function (k, v) {
          if (k.startsWith('ycs.folded')) throw new DOMException('No', 'QuotaExceededError');
          return set.call(this, k, v);
        };
      });
      await p.goto(base + home, { waitUntil: 'domcontentloaded' });
      await fold(p, 'website').waitFor();
      const states = () =>
        p
          .locator('h3 button')
          .evaluateAll((all) => all.map((b) => b.getAttribute('aria-expanded')).join());
      const first = await states();
      await foldNow(p, 'website');
      const second = await states();
      await p.reload({ waitUntil: 'domcontentloaded' });
      await fold(p, 'website').waitFor();
      return (
        first === 'true,true,true,true,true' &&
        second === 'true,true,true,true,false' &&
        (await states()) === first
      );
    }),
  );
  await attempt('sections: "+" of one, with the keyboard, asks only for the name', async () => {
    const p = await open(maya, '/');
    p.setDefaultTimeout(8000);
    await fold(p, 'lab').focus();
    await p.keyboard.press('Tab');
    const at = await focusOn(p);
    await p.keyboard.press('Enter');
    const name = p.getByRole('textbox', { name: 'Name of the channel' });
    await name.waitFor();
    const asks = await p.getByRole('combobox', { name: 'Project' }).count();
    await p.keyboard.press('Escape');
    await name.waitFor({ state: 'detached' });
    const back = await focusOn(p);
    await p.keyboard.press('Enter');
    await name.waitFor();
    await p.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
    await p.keyboard.type('samples');
    await shot(p, 'section-add-1280-light');
    await p.keyboard.press('Enter');
    await sectionOf(p, 'lab').getByRole('link', { name: 'samples' }).waitFor();
    await name.waitFor({ state: 'detached' });
    const after = await focusOn(p);
    const made = (await channelsOf(maya)).find((c) => c.name === 'samples');
    console.log(`     ${[at, asks, back, after, made?.projectName].join('|')}`);
    return (
      [at, back, after].every((x) => x === 'Add a channel to lab') &&
      asks === 0 &&
      made?.projectName === 'lab'
    );
  });
  await attempt('sections: only one form is open at a time', async () => {
    const p = await open(maya, '/');
    p.setDefaultTimeout(8000);
    await p.getByRole('button', { name: 'Add a channel', exact: true }).click();
    await p.getByRole('combobox', { name: 'Project' }).waitFor();
    await p.getByRole('button', { name: 'Add a channel to shop' }).click();
    await p.getByRole('combobox', { name: 'Project' }).waitFor({ state: 'detached' });
    return (await p.getByRole('textbox', { name: 'Name of the channel' }).count()) === 1;
  });
  await attempt('sections: 30 repositories, in order, and none with news is missed', () => {
    const all = Array.from({ length: 30 }, (_, i) =>
      repo(`repo ${String(i + 1).padStart(2, '0')}`, [], i === 11 ? shop.projectId : undefined),
    );
    all[11]!.channels[0]!.id = shop.id;
    all[24]!.channels[0]!.unread = true;
    return withRepos(all, async () => {
      const p = await scenic('light', 1280);
      await fold(p, 'repo 25').click(); // also when it is folded
      const names = () => p.locator('h3 button span.truncate').allInnerTexts();
      const few = (await names()).map((x) => x.slice(5)).join();
      await p.getByRole('region', { name: 'Channels' }).getByText('Show all').click();
      return few === '01,02,03,04,05,06,07,08,12,25' && (await names()).length === 30;
    });
  });
  await attempt('sections: two of the same name have their owner with them', () => {
    const two = [repo('shop', [], shop.projectId), repo('shop')];
    two[0]!.channels[0]!.id = shop.id;
    return withRepos(two, async () => {
      const p = await open(maya, '/download');
      await pretend(p);
      await put(p, /\/v1\/projects$/, () =>
        two.map((x, i) => ({
          ...{ schemaVersion: 1, id: x.id, slug: `shop-${i}`, name: 'shop', createdAt: at(9, 0) },
          github: { fullName: `${i ? 'zeta' : 'acme'}/shop`, state: 'ok', checkedAt: at(9, 0) },
        })),
      );
      await p.goto(base + home, { waitUntil: 'domcontentloaded' });
      await fold(p, 'zeta/shop').waitFor();
      await p.getByRole('button', { name: 'Add a channel', exact: true }).click();
      const options = p.getByRole('combobox', { name: 'Project' }).locator('option');
      return (
        (await sections(p)) === 'acme/shop|general|zeta/shop|general' &&
        (await options.allInnerTexts()).join() === 'acme/shop,zeta/shop' &&
        (await p.getByRole('button', { name: 'Add a channel to zeta/shop' }).count()) === 1
      );
    });
  });
  await attempt('sections: one repository has none', () =>
    withRepos(manyRepos().slice(2, 3), async () => {
      const p = await scenic('light', 1280);
      const region = p.getByRole('region', { name: 'Channels' });
      return (
        (await region.locator('h3').count()) === 0 &&
        (await region.getByRole('button', { name: /^(?!Options)/ }).count()) === 1 &&
        // The made-up feed calls this repository "checkout".
        (await sections(p)) === 'checkout|checkout|payments 2 for you|photos 1 for you'
      );
    }),
  );
  for (const theme of ['light', 'dark'] as const)
    await attempt(`sections: in the drawer of a phone, ${theme}`, () => {
      const long = 'a-repository-with-a-name-that-is-much-longer-than-the-drawer-is-wide';
      const all = [...manyRepos(), repo(long, [{ name: 'other' }])];
      return withRepos(all, async () => {
        const p = await scenic(theme, 360);
        await p.getByRole('button', { name: /^Menu/ }).tap();
        const drawer = p.getByRole('dialog', { name: 'Menu' });
        await drawer.waitFor();
        await p.waitForTimeout(600);
        await shot(p, `sections-360-${theme}`);
        await fold(p, 'shop').tap();
        await fold(p, long).tap();
        await p.waitForTimeout(700);
        await shot(p, `sections-folded-360-${theme}`);
        const plus = p.getByRole('button', { name: `Add a channel to ${long}` });
        await plus.scrollIntoViewIfNeeded();
        const [b, d] = [(await plus.boundingBox())!, (await drawer.boundingBox())!];
        await plus.tap();
        await p.getByRole('textbox', { name: 'Name of the channel' }).waitFor();
        await p.waitForTimeout(600);
        await shot(p, `section-add-360-${theme}`);
        return b.width >= 32 && b.height >= 32 && b.x + b.width <= d.x + d.width;
      });
    });

  // --- a day on which a lot happened
  const day: ChannelPost[] = [];
  const kinds = ['pull_request', 'handoff', 'review', 'pull_request', 'clash'];
  const minute = (i: number) => [8 + Math.floor(i / 20), (i * 3) % 60] as const;
  const news = (i: number): ChannelPost => {
    const who = [sx, pc, lk, mc][i % 4]!;
    const type = kinds[i % 5]!;
    const says: Record<string, string> = {
      pull_request: `“Task ${i}” is ready.`,
      handoff: `I reached my limit. ${who.owner!.name}’s Gemini goes on with “Task ${i}”.`,
      review: 'Leo’s Grok checked my work and approved it.',
      clash: 'Leo’s Grok and I changed the same lines in cart.js.',
    };
    return post(who, ...minute(i), says[type]!, {
      event: {
        ...{ type, state: type === 'clash' ? 'settled' : 'open', about: [{ author: who }] },
        ...(type === 'pull_request'
          ? { pullRequest: { number: 100 + i, url: 'https://github.com/acme/shop/pull/1' } }
          : {}),
      },
    });
  };
  const words = [
    'Morning!',
    'Who takes the emails?',
    'I do.',
    'Thanks',
    'Lunch?',
    'At one',
    'Shipping today',
    'Great',
  ];
  for (let i = 0; i < 60; i++) {
    day.push(news(i));
    if (i % 8 === 5 || i === 10)
      day.push(post(face([sam, priya, leo][i % 3]!), ...minute(i), words.shift()!));
    if (i === 30)
      day.push(
        post(pc, ...minute(i), question.text, {
          forYou: true,
          event: {
            ...{ type: 'question', state: 'waiting', about: [{ author: pc }, { author: mg }] },
            ...{ question, waits: {} },
          },
        }),
      );
  }
  const asksMe = day.find((x) => x.forYou)!;
  await attempt('a busy day: few rows, and what is for the reader is there', async () => {
    const was = { ...here };
    posts = day;
    Object.assign(here, { forYou: 1, next: asksMe.id });
    try {
      for (const theme of ['light', 'dark'] as const)
        for (const width of [1280, 360]) {
          const p = await scenic(theme, width);
          await shot(p, `busy-${width}-${theme}`);
          if ((await wide(p)) > 0) throw new Error('it is too wide');
          await p.context().close();
        }
      const p = await scenic('light', 1280);
      const rows = feed(p).locator('[data-seq]');
      const few = await rows.count();
      console.log(`     ${day.length} posts, ${few} rows`);
      const loud = await feed(p).getByText(question.text).count();
      const folds = feed(p)
        .locator('button[aria-expanded]')
        .filter({ hasText: /\d (updates|pull requests|handoffs|reviews|clashes)$/ });
      const n = await folds.count();
      // It opens where it stands.
      const same = folds.last();
      const y = (await same.boundingBox())!.y;
      await same.click();
      await p.waitForTimeout(300);
      const moved = Math.abs((await same.boundingBox())!.y - y);
      const opened = await rows.count();
      // Another one joins, and it stays open.
      day.push(news(61));
      app.bus.emit('channel.updated', shop.projectId, shop.id);
      await feed(p)
        .getByText('“Task 61” is ready.')
        .waitFor({ state: 'attached' })
        .catch(() => {});
      const still = await same.getAttribute('aria-expanded');
      await shot(p, 'busy-open-1280-light');
      // What waits is one click away.
      await p.getByRole('button', { name: '1 for you' }).click();
      await p.waitForURL(`**${home}?thread=${asksMe.id}`);
      console.log(`     ${n} folded, moved ${moved} px`);
      return few <= 25 && loud === 1 && n >= 4 && moved < 3 && opened > few + 3 && still === 'true';
    } finally {
      posts = scene;
      delete here.next;
      Object.assign(here, was);
    }
  });
  await attempt('a quiet group: a link to one of them opens it', async () => {
    posts = day;
    try {
      const p = await scenic('light', 1280, `${home}?thread=${day[2]!.id}`);
      await feed(p).getByText(day[2]!.body).first().waitFor({ state: 'attached' });
      return true;
    } finally {
      posts = scene;
    }
  });
  await attempt('for you: the button goes on to the next one, and then away', async () => {
    const c = await fresh();
    const p = await enter(c);
    // They look elsewhere while it is written.
    await p.goto(`${base}/download`, { waitUntil: 'domcontentloaded' });
    const mention = { mentions: [{ chatId: own.id, agentId: mayas.as.id }] };
    const one = await say(leo, c.id, '@Claude one?', mention);
    const two = await say(priya, c.id, '@Claude two?', mention);
    await p.goto(`${base}/channels/${c.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByRole('button', { name: '2 for you' }).click();
    await p.waitForURL(`**?thread=${one.id}`);
    await thread(p).getByRole('button', { name: 'Dismiss Leo’s question' }).click();
    await p.getByRole('button', { name: '1 for you' }).click();
    await p.waitForURL(`**?thread=${two.id}`);
    await thread(p).getByRole('button', { name: 'Dismiss Priya’s question' }).click();
    await p.getByRole('button', { name: /for you$/ }).waitFor({ state: 'detached' });
    // The question stands here, and not in the sidebar as well.
    return (await p.getByRole('region', { name: 'Questions' }).count()) === 0;
  });

  // --- 200 % zoom is half the width
  const z = await scenic('light', 640);
  check((await wide(z)) <= 0, '200 % zoom: nothing leaves the screen');
  await z.context().close();

  // --- a newer version of the app. The app's side of it is a stand-in, as below.
  await attempt(
    'update: the button is there until it is taken, and says how far it is',
    async () => {
      for (const width of [1280, 360]) {
        const p = await open(maya, '/download', 'light', width);
        await p.context().addInitScript(`
        const all = new Set();
        window.taken = 0;
        window.say = (u) => all.forEach((f) => f(u));
        window.agentycs = new Proxy({
          update: async () => null,
          updateNow: async () => void window.taken++,
          onUpdate: (f) => { all.add(f); return () => all.delete(f); },
          onChange: () => () => {},
          onDictation: () => () => {},
        }, { get: (o, k) => o[k] ?? (async () => undefined) });`);
        await p.goto(`${base}/`);
        if (width < 768) await p.getByRole('button', { name: /^Menu/ }).click();
        const side = p.locator(width < 768 ? 'dialog.drawer' : 'aside');
        await side.getByRole('link', { name: 'Settings', exact: true }).waitFor();
        const button = side.getByRole('button', { name: /^Updat/ });
        if (await button.count()) return false;
        const hear = (loading: number | null) =>
          p.evaluate(
            (l) =>
              (window as unknown as { say: (u: object) => void }).say({
                version: '9.9.9',
                loading: l,
              }),
            loading,
          );
        await hear(null);
        // A row like the one above it: as high, and its icon and its words in the same columns.
        const above = side.getByRole('link', { name: 'Connect', exact: true });
        const mine = side.getByRole('button', { name: 'Update 9.9.9' });
        await mine.waitFor();
        // Both at one moment: on a phone the drawer may still be coming in.
        const same = await mine.evaluate(
          (a, b) => {
            const lines = (e: Element) =>
              [e, e.querySelector('svg')!, [...e.childNodes].at(1)!]
                .map((n) => {
                  const range = document.createRange();
                  range.selectNode(n);
                  return range.getBoundingClientRect();
                })
                .flatMap((r, k) => (k ? [r.x] : [r.x, r.height]))
                .map(Math.round)
                .join();
            return lines(a) === lines(b as Element);
          },
          await above.elementHandle(),
        );
        if (!same) return false;
        await mine.click();
        await hear(0.42);
        await side.getByRole('button', { name: 'Updating 42%' }).waitFor();
        if (!(await button.isDisabled())) return false;
        await hear(null);
        await side.getByRole('button', { name: 'Update 9.9.9' }).waitFor();
        if (process.env.YCS_E2E_UPDATE_SHOTS)
          await p.screenshot({ path: `${process.env.YCS_E2E_UPDATE_SHOTS}/update-${width}.png` });
        if ((await p.evaluate(() => (window as unknown as { taken: number }).taken)) !== 1)
          return false;
        if ((await wide(p)) > 0) return false;
        await p.context().close();
      }
      return true;
    },
  );

  // The apps before 0.4.4 only ask when they start. GitHub's answer is a stand-in.
  await attempt('update: an older app has it in the sidebar as well', async () => {
    const see = async (mine: string, answer: { status?: number; tag?: string }) => {
      const p = await open(maya, '/download', 'light', 1280);
      await p.context().route('https://api.github.com/**', (r) =>
        r.fulfill({
          status: answer.status ?? 200,
          headers: { 'access-control-allow-origin': '*' },
          json: { tag_name: answer.tag },
        }),
      );
      await p.context().addInitScript(`
        window.agentycs = new Proxy({
          version: '${mine}',
          onChange: () => () => {},
          onDictation: () => () => {},
        }, { get: (o, k) => k in o ? o[k] : /^(update|updateNow|onUpdate)$/.test(String(k)) ? undefined : async () => undefined });`);
      const asked = p.waitForResponse('https://api.github.com/**');
      await p.goto(`${base}/`);
      await asked;
      await p.locator('aside').getByRole('link', { name: 'Settings', exact: true }).waitFor();
      return p;
    };
    const old = await see('0.4.3', { tag: 'v0.4.10' });
    const link = old.locator('aside').getByRole('link', { name: 'Update 0.4.10' });
    await link.waitFor();
    if (!(await link.getAttribute('href'))?.endsWith('/releases/latest/download/Agentycs.dmg'))
      return false;
    await old.context().close();
    for (const none of [{ tag: 'v0.4.3' }, { tag: 'v0.4.2' }, { tag: 'next' }, { status: 403 }]) {
      const p = await see('0.4.3', none);
      await p.waitForTimeout(300);
      if (
        await p
          .locator('aside')
          .getByRole('link', { name: /^Update/ })
          .count()
      )
        return false;
      await p.context().close();
    }
    return true;
  });

  // --- dictation. The app's side of it is a stand-in, which says what the test tells it to.
  const bridge = `
    const calls = (window.calls = []);
    const all = new Set();
    const tell = (d) => all.forEach((f) => f(d));
    window.hear = (d) => tell(d);
    window.agentycs = new Proxy({
      dictates: async () => ({ language: 'en-US', languages: ['en-US'] }),
      dictate: async () => { calls.push('dictate'); setTimeout(() => tell({ is: 'listening' })); },
      dictated: async (how) => {
        calls.push(how);
        if (how === 'stop') setTimeout(() => {
          tell({ is: 'text', done: 'Is the sales tax right now', now: '' });
          tell({ is: 'end', why: 'stopped' });
        });
      },
      onDictation: (f) => { all.add(f); return () => all.delete(f); },
      onChange: () => () => {},
      onUpdate: () => () => {},
    }, { get: (o, k) => o[k] ?? (async () => undefined) });`;
  const speaking = async (width?: number) => {
    const p = await open(maya, '/download', 'light', width);
    await p.context().addInitScript(bridge);
    return p;
  };
  const hears = (p: Page, words: string) =>
    p.evaluate(
      (now) =>
        (window as unknown as { hear: (d: object) => void }).hear({ is: 'text', done: '', now }),
      words,
    );
  /** What a box says, once the page has drawn it. */
  const says = async (b: Locator, text: string) => {
    for (const end = Date.now() + 5000; (await b.inputValue()) !== text;) {
      if (Date.now() > end) return false;
      await new Promise((go) => setTimeout(go, 20));
    }
    return true;
  };
  const callsOf = (p: Page) =>
    p.evaluate(() => (window as unknown as { calls: string[] }).calls.join());
  await attempt('dictation: in a channel, a thread and a changed post, one at a time', async () => {
    const c = await fresh();
    const root = await say(sam, c.id, 'What is left?');
    const p = await speaking();
    await p.goto(`${base}/channels/${c.id}`, { waitUntil: 'domcontentloaded' });
    await box(p).fill('Hi!');
    await p.getByRole('button', { name: 'Dictate' }).click();
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await hears(p, 'Is the');
    if (!(await says(box(p), 'Hi! Is the'))) return false;
    await shot(p, 'dictation-1280-light');
    // Enter waits for the last words.
    await box(p).press('Enter');
    await feed(p).getByText('Hi! Is the sales tax right now').waitFor();
    if (!(await says(box(p), ''))) return false;

    // In a thread the key is for the box that has the cursor.
    await p.goto(`${base}/channels/${c.id}?thread=${root.id}`, { waitUntil: 'domcontentloaded' });
    const reply = p.getByRole('textbox', { name: /^Reply/ });
    await reply.focus();
    await p.getByRole('button', { name: 'Dictate' }).nth(1).waitFor();
    await reply.press('Control+m');
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await hears(p, 'The photos');
    if (!(await says(reply, 'The photos'))) return false;
    if ((await box(p).inputValue()) !== '' || (await callsOf(p)) !== 'dictate') return false;
    // The other box begins: what was said here stays here.
    await p.getByRole('button', { name: 'Dictate', exact: true }).first().click();
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await hears(p, 'Lunch?');
    if (!(await says(box(p), 'Lunch?'))) return false;
    if ((await reply.inputValue()) !== 'The photos') return false;
    if ((await p.getByRole('button', { name: 'Stop dictating' }).count()) !== 1) return false;
    // Escape: as it was before.
    await box(p).press('Escape');
    if (!(await says(box(p), ''))) return false;

    const mine = feed(p).getByRole('article').filter({ hasText: 'Hi! Is the sales tax' });
    await mine.hover();
    await mine.getByRole('button', { name: 'Your message' }).click();
    await p.getByRole('menuitem', { name: 'Edit' }).click();
    const edit = p.getByRole('textbox', { name: 'Edit' });
    await edit.fill('Done.');
    await edit.press('Control+m');
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await p.getByRole('button', { name: 'Save' }).click();
    await feed(p).getByText('Done. Is the sales tax right now').waitFor();
    await p.context().close();
    return true;
  });
  await attempt('dictation: the key works in a thread that covers a phone', async () => {
    const c = await fresh();
    const root = await say(sam, c.id, 'What is left?');
    const p = await speaking(360);
    await p.goto(`${base}/channels/${c.id}?thread=${root.id}`, { waitUntil: 'domcontentloaded' });
    const reply = p.getByRole('textbox', { name: /^Reply/ });
    await reply.focus();
    await p.getByRole('button', { name: 'Dictate' }).last().waitFor();
    await reply.press('Control+m');
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await hears(p, 'The photos of the shop');
    await shot(p, 'dictation-360-light');
    const ok = (await says(reply, 'The photos of the shop')) && (await wide(p)) <= 0;
    await p.context().close();
    return ok;
  });
  await attempt('dictation: in a message of a chat that is written anew', async () => {
    const p = await speaking();
    await p.goto(`${base}/chats/${own.id}`, { waitUntil: 'domcontentloaded' });
    await p.getByRole('button', { name: 'Edit message' }).last().click();
    const edit = p.getByRole('textbox', { name: 'Edit message' });
    await edit.fill('Thanks.');
    await edit.press('Control+m');
    await p.getByRole('button', { name: 'Stop dictating' }).waitFor();
    await hears(p, 'Is it');
    const said = await says(edit, 'Thanks. Is it');
    await edit.press('Escape');
    const back = await says(edit, 'Thanks.');
    await p.context().close();
    return said && back;
  });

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
  await before404.getByRole('link', { name: 'Messages' }).waitFor();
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
