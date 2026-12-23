/**
 * Checks what a person sees in the dashboard, in real Chrome against an ISOLATED backend (temporary
 * database, random port): times ahead of this machine's clock, a refused approval, the task panel's
 * scroll position, the remembered project, replies, and updates during a constant event stream.
 * The dashboard must already run (default http://127.0.0.1:3317); the live backend and its data are
 * not touched. Usage: pnpm test:e2e:behaviour
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';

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
  const task = await call<Id>('POST', '/tasks', {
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
      },
    );
    await call('POST', `/runs/${r.id}/complete`, { as, leaseToken: r.lease.token, ...body });
  };
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const picker = page.getByLabel('AI', { exact: true });
  await picker.waitFor({ timeout: 30000 });
  check(
    (await picker.locator('option').count()) === 3,
    'new chat: offers Auto and the two AIs of this person that can answer',
  );
  await picker.selectOption(one.id);
  await page.getByLabel('Repository').selectOption(`${first.id}/`);
  await page.getByLabel('Describe a task').fill('Explain the build');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  await page.getByText('Waiting for First AI').waitFor();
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
  await page.getByRole('region', { name: 'Team' }).getByText('Explain the build').click();
  await page.getByText('Only Owner can write here.').waitFor({ timeout: 15000 });
  check((await page.getByLabel('Reply').count()) === 0, 'chat: a teammate reads, and cannot write');
  await page.evaluate((id) => localStorage.setItem('ycs.me', id), human.id);
  check(
    errors.length === 0,
    `chat: no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`,
  );

  // This machine's clock is five minutes behind the server's.
  errors.length = 0;
  await page.clock.setFixedTime(new Date(Date.now() - 5 * 60_000));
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
