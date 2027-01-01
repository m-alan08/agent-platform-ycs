/**
 * The files that an AI made, in a real browser: how each kind begins in the chat and how all of it
 * opens beside it, on a wide screen and on a phone. The files are untrusted, so it also looks for
 * requests to anywhere else and for scripts that run. Server and dashboard are the real ones; the
 * dashboard must already run, built (default http://127.0.0.1:3317). Usage: pnpm test:e2e:previews
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { YcsClient } from '../../packages/client/src';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-previews-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const server = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
const api = `${server}/v1`;
const client = new YcsClient({ baseUrl: api });
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const sample = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '../fixtures/previews', name)));

const away: string[] = [];
/**
 * What reaches it counts: Chrome now and then tells of a request that it then does not send, as the
 * page that holds the file does not allow it.
 */
const outside = createServer((q, r) => {
  away.push(`outside${q.url}`);
  r.end();
});
await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
const AWAY = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
const EVIL = `<img src="${AWAY}/i" onerror="try { parent.hacked = 1 } catch {}"><script>try { parent.hacked = 1 } catch {}</script>`;
const files: Record<string, Uint8Array> = {
  'one.pdf': sample('one.pdf'),
  'thirty.pdf': sample('thirty.pdf'),
  'locked.pdf': sample('locked.pdf'),
  'damaged.pdf': sample('damaged.pdf'),
  'offer.docx': sample('offer.docx'),
  'macros.docx': zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document/>'),
    'word/vbaProject.bin': strToU8('x'),
  }),
  'sales.xlsx': sample('sales.xlsx'),
  'plan.pptx': sample('plan.pptx'),
  'chart.png': sample('chart.png'),
  'logo.svg': strToU8(
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"><rect width="80" height="50" fill="#2f7d5b"/><script>window.hacked = 1; parent.hacked = 1</script><image href="${AWAY}/v"/></svg>`,
  ),
  'page.html': strToU8(
    `<style>body{font:32px sans-serif;padding:40px}</style><h1>Tea house</h1><p id="p">Open every day</p>${EVIL}<script>document.getElementById('p').textContent = 'A script ran'; fetch('${AWAY}/f').catch(() => {})</script><link rel="stylesheet" href="${AWAY}/c"><meta http-equiv="refresh" content="0;url=${AWAY}/r">`,
  ),
  'prices.csv': strToU8(`Tea,Price\n${'"Green, loose",4\n'.repeat(700)}`),
  'notes.md': strToU8(
    `# Notes\n\nSome **bold** words.\n\n- one\n- two\n\n${EVIL}\n\n![far](${AWAY}/m)`,
  ),
};

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
let shown: Page | undefined;
try {
  await client.createProject({ slug: 'shop', name: 'Shop' });
  const { agent } = await client.register({
    agent: {
      ...{ agentKey: 'claude', provider: 'claude-code', displayName: 'Claude' },
      ...{ origin: 'test_client', capabilities: ['managed_runs'] },
    },
    developer: { handle: 'adam', displayName: 'Adam' },
    session: { project: 'shop', providerSessionRef: 'claude' },
  });
  const adam = { kind: 'human' as const, id: agent.developerId };
  const { chat } = await client.startChat({
    ...{ as: adam, project: 'shop', text: 'Make the files', agentId: agent.id },
  });
  const as = { kind: 'agent' as const, id: agent.id };
  const { run } = await client.claimRun({ as, workerId: 'e2e', can: ['files'] });
  const lease = run!.lease!.token!;
  for (const [name, body] of Object.entries(files))
    await client.keepMadeFile(run!, name, body, lease);
  await client.completeRun(run!.id, {
    ...{ as, leaseToken: lease, outcome: 'succeeded' },
    result: { output: { acknowledged: true, outcome: 'completed', summary: 'Here they are.' } },
  });

  const errors: string[] = [];
  const scripts: string[] = [];
  const watch = (page: Page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => {
      scripts.push(d.message());
      void d.dismiss();
    });
    page.on('request', (r) => {
      const url = r.url();
      if (/^(blob|data|about):/.test(url)) return;
      if (![base, server, AWAY].includes(new URL(url).origin)) away.push(url);
    });
  };
  const open = async (width: number, theme: 'light' | 'dark') => {
    const context = await browser.newContext({
      viewport: { width, height: 800 },
      colorScheme: theme,
      // Not a sharper screen: the simulated one gives frames of other origins half their width.
      ...(width < 500 ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await context.newPage();
    watch(page);
    await page.addInitScript(
      ([apiUrl, me, look]) => {
        if (window.origin === 'null') return; // a frame of a file has no storage
        localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
        localStorage.setItem('ycs.me', me!);
        localStorage.setItem('ycs.theme', look!);
      },
      [api, adam.id, theme],
    );
    return page;
  };
  const cardOf = (page: Page, name: string) =>
    page.getByRole('listitem').filter({
      has: page.getByRole('button', { name: `Open ${name}`, exact: true }),
    });
  const inFrame = (page: Page, name: string) =>
    cardOf(page, name).locator('iframe').contentFrame().locator('body');
  const until = async (what: () => Promise<boolean>, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (await what().catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  /** How much of a drawn page is not white. */
  const ink = (page: Page, canvas: ReturnType<Page['locator']>) =>
    canvas.first().evaluate((c) => {
      const { width, height } = c as HTMLCanvasElement;
      const d = (c as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! < 600) n++;
      return n;
    });
  const shot = async (page: Page, name: string) => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
  };

  for (const [width, theme] of [
    [1280, 'light'],
    [360, 'dark'],
  ] as const) {
    const at = `${width}:`;
    const page = await open(width, theme);
    shown = page;
    // The files come late, so that the room before they are there can be measured.
    let let_go = () => {};
    const held = new Promise<void>((r) => (let_go = r));
    await page.route('**/v1/files/*', async (r) => {
      await held;
      await r.continue();
    });
    await page.goto(`${base}/chats/${chat.id}`, { waitUntil: 'domcontentloaded' });
    await cardOf(page, 'notes.md').waitFor({ timeout: 30_000 });
    const places = () =>
      page.getByRole('list', { name: 'Files' }).evaluate((ul) =>
        [...ul.children].map((li) => {
          const { x, top, width: w, height: h } = li.getBoundingClientRect();
          return [x, top - ul.getBoundingClientRect().top, w, h].map(Math.round).join();
        }),
      );
    // The rows slide in when the page opens; what counts is where they come to rest.
    await until(() =>
      page.evaluate(() =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
          ),
      ),
    );
    const before = await places();
    check(
      (await cardOf(page, 'one.pdf').locator('canvas').count()) === 0,
      `${at} the room and the name are there before the file`,
    );
    let_go();
    const names = Object.keys(files);
    for (const name of names) await cardOf(page, name).scrollIntoViewIfNeeded();
    const onCard = (name: string, what: string) =>
      until(async () => (await cardOf(page, name).locator(what).count()) > 0);
    check(
      (await onCard('one.pdf', 'canvas')) &&
        (await ink(page, cardOf(page, 'one.pdf').locator('canvas'))) > 500,
      `${at} a PDF shows its first page`,
    );
    for (const [name, why] of [
      ['locked.pdf', 'It is locked with a password.'],
      ['damaged.pdf', 'It is damaged or cannot be shown.'],
      ['macros.docx', 'It has macros, so it is not shown here.'],
    ] as const)
      check(
        await until(() => cardOf(page, name).getByText(why).isVisible()),
        `${at} ${name} says why it is not shown`,
      );
    check(
      await until(async () =>
        (await inFrame(page, 'offer.docx').innerText()).includes('Offer for the tea house'),
      ),
      `${at} Word shows its first page`,
    );
    check(
      !(await inFrame(page, 'offer.docx').innerText()).includes('Second page'),
      `${at} and only that`,
    );
    check(
      await until(() => cardOf(page, 'sales.xlsx').getByText('2026-01-01').isVisible()),
      `${at} Excel shows its first rows, with days as days`,
    );
    check(
      await until(() => cardOf(page, 'plan.pptx').getByText('Tea for everyone').isVisible()),
      `${at} PowerPoint shows its first slide`,
    );
    check(await onCard('chart.png', 'img'), `${at} a picture shows`);
    check(await onCard('logo.svg', 'img'), `${at} an SVG shows as a picture`);
    check(
      await until(async () =>
        (await inFrame(page, 'page.html').innerText()).includes('Open every day'),
      ),
      `${at} a web page shows small, and its script has not run`,
    );
    check(
      await until(() => cardOf(page, 'prices.csv').getByText('Green, loose').first().isVisible()),
      `${at} a table shows its first rows`,
    );
    check(
      await until(() => cardOf(page, 'notes.md').getByText('bold', { exact: true }).isVisible()),
      `${at} Markdown shows as text`,
    );
    check(
      JSON.stringify(await places()) === JSON.stringify(before),
      `${at} nothing moved when they came`,
    );
    check(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${at} nothing is wider than the screen`,
    );
    for (const [i, name] of ['one.pdf', 'sales.xlsx', 'page.html'].entries()) {
      await cardOf(page, name).evaluate((e) => e.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(200);
      await shot(page, `chat-${width}-${i}`);
    }

    const panel = page.getByRole('dialog');
    const opened = async (name: string) => {
      await page.getByRole('button', { name: `Open ${name}`, exact: true }).click();
      await panel.getByRole('heading', { name, exact: true }).waitFor();
    };
    const close = () => panel.getByRole('button', { name: 'Close' }).click();

    // A PDF, all of it.
    await page.getByRole('button', { name: 'Open one.pdf', exact: true }).focus();
    await page.keyboard.press('Enter');
    await panel.locator('canvas').first().waitFor();
    check(true, `${at} the keyboard opens it`);
    check((await ink(page, panel.locator('canvas'))) > 500, `${at} the page is drawn large`);
    check(
      await until(() => panel.getByText('Warm the pot.').isVisible()),
      `${at} its words are there to select and read aloud`,
    );
    const links = panel.locator('[role=group] a');
    await links.first().waitFor();
    check(
      (
        await links.evaluateAll((a) => a.map((x) => [x.getAttribute('href'), x.target].join()))
      ).join(';') === 'https://example.com/tea,_blank',
      `${at} its web link opens a new tab, and its script link is none`,
    );
    await page.waitForTimeout(600); // it has grown out of its card
    const room = await panel.boundingBox();
    check(
      width > 1000 ? room!.width < width / 2 : room!.width === width,
      `${at} it opens beside the chat, or over it on a phone`,
    );
    await shot(page, `pdf-${width}`);
    // It goes back into its card.
    // As text: the names of functions inside would be the test's own.
    await page.evaluate(`{
      const all = (window.went = []);
      const el = document.querySelector('[role=dialog]');
      requestAnimationFrame(function look() {
        if (!el.isConnected) return;
        const r = el.getBoundingClientRect();
        all.push([r.left, r.width]);
        requestAnimationFrame(look);
      });
    }`);
    await page.keyboard.press('Escape');
    check(
      await page
        .getByRole('button', { name: 'Open one.pdf', exact: true })
        .evaluate((b) => b === document.activeElement),
      `${at} Escape closes it, and the keyboard is where it was`,
    );
    await page.waitForTimeout(700);
    const place = (await cardOf(page, 'one.pdf').boundingBox())!;
    const went = await page.evaluate(() => (window as { went?: unknown }).went as number[][]);
    const end = went.at(-1)!;
    check(
      went.length > 8 &&
        Math.abs(end[0]! - place.x) < 40 &&
        end[1]! < place.width + 60 &&
        !(await panel.count()),
      `${at} it goes back into its card (${went.map((x) => Math.round(x[1]!)).join(' ')})`,
    );
    // Its card is not there: it fades, and opened again at once it is whole.
    const reopen = page.getByRole('button', { name: 'Open one.pdf', exact: true });
    await reopen.click();
    await panel.waitFor();
    await page.evaluate(`(window.chat = document.getElementById('chat')).id = ''`);
    await panel.getByRole('button', { name: 'Close' }).click();
    await reopen.evaluate((b: HTMLElement) => b.click());
    await page.waitForTimeout(700);
    check(
      await panel.evaluate(
        (e) => getComputedStyle(e).opacity === '1' && e.getBoundingClientRect().right <= innerWidth,
      ),
      `${at} opened again at once it is there`,
    );
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.waitForTimeout(700);
    await page.evaluate(`window.chat.id = 'chat'`);
    await opened('thirty.pdf');
    await panel.locator('canvas').first().waitFor();
    check((await panel.getByRole('group').count()) === 30, `${at} there is room for all 30 pages`);
    check((await panel.locator('canvas').count()) < 12, `${at} only the near ones are drawn`);
    await panel.getByRole('group', { name: 'Page 30' }).scrollIntoViewIfNeeded();
    check(
      await until(() =>
        panel.getByRole('group', { name: 'Page 30' }).getByText('Chapter 30').isVisible(),
      ),
      `${at} the last one is drawn when it comes near`,
    );
    check(
      await until(
        async () =>
          (await panel
            .getByRole('group', { name: 'Page 1', exact: true })
            .locator('canvas')
            .count()) === 0,
      ),
      `${at} and those that are far away are let go`,
    );
    await shot(page, `pdf-end-${width}`);
    await close();
    await opened('locked.pdf');
    check(
      await until(() => panel.getByText('It is locked with a password.').isVisible()),
      `${at} a locked PDF says so`,
    );
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download', exact: true }).click(),
    ]);
    check(saved.suggestedFilename() === 'locked.pdf', `${at} and can be saved`);
    await close();

    await opened('offer.docx');
    const doc = panel.locator('iframe');
    await doc.waitFor();
    check(
      (await doc.getAttribute('sandbox')) === '' &&
        !(await doc.getAttribute('srcdoc'))!.includes('script-src'),
      `${at} Word is in a frame that allows nothing`,
    );
    check(
      await until(() => doc.contentFrame().getByText('Second page').isVisible()),
      `${at} Word shows all its pages`,
    );
    check((await doc.contentFrame().locator('a[href]').count()) === 0, `${at} without its links`);
    await shot(page, `word-${width}`);
    await close();

    await opened('sales.xlsx');
    await panel.getByRole('cell', { name: '2026-01-01' }).waitFor();
    check((await panel.getByRole('row').count()) === 500, `${at} Excel shows 500 rows`);
    check(
      await panel.getByRole('button', { name: 'Download to see all' }).isVisible(),
      `${at} and that there are more`,
    );
    await shot(page, `excel-${width}`);
    await panel.getByRole('tab', { name: 'Sales' }).focus();
    await page.keyboard.press('ArrowRight');
    check(
      await until(() => panel.getByText('Prices, without tax').isVisible()),
      `${at} the arrow keys change the sheet`,
    );
    await panel.getByRole('tab', { name: 'Empty' }).click();
    check(await panel.getByText('This sheet is empty.').isVisible(), `${at} an empty one says so`);
    await close();

    await opened('plan.pptx');
    await panel.getByText('Order the leaves').waitFor();
    check(
      (await panel.getByRole('listitem').count()) === 3,
      `${at} PowerPoint has the text of all slides`,
    );
    check(
      await panel.getByRole('button', { name: 'Download for the layout' }).isVisible(),
      `${at} and says where the layout is`,
    );
    await page.waitForTimeout(300);
    await shot(page, `slides-${width}`);
    await close();
    for (const name of ['logo.svg', 'notes.md', 'prices.csv', 'page.html']) {
      await opened(name);
      await page.waitForTimeout(400);
      await close();
    }
    check(
      (await page.evaluate(() => (window as { hacked?: number }).hacked)) === undefined,
      `${at} no script of a file ran in our page`,
    );

    // A file that does not arrive, and then does.
    const lost = await open(width, theme);
    let broken = true;
    await lost.route('**/v1/files/*', (r) => (broken ? r.abort() : r.continue()));
    await lost.goto(`${base}/chats/${chat.id}`, { waitUntil: 'domcontentloaded' });
    shown = lost;
    const card = cardOf(lost, 'plan.pptx');
    await card.scrollIntoViewIfNeeded({ timeout: 30_000 });
    const again = card.getByRole('button', { name: 'Try again' });
    await again.waitFor({ timeout: 30_000 });
    await shot(lost, `lost-${width}`);
    broken = false;
    await again.click();
    check(
      await until(() => card.getByText('Tea for everyone').isVisible()),
      `${at} what did not arrive can be tried again`,
    );
    await lost.context().close();
    await page.context().close();
  }
  check(!away.length, `nothing asked another address ${[...new Set(away)].join(' ')}`);
  check(!scripts.length, `no file opened a window ${scripts.join(' ')}`);
  check(!errors.length, `no errors on the pages ${errors.join(' | ')}`);
} catch (e) {
  failures.push(String(e));
  console.log(e);
  if (shots) await shown?.screenshot({ path: join(shots, 'failed.png') }).catch(() => {});
} finally {
  await browser.close();
  await app.close();
  outside.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failure(s)` : 'all good');
process.exit(failures.length ? 1 : 0);
