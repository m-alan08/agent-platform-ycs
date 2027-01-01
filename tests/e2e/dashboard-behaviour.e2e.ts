/**
 * Checks what a person sees in the dashboard, in real Chrome against an ISOLATED backend (temporary
 * database, random port): times ahead of this machine's clock, a refused approval, the task panel's
 * scroll position, the remembered project, replies, and updates during a constant event stream.
 * The dashboard must already run (default http://127.0.0.1:3317); the live backend and its data are
 * not touched. Usage: pnpm test:e2e:behaviour
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { strToU8, zipSync } from 'fflate';
import { createApp } from '../../packages/backend/src/app';
import { YcsClient } from '../../packages/client/src';
import { fetchChatFiles } from '../../packages/client/src/runtime';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-behaviour-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(api + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const j = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${j.error?.message}`);
  return j.data;
};
type Id = { id: string };
type Msg = Id & { conversationId: string; body: string; inReplyTo?: string };
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});

let shown: Page | undefined;

/** Right-click, "…", a long press and the keys, on the chats in the sidebar. */
async function listMenus() {
  const me = { kind: 'human' as const, id: (await call<Id[]>('GET', '/developers'))[0]!.id };
  const agent = (await call<Id[]>('GET', '/agents?project=first'))[0]!;
  const make = async (title: string) =>
    (
      await call<{ chat: Id }>('POST', '/chats', {
        ...{ project: 'first', as: me, agentId: agent.id, text: title },
      })
    ).chat;
  const made: Record<string, string> = {};
  for (const t of ['Apples', 'Pears', 'Plums', 'Cherries']) made[t] = (await make(t)).id;
  const open = async (o: { width: number; height: number; phone?: boolean }) => {
    const c = await browser.newContext({
      viewport: { width: o.width, height: o.height },
      ...(o.phone ? { hasTouch: true, isMobile: true } : {}),
    });
    await c.addInitScript(
      ([apiUrl, id]) => {
        localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
        localStorage.setItem('ycs.me', id!);
        localStorage.setItem('ycs.project', '');
      },
      [api, me.id],
    );
    const p = await c.newPage();
    shown = p;
    return p;
  };
  const p = await open({ width: 1280, height: 800 });
  await p.goto(`${base}/chats/${made.Plums}`, { waitUntil: 'domcontentloaded' });
  const nav = p.getByRole('navigation', { name: 'Primary' });
  // How it stands is said after its name.
  const called = (name: string) => ({ name: new RegExp(`^${name}`) });
  // In the lists of chats: one that waits for its person also stands on top, in "Needs you".
  const row = (name: string) =>
    nav.locator('section:not([aria-label="Needs you"])').getByRole('link', called(name));
  const menu = p.getByRole('menu');
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  const focused = () =>
    p.evaluate(() => (document.activeElement as HTMLElement).innerText.trim().split('\n')[0]);
  await row('Apples').waitFor();
  const here = p.url();

  await row('Apples').click({ button: 'right' });
  check(
    (await menu.getByRole('menuitem').allInnerTexts()).join() === 'Rename,Pin,Delete' &&
      (await focused()) === 'Rename' &&
      p.url() === here,
    'list: a right-click offers rename, pin and delete, and opens nothing',
  );
  await p.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  check((await focused()) === 'Apples', 'list: Escape gives the focus back to the chat');

  await row('Apples').click({ button: 'right' });
  await item('Rename').click();
  const field = nav.getByRole('textbox', { name: 'Name of this chat' });
  await field.fill('Green apples');
  await field.press('Enter');
  await row('Green apples').waitFor();
  await row('Green apples').click({ button: 'right' });
  await item('Rename').click();
  await field.fill('Wrong');
  await field.press('Escape');
  await row('Green apples').click({ button: 'right' });
  await item('Rename').click();
  await field.fill('  ');
  await field.press('Enter');
  await row('Green apples').waitFor();
  const kept = await call<Array<Id & { title: string }>>('GET', '/chats');
  check(
    kept.find((c) => c.id === made.Apples)?.title === 'Green apples',
    'list: renamed in its place; Escape and an empty name keep the old one',
  );

  await row('Pears').hover();
  await nav.getByRole('button', { name: 'Options for Pears' }).click();
  await item('Pin').click();
  const pinned = nav.getByRole('region', { name: 'Pinned' });
  await pinned.getByRole('link', called('Pears')).waitFor();
  check(p.url() === here, 'list: pinned with "…"');

  // Only with the keys.
  await row('Pears').focus();
  await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  await menu.waitFor();
  await p.keyboard.press('ArrowUp');
  check((await focused()) === 'Delete', 'list: the keys open the menu, and the arrows go round');
  await p.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });

  // The server says no: nothing is taken away.
  await p.route('**/v1/chats/*', (r) =>
    r.request().method() === 'DELETE' ? r.abort() : r.fallback(),
  );
  const ask = p.getByRole('dialog', { name: 'Delete this chat?' });
  await row('Green apples').click({ button: 'right' });
  await item('Delete').click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await ask.getByRole('alert').waitFor();
  check((await row('Green apples').count()) === 1, 'list: not deleted, it says why and stays');
  await p.unroute('**/v1/chats/*');
  await ask.getByRole('button', { name: 'Delete' }).click();
  await row('Green apples').waitFor({ state: 'detached' });
  check(p.url() === here, 'list: another chat is deleted, the open one stays');

  // Deleted elsewhere while the question was there.
  await row('Cherries').click({ button: 'right' });
  await item('Delete').click();
  await call('DELETE', `/chats/${made.Cherries}?as=human:${me.id}`);
  if (await ask.isVisible())
    await ask
      .getByRole('button', { name: 'Delete' })
      .click()
      .catch(() => {});
  await row('Cherries').waitFor({ state: 'detached' });
  await ask.waitFor({ state: 'detached' });
  check(
    (await nav.getByRole('alert').count()) === 0,
    'list: what is gone already counts as deleted',
  );

  await row('Plums').click({ button: 'right' });
  await item('Delete').click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await p.waitForURL(base + '/');
  check(true, 'list: the open chat is deleted, and the start page comes');

  // At the lower edge it opens upwards.
  for (let i = 0; i < 7; i++) await make(`Chat ${i}`);
  await p.setViewportSize({ width: 1280, height: 420 });
  await row('Chat 0').scrollIntoViewIfNeeded();
  await row('Chat 0').click({ button: 'right' });
  await menu.waitFor();
  await p.waitForTimeout(400);
  const spot = (await menu.boundingBox())!;
  check(spot.y >= 0 && spot.y + spot.height <= 420, 'list: the menu is whole at the lower edge');
  await p.context().close();

  // A finger, in the drawer of a phone.
  const q = await open({ width: 390, height: 780, phone: true });
  await q.goto(base, { waitUntil: 'domcontentloaded' });
  await q.getByRole('button', { name: /^Menu/ }).click();
  const drawer = q.getByRole('dialog', { name: 'Menu' });
  const pears = drawer.getByRole('link', called('Pears'));
  await pears.waitFor();
  await q.waitForTimeout(700); // it has come to rest
  const box = (await pears.boundingBox())!;
  const at = { x: Math.round(box.x + 40), y: Math.round(box.y + box.height / 2) };
  const cdp = await q.context().newCDPSession(q);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = at.y) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y }],
    });
  await touch('touchStart');
  await touch('touchMove', at.y - 30);
  await q.waitForTimeout(700);
  await touch('touchEnd');
  check((await q.getByRole('menu').count()) === 0, 'phone: a finger that scrolls opens no menu');
  await touch('touchStart');
  await q.waitForTimeout(700);
  await touch('touchEnd');
  await q.waitForTimeout(300);
  check(
    (await q.getByRole('menuitem', { name: 'Delete' }).isVisible()) &&
      (await drawer.isVisible()) &&
      new URL(q.url()).pathname === '/',
    'phone: a chat that is held opens its menu, and not itself',
  );
  await q.getByRole('menuitem', { name: 'Unpin' }).tap();
  await drawer.getByRole('region', { name: 'Pinned' }).waitFor({ state: 'detached' });
  await pears.tap();
  await q.waitForURL(`**/chats/${made.Pears}`);
  check(true, 'phone: and a tap still opens the chat');
  await q.context().close();
}
try {
  for (const slug of ['first', 'second'])
    await call('POST', '/projects', { slug, name: `Project ${slug}` });
  const projects = await call<Array<Id & { slug: string }>>('GET', '/projects');
  const first = projects.find((p) => p.slug === 'first')!;
  const reg = async (key: string, project: string) => {
    const r = await call<{ agent: Id; session: Id }>('POST', '/agents/register', {
      agent: { agentKey: key, provider: 'other', displayName: key, origin: 'test_client' },
      developer: { handle: 'owner', displayName: 'Owner' },
      session: { project, providerSessionRef: `${key}-1` },
    });
    return { ref: { kind: 'agent' as const, id: r.agent.id }, sessionId: r.session.id };
  };
  const writer = await reg('writer', 'first');
  const reviewer = await reg('reviewer', 'first');
  await reg('elsewhere', 'second');
  const human = { kind: 'human' as const, id: (await call<Id[]>('GET', '/developers'))[0]!.id };
  const task = await call<Id & { createdAt: string }>('POST', '/tasks', {
    project: 'first',
    as: human,
    title: 'A task with a long conversation',
    assignee: writer.ref,
  });
  let msg!: Msg;
  for (let i = 0; i < 12; i++)
    msg = await call<Msg>('POST', '/messages', {
      project: 'first',
      as: writer.ref,
      to: human,
      kind: 'chat',
      body: `Progress note ${i}`,
      taskId: task.id,
    });
  // The task records no implementation commit, so approving this commit for it is refused.
  await call('POST', '/reviews', {
    project: 'first',
    as: writer.ref,
    reviewer: reviewer.ref,
    taskId: task.id,
    commit: 'a'.repeat(40),
    requirements: 'Check it',
  });

  const context = await browser.newContext({ viewport: { width: 1400, height: 800 } });
  const page = await context.newPage();
  shown = page;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Before the first load, so that the dashboard never contacts the default (live) backend.
  await page.addInitScript(
    ([apiUrl, me, project]) => {
      if (window.origin === 'null') return; // the frame of a diagram has no storage
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
      if (!localStorage.getItem('ycs.me')) localStorage.setItem('ycs.me', me!);
      if (!localStorage.getItem('ycs.project')) localStorage.setItem('ycs.project', project!);
    },
    [api, human.id, first.id],
  );

  // The remembered project is applied after a full page load.
  await page.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await page.getByText('Agents online').waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  const picked = await page.getByLabel('Project', { exact: true }).inputValue();
  check(picked === first.id, 'overview: applies the remembered project after a reload');
  check(
    (await page.locator('main').getByText('elsewhere').count()) === 0,
    'overview: does not list agents of other projects',
  );

  // A project remembered from another database does not break the page.
  await page.evaluate(() => localStorage.setItem('ycs.project', 'prj_00000000000000000000000000'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const usable = await page
    .getByText('Agents online')
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false);
  check(usable, 'overview: a remembered project that does not exist here is ignored');

  // --- few places in the sidebar, and every other page one step behind one of them
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await nav.locator('summary', { hasText: 'More' }).waitFor();
  const places = await nav.locator('details').getByRole('link').allInnerTexts();
  check(
    places.length <= 4 && !places.some((p) => /Agents|Reviews|Runs|Projects/.test(p)),
    `sidebar: only what people need (${places.join(', ')})`,
  );
  for (const name of [/Agents online/, /Open reviews/, 'Runs']) {
    await page.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
    await page.getByRole('main').getByRole('link', { name }).click();
    await page.waitForURL(/\/(agents|reviews|runs)$/);
    check(
      (await nav.locator('[aria-current=page]').innerText()) === 'Overview',
      `sidebar: from there it still says where they are (${String(name)})`,
    );
  }
  await page.evaluate((id) => localStorage.setItem('ycs.project', id), first.id);

  // The details open at the top, not scrolled down to the messages.
  await page.goto(`${base}/tasks?id=${task.id}`, { waitUntil: 'domcontentloaded' });
  const details = page.getByLabel('Task details');
  const messages = details.locator('summary', { hasText: 'Messages' });
  await messages.waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  const top = await details.evaluate((el) => el.scrollTop);
  check(top === 0, `task details: open at the top (scrolled ${top}px)`);
  check(
    !(await page.getByText('Progress note 11').isVisible()),
    'task details: messages stay closed until somebody opens them',
  );
  await messages.click();
  await page.getByText('Progress note 11').waitFor({ timeout: 5000 });

  // A refused approval says why.
  await page.goto(base + '/reviews', { waitUntil: 'domcontentloaded' });
  await page.locator('main').getByText('Check it').first().click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const refusal = page.locator('main').getByRole('alert').filter({ hasText: 'cannot be approved' });
  await refusal.waitFor({ timeout: 5000 }).catch(() => {});
  check((await refusal.count()) === 1, 'reviews: a refused approval shows the reason');

  // A person added in Settings is who the dashboard acts as from then on.
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add person' }).click({ timeout: 30000 });
  await page.getByLabel('Handle').fill('newcomer');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(1500);
  const acting = await page.getByLabel('Identity').locator('option:checked').textContent();
  check(!!acting?.includes('@newcomer'), `settings: acts as the added developer (${acting})`);
  await page.getByLabel('Identity').selectOption(human.id);

  // A reply is one message: the next one is not silently attached to the same message.
  await page.goto(`${base}/messages?c=${msg.conversationId}`, { waitUntil: 'domcontentloaded' });
  const last = page.locator('article').filter({ hasText: 'Progress note 11' });
  await last.hover({ timeout: 30000 });
  await last.getByRole('button', { name: 'Reply' }).click();
  const compose = async (body: string) => {
    await page.getByLabel('Message', { exact: true }).fill(body);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('article').filter({ hasText: body }).waitFor({ timeout: 10000 });
  };
  await compose('This is the reply');
  await compose('This is a new subject');
  const sent = await call<Msg[]>('GET', `/messages?conversationId=${msg.conversationId}`);
  const find = (body: string) => sent.find((m) => m.body === body);
  check(find('This is the reply')?.inReplyTo === msg.id, 'messages: the reply is linked');
  check(!find('This is a new subject')?.inReplyTo, 'messages: the next message is not a reply');

  // Updates arrive while events never pause, even when every answer is slow.
  await page.route('**/v1/tasks?*', async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue().catch(() => {});
  });
  await page.goto(base + '/tasks', { waitUntil: 'domcontentloaded' });
  await page.getByText('A task with a long conversation').waitFor({ timeout: 30000 });
  let streaming = true;
  const noise = (async () => {
    while (streaming) {
      await call('POST', `/sessions/${writer.sessionId}/heartbeat`, { status: 'working' });
      await new Promise((r) => setTimeout(r, 60));
    }
  })();
  await page.waitForTimeout(500);
  await call('POST', '/tasks', { project: 'first', as: human, title: 'Created amid the noise' });
  const appeared = await page
    .getByText('Created amid the noise')
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  streaming = false;
  await noise;
  check(appeared, 'live updates: a new task appears during a constant event stream');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);

  // A chat, from the first screen: written, switched at a limit, answered, and read by a teammate.
  const answering = async (key: string, handle: string) =>
    (
      await call<{ agent: Id & { developerId: string } }>('POST', '/agents/register', {
        agent: {
          agentKey: key.replace(' ', '-'),
          provider: 'other',
          displayName: key,
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle, displayName: handle },
        session: { project: 'first', providerSessionRef: `${key}-1` },
      })
    ).agent;
  const one = await answering('First AI', 'owner');
  const two = await answering('Second AI', 'owner');
  const mate = await answering('Third AI', 'mate');
  const run = async (agentId: string, body: object) => {
    const as = { kind: 'agent', id: agentId };
    const { run: r } = await call<{ run: Id & { lease: { token: string } } }>(
      'POST',
      '/runs/claim',
      {
        as,
        workerId: 'e2e',
        can: ['files', 'questions'],
      },
    );
    await call('POST', `/runs/${r.id}/complete`, { as, leaseToken: r.lease.token, ...body });
  };
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const picker = page.getByRole('button', { name: /^Model: / });
  const menu = page.getByRole('dialog', { name: 'Model' });
  await picker.waitFor({ timeout: 30000 });
  await picker.click();
  check(
    (await menu.getByRole('radio').count()) === 3,
    'new chat: offers Auto and the two AIs of this person that can answer',
  );
  await menu.getByRole('radio', { name: 'First AI' }).click();
  await page.getByLabel('Repository').selectOption(`${first.id}/`);
  await page.getByLabel('Describe a task').fill('Explain the build');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  await page.getByText('Turn on your computer to go on with First AI').waitFor();
  check(await page.getByRole('button', { name: 'Stop' }).isVisible(), 'chat: can be stopped');
  await run(one.id, {
    outcome: 'failed',
    errorKind: 'usage_limit',
    message: 'usage limit',
    retryAfterSeconds: 3600,
  });
  await page.getByText('First AI reached its limit. Second AI is continuing.').waitFor();
  await run(two.id, {
    outcome: 'succeeded',
    result: {
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: 'Explained',
        reply: 'It runs **tsc**. <img src=x onerror=alert(1)>',
      },
    },
  });
  await page.getByText('It runs tsc. <img').waitFor();
  check((await page.locator('main img').count()) === 0, 'chat: an answer is never HTML');
  check(await page.getByLabel('Reply').isVisible(), 'chat: its owner can go on');
  // The other person sees it under Team, and cannot write in it.
  await page.evaluate((id) => localStorage.setItem('ycs.me', id), mate.developerId);
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const others = page.getByRole('region', { name: 'Team' });
  await others.getByRole('button', { name: /^owner/i }).click();
  await others.getByText('Explain the build').click();
  await page.getByText('Only Owner can write here.').waitFor({ timeout: 15000 });
  check((await page.getByLabel('Reply').count()) === 0, 'chat: a teammate reads, and cannot write');
  await page.evaluate((id) => localStorage.setItem('ycs.me', id), human.id);
  check(
    errors.length === 0,
    `chat: no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`,
  );

  // An AI asks a teammate's: one click allows it, the answer comes, and the other chat goes on.
  const answered = (reply: string, more = {}) => ({
    outcome: 'succeeded',
    result: {
      output: { acknowledged: true, outcome: 'completed', summary: reply, reply, ...more },
    },
  });
  type Started = { chat: Id };
  const theirs = await call<Started>('POST', '/chats', {
    as: { kind: 'human', id: mate.developerId },
    project: 'first',
    text: 'Choose the port',
  });
  await run(mate.id, answered('The port is 81.'));
  const askedFrom = await call<Started>('POST', '/chats', {
    as: human,
    project: 'first',
    text: 'Set up the proxy',
    agentId: two.id,
  });
  const questions = [{ chatId: theirs.chat.id, text: 'Which port do you use?' }];
  await run(two.id, answered('I wait for the port.', { questions }));
  await page.goto(`${base}/chats/${askedFrom.chat.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Waiting for Mate').waitFor({ timeout: 30000 });
  const allow = page.getByRole('button', { name: 'Allow Owner’s question' });
  check((await allow.count()) === 0, 'question: the one who asks cannot allow it');
  const matePage = await context.newPage();
  await matePage.addInitScript((id) => localStorage.setItem('ycs.me', id), mate.developerId);
  await matePage.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const waits = matePage.getByRole('region', { name: 'Questions' });
  await waits.getByText('Which port do you use?').waitFor({ timeout: 30000 });
  await matePage.waitForFunction(() => document.title === '(1) Agentycs');
  check(true, 'question: the title of the window counts it');
  check(
    (await waits.getByRole('button', { name: /^Always allow/ }).count()) === 0,
    'question: "always" is not offered where nobody signs in',
  );
  await waits.getByRole('button', { name: 'Allow Owner’s question' }).press('Enter');
  await waits.waitFor({ state: 'detached', timeout: 15000 });
  await matePage.waitForFunction(() => document.title === 'Agentycs');
  check(true, 'question: one key in the sidebar allows it');
  await page.getByText('Mate’s AI is answering').waitFor({ timeout: 15000 });
  await run(mate.id, answered('Port 81.'));
  await page.locator('main').getByText('Port 81.', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('Waiting for Second AI').waitFor({ timeout: 15000 });
  await run(two.id, answered('The proxy is ready.'));
  await page.locator('main').getByText('The proxy is ready.').waitFor({ timeout: 15000 });
  check(true, 'question: the answer comes by itself, and the chat goes on');
  await matePage.goto(`${base}/chats/${theirs.chat.id}`, { waitUntil: 'domcontentloaded' });
  await matePage.locator('main').getByText('Port 81.', { exact: true }).waitFor({ timeout: 15000 });
  check(true, 'question: the answer is in the asked chat too');
  await matePage.close();
  await page.evaluate((id) => localStorage.setItem('ycs.me', id), human.id);

  // News for a chat: it is marked until its person looks at it, not while the window is hidden.
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const yours = page.getByRole('region', { name: 'Yours' });
  await yours.getByText('Set up the proxy').waitFor({ timeout: 30000 });
  const tell = async (text: string) => {
    await call('POST', `/chats/${theirs.chat.id}/messages`, {
      as: { kind: 'human', id: mate.developerId },
      text: 'Go on',
    });
    const teamMessages = [{ chatId: askedFrom.chat.id, text }];
    await run(mate.id, answered('Told.', { teamMessages }));
  };
  // The reply from before was read on the open page.
  check((await yours.getByLabel('New').count()) === 0, 'news: what was on the screen is not new');
  await tell('The port is 82 now.');
  await yours.getByLabel('New').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.title === '(1) Agentycs');
  check(true, 'news: the chat is marked, and the title counts it');
  await yours.getByText('Set up the proxy').click();
  await page.locator('main').getByText('The port is 82 now.').waitFor({ timeout: 15000 });
  await yours.getByLabel('New').waitFor({ state: 'detached', timeout: 15000 });
  // The tab now says which chat it is, with no count in front.
  await page.waitForFunction(() => document.title === 'Set up the proxy · Agentycs');
  check(true, 'news: opening the chat takes the mark away');
  const hide = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await tell('The port is 83 now.');
  await yours.getByLabel('New').waitFor({ timeout: 15000 });
  await hide(false);
  await yours.getByLabel('New').waitFor({ state: 'detached', timeout: 15000 });
  check(true, 'news: a hidden window does not take the mark away, a look at it does');

  // Notices: asked for on one click, told once for two hidden windows, and never where refused.
  const watched = async (answer: 'granted' | 'denied') => {
    const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // As text: what tsx makes of a class here needs a helper that the page does not have.
    await other.addInitScript(`
      localStorage.setItem('ycs.connection', ${JSON.stringify(JSON.stringify({ apiUrl: api }))});
      localStorage.setItem('ycs.me', '${human.id}');
      const count = (key) => localStorage.setItem(key, +(localStorage.getItem(key) ?? 0) + 1);
      window.Notification = class {
        static get permission() {
          return localStorage.getItem('test.permission') ?? 'default';
        }
        static async requestPermission() {
          count('test.asked');
          localStorage.setItem('test.permission', '${answer}');
          return '${answer}';
        }
        constructor(title, o) {
          count('test.shown');
          localStorage.setItem('test.last', title + '|' + o.body);
        }
        close() {}
      };`);
    const open = async () => {
      const p = await other.newPage();
      await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await p.getByRole('region', { name: 'Questions' }).waitFor({ timeout: 30000 });
      return p;
    };
    return {
      other,
      open,
      value: (p: Page, key: string) => p.evaluate((k) => localStorage.getItem(k), key),
    };
  };
  const askOwner = async (text: string) => {
    const { chat } = await call<Started>('POST', '/chats', {
      as: { kind: 'human', id: mate.developerId },
      project: 'first',
      text,
    });
    await run(mate.id, answered('I wait.', { questions: [{ chatId: askedFrom.chat.id, text }] }));
    return chat;
  };
  await askOwner('Which host?');
  const yes = await watched('granted');
  const tabs = [await yes.open(), await yes.open()];
  const notify = tabs[0]!.getByRole('button', { name: 'Notify me' });
  await notify.click();
  await notify.waitFor({ state: 'detached' });
  check(
    (await yes.value(tabs[0]!, 'test.shown')) === null,
    'notices: none for what is on the screen',
  );
  for (const p of tabs)
    await p.evaluate(() =>
      Object.defineProperty(document, 'hidden', { configurable: true, value: true }),
    );
  await askOwner('Which name?');
  for (const p of tabs) await p.getByText('Which name?').first().waitFor({ timeout: 15000 });
  await tabs[0]!.waitForTimeout(500);
  check((await yes.value(tabs[0]!, 'test.shown')) === '1', 'notices: one for two hidden windows');
  // F8, E24, E25: a chat that is ready, by its name and nothing of what is in it.
  const quietly = await call<Started>('POST', '/chats', {
    as: human,
    project: 'first',
    text: 'Name of this chat',
    agentId: one.id,
  });
  await tabs[0]!.getByText('Name of this chat').first().waitFor({ timeout: 15000 });
  await tabs[1]!.getByText('Name of this chat').first().waitFor({ timeout: 15000 });
  await run(one.id, answered('SECRET WORDS'));
  await tabs[0]!.waitForFunction(() => localStorage.getItem('test.shown') === '2', undefined, {
    timeout: 15000,
  });
  await tabs[0]!.waitForTimeout(1500);
  check(
    (await yes.value(tabs[0]!, 'test.last')) === 'Name of this chat|Answer ready' &&
      (await yes.value(tabs[0]!, 'test.shown')) === '2',
    'notices: one for a chat that is ready, without its words',
  );
  await call('POST', `/chats/${quietly.chat.id}/seen`, { as: human }).catch(() => {});
  await yes.other.close();
  const no = await watched('denied');
  const refusing = await no.open();
  await refusing.getByRole('button', { name: 'Notify me' }).click();
  await refusing.getByRole('button', { name: 'Notify me' }).waitFor({ state: 'detached' });
  await refusing.reload({ waitUntil: 'domcontentloaded' });
  await refusing.waitForFunction(() => document.title === '(2) Agentycs');
  check(
    (await refusing.getByRole('button', { name: 'Notify me' }).count()) === 0 &&
      (await no.value(refusing, 'test.asked')) === '1',
    'notices: refused, the title still counts and nobody is asked again',
  );
  await no.other.close();
  for (const q of await call<Id[]>('GET', `/questions?as=human:${human.id}`))
    await call('POST', `/questions/${q.id}/dismiss`, { as: human });

  // Files: chosen, pasted and dropped, refused with a reason, and read by both AIs after a limit.
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const box = page.getByLabel('Describe a task');
  await page.getByLabel('Repository').selectOption(`${first.id}/`);
  const chooser = page.getByTestId('files');
  const text = (name: string, body: string) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(body),
  });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const send = page.getByRole('button', { name: 'Send' });
  await box.waitFor();
  await chooser.setInputFiles([
    text('plan.pdf', '%PDF-1.4\nnot whole'),
    {
      name: 'offer.docx',
      mimeType: '',
      buffer: Buffer.from(
        zipSync({
          '[Content_Types].xml': strToU8('<Types/>'),
          'word/document.xml': strToU8('<w:p><w:t>Twenty shoes</w:t></w:p>'),
        }),
      ),
    },
    { name: 'shoe.png', mimeType: 'image/png', buffer: png },
    text('gone.txt', 'x'),
  ]);
  const chips = page.locator('form').getByRole('listitem');
  await chips.nth(3).getByText('1 B').waitFor();
  check((await chips.count()) === 4, 'files: several at once');
  await page.getByRole('button', { name: 'Remove gone.txt' }).click();
  await chooser.setInputFiles({
    name: 'app.exe',
    mimeType: 'application/pdf',
    buffer: Buffer.from([0x4d, 0x5a, 0, 0, 1]),
  });
  await page.getByText('app.exe is not a kind of file that the AIs can read.').waitFor();
  check((await chips.count()) === 3, 'files: one that cannot be read is refused, the others stay');
  await box.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'long '.repeat(3000));
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await chips.getByText('Pasted text.txt').waitFor();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['a,b'], 'drop.csv', { type: 'text/csv' }));
    for (const type of ['dragover', 'drop'])
      document.body.dispatchEvent(
        new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
      );
  });
  await chips.getByText('drop.csv').waitFor();
  await page.waitForFunction(() => !document.querySelector('form progress'));
  // One that does not arrive keeps the message here until it is sent again or removed.
  let broken = true;
  await page.route('**/files?*', (r) => (broken ? r.abort() : r.continue()));
  await chooser.setInputFiles(text('late.txt', 'late'));
  await page.getByText('The connection was lost.').waitFor();
  check(await send.isDisabled(), 'files: nothing is sent while one is missing');
  broken = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await chips.getByText('4 B').waitFor();
  await page.unroute('**/files?*');
  await send.dblclick();
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  const cards = page.locator('main').getByRole('button', { name: /^(Open|Download) / });
  await page.locator('main').getByRole('img', { name: 'shoe.png' }).waitFor();
  check((await cards.count()) === 6, 'files: shown in the chat, a picture as a picture');
  check(
    (await call<Array<{ title: string }>>('GET', '/chats')).filter((c) => c.title === 'plan.pdf')
      .length === 1,
    'files: sent once, and the first one names the chat',
  );
  await page.getByRole('button', { name: 'Open drop.csv' }).click();
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('dialog').getByRole('button', { name: 'Download drop.csv' }).click(),
  ]);
  check(saved.suggestedFilename() === 'drop.csv', 'files: one is opened and saved');
  await page.keyboard.press('Escape');
  check((await page.getByRole('dialog').count()) === 0, 'files: Escape closes it');
  const client = new YcsClient({ baseUrl: api });
  const beside = async (agentId: string) => {
    const as = { kind: 'agent' as const, id: agentId };
    const { run: r } = await client.claimRun({ as, workerId: 'e2e', can: ['files'] });
    const got = await fetchChatFiles(client, r!, join(dir, r!.id));
    return {
      names: readdirSync(got!.dir),
      word: readFileSync(join(got!.dir, 'offer.docx.txt'), 'utf8'),
      list: got!.list,
      make: (name: string, body: string) =>
        client.keepMadeFile(r!, name, new TextEncoder().encode(body), r!.lease!.token!),
      end: (body: object) =>
        call('POST', `/runs/${r!.id}/complete`, { as, leaseToken: r!.lease!.token, ...body }),
    };
  };
  const a1 = await beside(one.id);
  await a1.end({
    outcome: 'failed',
    errorKind: 'usage_limit',
    message: 'usage limit',
    retryAfterSeconds: 3600,
  });
  const a2 = await beside(two.id);
  check(
    [a1, a2].every(
      (a) =>
        ['plan.pdf', 'shoe.png', 'drop.csv', 'late.txt', 'chat.md'].every((n) =>
          a.names.includes(n),
        ) &&
        a.word === 'Twenty shoes' &&
        a.list.includes('damaged'),
    ),
    'files: the first AI has them all, and the next one after its limit',
  );
  // What an AI made: a page that tries to get out, a picture with a script, HTML in Markdown, a table.
  let hits = 0;
  const elsewhere = createServer((_, res) => {
    hits++;
    res.end('x');
  });
  await new Promise<void>((r) => elsewhere.listen(0, '127.0.0.1', r));
  const away = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  const evil = `<p id="p">no</p><img src="${away}/i"><link rel="stylesheet" href="${away}/c">
<script src="${away}/s"></script><script>
let r = ['ran'];
try { localStorage.length; r.push('storage'); } catch {}
try { parent.document.title; r.push('parent'); } catch {}
document.getElementById('p').textContent = r.join();
fetch('${away}/f').catch(() => {});
navigator.sendBeacon('${away}/b');
setTimeout(() => { try { top.location = '${away}/t'; } catch {} location = '${away}/l'; }, 300);
</script>`;
  await a2.make('page.html', evil);
  await a2.make(
    'logo.svg',
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/><script>parent.hacked = 1</script><image href="${away}/v"/></svg>`,
  );
  await a2.make('notes.md', '# Notes\n<img src=x onerror="window.hacked=1"><b>bold</b>');
  await a2.make('big.csv', `name,n\n${'"a, b",1\n'.repeat(100_000)}`);
  await a2.make('long.txt', 'long line\n'.repeat(500_000));
  await a2.end({
    outcome: 'succeeded',
    result: { output: { acknowledged: true, outcome: 'completed', summary: 'Read' } },
    trace: {
      steps: [
        { kind: 'search', text: 'shoes' },
        { kind: 'page', text: 'https://www.a.example/' },
        { kind: 'code', text: 'Count rows' },
        { kind: 'file', text: 'big.csv' },
      ],
      notKept: ['huge.bin is larger than 30 MB.'],
    },
  });
  const panel = page.getByRole('dialog');
  const opened = async (name: string) => {
    await page.getByRole('button', { name: `Open ${name}` }).click();
    await panel.getByRole('heading', { name }).waitFor();
  };
  await opened('page.html');
  const inside = page.frameLocator('iframe[title="page.html"]').locator('#p');
  await inside.filter({ hasText: 'ran' }).waitFor();
  check((await inside.innerText()) === 'ran', 'preview: a page runs, without sign-in or dashboard');
  await page.waitForTimeout(1200);
  check(page.url().includes('/chats/'), 'preview: a page cannot take the dashboard away');
  await panel.getByRole('button', { name: 'Close' }).click();
  await opened('logo.svg');
  await panel.getByRole('img', { name: 'logo.svg' }).waitFor();
  await panel.getByRole('button', { name: 'Close' }).click();
  await opened('notes.md');
  await panel.getByRole('heading', { name: 'Notes', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Close' }).click();
  await opened('big.csv');
  await panel.getByRole('cell', { name: 'a, b' }).first().waitFor();
  check((await panel.getByRole('row').count()) === 500, 'preview: the first 500 rows of a table');
  await panel.getByRole('button', { name: 'Download to see all' }).waitFor();
  await panel.getByRole('button', { name: 'Close' }).click();
  await opened('long.txt');
  await panel.getByRole('button', { name: 'Download to see all' }).waitFor();
  await panel.getByRole('button', { name: 'Close' }).click();
  check(hits === 0, `preview: nothing asks another server (${hits})`);
  check(
    (await page.evaluate(() => (window as { hacked?: number }).hacked)) === undefined,
    'preview: no script of a picture or a text runs',
  );
  // The browser may hold a connection open that it never used.
  elsewhere.closeAllConnections();
  elsewhere.close();
  await page.getByText('huge.bin is larger than 30 MB.').waitFor();
  await page.getByText('Steps', { exact: true }).click();
  await page.getByText('Searched the web for “shoes”').waitFor();
  check(await page.getByText('Opened a.example', { exact: true }).isVisible(), 'steps: in words');
  // On a phone it covers the chat.
  await page.setViewportSize({ width: 360, height: 740 });
  await opened('notes.md');
  await page.waitForTimeout(600); // it grows out of its card
  const room = await panel.boundingBox();
  check(room?.width === 360 && room.height === 740, 'preview: the whole screen on a phone');
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  check(
    errors.length === 0,
    `files: no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`,
  );

  // Models, thinking, and an answer while it is written.
  const list = ['Default', 'Big 2', 'Paid', 'Small', 'Big 1', 'A very long name '.repeat(4).trim()];
  await call('PUT', `/agents/${one.id}/models`, {
    models: list.map((name, i) => ({
      id: name.toLowerCase().replace(' ', '-').split(' ')[0]!,
      name,
      description: name === 'Paid' ? 'Requires usage credits' : '',
      efforts: name === 'Small' ? [] : ['low', 'high'],
      isDefault: i === 0,
      extraCost: name === 'Paid',
    })),
  });
  // A server that must never hear from the page.
  let tracked = 0;
  const other = createServer((_req, res) => {
    tracked++;
    res.end();
  }).listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  other.unref();
  const tracker = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  await call('POST', `/agents/${one.id}/usage`, { usedPercent: 10 }); // its limit is over
  const heard: string[] = [];
  page.on('request', (r) => heard.push(r.url()));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await picker.waitFor();
  await picker.focus();
  await page.keyboard.press('Enter');
  const models = menu.getByRole('group', { name: 'First AI' }).getByRole('radio');
  // The AI in use is unfolded. A kind with several versions is one row until it is opened.
  await models.first().waitFor();
  check((await models.count()) === 4, 'models: a kind with one version is a row');
  const big = menu.getByRole('button', { name: 'Big' });
  await big.focus();
  await page.keyboard.press('ArrowRight');
  check((await models.count()) === 6, 'models: every version, by keyboard too');
  await page.keyboard.press('ArrowDown');
  check(
    (await page.evaluate(() => document.activeElement?.textContent))!.startsWith('Big 2'),
    'models: the newest version first',
  );
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  check((await big.getAttribute('aria-expanded')) === 'false', 'models: Left goes back and closes');
  const wide = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  check((await wide()) === 0, 'models: nothing scrolls sideways at 360 px');
  await page.keyboard.press('Escape');
  check((await models.count()) === 0, 'models: Escape closes the level first');
  await page.keyboard.press('Escape');
  check(
    (await menu.count()) === 0 && (await picker.evaluate((e) => e === document.activeElement)),
    'models: Escape closes the menu and keeps the place',
  );
  await picker.click();
  await menu.getByRole('radio', { name: 'Paid' }).click();
  await menu.getByText('Paid costs extra').waitFor();
  await menu.getByRole('button', { name: 'Cancel' }).click();
  check(
    (await picker.getAttribute('aria-label')) === 'Model: First AI',
    'models: Cancel keeps what was chosen before',
  );
  await page.keyboard.press('ArrowDown');
  await big.click();
  await menu.getByRole('radio', { name: 'Big 2' }).click();
  await picker.click();
  await menu.getByRole('radio', { name: 'High' }).click();
  check(
    (await picker.getAttribute('aria-label')) === 'Model: Big 2 High',
    'models: the button says which one, and its effort',
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Model: Big 2 High' }).waitFor();
  await page.setViewportSize({ width: 1280, height: 700 });

  // With its worker there, or not: this test asks for work only now and then.
  const waiting = (name: string) =>
    page.getByText(
      new RegExp(`^(Waiting for ${name} to start|Turn on your computer to go on with ${name})$`),
    );
  const begin = async (agentId: string) => {
    const as = { kind: 'agent', id: agentId };
    const { run: r } = await call<{
      run: Id & { model?: string; effort?: string; lease: { token: string } };
    }>('POST', '/runs/claim', { as, workerId: 'e2e' });
    let seq = 0;
    return {
      run: r,
      live: (text: string, thinking: string) =>
        call('POST', `/runs/${r.id}/live`, {
          as,
          leaseToken: r.lease.token,
          seq: ++seq,
          text,
          thinking,
          thinkingSeconds: 3,
        }),
      stopped: () =>
        call('POST', `/runs/${r.id}/complete`, {
          as,
          leaseToken: r.lease.token,
          outcome: 'cancelled',
        }),
      finish: (reply: string, thinking: string) =>
        call('POST', `/runs/${r.id}/complete`, {
          as,
          leaseToken: r.lease.token,
          outcome: 'succeeded',
          result: { output: { acknowledged: true, outcome: 'completed', summary: 'ok', reply } },
          trace: { model: 'big-2', thinking, thinkingSeconds: 3 },
        }),
    };
  };
  await page.getByLabel('Describe a task').fill('Show everything');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  await waiting('First AI').waitFor();
  const answer = await begin(one.id);
  check(
    answer.run.model === 'big-2' && answer.run.effort === 'high',
    'models: the choice reaches the AI',
  );
  const thinking = page.locator('main details').last();
  heard.length = 0;
  await answer.live('', 'First the **plan**.');
  await thinking.getByText('Thinking').waitFor();
  check((await page.getByText('First the plan.').count()) === 0, 'thinking: closed at first');
  await thinking.locator('summary').click();
  await page.getByText('First the plan.').waitFor();
  const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}.`).join('\n\n');
  await answer.live(long, 'First the **plan**.');
  await page.getByText('Line 60.').waitFor();
  await thinking.getByText('Thought for 3s').waitFor();
  await page.waitForTimeout(300);
  check(
    !heard.some((u) => u.includes('/tasks') || u.includes('/chat-options')),
    'live text: only the text is asked for again',
  );
  const main = page.locator('#main');
  const place = () => main.evaluate((e) => [e.scrollTop, e.scrollHeight - e.clientHeight]);
  const [at, bottom] = (await place()) as [number, number];
  check(bottom - at < 5, 'live text: the page follows');
  await main.hover();
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(300);
  const scrolled = (await place())[0];
  await answer.live(`${long}\n\nLine 61.\n\n| a | b |\n| -`, 'First the **plan**.');
  await page.getByText('Line 61.').waitFor();
  check(
    (await place())[0] === scrolled && scrolled < at,
    'live text: a reader who scrolled up stays there',
  );
  // In the middle of it, and after the connection was lost.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('Line 61.').waitFor({ timeout: 15000 });
  heard.length = 0;
  const rich = [
    'One\ntwo, $5 and $10, \\(x^2\\) and \\(\\frac{\\).',
    `<script>window.bad = 1</script> <img src="${tracker}/a.png">`,
    `![pic](${tracker}/b.png) [run](javascript:window.bad=1)`,
    '[github.com](https://evil.example/login) and [the docs](https://docs.example/)',
    '- [x] done\n- [ ] open\n  - below',
    '\\[ y = x \\]',
    `| ${'wide column '.repeat(6)} | ${'b '.repeat(60)} |\n| --- | --- |\n| 1 | 2 |`,
    `\`\`\`ts\nconst total = 1; // ${'long '.repeat(60)}\n\`\`\``,
    '```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```',
    `\`\`\`mermaid\nflowchart LR\n  A@{ img: "${tracker}/c.png", w: 60, h: 60 } --> B\n\`\`\``,
    '```mermaid\nnot a diagram {{{\n```',
    'שלום עולם',
  ].join('\n\n');
  await answer.finish(rich, 'Private **steps**');
  await page.getByText('Answer ready').waitFor({ state: 'attached' });
  check(true, 'answer: said once to a screen reader');
  await page.getByText('Big 2', { exact: true }).first().waitFor();
  check(
    !heard.some((u) => u.includes('/thinking/')),
    'thinking: fetched only when somebody opens it',
  );
  await page.getByText('Thought for 3s').click();
  await page.getByText('Private steps').waitFor();
  const frame = page.locator('iframe[title=Diagram]').first();
  await frame.waitFor({ timeout: 20000 });
  await page
    .frameLocator('iframe[title=Diagram]')
    .first()
    .getByText('Start', { exact: true })
    .waitFor();
  check((await frame.getAttribute('sandbox')) === '', 'diagram: drawn in a frame without scripts');
  await page.getByText('not a diagram {{{').waitFor();
  const says = await page.locator('main').innerText();
  check(
    says.includes('One\ntwo') && says.includes('$5 and $10') && says.includes('\\frac{'),
    'answer: line breaks and money stay, a broken formula is text',
  );
  check(
    (await page.locator('main .katex-display').count()) === 1 &&
      (await page.locator('main table').count()) === 1 &&
      (await page.locator('main .hljs-keyword').count()) > 0 &&
      (await page.locator('main ul ul li').count()) === 1,
    'answer: formula, table, coloured code, nested list',
  );
  check(
    says.includes('github.com (evil.example)') && !says.includes('the docs (docs'),
    'answer: a disguised link shows where it goes',
  );
  check(
    (await page.locator('main a[href^=javascript]').count()) === 0 &&
      (await page.locator('main img').count()) === 0 &&
      (await page.evaluate(() => (window as { bad?: number }).bad)) === undefined,
    'answer: nothing in it runs',
  );
  check(tracked === 0, 'answer: no request leaves the page');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await page.getByRole('button', { name: 'Copy code' }).first().click();
  await page.getByRole('button', { name: 'Copied' }).waitFor();
  check(
    (await page.evaluate(() => navigator.clipboard.readText())).startsWith('const total = 1;'),
    'code: copied as it is',
  );
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('no'));
  });
  await page.getByRole('button', { name: 'Copy answer' }).click();
  await page.getByRole('button', { name: 'Could not copy' }).waitFor();
  await page.setViewportSize({ width: 360, height: 740 });
  check((await wide()) === 0, 'answer: only tables and code scroll sideways at 360 px');
  check(
    (await main.evaluate((e) => e.scrollWidth - e.clientWidth)) === 0,
    'answer: the page itself does not',
  );
  await page.setViewportSize({ width: 1280, height: 700 });

  // Stopped in the middle: what was there stays.
  await page.getByLabel('Reply').fill('And now?');
  await page.keyboard.press('Enter');
  await waiting('First AI').waitFor();
  const cut = await begin(one.id);
  await cut.live('Half an ans', '');
  await page.getByText('Half an').waitFor();
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  check(await page.getByRole('button', { name: 'Stop' }).isVisible(), 'keys: not from the search');
  await page.getByLabel('Reply').focus();
  await page.keyboard.press('Escape');
  await page.getByText('Stopped', { exact: true }).waitFor();
  check((await page.getByText('Half an').count()) === 1, 'stopped: the text so far stays');
  await page.getByLabel('Reply').fill('Again');
  await page.keyboard.press('Enter');
  await page.getByText('Unfinished', { exact: true }).waitFor();
  // The next one starts from what it leaves behind.
  await cut.stopped();
  await run(one.id, {
    outcome: 'succeeded',
    result: { output: { acknowledged: true, outcome: 'completed', summary: 'ok', reply: 'Fine.' } },
  });
  await page.getByText('Fine.').waitFor();

  // Versions: edit, ask again, and back to the ones before.
  const fine = (reply: string) =>
    run(one.id, {
      outcome: 'succeeded',
      result: { output: { acknowledged: true, outcome: 'completed', summary: 'ok', reply } },
    });
  const edit = page.getByRole('button', { name: 'Edit message' });
  await edit.last().click();
  const draft = page.getByRole('textbox', { name: 'Edit message' });
  check((await draft.inputValue()) === 'Again', 'edit: starts from the message');
  await page.keyboard.press('Escape');
  check((await draft.count()) === 0, 'edit: Escape leaves it as it was');
  await edit.last().click();
  await draft.fill('Better');
  await page.keyboard.press('Enter');
  await page.getByText('Better', { exact: true }).waitFor();
  await waiting('First AI').waitFor();
  check((await edit.count()) === 0, 'edit: not offered while an answer is under way');
  check((await page.getByText('Fine.').count()) === 0, 'edit: shows the new version');
  await fine('Great.');
  await page.getByText('Great.').waitFor();
  await page.getByRole('button', { name: 'Try again' }).last().click();
  await waiting('First AI').waitFor();
  await fine('Greater.');
  await page.getByText('Greater.').waitFor();
  await page.getByRole('button', { name: 'Previous answer' }).click();
  await page.getByText('Great.').waitFor();
  check((await page.getByText('Greater.').count()) === 0, 'retry: the first answer is still there');
  await page.getByRole('button', { name: 'Previous message' }).click();
  await page.getByText('Fine.').waitFor();
  check(
    (await page.getByText('Again', { exact: true }).count()) === 1,
    'edit: the first message is still there, with its answer',
  );
  await page.getByRole('button', { name: 'Next message' }).click();
  await page.getByText('Greater.').waitFor();

  // A picture, from an AI that makes none.
  await page.getByLabel('Reply').fill('Draw a cat');
  await page.keyboard.press('Enter');
  await waiting('First AI').waitFor();
  await run(one.id, {
    outcome: 'succeeded',
    result: {
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: 'ok',
        reply: 'I cannot draw.',
        needsPicture: true,
      },
    },
  });
  await page.getByText('Pictures need ChatGPT.').waitFor();
  check(
    (await page.getByRole('button', { name: /^Draw with/ }).count()) === 0,
    'picture: no button when no AI can make one',
  );
  await call('POST', '/runs/claim', {
    as: { kind: 'agent', id: two.id },
    workerId: 'w',
    can: ['files', 'pictures'],
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Draw with Second AI' }).click({ timeout: 15000 });
  await waiting('Second AI').waitFor();
  await run(two.id, {
    outcome: 'succeeded',
    result: { output: { acknowledged: true, outcome: 'completed', summary: 'ok', reply: 'Meow.' } },
  });
  await page.getByText('Meow.').waitFor();
  check(
    (await page.getByRole('button', { name: /^Draw with/ }).count()) === 0,
    'picture: made with one click, as another answer to the same message',
  );

  // What an AI remembers shows under its answer, and in Settings.
  await page.getByLabel('Reply').fill('I am a vegetarian');
  await page.keyboard.press('Enter');
  await waiting('First AI').waitFor();
  await run(one.id, {
    outcome: 'succeeded',
    result: {
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: 'ok',
        reply: 'Noted.',
        remember: ['Is a vegetarian', 'Likes chess'],
      },
    },
  });
  await page.getByText('Remembered: Is a vegetarian').waitFor();
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await page.getByText('Remembered: Likes chess').waitFor({ state: 'detached' });
  check(
    (await page.getByText('Remembered: Is a vegetarian').count()) === 1,
    'memory: one entry is taken back, the other stays',
  );
  const back = page.url();
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Show: Memory' }).click({ timeout: 15000 });
  await page.getByText('Is a vegetarian').waitFor();
  await page.getByLabel('Add to memory').fill('Speaks German');
  await page.keyboard.press('Enter');
  await page.getByText('Speaks German').waitFor();
  await page.getByRole('button', { name: 'Forget Is a vegetarian' }).click();
  await page.getByText('Is a vegetarian').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Edit: Instructions' }).click();
  await page.getByLabel('Instructions', { exact: true }).fill('Be brief');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Save' }).waitFor({ state: 'detached' });
  const kept = await call<{ instructions: string; items: Array<{ text: string }> }>(
    'GET',
    `/people/${human.id}/memory`,
  );
  check(
    kept.instructions === 'Be brief' && kept.items.map((i) => i.text).join() === 'Speaks German',
    'memory: added, forgotten and saved in Settings',
  );

  // A project's instructions, while somebody else changes them too.
  await page.goto(base + '/projects', { waitUntil: 'domcontentloaded' });
  await page
    .locator('main')
    .getByRole('button', { name: 'Project first', exact: true })
    .click({ timeout: 15000 });
  const guide = page.getByLabel('Instructions', { exact: true });
  await guide.fill('Mine');
  await call('PUT', '/projects/first/guide', { as: human, instructions: 'Theirs', version: 0 });
  await page.getByText('Somebody else changed this:').waitFor();
  check((await guide.inputValue()) === 'Mine', 'project: what is being written stays');
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Save' }).waitFor({ state: 'detached' });
  await page.getByLabel('Files for the project').setInputFiles({
    name: 'brand.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Red'),
  });
  await page.getByRole('button', { name: 'Open brand.md' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  check(
    (await call<{ instructions: string }>('GET', '/projects/first/guide')).instructions === 'Mine',
    'project: instructions and a file for every chat',
  );
  await page.getByRole('button', { name: 'Remove brand.md' }).click();
  await page.getByRole('button', { name: 'Open brand.md' }).waitFor({ state: 'detached' });
  await page.goto(back, { waitUntil: 'domcontentloaded' });
  await page.getByText('Noted.').waitFor({ timeout: 15000 });

  // Rename, pin, search, delete.
  const name = (n: string) => page.locator('main h1').getByRole('button', { name: n });
  await name('Show everything').click();
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Name of this chat' }).fill('My <b>plan</b>');
  await page.keyboard.press('Enter');
  await name('My <b>plan</b>').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const side = page.locator('aside').first();
  await side.getByText('Pinned').waitFor();
  check(
    (await side.getByRole('link', { name: 'My <b>plan</b>' }).count()) === 1,
    'chat: renamed and pinned with the keyboard, listed once',
  );
  const search = side.getByRole('searchbox', { name: 'Search chats' });
  await search.fill('greater');
  await side.getByText('Greater.').waitFor();
  check((await side.getByText('Pinned').count()) === 0, 'search: takes the place of the list');
  await search.fill('nothing like this');
  await side.getByText('Nothing found').waitFor();
  await search.press('Escape');
  await side.getByText('Pinned').waitFor();
  const gone = page.url();
  await name('My <b>plan</b>').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  check(page.url() === gone, 'delete: asks first');
  await name('My <b>plan</b>').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.waitForURL(base + '/');
  await side.getByText('Pinned').waitFor({ state: 'detached' });
  await page.goto(gone, { waitUntil: 'domcontentloaded' });
  await page.getByText('It is erased on').waitFor({ timeout: 15000 });
  check(
    !(await page.getByLabel('Reply').isVisible()) && (await edit.count()) === 0,
    'deleted: the founder reads it and writes nothing',
  );
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Show: Deleted chats' }).click({ timeout: 15000 });
  await page.getByRole('button', { name: 'Erase My <b>plan</b>' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Erase' }).click();
  await page.getByText('Deleted chats').waitFor({ state: 'detached' });
  await page.goto(gone, { waitUntil: 'domcontentloaded' });
  await page.getByText('This chat is someone else’s, or was deleted.').waitFor({ timeout: 15000 });
  check(true, 'deleted: erased for good');
  check(
    errors.length === 0,
    `models: no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`,
  );

  // --- a chat in the list, without opening it
  await listMenus();

  // A normal chat, where a team has a repository: nothing of it goes to the computer.
  await call('POST', '/projects', {
    slug: 'third',
    name: 'third',
    repositories: [{ name: 'shop-web' }],
  });
  await call('POST', '/agents/register', {
    agent: {
      agentKey: 'Plain-AI',
      provider: 'other',
      displayName: 'Plain AI',
      origin: 'test_client',
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'owner', displayName: 'owner' },
    session: { project: 'third', repository: 'shop-web', providerSessionRef: 'plain-1' },
  });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const where = page.getByLabel('Repository');
  const chosen = () => where.locator('option:checked').innerText();
  await where.selectOption({ label: 'shop-web' });
  await where.selectOption({ label: 'No repository' });
  await page.getByText(/^Only you( and the founder)? can read this chat\.$/).waitFor();
  await page.getByLabel('Describe a task').fill('What is a good name for a cat?');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  const plain = await call<{ chat: { repository: string | null } }>(
    'GET',
    `/chats/${page.url().split('/').pop()}`,
  );
  check(plain.chat.repository === null, 'new chat: can be one without a repository');
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await where.waitFor({ timeout: 30000 });
  check((await chosen()) === 'No repository', 'new chat: remembers that it was without one');
  await page.setViewportSize({ width: 360, height: 740 });
  check(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'new chat: fits a phone without a repository',
  );
  if (process.env.YCS_E2E_SHOTS)
    await page.screenshot({ path: `${process.env.YCS_E2E_SHOTS}/no-repository-360.png` });
  await page.setViewportSize({ width: 1400, height: 800 });
  await where.selectOption({ label: 'shop-web' });
  check((await chosen()) === 'shop-web', 'new chat: goes back to the repository');

  // This machine's clock is five minutes behind the server's.
  errors.length = 0;
  await page.clock.setFixedTime(new Date(Date.parse(task.createdAt) - 5 * 60_000));
  await page.goto(base + '/tasks', { waitUntil: 'domcontentloaded' });
  const title = page.getByText('A task with a long conversation');
  await title.waitFor({ timeout: 15000 }).catch(() => {});
  check((await title.count()) > 0 && !errors.length, 'a server clock that is ahead is harmless');
  check((await page.getByText('in 5m').count()) > 0, 'a time ahead of this clock reads "in 5m"');
} catch (e) {
  failures.push(String(e));
  console.error(e);
  const text = await shown?.locator('body').innerText();
  console.error('The page showed:\n' + text?.slice(0, 800));
} finally {
  await browser.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nThe dashboard behaved as expected.');
