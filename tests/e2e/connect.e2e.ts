/**
 * What people see when they set up a server, sign in, connect a repository and connect an AI, in real Chrome against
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
import { frontOf } from '../../deploy/server/front.mjs';
import { createApp } from '../../packages/backend/src/app';
import { startFakeGithub } from '../../packages/backend/test/fake-github';
import { issueCredential } from '../../packages/storage/src/index';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-connect-'));
const gh = await startFakeGithub();
const port = await new Promise<number>((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});
const origin = `http://127.0.0.1:${port}`;
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
  auth: 'required',
  dashboardUrl: base,
  publicUrl: origin,
  // As on a new server: there is no GitHub App yet.
  githubSetup: gh.setup(join(dir, 'github-app.json')),
});
await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', r));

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
async function person(
  login: string,
  o: {
    width: number;
    height?: number;
    dark: boolean;
    userAgent?: string;
    reducedMotion?: 'reduce';
  },
) {
  const context = await browser.newContext({
    viewport: { width: o.width, height: o.height ?? 800 },
    ...(o.userAgent ? { userAgent: o.userAgent } : {}),
    ...(o.reducedMotion ? { reducedMotion: o.reducedMotion } : {}),
  });
  await context.addInitScript(
    (t) => localStorage.setItem('ycs.theme', t),
    o.dark ? 'dark' : 'light',
  );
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
const newChat = (page: Page) =>
  page.getByRole('heading', { name: 'What are we building?' }).waitFor();
const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('it did not happen within 10 seconds');
};
const idOf = (handle: string) =>
  app.db.get<{ id: string }>('SELECT id FROM developers WHERE handle = ?', handle)!.id;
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
  const website = gh.repo(
    'acme/website-with-quite-a-long-name-for-a-narrow-phone',
    { fay: 'admin', ann: 'push' },
    { installed: false },
  );

  // Whoever runs the server, on a phone in dark mode: one address, one button, and GitHub does the rest.
  const fay = await person('fay', { width: 360, dark: true });
  await fay.page.goto(app.setupUrl!);
  await fay.page.getByRole('button', { name: 'Create GitHub App' }).waitFor();
  check(!fay.page.url().includes('code='), 'F9: the one-time code is taken out of the address bar');
  await look(fay.page, 'setup-360-dark');
  const late = await person('eve', { width: 1280, dark: false });
  await late.page.goto(app.setupUrl!);
  await late.page.getByRole('heading', { name: 'Please start again' }).waitFor();
  await look(late.page, 'setup-refused-1280-light');
  check(true, 'E24: the address works in one browser only');
  await late.context.close();
  fay.use();
  await fay.page.getByRole('button', { name: 'Create GitHub App' }).click();
  await fay.page.getByRole('link', { name: 'Create the app' }).click();
  await fay.page.getByRole('link', { name: 'Install' }).click();
  // Made, installed, signed in: what is left is the first repository.
  await fay.page.getByRole('heading', { name: 'Connect a repository' }).waitFor();
  check(true, 'F9: one button here leads through GitHub to the first repository');
  await fay.page.getByText('You can see everything people and their AIs do here').waitFor();
  await look(fay.page, 'connect-repository-360-dark');
  await fay.page.getByRole('button', { name: 'Connect', exact: true }).click();
  await newChat(fay.page);
  check(true, 'F11: the founder lands in a new chat');
  check(
    (await fay.page.getByRole('region', { name: 'Who can see your work' }).count()) === 0,
    'a founder gets no notice about founders',
  );
  const readable = await fay.page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]),
  );
  check(!/ycs_[has]_|ycs_session/.test(readable), 'F10: no script can read a key');
  await fay.page.goto(`${base}/connect`);
  await fay.page.getByRole('heading', { name: 'Your AIs' }).waitFor();
  await look(fay.page, 'signed-in-360-dark');
  await fay.page.getByRole('button', { name: 'Connect Another app' }).click();
  await fay.page.getByRole('button', { name: 'Copy', exact: true }).click();
  await fay.page.getByText('Press Ctrl').waitFor();
  const selected = await fay.page.evaluate(() => getSelection()?.toString());
  check(selected === `${origin}/mcp`, 'E47: with the clipboard blocked the address is selected');

  // Strangers. What was on the screen, picture by picture, from the first one on.
  const watched = async (page: Page) => {
    // tsx names the functions that go to the page with a helper of its own.
    await page.addInitScript('globalThis.__name = (f) => f');
    await page.addInitScript(() => {
      const seen = new Set<string>();
      Object.assign(window, { seen });
      const look = () => {
        const shown = (q: string) =>
          [...document.querySelectorAll(q)].some((e) =>
            e.checkVisibility({ visibilityProperty: true }),
          );
        if (shown('aside, [data-app-bar]')) seen.add('app');
        if (shown('a[href="/sign-in"]')) seen.add('front');
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  };
  const seen = (page: Page) =>
    page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen].join());
  const front = (page: Page) => page.getByRole('heading', { name: 'Get your AIs talking.' });
  const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
  const MAC =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';
  const above = async (page: Page, name: string) => {
    const box = (await link(page, name).first().boundingBox())!;
    return box.y + box.height <= page.viewportSize()!.height;
  };
  {
    const { page, context } = await person('ann', {
      width: 1280,
      height: 720,
      dark: false,
      userAgent: MAC,
    });
    const hosts = new Set<string>();
    page.on('request', (r) => hosts.add(new URL(r.url()).origin));
    await watched(page);
    await page.addInitScript(() => {
      const gl = WebGL2RenderingContext.prototype;
      const draw = gl.drawArrays;
      Object.assign(window, { draws: 0 });
      gl.drawArrays = function (...a) {
        (window as unknown as { draws: number }).draws++;
        draw.apply(this, a);
      };
    });
    await page.goto(base);
    await front(page).waitFor();
    await until(async () => (await seen(page)).includes('front'));
    check(
      (await seen(page)) === 'front',
      'front E1: a stranger sees the front page and nothing else',
    );
    check(
      [...hosts].every((h) => h === base || h === origin || h === 'null'),
      'front N1: it asks nobody but us',
    );
    check(
      (await link(page, 'Download for Mac').first().getAttribute('href')) ===
        'https://github.com/m-alan08/agent-platform-ycs/releases/latest/download/Agentycs.dmg',
      'front E13: the button is the newest app',
    );
    await page.getByText('Needs an M1 or newer, and macOS 13.').waitFor();
    check(
      (await above(page, 'Download for Mac')) && (await above(page, 'Use in browser')),
      'front N2: both ways in are on the first screen',
    );

    // The film: led by the scroll bar, drawn by the graphics card, and never endless.
    const draws = () => page.evaluate(() => (window as unknown as { draws: number }).draws);
    const to = (scene: number) =>
      page.evaluate((k) => {
        const stage = document.querySelector<HTMLElement>('.stage')!;
        scrollTo(0, ((stage.offsetHeight - innerHeight) * k) / 4);
      }, scene);
    const seenScenes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-scene]')]
          .filter((s) => Number(getComputedStyle(s).opacity) > 0.95)
          .map((s) => s.dataset.scene)
          .join(),
      );
    const scene = async (k: number, words: string) => {
      await to(k);
      await until(async () => (await seenScenes()) === String(k));
      await page
        .getByText(words)
        .or(page.getByRole('heading', { name: words }))
        .first()
        .waitFor();
      if (shots) await page.waitForTimeout(700);
      if (shots) await page.screenshot({ path: join(shots, `front-scene-${k}.png`) });
    };
    check(
      await page.evaluate(() => !!document.querySelector('.stage[data-live]')),
      'front F7: the film is there',
    );
    if (shots) await page.waitForTimeout(1800);
    await scene(0, 'Needs an M1 or newer, and macOS 13.');
    await page.waitForTimeout(6500);
    const rest = await draws();
    await page.waitForTimeout(700);
    check(
      rest > 10 && (await draws()) === rest,
      'front E16: untouched it comes to rest within seconds',
    );
    await page.mouse.move(300, 300);
    await until(async () => (await draws()) > rest);
    check(true, 'front E16: and wakes when somebody moves');
    await scene(1, 'Alone, every AI is its own world.');
    await scene(2, 'In cart.ts, after the discount. Both pages use it.');
    await scene(3, 'Sam’s Gemini waits');
    await scene(4, 'All in one chat.');
    check(true, 'front F7: each scene comes with its words, and only those');
    await scene(0, 'Your AIs run on your Mac while Agentycs is open.');
    // By keyboard: a button of a scene that is not there brings it.
    await link(page, 'Use in browser').last().focus();
    await until(async () => (await seenScenes()) === '4');
    check(true, 'front E17: the keyboard leads to the last scene too');
    // As with text at 200 %.
    await page.evaluate(() => scrollTo(0, 0));
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    await page.waitForTimeout(400);
    check(await above(page, 'Download for Mac'), 'front E18: the button is in sight (200 %)');
    await look(page, 'front-1280-large-text');
    await page.addStyleTag({ content: 'html { font-size: 350% !important }' });
    await until(() => page.evaluate(() => !document.querySelector('[data-live]')));
    check(true, 'front E18: letters too large for one window make it a page to read');

    await page.goto(base);
    await link(page, 'Use in browser').first().click();
    await page.getByRole('button', { name: 'Continue with GitHub' }).waitFor();
    await page.getByText('The founder can see everything people and their AIs do here').waitFor();
    check(
      page.url() === `${base}/sign-in`,
      'front F6: the browser way tells who can read it first',
    );
    await context.close();
  }
  {
    // As on the server, where one address is for all: a stranger and a search engine get it ready to read.
    const one = frontOf({ api: port, pages: Number(new URL(base).port) });
    await new Promise<void>((r) => one.listen(0, '127.0.0.1', r));
    const home = `http://127.0.0.1:${(one.address() as AddressInfo).port}`;
    const res = await fetch(home);
    const html = await res.text();
    const has = (...all: string[]) => all.every((x) => html.includes(x));
    check(
      has('aria-label="Get your AIs talking."', 'Which AIs can I use?', '"SoftwareApplication"'),
      'search: the front page is in the first answer, without a script',
    );
    check(
      has('<link rel="canonical" href="https://', 'your team’s AI coding agents', 'preview.png') &&
        !html.includes('noindex') &&
        !res.headers.get('cache-control')?.includes('s-maxage'),
      'search: it may be found, under one address, and nobody in between keeps it',
    );
    check(
      (await (await fetch(`${home}/chats`)).text()).includes('noindex') &&
        (await (await fetch(`${home}/robots.txt`)).text()).includes('Sitemap: https://') &&
        (await (await fetch(`${home}/sitemap.xml`)).text()).includes('<loc>https://') &&
        (await fetch(`${home}/preview.png`)).ok,
      'search: the inside of the app is not, and the map is there',
    );
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: MAC,
    });
    const page = await context.newPage();
    const wrong: string[] = [];
    page.on('pageerror', (e) => wrong.push(e.message));
    page.on('console', (m) => m.type() === 'error' && wrong.push(m.text()));
    await page.goto(home);
    await front(page).waitFor();
    await page.locator('.stage[data-live]').waitFor();
    check(!wrong.length, `search: a person sees the same page, and it works (${wrong.join('; ')})`);
    await page.getByText('What can Agentycs see?').click();
    await page.getByText('Only the repositories you pick on GitHub.').waitFor();
    await look(page, 'front-questions');
    // Back from GitHub with a browser that kept no cookie: the inside of the app says what is wrong.
    await page.goto(`${home}/#signed-in`);
    await page.reload();
    await page.waitForURL(/\?in/);
    check(true, 'search: who is on the way in is let through');
    await context.close();
    one.closeAllConnections();
    one.close();
  }
  {
    // A phone whose address bar has gone away: its window is higher than `svh` says, here by 100 px.
    const context = await browser.newContext({
      viewport: { width: 390, height: 760 },
      isMobile: true,
      hasTouch: true,
    });
    await context.route('**/*.css*', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/([\d.]+)svh/g, 'calc($1 * (1vh - 1px))');
      await route.fulfill({ response, body });
    });
    const page = await context.newPage();
    await page.goto(`${base}/download`);
    await page.locator('.stage[data-live]').waitFor();
    const below: string[] = [];
    for (const k of [0, 1, 2, 3, 4]) {
      await page.evaluate((k) => {
        const stage = document.querySelector<HTMLElement>('.stage')!;
        scrollTo(0, ((stage.offsetHeight - innerHeight) * k) / 4);
      }, k);
      await page.waitForTimeout(1300);
      below.push(
        await page.evaluate(() => {
          const gap =
            innerHeight - document.querySelector('.stage-window')!.getBoundingClientRect().bottom;
          return `${Math.round(gap)} ${getComputedStyle(document.body).backgroundColor}`;
        }),
      );
    }
    const [black, white] = ['0 rgb(0, 0, 0)', '0 rgb(255, 255, 255)'];
    check(
      below.join() === [black, black, black, black, white].join(),
      `front E19: no strip below when a phone's bar goes away (${below.join(', ')})`,
    );
    await context.close();
  }
  for (const [width, height, dark] of [
    [360, 740, true],
    [768, 1024, false],
    [740, 360, true],
    [1280, 720, true],
  ] as const) {
    const { page, context } = await person('ann', { width, height, dark, reducedMotion: 'reduce' });
    await page.goto(base);
    await front(page).waitFor();
    check(
      (await link(page, 'Download for Mac').count()) === 0 &&
        (await page.getByText('The app is for Mac.').first().isVisible()),
      `front E11: not on a Mac there is no download (${width})`,
    );
    check(await above(page, 'Use in browser'), `front E18: the button is in sight (${width})`);
    check(
      await page.evaluate(
        () =>
          !document.querySelector('[data-live]') &&
          !document.querySelector('.front')!.getAnimations({ subtree: true }).length &&
          [...document.querySelectorAll('[data-scene]')].every((e) =>
            e.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
          ),
      ),
      `front E15: with "Reduce motion" it is a page to read (${width})`,
    );
    await look(page, `front-${width}-${dark ? 'dark' : 'light'}`);
    await context.close();
  }
  {
    // A browser that cannot draw it, at the sizes where the film would play.
    for (const [width, height] of [
      [1280, 720],
      [360, 740],
      [740, 360],
    ] as const) {
      const { page, context } = await person('ann', { width, height, dark: false, userAgent: MAC });
      await page.goto(base);
      await page.locator('.stage[data-live]').waitFor();
      await look(page, `front-live-${width}`);
      check(
        await above(page, 'Download for Mac'),
        `front E18: the button is in sight (${width}, film)`,
      );
      await page.addInitScript(() => {
        HTMLCanvasElement.prototype.getContext = () => null;
      });
      await page.reload();
      await front(page).waitFor();
      await page.waitForTimeout(300);
      check(
        await page.evaluate(() => !document.querySelector('[data-live]')),
        `front: without graphics it is a page to read (${width})`,
      );
      await look(page, `front-plain-${width}`);
      await context.close();
    }
  }
  {
    // The server is gone, and this browser runs no scripts: the address for everybody is still whole.
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await context.route(`${origin}/**`, (r) => r.abort());
    await page.goto(`${base}/download`);
    await front(page).waitFor();
    check(
      (await link(page, 'Download for Mac').first().isVisible()) &&
        (await page.getByText('press Open Anyway').isVisible()),
      'front E8, N4: /download is whole without a server and without a script',
    );
    await context.close();
  }
  await watched(fay.page);
  await fay.page.goto(base);
  await newChat(fay.page);
  await until(async () => (await seen(fay.page)).includes('app'));
  check(!(await seen(fay.page)).includes('front'), 'front E2: who is signed in never sees it');
  await fay.page.goto(`${base}/sign-in`);
  await newChat(fay.page);
  check(fay.page.url() === `${base}/`, 'front E9: signed in, /sign-in leads to the chats');
  await fay.page.goto(`${base}/download`);
  check(
    (await link(fay.page, 'Open Agentycs').getAttribute('href')) === '/',
    'front F3: at /download they get back to their chats',
  );
  await fay.page.goto(`${base}/connect`);

  // A member, on a wide screen.
  const ann = await person('ann', { width: 1280, dark: false });
  await ann.page.goto(`${base}/tasks`);
  await ann.page.getByRole('button', { name: 'Continue with GitHub' }).waitFor();
  await ann.page.getByText('The founder can see everything people and their AIs do here').waitFor();
  check(true, 'people are told who can see their work before they sign in');
  check((await ann.page.getByRole('button').count()) === 1, 'F10: one page, one button');
  await look(ann.page, 'signed-out-1280-light');
  await signIn(ann.page);
  await newChat(ann.page);
  await ann.page.locator('aside [role=status]', { hasText: 'Live' }).waitFor({ state: 'attached' });
  check(true, 'live events arrive with the cookie');
  await ann.page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('a plan') });
  await ann.page.getByText('plan.txt').waitFor();
  await until(() => !!app.db.get("SELECT 1 AS x FROM files WHERE name = 'plan.txt'"));
  check(true, 'a file can be added with the cookie');
  const notice = ann.page.getByRole('region', { name: 'Who can see your work' });
  await notice.waitFor();
  check((await notice.innerText()).includes('fay'), 'E35: the notice names the founder');
  await ann.page.reload();
  await notice.waitFor();
  await look(ann.page, 'member-notice-1280-light');
  await notice.getByRole('button', { name: 'Got it' }).click();
  await notice.waitFor({ state: 'detached' });
  await ann.page.goto(`${base}/connect`);
  await ann.page.getByRole('heading', { name: 'Your AIs' }).waitFor();
  check((await notice.count()) === 0, 'E35: once acknowledged the notice stays away');
  for (const name of ['Claude Code', 'Codex', 'Gemini', 'Another app']) {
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

  // What is missing, one step at a time.
  const eve = await person('eve', { width: 360, dark: false });
  const step = async (text: string, button: string, shot: string) => {
    await eve.page.getByText(text).waitFor();
    check((await eve.page.getByRole('button').count()) === 1, `E29: "${button}" is the one step`);
    await look(eve.page, shot);
    return eve.page.getByRole('button', { name: button });
  };
  await signIn(eve.page);
  const install = await step('only the repositories you pick', 'Continue on GitHub', 'step-app');
  await eve.page.goto(base);
  await step('only the repositories you pick', 'Continue on GitHub', 'step-app-again');
  check(true, 'front E3: in no team yet, the main address shows the next step');
  const tool = gh.repo('zed/a-tool-that-eve-may-only-read', { eve: 'pull', zed: 'admin' });
  await install.click();
  await eve.page.getByRole('link', { name: 'Install' }).click();
  const again = await step('You need push access', 'Check again', 'step-push');
  gh.allow(tool, 'eve', 'push');
  await again.click();
  const ask = await step('Ask an admin of zed/a-tool', 'Check again', 'step-admin');
  const zed = await person('zed', { width: 1280, dark: true });
  gh.repo('zed/second', { zed: 'admin' });
  await zed.page.goto(`${base}/sign-in`);
  await zed.page.getByRole('button', { name: 'Continue with GitHub' }).waitFor();
  await look(zed.page, 'signed-out-1280-dark');
  await signIn(zed.page);
  await zed.page
    .getByLabel('Repository')
    .selectOption({ label: 'zed/a-tool-that-eve-may-only-read' });
  await look(zed.page, 'choose-repository-1280-dark');
  await zed.page.getByRole('button', { name: 'Connect', exact: true }).click();
  await newChat(zed.page);
  eve.use();
  // The page also goes on by itself, perhaps before the click.
  await ask.click({ timeout: 5_000 }).catch(() => {});
  await newChat(eve.page);
  check(true, 'E29: once the repository is connected she is in');

  // The session ends while she writes, on another page than the one she comes back to.
  await eve.page.getByLabel('Describe a task').fill('A long thought that must not get lost');
  await eve.page.getByRole('button', { name: 'Menu' }).click();
  await eve.page.getByRole('link', { name: 'Settings' }).click();
  await eve.page.getByRole('button', { name: 'Sign out: eve' }).waitFor();
  app.db.run(
    "UPDATE credentials SET revoked_at = '2020-01-01' WHERE developer_id = ?",
    idOf('eve'),
  );
  const back = eve.page.getByRole('button', { name: 'Sign in again' });
  await back.waitFor({ timeout: 45_000 });
  await look(eve.page, 'session-ended-360-light');
  await back.click();
  await eve.page.getByRole('button', { name: 'Sign out: eve' }).waitFor();
  check(eve.page.url() === `${base}/settings`, 'E28: signing in again leads back to the same page');
  await look(eve.page, 'settings-360-light');
  await eve.page.getByRole('link', { name: 'New chat' }).click();
  await newChat(eve.page);
  const box = eve.page.getByLabel('Describe a task');
  await until(async () => (await box.inputValue()) !== '');
  check((await box.inputValue()).startsWith('A long thought'), 'E28: the draft is still there');

  // Signing out ends it on the server, not only here.
  const cookies = await eve.context.cookies(origin);
  await eve.page.goto(`${base}/settings`);
  await eve.page.getByRole('button', { name: 'Sign out: eve' }).click();
  await front(eve.page).waitFor();
  await link(eve.page, 'Sign in').waitFor();
  const stolen = await fetch(`${origin}/v1/me`, {
    headers: { Origin: base, Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  check(stolen.status === 401, 'E26: a cookie taken before signing out is worth nothing');
  check(
    await eve.page.evaluate(() => !Object.keys(sessionStorage).some((k) => k.includes('draft'))),
    'nothing she wrote stays in the browser',
  );

  // Browsers that hold a key from before.
  const workspaceId = app.db.get<{ id: string }>(
    "SELECT id FROM workspaces WHERE slug = 'zed'",
  )!.id;
  for (const source of ['github', 'issued'] as const) {
    const old = await person('zed', { width: 1280, dark: false });
    const { token } = issueCredential(app.db, {
      kind: 'human',
      workspaceId,
      developerId: idOf('zed'),
      label: 'before',
      nowIso: new Date().toISOString(),
      expiresAt: source === 'github' ? new Date(Date.now() + 3_600_000).toISOString() : null,
      source,
    });
    await old.page.goto(`${base}/icon.svg`);
    await old.page.evaluate((c) => localStorage.setItem('ycs.connection', JSON.stringify(c)), {
      apiUrl: `${origin}/v1`,
      token,
    });
    const traded = old.page.waitForResponse((r) => r.url().endsWith('/v1/auth/session'));
    await old.page.goto(base);
    await traded;
    const kept = () =>
      old.page.evaluate(() => localStorage.getItem('ycs.connection')!.includes('token'));
    if (source === 'github') await until(async () => !(await kept()));
    await old.page.reload();
    await newChat(old.page);
    check(
      (await kept()) === (source === 'issued'),
      source === 'github'
        ? 'E27: the key of an earlier sign-in is traded for a cookie'
        : 'E27: the key of an invite stays and works',
    );
    await old.context.close();
  }

  // A link to a channel, for people who are not in it yet.
  const channel = app.db.get<{ id: string }>(
    `SELECT c.id FROM conversations c JOIN projects p ON p.id = c.project_id
      WHERE c.kind = 'channel' AND p.github_repo_id = ?`,
    website.id,
  )!.id;
  const to = `${base}/channels/${channel}`;
  const inChannel = async (page: Page) => {
    // On a phone a thread covers it.
    await page.getByPlaceholder('Message everyone, or @ an AI').waitFor({ state: 'attached' });
    return page.url().split('?')[0] === to;
  };
  gh.allow(website, 'lee', 'push');
  fay.use();
  await fay.page.goto(to);
  const team = fay.page.getByRole('dialog', { name: 'People' });
  await fay.page
    .getByRole('main')
    .getByRole('button', { name: /^\d+ pe/ })
    .click();
  await team.getByRole('button', { name: 'Add people' }).click();
  await team.getByText('lee', { exact: true }).waitFor();
  check(
    (await team.getByRole('link', { name: 'Add on GitHub' }).getAttribute('href')) ===
      'https://github.com/acme/website-with-quite-a-long-name-for-a-narrow-phone/settings/access',
    'adding F2: the founder sees who can push and has not joined',
  );
  await fay.page.waitForTimeout(600);
  await look(fay.page, 'adding-360-dark');

  const lee = await person('lee', { width: 360, dark: false });
  await lee.page.goto(`${to}?thread=msg_none`);
  await lee.page.getByRole('button', { name: 'Continue with GitHub' }).click();
  check(await inChannel(lee.page), 'adding F5: the link leads through the sign-in to the channel');
  check(lee.page.url().endsWith('?thread=msg_none'), 'adding F5: and to its thread');
  await look(lee.page, 'link-arrived-360-light');
  await lee.context.close();

  const kim = await person('kim', { width: 360, dark: true });
  await kim.page.goto(to);
  await kim.page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await kim.page
    .getByText('You need push access to this channel’s repository on GitHub. Ask whoever sent you')
    .waitFor();
  check(
    (await kim.page.getByRole('button').count()) === 1,
    'adding E6: without push access the page says what is missing, and whom to ask',
  );
  await look(kim.page, 'link-no-access-360-dark');
  gh.allow(website, 'kim', 'push');
  await kim.page.getByRole('button', { name: 'Check again' }).click();
  check(await inChannel(kim.page), 'adding E6: and leads to the channel once they have it');
  await kim.context.close();

  // Somebody with an organization of their own, who is signed in.
  zed.use();
  await zed.page.goto(to);
  await zed.page.getByText('you need push access to its repository').waitFor();
  await look(zed.page, 'link-no-access-1280-dark');
  gh.allow(website, 'zed', 'push');
  await zed.page.getByRole('button', { name: 'Check again' }).click();
  check(await inChannel(zed.page), 'adding E7: from another organization, after GitHub said yes');
  const which = zed.page.getByRole('complementary').getByLabel('Organization', { exact: true });
  const chosen = () => which.evaluate((e: HTMLSelectElement) => e.selectedOptions[0]!.text);
  check((await chosen()) === 'acme', 'adding E7: the organization changed');
  await which.selectOption({ label: 'zed' });
  await newChat(zed.page);
  check(
    new URL(zed.page.url()).pathname === '/' && (await chosen()) === 'zed',
    'adding E7: leaving that organization by hand is not taken back',
  );
  // A link that is opened much later.
  await zed.page.evaluate(() => sessionStorage.removeItem('ycs.moved'));
  await zed.page.goto(to);
  check(
    (await inChannel(zed.page)) && (await chosen()) === 'acme',
    'adding E7: signed in to another organization, the link opens the channel',
  );
  await zed.page.goto(to);
  check(await inChannel(zed.page), 'adding E7: already in it, it just opens');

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
