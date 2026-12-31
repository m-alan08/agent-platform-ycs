/**
 * How things move, in real Chrome against an ISOLATED server: what opens comes out of its button and
 * goes back, a message leaves the box and lands, a new chat turns into a chat, going to another one
 * never empties the page, a thread comes from the side, posts make room, and nothing moves for who
 * asks for less. Each check looks at every picture that was drawn. The dashboard must already run
 * (default http://127.0.0.1:3317). Usage: pnpm test:e2e:motion
 */
import { type Page, chromium } from 'playwright-core';
import { channelWorld } from '../channel-world';

const base = (process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317').replace(
  '127.0.0.1',
  'localhost',
);
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const w = await channelWorld({ allowedOrigins: [base] });
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
const open = async (token: string, path: string, more: { width?: number; less?: boolean } = {}) => {
  const context = await browser.newContext({
    viewport: { width: more.width ?? 1280, height: 800 },
    reducedMotion: more.less ? 'reduce' : 'no-preference',
  });
  await context.addInitScript('globalThis.__name = (f) => f');
  await context.addInitScript(
    ([apiUrl, t]) => localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token: t })),
    [w.s.url, token] as const,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return page;
};

interface Seen {
  t: number;
  top: number;
  left: number;
  width: number;
  height: number;
  opacity: number;
}
/** Where the first of `css` is, in every picture that is drawn. Null: it was not there. */
const watch = (page: Page, css: string) =>
  page.evaluate((selector) => {
    const all: Array<Seen | null> = [];
    const look = (t: number) => {
      const el = [...document.querySelectorAll<HTMLElement>(selector)].findLast((e) =>
        e.checkVisibility(),
      );
      const r = el?.getBoundingClientRect();
      all.push(
        r
          ? {
              ...{ t, top: r.top, left: r.left, width: r.width, height: r.height },
              opacity: Number(getComputedStyle(el!).opacity),
            }
          : null,
      );
      if (Object.is((window as { watched?: unknown }).watched, all)) requestAnimationFrame(look);
    };
    (window as { watched?: unknown }).watched = all;
    requestAnimationFrame(look);
  }, css);
const watched = (page: Page) =>
  page.evaluate(() => {
    const all = (window as { watched?: unknown }).watched as Array<Seen | null>;
    (window as { watched?: unknown }).watched = undefined;
    return all;
  });
/** Every place on the way, without those that repeat. */
const way = (all: Array<Seen | null>, of: 'top' | 'left' | 'width' | 'height') =>
  all.flatMap((x) => (x ? [x[of]] : [])).filter((x, i, xs) => !i || Math.abs(x - xs[i - 1]!) > 0.4);
/** It goes from one end to the other by many small steps, and turns nowhere on the way. */
const glides = (xs: number[], from: number) => {
  if (xs.length < 6) return false;
  const all = xs.at(-1)! - xs[0]!;
  const steps = xs.slice(1).map((x, i) => x - xs[i]!);
  return (
    Math.abs(all) >= from &&
    steps.every((d) => d * Math.sign(all) > -2) &&
    Math.max(...steps.map(Math.abs)) < Math.abs(all) * 0.6
  );
};
const show = (xs: number[]) => xs.map(Math.round).join(' ');

try {
  const maya = w.person('maya', { name: 'Maya', role: 'owner' });
  const sam = w.person('sam', { name: 'Sam' });
  const shop = await w.project(maya, 'shop', sam);
  const ai = await w.bot(maya, 'shop', { name: 'Claude' });
  const first = await w.chat(maya, ai, 'shop', 'Discount over $100');
  await w.answer(ai, { ok: { reply: 'Carts over $100 get 10% off now.' } });
  const second = await w.chat(maya, ai, 'shop', 'Faster search');
  await w.answer(ai, { ok: { reply: 'Search answers in 40 ms now.' } });
  const channel = await w.auto(maya, shop.id);
  const say = (body: string, more: object = {}) =>
    sam.api.post(channel.id, { as: sam.as, body, ...more });
  for (let i = 0; i < 24; i++) await say(`Post number ${i}`);
  const root = await say('Who takes the emails?');
  await say('I do.', { inReplyTo: root.id });
  const page = await open(maya.key(w.main), `/chats/${first.id}`);
  const box = page.getByPlaceholder('Reply');
  await page.getByText('10% off now').waitFor();
  const notice = page.getByRole('button', { name: 'Got it' });
  if (await notice.count()) await notice.click();
  await page.waitForTimeout(700);

  // --- a menu comes out of its button and goes back into it
  const model = page.getByRole('button', { name: /^Model/ });
  await watch(page, '.floats');
  await model.click();
  await page.getByRole('dialog', { name: 'Model' }).waitFor();
  await page.waitForTimeout(550);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  let seen = await watched(page);
  const menu = seen.flatMap((x) => (x ? [x] : []));
  check(menu.length > 0 && menu[0]!.opacity < 0.7, 'menu: it fades in');
  const widest = Math.max(...menu.map((x) => x.width));
  check(
    menu[0]!.width < widest * 0.97 && menu.at(-1)!.width < widest * 0.99,
    `menu: it grows and shrinks back (${show(way(seen, 'width'))})`,
  );
  check(seen.at(-1) === null, 'menu: then it is gone');
  await model.click();
  await page.waitForTimeout(60);
  await model.click();
  await page.waitForTimeout(40);
  await model.click();
  check(
    (await page.getByRole('dialog', { name: 'Model' }).count()) === 1,
    'menu: pressed three times quickly it is open',
  );
  await page.waitForTimeout(500);
  check(
    await page.evaluate(() => {
      const m = document.querySelector<HTMLElement>('.floats')!;
      return !m.inert && getComputedStyle(m).opacity === '1';
    }),
    'menu: and can be used',
  );
  await page.keyboard.press('Escape');

  // --- a message leaves the box and lands
  await box.fill('Does it count for gift cards too?');
  const from = (await box.boundingBox())!.y;
  await watch(page, '[data-testid=sending], #chat .group');
  await box.press('Enter');
  await page.waitForTimeout(900);
  seen = await watched(page);
  let path = way(seen, 'top');
  // The one before, far above, is the last of them until this one is there. This one goes 40 px a
  // frame, so its first picture can be that far from the box.
  path = path.slice(path.findIndex((y) => Math.abs(y - from) < 100));
  check(glides(path, 20), `message: from the box to its place (${show(path)})`);
  await w.answer(ai, { ok: { reply: 'No. Gift cards keep their full price.' } });
  await page.getByText('Gift cards keep').waitFor();

  // --- another chat: nothing is empty on the way there
  const side = page.getByRole('navigation', { name: 'Primary' });
  const other = side.getByRole('link', { name: 'Faster search' });
  await other.hover();
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const all: string[] = [];
    const look = () => {
      const main = document.getElementById('main')!;
      const chat = main.querySelector('#chat');
      const skeleton = [...main.querySelectorAll('[data-testid=skeleton]')].some(
        (s) => getComputedStyle(s).visibility !== 'hidden',
      );
      all.push(
        `${skeleton ? 'skeleton ' : ''}${chat ? '' : 'empty '}${main.querySelector('[data-composer]') ? '' : 'nobox '}${Number(getComputedStyle(main.firstElementChild!).opacity) < 1 ? 'faded' : ''}`.trim(),
      );
      if (Object.is((window as { looked?: unknown }).looked, all)) requestAnimationFrame(look);
    };
    (window as { looked?: unknown }).looked = all;
    requestAnimationFrame(look);
  });
  await other.click();
  await page.getByText('40 ms now').waitFor();
  await side.getByRole('link', { name: 'Discount over $100' }).click();
  await page.getByText('Gift cards keep').waitFor();
  await other.click();
  await page.getByText('40 ms now').waitFor();
  const states = await page.evaluate(() => {
    const all = (window as { looked?: unknown }).looked as string[];
    (window as { looked?: unknown }).looked = undefined;
    return [...new Set(all)];
  });
  check(
    states.every((x) => !x),
    `another chat: never empty, no skeleton, not faded (${states.filter(Boolean).join(', ') || 'none'})`,
  );

  // --- the mark in the sidebar goes along
  await watch(page, 'nav a[aria-current] > [aria-hidden]:first-child');
  await side.getByRole('link', { name: 'New chat' }).click();
  await page.getByLabel('Describe a task').waitFor();
  await page.waitForTimeout(600);
  path = way(await watched(page), 'top');
  // First it gives way under the press.
  path = path.slice(path.indexOf(Math.max(...path)));
  check(glides(path, 60), `sidebar: the mark goes to the next place (${show(path)})`);

  // --- a new chat: the box goes down, and the chat is there without a cut
  const task = page.getByLabel('Describe a task');
  await page.locator('button[aria-label="Send"]').waitFor();
  await task.fill('Explain the build');
  await page.waitForTimeout(300);
  await watch(page, '[data-composer]');
  await task.press('Enter');
  await page.waitForURL('**/chats/cht_*');
  await page.waitForTimeout(900);
  seen = await watched(page);
  path = way(seen, 'top');
  check(!seen.includes(null), 'new chat: the box is there all the time');
  check(glides(path, 200), `new chat: the box goes down (${show(path)})`);
  await w.answer(ai, { ok: { reply: 'It builds.' } });
  await page.getByText('It builds.').waitFor();

  // --- a channel: a post makes room, and not under the eyes of who reads older ones
  await page.getByRole('region', { name: 'Channels' }).getByRole('link', { name: /shop/ }).click();
  const feed = page.getByRole('log', { name: 'Messages' });
  await feed.getByText('Who takes the emails?').waitFor();
  // It begins at what is new.
  await feed.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(700);
  const line = `[data-id="${root.id}"]`;
  await watch(page, line);
  await say('A new one');
  await feed.getByText('A new one').waitFor();
  await page.waitForTimeout(800);
  path = way(await watched(page), 'top');
  check(glides(path, 30), `channel: the others make room (${show(path)})`);
  await feed.evaluate((el) => (el.scrollTop -= 200));
  await page.waitForTimeout(200);
  await watch(page, line);
  await say('One more');
  await page.getByRole('button', { name: 'New messages' }).waitFor();
  await page.waitForTimeout(400);
  path = way(await watched(page), 'top');
  check(path.length === 1, `channel: nothing moves for who reads older ones (${show(path)})`);

  // --- a thread comes from the side and goes back there
  const replies = feed.locator(line).getByRole('button', { name: '1 reply' });
  await watch(page, '[data-own-screen]');
  await replies.click();
  await page.getByRole('log', { name: 'Replies' }).getByText('I do.').waitFor();
  await page.waitForTimeout(700);
  const inn = way(await watched(page), 'left');
  check(glides(inn, 200), `thread: in from the side (${show(inn)})`);
  await watch(page, '.slides');
  await page.getByRole('button', { name: 'Close thread' }).click();
  await page.waitForTimeout(800);
  seen = await watched(page);
  const out = way(seen, 'left');
  check(
    await page.evaluate(() => document.activeElement?.hasAttribute('data-opens')),
    'thread: the focus is back at its line',
  );
  check(glides(out, 200) && seen.at(-1) === null, `thread: and back out (${show(out)})`);

  // --- what folds opens in height
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  const fold = page.locator('#main details:not([data-menu])').first();
  await fold.waitFor();
  await page.waitForTimeout(500);
  await watch(page, '#main details:not([data-menu])');
  const last = page.locator('#main details:not([data-menu])').last();
  await last.locator('summary').first().click();
  await page.waitForTimeout(800);
  path = way(await watched(page), 'height');
  check(glides(path, 20), `fold: opens in height (${show(path)})`);
  await page.context().close();

  // --- on a phone the menu and a thread follow the finger
  const phone = await browser.newContext({
    ...{ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true },
    colorScheme: 'light',
  });
  await phone.addInitScript('globalThis.__name = (f) => f');
  await phone.addInitScript(
    ([apiUrl, t]) => localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token: t })),
    [w.s.url, maya.key(w.main)] as const,
  );
  const hand = await phone.newPage();
  hand.setDefaultTimeout(15_000);
  hand.on('pageerror', (e) => errors.push(e.message));
  await hand.goto(`${base}/channels/${channel.id}`, { waitUntil: 'domcontentloaded' });
  const posts = hand.getByRole('log', { name: 'Messages' });
  await posts.getByText('One more').waitFor();
  await hand.waitForTimeout(500);
  const cdp = await phone.newCDPSession(hand);
  const touch = (type: string, x?: number, y = 300) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: x === undefined ? [] : [{ x, y }],
    });
  const pull = async (from: number, to: number, ms = 200) => {
    await touch('touchStart', from);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', from + ((to - from) * i) / 10);
      await hand.waitForTimeout(ms / 10);
    }
  };
  const left = (css: string) =>
    hand.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().left ?? null, css);
  await pull(60, 220);
  const half = await left('dialog.drawer');
  check(
    half !== null && half > -200 && half < -90,
    `phone: the menu is where the finger is (${half})`,
  );
  await hand.waitForTimeout(150);
  await touch('touchEnd');
  await hand.waitForTimeout(700);
  check((await left('dialog.drawer')) === 0, 'phone: and opens when it was heading there');
  await pull(260, 180);
  await hand.waitForTimeout(150);
  await touch('touchEnd');
  await hand.waitForTimeout(700);
  check((await left('dialog.drawer')) === 0, 'phone: a short pull does not close it');
  await pull(260, 60);
  await touch('touchEnd');
  await hand.waitForTimeout(700);
  check((await hand.locator('dialog.drawer[open]').count()) === 0, 'phone: a long one does');
  await posts.locator(line).getByRole('button', { name: '1 reply' }).tap();
  await hand.getByRole('log', { name: 'Replies' }).getByText('I do.').waitFor();
  await hand.waitForTimeout(700);
  await pull(80, 200);
  const pulled = await left('[data-own-screen]');
  const behind = await posts.evaluate((el) => getComputedStyle(el).visibility);
  check(
    pulled !== null && pulled > 60 && behind === 'visible',
    `phone: the thread follows, and the channel is behind it (${pulled}, ${behind})`,
  );
  await hand.waitForTimeout(150);
  await touch('touchEnd');
  await hand.waitForTimeout(700);
  check((await left('[data-own-screen]')) === 0, 'phone: let go early it stays');
  await pull(80, 330);
  await touch('touchEnd');
  await hand.waitForTimeout(900);
  check(
    (await hand.locator('[data-own-screen]').count()) === 0 && !hand.url().includes('thread='),
    'phone: pulled away it is closed',
  );
  // Asked for again while it still leaves.
  await posts.locator(line).getByRole('button', { name: '1 reply' }).tap();
  await hand.waitForTimeout(700);
  await pull(80, 330);
  await touch('touchEnd');
  await hand.waitForFunction(() => !location.search.includes('thread='));
  await posts
    .locator(line)
    .getByRole('button', { name: '1 reply' })
    .evaluate((b: HTMLElement) => b.click());
  await hand.waitForTimeout(900);
  check((await left('[data-own-screen]')) === 0, 'phone: asked for again at once it comes back');
  await hand.goBack();
  await hand.waitForTimeout(700);
  // A flick is not a wish for the menu.
  await touch('touchStart', 60);
  await touch('touchMove', 75);
  await touch('touchMove', 80);
  await hand.waitForTimeout(120);
  await touch('touchEnd');
  await hand.waitForTimeout(800);
  check(
    (await hand.locator('dialog.drawer[open]').count()) === 0,
    'phone: a very short pull opens no menu',
  );

  // --- the colours are those of the computer until somebody chooses
  const dark = () => hand.evaluate(() => document.documentElement.classList.contains('dark'));
  const day = await dark();
  await hand.emulateMedia({ colorScheme: 'dark' });
  const night = await hand
    .waitForFunction(() => document.documentElement.classList.contains('dark'), null, {
      timeout: 2000,
    })
    .then(
      () => true,
      () => false,
    );
  check(!day && night, `theme: as the computer, also when that changes (${day}, ${night})`);
  await phone.close();

  // --- a slow computer, an old browser, a long message, much at once: the end is always right
  const slow = await open(maya.key(w.main), `/channels/${channel.id}`);
  const all = slow.getByRole('log', { name: 'Messages' });
  await all.getByText('One more').waitFor();
  await slow.waitForTimeout(500);
  await slow.context().setOffline(true);
  await slow.waitForTimeout(300);
  for (let i = 0; i < 8; i++) await say(`While away ${i}`);
  await watch(slow, line);
  await slow.context().setOffline(false);
  await all.getByText('While away 7').waitFor({ timeout: 40_000 });
  await slow.waitForTimeout(600);
  path = way(await watched(slow), 'top');
  check(path.length <= 2, `many at once: nothing slides (${show(path)})`);
  await (
    await slow.context().newCDPSession(slow)
  ).send('Emulation.setCPUThrottlingRate', {
    rate: 4,
  });
  const names = ['Faster search', 'Discount over', 'Faster search', 'Discount over'];
  for (const name of names)
    await slow
      .getByRole('link', { name: new RegExp(name) })
      .first()
      // Not by force: that aims at where the row was, and rows slide.
      .click();
  await slow.waitForURL(`**/chats/${first.id}`);
  const long = slow.getByPlaceholder('Reply');
  await long.fill(`Long\n${'and longer\n'.repeat(80)}the end`);
  await long.press('Enter');
  // Left in the middle of the way, and back again.
  await slow
    .getByRole('link', { name: /Faster search/ })
    .first()
    .click();
  await slow
    .getByRole('link', { name: /Discount over/ })
    .first()
    .click();
  await slow.waitForTimeout(1500);
  const stuck = await slow.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('#chat *')].filter(
        (e) =>
          e.getAnimations().some((x) => x.playState === 'running' && !('animationName' in x)) ||
          /matrix/.test(getComputedStyle(e).transform),
      ).length,
  );
  check(stuck === 0, `slow, long, left halfway: all is where it belongs (${stuck})`);
  await slow.context().close();
  const plain = await open(maya.key(w.main), '/download');
  await plain.addInitScript(() => {
    CSS.supports = () => false;
  });
  // As a browser reads the styles that knows neither of the three.
  await plain.route(/\.css/, async (r) => {
    const answer = await r.fetch();
    const css = (await answer.text())
      .replaceAll('@starting-style', '@unknown-style')
      .replaceAll('::details-content', '::unknown-content')
      .replace(/linear\([^)]*%[^)]*\)/g, 'unknown()');
    await r.fulfill({ response: answer, body: css });
  });
  await plain.goto(`${base}/channels/${channel.id}`, { waitUntil: 'domcontentloaded' });
  const old = plain.getByRole('log', { name: 'Messages' });
  await old.locator(line).getByRole('button', { name: '1 reply' }).click();
  await plain.waitForTimeout(700);
  const shownThread = await plain.evaluate(() => {
    const t = document.querySelector('[data-own-screen]')!;
    return getComputedStyle(t).opacity === '1' && t.getBoundingClientRect().right <= innerWidth;
  });
  await plain.getByRole('button', { name: 'Close thread' }).click();
  await plain.waitForTimeout(700);
  check(
    shownThread && (await plain.locator('[data-own-screen]').count()) === 0,
    'an older browser: a thread opens and closes',
  );
  await plain.context().close();

  // --- for who asks for less, everything is there at once
  const less = await open(maya.key(w.main), `/channels/${channel.id}`, { less: true });
  const quiet = less.getByRole('log', { name: 'Messages' });
  await quiet.getByText('One more').waitFor();
  await less.waitForTimeout(500);
  await watch(less, '[data-own-screen]');
  await quiet.locator(line).getByRole('button', { name: '1 reply' }).click();
  await less.getByRole('log', { name: 'Replies' }).getByText('I do.').waitFor();
  await less.waitForTimeout(300);
  path = way(await watched(less), 'left');
  check(path.length === 1, `less motion: the thread is just there (${show(path)})`);
  await less.getByRole('button', { name: 'Close thread' }).click();
  await less.waitForTimeout(80);
  check((await less.locator('[data-own-screen]').count()) === 0, 'less motion: and just gone');
  await less.goto(base + `/chats/${second.id}`, { waitUntil: 'domcontentloaded' });
  const reply = less.getByPlaceholder('Reply');
  await reply.fill('And on a phone?');
  await less.waitForTimeout(300);
  await reply.press('Enter');
  await less.waitForTimeout(100);
  const running = await less.evaluate(
    () => document.getAnimations().filter((a) => a.playState === 'running').length,
  );
  check(running === 0, `less motion: nothing moves when a message is sent (${running})`);

  // --- the faces on the start page: they answer the person, and work only while the AI does
  await w.answer(ai);
  const start = await open(maya.key(w.main), '/');
  const calm = await open(maya.key(w.main), '/', { less: true });
  const atWork = (p: Page) =>
    p.evaluate(
      () =>
        document
          .getAnimations()
          .filter((a) => (a as CSSAnimation).animationName === 'face-work')
          .filter((a) => ((a.effect as KeyframeEffect).target as Element).closest('#main')).length,
    );
  const faces = (p: Page, name: string) => p.getByRole('main').getByRole('img', { name });
  /** Where the first face looks, once its eyes are there. */
  const looks = async (p: Page) => {
    await p.waitForTimeout(350);
    return p.evaluate(() => {
      const m = new DOMMatrix(
        getComputedStyle(document.querySelector('#main .face-look')!).transform,
      );
      return { x: m.e, y: m.f };
    });
  };
  /** How many of our own movements a face of `p` makes while `act` is done. */
  const hops = async (p: Page, act: () => Promise<unknown>) => {
    await p.evaluate(() => {
      const w = window as { hops?: number; own?: number };
      if (w.hops === undefined) {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...a) {
          const { id } = (a[1] ?? {}) as KeyframeAnimationOptions;
          if (id === 'hop') w.hops!++;
          if (id === 'hop-own') w.own = (w.own ?? 0) + 1;
          return animate.apply(this, a);
        };
      }
      w.hops = 0;
    });
    await act();
    await p.waitForTimeout(100);
    return p.evaluate(() => (window as { hops?: number }).hops!);
  };
  await faces(start, 'Claude ready').waitFor();
  await faces(calm, 'Claude ready').waitFor();
  const heading = start.getByRole('heading', { name: 'What are we building?' });
  const stood = (await heading.boundingBox())!.y;
  check((await atWork(start)) === 0, 'faces: one that is ready does not look busy');
  await start.mouse.move(1200, 60);
  const toRight = await looks(start);
  await start.mouse.move(300, 760);
  const toLeft = await looks(start);
  check(
    toRight.x > 1 && toRight.y < 0 && toLeft.x < -1 && toLeft.y > 1,
    `faces: they look where the pointer is (${JSON.stringify([toRight, toLeft])})`,
  );
  const ask = start.getByPlaceholder('Describe a task');
  await start.mouse.move(1200, 60);
  await ask.pressSequentially('Hi');
  const typed = await looks(start);
  check(typed.y > 0.5 && typed.x < 0, `faces: and at what is typed (${JSON.stringify(typed)})`);
  await ask.fill('');
  const face = start.locator('#main .face').first();
  const mood = (p: Page) => p.locator('#main .face').first().getAttribute('data-mood');
  await ask.pressSequentially('Hm');
  check((await mood(start)) === 'curious', 'faces: while somebody types they read along');
  await ask.fill('');
  check((await hops(start, () => face.hover())) === 1, 'faces: pointed at, it hops');
  check((await mood(start)) === 'glad', 'faces: and is glad');
  await start.waitForTimeout(500);
  check((await hops(start, () => face.click())) === 1, 'faces: pressed, it hops');
  check((await mood(start)) === 'wow', 'faces: and is surprised');
  await face.click({ clickCount: 4, delay: 30 });
  check((await mood(start)) === 'dizzy', 'faces: pressed again and again it gets dizzy');
  await start.mouse.move(1200, 60);
  await hops(calm, () => Promise.resolve());
  const own = (p: Page) => p.evaluate(() => (window as { own?: number }).own ?? 0);
  // Each second or third time it is a hop, else it blinks: so long without one is one in millions.
  await start.waitForFunction(() => (window as { own?: number }).own, undefined, {
    timeout: 45_000,
  });
  check(
    (await own(calm)) === 0,
    'faces: now and then one hops by itself, but not for who asks for less',
  );
  await calm.mouse.move(1200, 60);
  const ahead = await looks(calm);
  check(
    ahead.x === 0 &&
      ahead.y === 0 &&
      (await hops(calm, () => calm.locator('#main .face').first().click())) === 0,
    'faces: for who asks for less they stay as they are',
  );
  const third = await w.chat(maya, ai, 'shop', 'Slow one');
  const answered = w.answer(ai, { hangMs: 4000 }, { ok: { reply: `Yes, ${third.title}.` } });
  await faces(start, 'Claude working').waitFor();
  check((await mood(start)) === 'focused', 'faces: at work, it concentrates');
  check((await atWork(start)) === 3, 'faces: at work, its two eyes and its mouth move');
  await faces(calm, 'Claude working').waitFor();
  check((await atWork(calm)) === 0, 'faces: for who asks for less only the words tell it');
  const glad = await hops(start, async () => {
    await answered;
    await faces(start, 'Claude ready').waitFor();
  });
  check(glad === 1 && (await atWork(start)) === 0, `faces: it has answered: one hop (${glad})`);
  check((await heading.boundingBox())!.y === stood, 'faces: and nothing beside them has moved');
  await start.route('**/chats', (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Not now' } } })
      : r.fallback(),
  );
  await ask.fill('Refused');
  await ask.press('Enter');
  await start.getByText('Not now').first().waitFor();
  check((await mood(start)) === 'sorry', 'faces: a message that is refused makes them sorry');
  await start.waitForTimeout(700);
  check(
    (await faces(start, 'Claude ready').isVisible()) &&
      Math.abs((await heading.boundingBox())!.y - stood) < 40 &&
      (await start.locator('[data-worlds]').evaluate((e) => getComputedStyle(e).opacity)) !== '0',
    'faces: after a refusal the start page is as before',
  );
  // --- the worlds turn towards the pointer, and then no picture is drawn any more
  const draws = async (act: () => Promise<unknown>) => {
    await start.evaluate(() => {
      const w = window as { draws?: number };
      if (w.draws === undefined) {
        const clear = CanvasRenderingContext2D.prototype.clearRect;
        CanvasRenderingContext2D.prototype.clearRect = function (...a) {
          w.draws!++;
          clear.apply(this, a);
        };
      }
      w.draws = 0;
    });
    await act();
    return start.evaluate(() => (window as { draws?: number }).draws!);
  };
  const turned = await draws(async () => {
    await start.mouse.move(400, 700, { steps: 5 });
    await start.waitForTimeout(400);
  });
  await start.waitForTimeout(2500);
  const rested = await draws(() => start.waitForTimeout(600));
  check(turned > 5 && rested === 0, `worlds: they turn, and then rest (${turned}, ${rested})`);

  // --- everybody sees the AIs as they chose
  await start.goto(`${base}/settings`);
  await start.getByRole('button', { name: 'Change look: Claude' }).click();
  await start
    .getByRole('group', { name: 'Color: Claude' })
    .getByRole('button', { name: 'Green' })
    .click();
  await start
    .getByRole('group', { name: 'Icon: Claude' })
    .getByRole('button', { name: 'Cat' })
    .click();
  await start.goto(`${base}/`);
  await faces(start, 'Claude ready').waitFor();
  const hue = (p: Page) => p.locator('#main .face').first().getAttribute('data-hue');
  check((await hue(start)) === 'green', 'looks: Claude is green for who chose that');
  check(
    (await start.getByRole('region', { name: 'Team' }).locator('.face[data-hue=green]').count()) >
      0,
    'looks: in the sidebar too',
  );
  check((await hue(calm)) === 'orange', 'looks: and orange, as usual, in another browser');

  await start.setViewportSize({ width: 360, height: 460 });
  check(
    !(await start.locator('[data-worlds]').isVisible()) &&
      !(await start.getByRole('main').locator('[data-face]').first().isVisible()) &&
      (await start.getByPlaceholder('Describe a task').isVisible()),
    'faces: in a low window the message box comes first',
  );
  check(!errors.length, `no errors on the page (${errors.join('; ')})`);
} finally {
  await browser.close();
  await w.close();
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nAll motion checks passed');
process.exit(0);
