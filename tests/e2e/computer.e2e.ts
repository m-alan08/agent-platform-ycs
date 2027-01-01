/**
 * What people see of their cloud computer: signing in to Claude, a chat that wakes it, one that does
 * not start, signing in again, and removing it. Real Chrome against an ISOLATED backend with stand-ins
 * for `docker` and `claude`: no container, no sign-in, no provider. The dashboard must already run
 * (default http://127.0.0.1:3317; YCS_DASHBOARD_URL). Usage: pnpm test:e2e:computer.
 * YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { startCloud } from '../setup/cloud';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const origins = [base, base.replace('127.0.0.1', 'localhost')];
const c = await startCloud({ origins, times: { idleMs: 1_500, startMs: 6_000 } });
const off = await startCloud({ origins, signInForAll: false });
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const errors: string[] = [];
let shown: Page | undefined;
/** The same page, narrow and wide. */
const look = async (page: Page, name: string) => {
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(150);
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    check(extra <= 0, `${name} at ${width} px: nothing wider than the screen`);
    if (shots) await page.screenshot({ path: join(shots, `${name}-${width}.png`) });
  }
};
const visit = async (apiUrl: string, token: string, dark = false) => {
  const context = await browser.newContext();
  await context.addInitScript((t) => localStorage.setItem('ycs.theme', t), dark ? 'dark' : 'light');
  await context.addInitScript((x) => localStorage.setItem('ycs.connection', JSON.stringify(x)), {
    apiUrl,
    token,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(e.message));
  shown = page;
  return page;
};

try {
  const page = await visit(c.base(), c.ann.token);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(`${base}/connect`);
  await button('Sign in Claude').waitFor();
  check(await button('Add ChatGPT').isVisible(), 'ChatGPT stays on their own');
  await look(page, 'connect');
  await button('Sign in Claude').click();
  await button('Continue').click();
  const link = page.getByRole('link', { name: 'Open Claude' });
  check(
    (await link.getAttribute('href'))!.startsWith('https://claude.ai/'),
    'the page of the provider is one click away',
  );
  await look(page, 'code');
  const code = page.getByRole('textbox', { name: 'Code from Claude' });
  await code.fill('wrong-code');
  await button('Sign in').click();
  await page.getByText('That code did not work.').waitFor();
  await look(page, 'wrong-code');
  await button('Try again').click();
  await code.fill('good-code');
  await button('Sign in').click();
  await button('Connected Claude').waitFor();
  check(true, 'signed in after a wrong code');

  const { chat } = await c.ann.ask('Hello');
  await c.ann.chat(chat.id, (x) => x.chat.status.state === 'done');
  await page.goto(`${base}/chats/${chat.id}`);
  await page.getByText(/^Answered by/).waitFor();
  await c.ann.computer((x) => x.state === 'asleep');
  await page.getByRole('textbox', { name: 'Reply' }).fill('Again');
  await page.keyboard.press('Enter');
  await page.getByRole('status').getByText('Starting').waitFor();
  await look(page, 'starting');
  await page
    .getByText(/^Answered by/)
    .nth(1)
    .waitFor();
  check(true, 'a sleeping computer woke and answered');

  await c.ann.computer((x) => x.state === 'asleep');
  c.steer('broken');
  await c.ann.client().sendToChat(chat.id, { as: c.ann.me, text: 'Third' });
  await page.getByText('Your computer did not start').waitFor();
  check(
    !(await page.getByText('ycs add').isVisible()),
    'nobody is told to start something themselves',
  );
  await look(page, 'did-not-start');
  c.steer('broken', false);
  // The one that asks again starts the computer; the small one under an answer asks the AI again.
  await page
    .getByRole('status')
    .locator('..')
    .getByRole('button', { name: 'Try again' })
    .last()
    .click();
  await page
    .getByText(/^Answered by/)
    .nth(2)
    .waitFor();
  check(true, 'it started when it was asked again');

  await c.ann.client().sendToChat(chat.id, { as: c.ann.me, text: 'WITHDRAWN' });
  // In the chat, and on top of the sidebar.
  await page.locator('main').getByText('Sign in to Claude again').waitFor();
  await look(page, 'signed-out');
  await page.locator('main').getByRole('link', { name: 'Sign in' }).click();
  await button('Sign in Claude').click();
  await button('Remove').click();
  await page.getByText('Everything on your cloud computer is deleted').waitFor();
  await look(page, 'remove');
  await button('Yes, remove').click();
  await button('Remove').waitFor({ state: 'detached' });
  check((await c.ann.client().computer()).state === 'none', 'it is gone');

  // The sign-in is off for everybody: the founder may, for themselves. A member uses their own machine.
  const founder = await visit(off.base(), off.ann.token, true);
  await founder.goto(`${base}/connect`);
  await founder.getByRole('button', { name: 'Sign in Claude' }).click();
  await founder.getByText('Turned on for you only').waitFor();
  await look(founder, 'only-me');
  const member = await visit(off.base(), off.ben.token);
  await member.goto(`${base}/connect`);
  await member.getByRole('link', { name: 'Download' }).waitFor();
  check((await member.getByText('ycs add').count()) === 0, 'F1: the app is offered, no command');
  await look(member, 'own-computer');
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures.push(String(e));
  console.error(e);
  console.error((await shown?.locator('body').innerText())?.slice(0, 1_500));
  if (shots) await shown?.screenshot({ path: join(shots, 'failure.png') });
} finally {
  await browser.close();
  await c.close();
  await off.close();
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nThe cloud computer worked as expected.');
