/**
 * What people see when they sign in, connect a repository and connect an AI, in real Chrome against
 * an ISOLATED backend (temporary database, random port) and a fake GitHub. Narrow and wide, light
 * and dark, by keyboard, and with the clipboard blocked. The dashboard must already run (default
 * http://127.0.0.1:3317); the live backend and its data are not touched, and nothing leaves this
 * computer. Usage: pnpm test:e2e:connect. YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { startFakeGithub } from '../../packages/backend/test/fake-github';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-connect-'));
const gh = await startFakeGithub();
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
  ...gh.options(base),
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

/** The AI app on the person's computer, which waits for the browser to come back. */
let returned: URL | undefined;
const aiApp = createServer((req, res) => {
  // The browser also asks for an icon.
  if (req.url!.startsWith('/callback')) returned = new URL(req.url!, 'http://127.0.0.1');
  res.setHeader('Content-Type', 'text/html');
  res.end('<h1>You can close this window</h1>');
});
await new Promise<void>((r) => aiApp.listen(0, '127.0.0.1', r));
const callback = `http://127.0.0.1:${(aiApp.address() as AddressInfo).port}/callback`;
async function authorizeUrl(name: string) {
  const res = await fetch(`${origin}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [callback] }),
  });
  const { client_id } = (await res.json()) as { client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: callback,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
  });
  return { url: `${origin}/oauth/authorize?${query}`, client_id, verifier };
}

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
const errors: string[] = [];
let shown: Page | undefined;
const look = async (page: Page, name: string) => {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check(extra <= 0, `${name}: nothing wider than the screen${extra > 0 ? ` (${extra} px)` : ''}`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
/** A browser of somebody who is signed in to GitHub. */
async function person(login: string, o: { width: number; dark: boolean }) {
  const context = await browser.newContext({
    viewport: { width: o.width, height: 800 },
    colorScheme: o.dark ? 'dark' : 'light',
  });
  await context.addInitScript((apiUrl) => {
    if (!localStorage.getItem('ycs.connection'))
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
    // As in a browser that does not let pages write to the clipboard.
    Clipboard.prototype.writeText = () => Promise.reject(new Error('blocked'));
  }, `${origin}/v1`);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(`${login}: ${e.message}`));
  shown = page;
  const use = () => void ((gh.browser = gh.account(login)), (shown = page));
  use();
  return { context, page, use };
}
const signIn = async (page: Page) => {
  await page.goto(`${base}/connect`);
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
};
/** Tab until the control with this name has the focus. */
const tabTo = async (page: Page, name: string) => {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const e = document.activeElement as HTMLInputElement | null;
      return (e?.labels?.[0]?.textContent ?? e?.textContent ?? '').trim();
    });
    if (at === name) return true;
  }
  return false;
};
const approveIn = async (context: BrowserContext, name: string) => {
  const ai = await authorizeUrl(name);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`approval: ${e.message}`));
  shown = page;
  await page.goto(ai.url);
  return { ai, page };
};

try {
  gh.repo('acme/website-with-quite-a-long-name-for-a-narrow-phone', {
    fay: 'admin',
    ann: 'push',
  });

  // The founder, on a phone in dark mode.
  const fay = await person('fay', { width: 360, dark: true });
  await fay.page.goto(`${base}/connect`);
  await fay.page.getByRole('button', { name: 'Continue with GitHub' }).waitFor();
  await fay.page.getByText('The founder can see everything people and their AIs do here').waitFor();
  check(true, 'people are told who can see their work before they sign in');
  await look(fay.page, 'signed-out-360-dark');
  await signIn(fay.page);
  await fay.page.getByRole('heading', { name: 'Connect a repository' }).waitFor();
  check(!fay.page.url().includes('code='), 'the sign-in code is taken out of the address bar');
  await look(fay.page, 'no-organization-360-dark');
  await fay.page.getByRole('button', { name: /^Connect acme/ }).click();
  await fay.page.getByText('You can see everything people and their AIs do here').waitFor();
  await look(fay.page, 'connect-repository-360-dark');
  await fay.page.getByRole('button', { name: 'Yes, connect' }).click();
  await fay.page.getByRole('heading', { name: 'Your AIs' }).waitFor();
  check(
    (await fay.page.getByRole('region', { name: 'Who can see your work' }).count()) === 0,
    'a founder gets no notice about founders',
  );
  await look(fay.page, 'signed-in-360-dark');
  await fay.page.getByRole('button', { name: 'Connect Another app' }).click();
  await fay.page.getByRole('button', { name: 'Copy', exact: true }).click();
  await fay.page.getByText('Press Ctrl').waitFor();
  const selected = await fay.page.evaluate(() => getSelection()?.toString());
  check(selected === `${origin}/mcp`, 'E47: with the clipboard blocked the address is selected');

  // A member, on a wide screen.
  const ann = await person('ann', { width: 1280, dark: false });
  await signIn(ann.page);
  const notice = ann.page.getByRole('region', { name: 'Who can see your work' });
  await notice.waitFor();
  check((await notice.innerText()).includes('fay'), 'E35: the notice names the founder');
  await ann.page.reload();
  await notice.waitFor();
  await look(ann.page, 'member-notice-1280-light');
  await notice.getByRole('button', { name: 'Got it' }).click();
  await notice.waitFor({ state: 'detached' });
  await ann.page.reload();
  await ann.page.getByRole('heading', { name: 'Your AIs' }).waitFor();
  check((await notice.count()) === 0, 'E35: once acknowledged the notice stays away');
  for (const name of ['Claude Code', 'Codex', 'Cursor', 'Gemini', 'Another app']) {
    await ann.page.getByRole('button', { name: `Connect ${name}`, exact: true }).click();
    const shownText = await ann.page.getByLabel('What to copy').innerText();
    check(shownText.includes(`${origin}/mcp`), `one thing to copy is shown for ${name}`);
  }
  check(
    (await ann.page.getByText('Needs a public server').count()) === 3,
    'apps in the cloud say that this server is out of their reach',
  );
  await look(ann.page, 'setup-open-1280-light');

  // Her AI asks to connect. A hostile name stays text, and the whole page works by keyboard.
  const hostile = `<img src=x onerror=alert(1)>${'x'.repeat(300)}`;
  const bad = await approveIn(ann.context, hostile);
  const text = await bad.page.locator('body').innerText();
  check(
    text.includes('<img src=x') && !text.includes('x'.repeat(100)),
    'E22: a hostile app name is shown as short text',
  );
  check(text.includes(new URL(callback).host), 'E22: the page says where the answer goes');
  await look(bad.page, 'approval-hostile-1280-light');
  await bad.page.getByRole('button', { name: 'Cancel' }).click();
  await bad.page.getByText('You can close this window').waitFor();
  check(returned?.searchParams.get('error') === 'access_denied', 'Cancel tells the app no');

  const good = await approveIn(ann.context, 'Claude Code');
  await good.page.setViewportSize({ width: 360, height: 800 });
  await look(good.page, 'approval-360-light');
  await good.page.emulateMedia({ colorScheme: 'dark' });
  await look(good.page, 'approval-360-dark');
  check(await tabTo(good.page, 'Approve'), 'E47: Approve can be reached by keyboard');
  await good.page.keyboard.press('Enter');
  await good.page.getByText('You can close this window').waitFor();
  const res = await fetch(`${origin}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: good.ai.client_id,
      code: returned!.searchParams.get('code')!,
      redirect_uri: callback,
      code_verifier: good.ai.verifier,
      resource: `${origin}/mcp`,
    }),
  });
  const { access_token } = (await res.json()) as { access_token: string };
  const tools = () =>
    fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${access_token}`,
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    });
  check((await tools()).status === 200, 'the approved AI can use the tools');

  // The founder sees it, and Ann can end it.
  fay.use();
  await fay.page.reload();
  await fay.page.getByRole('button', { name: 'Manage Claude Code (ann)' }).click();
  await fay.page.getByText('Name not verified').waitFor();
  check(true, 'the founder sees whose AI it is');
  await look(fay.page, 'founder-connections-360-dark');
  ann.use();
  await ann.page.reload();
  await ann.page.getByRole('button', { name: 'Connected Claude Code' }).click();
  await look(ann.page, 'member-connections-1280-light');
  await ann.page.getByRole('button', { name: 'Disconnect' }).click();
  await ann.page.getByRole('button', { name: 'Connect Claude Code' }).waitFor();
  check((await tools()).status === 401, 'Disconnect ends access at once');

  // A second organization, and moving between the two.
  gh.repo('ann/notes', { ann: 'admin' });
  await ann.page.getByRole('button', { name: 'Refresh' }).click();
  await ann.page.getByRole('button', { name: 'Connect ann/notes' }).click();
  await ann.page.getByRole('button', { name: 'Yes, connect' }).click();
  const org = ann.page.getByRole('complementary').getByLabel('Organization', { exact: true });
  await org.waitFor();
  await look(ann.page, 'two-organizations-1280-light');
  const now = () => org.evaluate((e: HTMLSelectElement) => e.selectedOptions[0]!.text);
  const before = await now();
  const other = before === 'ann' ? 'acme' : 'ann';
  await org.selectOption({ label: other });
  await ann.page.waitForFunction(
    (name) =>
      [...document.querySelectorAll<HTMLSelectElement>('aside select')].some(
        (e) => !e.disabled && e.selectedOptions[0]?.text === name,
      ),
    other,
  );
  await ann.page.waitForLoadState('load');
  await org.waitFor();
  check((await now()) === other, 'switching organizations works');

  // A sign-in link from somebody else does nothing.
  const stranger = await person('eve', { width: 1280, dark: false });
  await stranger.page.goto(`${base}/connect#code=${randomBytes(32).toString('base64url')}`);
  await stranger.page.getByText('This sign-in was not started in this tab').waitFor();
  check(true, 'a sign-in code that this tab did not ask for is refused');
  await signIn(stranger.page);
  await stranger.page.getByText('Ask your team for push access').waitFor();
  check(true, 'someone without any repository is told what to do');

  // GitHub could not be asked for more than a day.
  ann.use();
  await ann.page.route('**/github/repos', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const checkedAt = new Date(Date.now() - 26 * 3_600_000).toISOString();
    for (const r of body.data.repos)
      if (r.link) r.link = { ...r.link, state: 'suspended', checkedAt };
    await route.fulfill({ response, json: body });
  });
  await ann.page.goto(`${base}/connect`);
  await ann.page
    .getByText(/^Paused, last checked/)
    .first()
    .waitFor();
  check(true, 'the page says when access was last checked');
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures.push(String(e));
  console.error(e);
  const text = await shown?.locator('body').innerText();
  console.error(
    `The page ${shown?.url().replace(/code=.*/, 'code=…')} showed:\n${text?.slice(0, 1500)}`,
  );
  if (shots) await shown?.screenshot({ path: join(shots, 'failure.png') });
} finally {
  await browser.close();
  await app.close();
  await gh.close();
  aiApp.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nSigning in and connecting worked as expected.');
