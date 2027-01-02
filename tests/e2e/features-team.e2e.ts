/**
 * What people do with each other since 1.32.0 and 1.35.0, in real Chrome: an owner and two members,
 * each in a browser of their own, against an ISOLATED server with sign-in, a stand-in for GitHub with
 * a real git server, and workers whose AI is a stand-in. Handing work over with a preview, letting a
 * teammate into one chat, "who knows" a path, the owner's rules and yes, the limits and the week,
 * the page on a phone with and without push keys, Slack, and notices of what waits.
 * The dashboard must already run (default http://127.0.0.1:3317; YCS_DASHBOARD_URL).
 * Usage: pnpm test:e2e:features-team. YCS_E2E_SHOTS=<folder> keeps screenshots of every screen at
 * 1280x800 and 390x844.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, type Locator, type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import type { Post } from '../../packages/backend/src/services/outbound';
import { newVapidKeys } from '../../packages/backend/src/services/web-push';
import { signIn, startFakeGithub } from '../../packages/backend/test/fake-github';
import { YcsClient } from '../../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { newId } from '../../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src/index';

type Step = NonNullable<ConstructorParameters<typeof SimulatedExecutor>[0]>[number];

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-features-team-'));
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
// The server and the workers say what they do; only the checks are of interest here.
for (const m of ['warn', 'error'] as const) {
  const said = console[m].bind(console);
  console[m] = (...a: unknown[]) => {
    if (process.env.YCS_E2E_LOUD || !/^\[|worker|run /i.test(String(a[0]))) said(...a);
  };
}

// --- the server: sign-in with GitHub, push keys, and a stand-in where it would write to Slack

const gh = await startFakeGithub();
/** Everything the server sent out of the house: to Slack and to push services. */
const posted: Array<{ url: string; body: string }> = [];
const post: Post = (url, init) => {
  posted.push({ url, body: String(init.body) });
  return Promise.resolve({ status: 200 });
};
const listen = async (app: ReturnType<typeof createApp>) => {
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
};
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  managedRuns: 'on',
  ...gh.options(base),
  push: { ...newVapidKeys(), subject: 'mailto:e2e@example.test' },
  post,
  waitingSettleMs: 50,
});
const origin = await listen(app);
const api = `${origin}/v1`;
/** The same, without keys for push messages: nothing there may offer them. */
const plain = createApp({
  dbPath: join(dir, 'plain.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  auth: 'required',
  managedRuns: 'on',
});
const plainApi = `${await listen(plain)}/v1`;

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const who = (cwd: string) => {
  g(cwd, 'config', 'user.name', 'Test Owner');
  g(cwd, 'config', 'user.email', 'owner@example.test');
};

for (const [login, name] of [
  ['adam', 'Adam'],
  ['maya', 'Maya'],
  ['bob', 'Bob'],
  ['cara', 'Cara'],
])
  gh.account(login!, name);
const repo = gh.repo('acme/shop', { adam: 'admin' });
gh.install(repo.owner).rights.issues = 'read';
gh.serve(repo, join(dir, 'github.git'));
{
  const seed = join(dir, 'seed');
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  who(seed);
  for (const [path, text] of [
    ['a.txt', 'one\n'],
    ['src/cart.ts', 'export const total = 0;\n'],
    ['billing/plan.ts', 'export const plan = "free";\n'],
  ]) {
    mkdirSync(join(seed, path!, '..'), { recursive: true });
    writeFileSync(join(seed, path!), text!);
  }
  g(seed, 'add', '-A');
  g(seed, 'commit', '-q', '-m', 'initial');
  g(seed, 'push', '-q', repo.dir!, 'main');
}

async function person(token: string) {
  const me = new YcsClient({ baseUrl: api, token });
  const developer = (await me.me()).developer!;
  return {
    me,
    developer,
    token,
    id: developer.id,
    as: { kind: 'human' as const, id: developer.id },
  };
}
type Person = Awaited<ReturnType<typeof person>>;
const first = await signIn(origin, 'adam');
const adam = await person(
  (await new YcsClient({ baseUrl: api, token: first.setupToken! }).connectRepo({ repoId: repo.id }))
    .token!,
);
const project = (await adam.me.listProjects())[0]!.id;
const joins = async (login: string) => {
  gh.allow(repo, login, 'push');
  return person((await signIn(origin, login)).token!);
};
const maya = await joins('maya');
const bob = await joins('bob');
/** In the project like the others, and part of nothing that happens here. */
const cara = await joins('cara');

/** A computer with its own clone, and one AI of this person on it. */
const computer = async (name: string, by: Person, provider: string, displayName: string) => {
  const clone = join(dir, name);
  execFileSync('git', ['clone', '-q', repo.dir!, clone], { stdio: 'ignore' });
  who(clone);
  g(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git');
  const r = await by.me.register({
    agent: {
      ...{ agentKey: name, provider, displayName, origin: 'test_client' },
      capabilities: ['managed_runs'],
    },
    developer: { handle: by.developer.handle, displayName: by.developer.displayName },
    session: { project, repository: 'shop', providerSessionRef: name },
  } as Parameters<typeof by.me.register>[0]);
  const client = new YcsClient({ baseUrl: api, token: r.credential?.token ?? by.token });
  /** Its worker does what waits for it, each answer as the next step says. */
  const work = async (...steps: Step[]) => {
    const list = join(dir, `${name}.json`);
    setRepoAllowlistFile(list);
    if (!existsSync(list)) await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
    const ex = new SimulatedExecutor(steps.length ? steps : [{ ok: { reply: 'Done.' } }]);
    await runWorker({
      ...{ client, agentId: r.agent.id, workerId: name, executor: ex },
      workRoot: join(dir, `${name}-runs`),
      worktreeRoot: join(dir, `${name}-trees`),
      leaseSeconds: 60,
      exitWhenIdle: true,
      log: () => {},
    });
    return ex;
  };
  return { id: r.agent.id, by, client, work };
};
type Computer = Awaited<ReturnType<typeof computer>>;
const write = (path: string, reply = 'Done.'): Step => ({
  ok: { reply, writeFile: { path, content: `// ${reply}\n` } },
});
const chatOf = async (ai: Computer, text: string, ...steps: Step[]) => {
  const { chat } = await ai.by.me.startChat({
    ...{ project, repository: 'shop', as: ai.by.as, agentId: ai.id, text },
  });
  await ai.work(...steps);
  return chat.id;
};

// --- the browsers

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
interface Opens {
  path?: string;
  phone?: boolean;
  /** The browser lets the page show notices, and what it showed is kept in `__told`. */
  notices?: boolean;
  apiUrl?: string;
}
const open = async (token: string, o: Opens = {}) => {
  const context = await browser.newContext({
    viewport: o.phone ? PHONE : WIDE,
    ...(o.phone ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
    locale: 'en-GB',
    ...(o.notices ? { permissions: ['notifications'] } : {}),
  });
  // tsx names the functions that are sent to the page with a helper of its own.
  await context.addInitScript('globalThis.__name = (f) => f');
  await context.addInitScript(
    ([apiUrl, t]) => {
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token: t }));
      localStorage.setItem('ycs.theme', 'light');
    },
    [o.apiUrl ?? api, token],
  );
  if (o.notices)
    await context.addInitScript(() => {
      const Real = window.Notification;
      const told: Array<{ title: string; body: string }> = [];
      (window as unknown as { __told: typeof told }).__told = told;
      class Kept extends Real {
        constructor(title: string, options?: NotificationOptions) {
          super(title, options);
          told.push({ title, body: options?.body ?? '' });
        }
      }
      window.Notification = Kept;
    });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(`${new URL(page.url()).pathname}: ${e.message}`));
  page.on('console', (m) => {
    // A refusal that the page asked for on purpose is the server's answer, not a fault of the page.
    // Nor is what this Chrome says of itself: a test's browser is a private window, which has no push.
    if (m.type() === 'error' && !/Failed to load resource|Push API in incognito/.test(m.text()))
      errors.push(`${new URL(page.url()).pathname}: ${m.text()}`);
  });
  await page.goto(base + (o.path ?? '/'), { waitUntil: 'domcontentloaded' });
  return (shown = page);
};
const go = async (page: Page, path: string) => {
  shown = page;
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
};
/** Nothing wider than the screen, at both sizes, and a picture of each. */
const look = async (page: Page, name: string, sizes = [WIDE, PHONE]) => {
  const before = page.viewportSize()!;
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    const over = await page.evaluate(() => {
      const wide = [...document.querySelectorAll<HTMLElement>('#main *, dialog[open] *')].filter(
        (e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.right > innerWidth + 1 && !e.closest('pre,.sr-only,[inert]');
        },
      );
      // `truncate` and `whitespace-nowrap` on a paragraph or a heading once wrapped all the same.
      const wraps = [
        ...document.querySelectorAll<HTMLElement>('.truncate, .whitespace-nowrap'),
      ].find((e) => getComputedStyle(e).whiteSpace !== 'nowrap');
      return {
        wraps: wraps ? `<${wraps.tagName.toLowerCase()}> ${wraps.textContent?.slice(0, 60)}` : null,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        first: wide[0]?.outerHTML.slice(0, 160) ?? null,
      };
    });
    check(
      !over.wraps,
      `${name}, ${size.width} px: what is cut to one line stays on one line${over.wraps ? ` (${over.wraps})` : ''}`,
    );
    check(
      over.page <= 0 && !over.first,
      `${name}, ${size.width} px: nothing wider than the screen${over.first ? ` (${over.first})` : ''}`,
    );
    if (shots) await page.screenshot({ path: join(shots, `${name}-${size.width}.png`) });
  }
  await page.setViewportSize(before);
  // The page follows the window: what is only for a phone goes again.
  if (before.width >= 768) await page.locator('[data-phone-needs]').waitFor({ state: 'detached' });
};
const titleMenu = async (page: Page, title: string | RegExp, item: string) => {
  await page.locator('header').getByRole('button', { name: title }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
/** A part of a page that opens on a click of its name. */
const fold = (page: Page | Locator, name: string) =>
  page.locator('summary').filter({ hasText: name });
const needs = (page: Page) => page.getByRole('region', { name: 'Needs you' });
const texts = async (page: Page) => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
/** A ring of its own where the keyboard stands: the browser's, or a border that changes. */
const ringed = (page: Page) =>
  page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return false;
    const s = getComputedStyle(e);
    return (
      (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) ||
      s.boxShadow !== 'none' ||
      e.matches(':focus-visible')
    );
  });
const refused = (what: Promise<unknown>) =>
  what.then(
    () => 0,
    (e: { status?: number }) => e.status ?? -1,
  );
const SECRET = 'Her secret plan: sell the shop in May.';
const contexts: BrowserContext[] = [];

try {
  const hers = await computer('hers', maya, 'claude-code', 'Claude');
  const gpt = await computer('hers-gpt', maya, 'codex', 'ChatGPT');
  const his = await computer('his', bob, 'claude-code', 'Claude');
  const mac = await computer('mac', adam, 'claude-code', 'Claude');
  void mac;

  // Maya's AI changed the cart and pushed it; what she wrote there is hers alone.
  const cart = await chatOf(hers, `Tidy the cart\n${SECRET}`, write('src/cart.ts', 'Tidied.'));
  const total = await chatOf(his, 'Show the total');

  const mayas = await open(maya.token, { path: `/chats/${cart}` });
  const bobs = await open(bob.token, { notices: true });
  const adams = await open(adam.token, { path: '/team' });
  contexts.push(mayas.context(), bobs.context(), adams.context());
  await mayas.locator('#chat').getByText('Tidied.').first().waitFor();

  // ------------------------------------------------------------------ 8 (first half): notices
  // Bob lets the page tell him, once, by the button beside what needs him.
  await bobs
    .getByRole('region', { name: 'Yours' })
    .getByRole('link', { name: 'Show the total' })
    .waitFor();
  const toldTo = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { __told: Array<{ title: string; body: string }> }).__told,
    );
  const away = (page: Page, hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);

  // ------------------------------------------------------------------ 1: handing over
  await titleMenu(mayas, /Tidy the cart/, 'Hand over');
  const give = mayas.getByRole('dialog', { name: 'Hand over' });
  const goes = give.getByLabel('The end of this chat');
  await goes.waitFor();
  const preview = give.getByRole('region', { name: 'What they get' });
  check(
    (await goes.inputValue()).includes(SECRET) && (await goes.inputValue()).includes('Tidied.'),
    'hand over: its person sees what would go along before it goes',
  );
  check(
    /Tidy the cart/.test(await preview.innerText()) && /agentycs\//.test(await preview.innerText()),
    'hand over: the preview names the chat and its branch on GitHub',
  );
  check(
    (await give.getByRole('button', { name: 'Maya', exact: true }).count()) === 0 &&
      (await give.getByRole('button', { name: 'Bob', exact: true }).count()) === 1,
    'hand over: to a teammate, not to oneself',
  );
  await look(mayas, 'handover-preview');
  await goes.fill('The cart is tidied. Rounding is not done.');
  await give.getByLabel('What is left to do').fill('Only the rounding is left.');
  await give.getByLabel('Tried, did not work').fill('Math.round on cents.');
  await give.getByLabel('What is left to do').press('Tab');
  check(await ringed(mayas), 'hand over: the keyboard shows where it stands');
  // Bob looks elsewhere while it comes.
  await bobs.evaluate(() => localStorage.setItem('ycs.notices', '1'));
  await away(bobs, true);
  await give.getByRole('button', { name: 'Bob', exact: true }).click();
  await give.waitFor({ state: 'detached' });
  const receipt = mayas.locator('header').getByRole('status');
  await receipt.getByText('Waiting on Bob').waitFor();
  check(true, 'hand over: the receipt under the chat’s name says whom it waits on');
  const takeBack = mayas.locator('header').getByRole('button', { name: 'Take back' });
  check((await takeBack.count()) === 1, 'hand over: it can be taken back while nobody took it');
  {
    const inHeader = async () => {
      const [line, head] = [
        await receipt.locator('xpath=..').boundingBox(),
        await mayas.locator('header').first().boundingBox(),
      ];
      return !!line && !!head && line.height < 24 && line.y + line.height <= head.y + head.height;
    };
    check(await inHeader(), 'hand over: the receipt is one line, inside the bar of the chat');
    await mayas.setViewportSize(PHONE);
    check(await inHeader(), 'hand over: and so it is on a phone');
    await mayas.setViewportSize(WIDE);
  }
  await look(mayas, 'handover-receipt');

  const waitsBob = needs(bobs).getByText('Maya hands over');
  await waitsBob.waitFor();
  const row = needs(bobs).locator('[data-need]').filter({ hasText: 'Maya hands over' });
  check(
    /Tidy the cart: Only the rounding is left\./.test(await row.innerText()),
    'hand over: the teammate reads the title and what is left, in "Needs you"',
  );
  check(
    !(await texts(bobs)).includes('secret plan'),
    'privacy: nothing of the chat’s text is on the teammate’s page before they take it',
  );
  // 8: the notice of the system, while the window is not looked at.
  await bobs.waitForFunction(
    () => (window as unknown as { __told: unknown[] }).__told.length > 0,
    undefined,
    { timeout: 8000 },
  );
  const told = await toldTo(bobs);
  check(
    told.length === 1 && told[0]!.title === 'Maya hands over' && told[0]!.body === 'Tidy the cart',
    `notices: one for the handover, with the row's own words (${JSON.stringify(told)})`,
  );
  check(
    !JSON.stringify(told).includes('secret') && !JSON.stringify(told).includes('rounding'),
    'notices: nothing of a chat’s text is in it',
  );
  await away(bobs, false);
  await look(bobs, 'needs-you-handover');

  // The row in her own list says whom it waits on.
  await go(mayas, '/');
  const yours = mayas.getByRole('region', { name: 'Yours' });
  // It is the teammate's turn: it stands behind a fold of its own, which says how many there are.
  await yours.getByRole('button', { name: 'Waiting on others 1' }).click();
  await yours.getByText('Waiting on Bob').waitFor();
  check(
    (await yours.getByRole('link', { name: /Tidy the cart/ }).innerText()).includes(
      'Waiting on Bob',
    ),
    'hand over: the row of the chat says "Waiting on Bob"',
  );
  await look(mayas, 'handover-row', [WIDE]);

  // Taken back: it waits for nobody, and the teammate's row is gone by itself.
  await go(mayas, `/chats/${cart}`);
  await mayas.locator('header').getByRole('button', { name: 'Take back' }).click();
  await mayas.locator('header').getByText('Waiting on Bob').waitFor({ state: 'detached' });
  await waitsBob.waitFor({ state: 'detached' });
  check(true, 'take back: the receipt goes, and so does the teammate’s row, without a reload');
  check(
    (await refused(bob.me.getChat(cart))) === 404 || (await refused(bob.me.getChat(cart))) === 403,
    'take back: the chat stayed closed to the teammate all along',
  );
  await go(mayas, '/');
  await mayas
    .getByRole('region', { name: 'Yours' })
    .getByRole('link', { name: /Tidy the cart/ })
    .waitFor();
  check(
    (await mayas
      .getByRole('region', { name: 'Yours' })
      .getByText(/Waiting on/)
      .count()) === 0,
    'take back: the row is among her own again, and waits on nobody',
  );

  // Given again and taken: the teammate goes on with what she chose to send, and nothing else.
  await go(mayas, `/chats/${cart}`);
  await titleMenu(mayas, /Tidy the cart/, 'Hand over');
  await goes.waitFor();
  check(
    (await goes.inputValue()).includes(SECRET),
    'hand over: opened again, the preview is whole again',
  );
  await goes.fill('The cart is tidied. Rounding is not done.');
  await give.getByRole('button', { name: 'Bob', exact: true }).click();
  await receipt.getByText('Waiting on Bob').waitFor();
  await needs(bobs).getByRole('button', { name: 'Take' }).click();
  await bobs.waitForURL('**/chats/cht_*');
  await bobs
    .locator('#chat')
    .getByText(/Rounding is not done/)
    .first()
    .waitFor();
  check(!bobs.url().endsWith(cart), 'take: the teammate goes on in a chat of their own');
  check(
    !(await texts(bobs)).includes('secret plan'),
    'privacy: what its person took out of the end of the chat never reaches the teammate',
  );
  await receipt.getByText('Bob took it').waitFor();
  check(
    (await mayas.locator('header').getByRole('button', { name: 'Take back' }).count()) === 0,
    'hand over: once taken the receipt says so, and there is nothing to take back',
  );
  await look(bobs, 'handover-taken');
  await his.work({ ok: { reply: 'I go on with the rounding.' } });

  // ------------------------------------------------------------------ 2: let into one chat
  const FALCON = 'The code name is Falcon.';
  const launch = await chatOf(hers, `Plan the launch\n${FALCON}`, { ok: { reply: 'In June.' } });
  const other = await chatOf(hers, 'Count the stock\nNobody else reads this: 42 crates.');
  void other;
  await go(bobs, '/');
  await bobs.getByRole('region', { name: 'Yours' }).getByRole('link').first().waitFor();
  check(
    (await bobs.getByRole('region', { name: 'Shared with you' }).count()) === 0,
    'let in: nothing is shared with a teammate who was let into nothing',
  );
  await go(mayas, `/chats/${launch}`);
  await titleMenu(mayas, /Plan the launch/, 'Let in');
  const letIn = mayas.getByRole('dialog', { name: 'Let in' });
  await letIn.getByRole('button', { name: 'Bob', exact: true }).waitFor();
  check(
    (await letIn
      .getByRole('button', { name: 'Read', exact: true })
      .getAttribute('aria-pressed')) === 'true' &&
      /They see this chat, and nothing else\./.test(await letIn.innerText()),
    'let in: to read is what is offered first, and it says what they see',
  );
  check(
    (await letIn.getByRole('button', { name: 'Maya', exact: true }).count()) === 0,
    'let in: not oneself',
  );
  await look(mayas, 'let-in');
  await letIn.getByRole('button', { name: 'Bob', exact: true }).click();
  await letIn.waitFor({ state: 'detached' });
  await mayas.locator('header').getByText('Bob can read', { exact: true }).waitFor();
  check(true, 'let in: under the chat’s name it says who can read');
  await mayas.getByText('You, Bob and the founder can read this chat.').waitFor();
  check(
    (await mayas.getByText(/^Only you/).count()) === 0,
    'let in: the line under the box names the teammate, and no longer says "only you"',
  );

  const sharedWith = bobs.getByRole('region', { name: 'Shared with you' });
  await sharedWith.getByRole('link', { name: /Plan the launch/ }).waitFor();
  check(true, 'let in: the teammate’s list shows the chat, without a reload');
  await sharedWith.getByRole('link', { name: /Plan the launch/ }).click();
  await bobs.locator('#chat').getByText('In June.').first().waitFor();
  await bobs.getByText('Only Maya can write here.').waitFor();
  check(
    (await bobs.getByRole('textbox', { name: 'Reply' }).count()) === 0 &&
      (await bobs.locator('[data-composer]').count()) === 0,
    'let in to read: the teammate reads, and has no box to write in',
  );
  check(
    (await refused(bob.me.sendToChat(launch, { as: bob.as, text: 'Let me in' }))) >= 400,
    'let in to read: the server refuses their message too',
  );
  {
    await bobs
      .locator('header')
      .getByRole('button', { name: /Plan the launch/ })
      .click();
    const items = await bobs
      .getByRole('menu', { name: 'Chat' })
      .getByRole('menuitem')
      .allInnerTexts();
    check(
      items.join() === 'Leave',
      `let in: the teammate can leave, and neither rename, delete nor hand it on (${items.join()})`,
    );
    await bobs.keyboard.press('Escape');
  }
  await look(bobs, 'let-in-read');

  // Now to write.
  await titleMenu(mayas, /Plan the launch/, 'Let in');
  await letIn.getByText('Bob can read', { exact: true }).waitFor();
  await letIn.getByRole('button', { name: 'Read and write' }).click();
  check(
    /Your AI answers them, on your plan\./.test(await letIn.innerText()),
    'let in to write: it says whose AI answers and on whose plan',
  );
  await letIn.getByRole('button', { name: 'Bob', exact: true }).click();
  await letIn.waitFor({ state: 'detached' });
  await mayas.locator('header').getByText('Bob can read and write', { exact: true }).waitFor();
  const reply = bobs.getByRole('textbox', { name: 'Reply' });
  await reply.waitFor();
  check(
    (await bobs.getByText('Maya’s AI answers.').count()) === 1,
    'let in to write: the box comes by itself, and says whose AI answers',
  );
  await reply.fill('Which week in June?');
  await reply.press('Enter');
  await bobs.locator('#chat').getByText('Which week in June?').first().waitFor();
  const answered = await hers.work({ ok: { reply: 'The second week.' } });
  await bobs.locator('#chat').getByText('The second week.').first().waitFor();
  check(
    answered.calls.length === 1 && /Which week in June\?/.test(answered.calls[0]!.prompt),
    'let in to write: the owner’s AI answers the teammate, on the owner’s computer',
  );
  await mayas.locator('#chat').getByText('Which week in June?').first().waitFor();
  check(
    /Bob/.test(
      await mayas
        .locator('#chat')
        .locator('[data-entry], article, li, div')
        .filter({ hasText: 'Which week in June?' })
        .last()
        .locator('xpath=ancestor-or-self::*[position() <= 4]')
        .first()
        .innerText(),
    ) || (await mayas.locator('#chat').getByText('Bob', { exact: true }).count()) > 0,
    'let in to write: in the owner’s chat the message is marked as the teammate’s',
  );
  await mayas.locator('#chat').getByText('The second week.').first().waitFor();
  const pencils = (text: string) =>
    mayas
      .locator('#chat .group')
      .filter({ hasText: text })
      .getByRole('button', { name: 'Edit message' })
      .count();
  await mayas.locator('#chat').getByRole('button', { name: 'Edit message' }).first().waitFor();
  check(
    (await pencils('Plan the launch')) === 1 && (await pencils('Which week in June?')) === 0,
    'let in to write: the owner edits their own message, and has no pencil on the teammate’s',
  );
  await look(bobs, 'let-in-write');
  await look(mayas, 'let-in-owner');

  // Ended: the chat leaves the teammate's list and their screen.
  await titleMenu(mayas, /Plan the launch/, 'Let in');
  await letIn.getByRole('button', { name: 'End' }).click();
  await letIn.waitFor({ state: 'detached' });
  await mayas
    .locator('header')
    .getByText(/Bob can read/)
    .waitFor({ state: 'detached' });
  await mayas.getByText('Only you and the founder can read this chat.').waitFor();
  check(true, 'let in, ended: its person is told that only they and the founder read it again');
  await go(bobs, '/');
  await bobs.getByRole('region', { name: 'Yours' }).getByRole('link').first().waitFor();
  await bobs.waitForTimeout(600);
  check(
    (await bobs.getByRole('region', { name: 'Shared with you' }).count()) === 0,
    'let in, ended: the chat is gone from the teammate’s list',
  );
  await go(bobs, `/chats/${launch}`);
  await bobs.waitForTimeout(1500);
  check(
    !(await texts(bobs)).includes('Falcon') && !(await texts(bobs)).includes('second week'),
    'privacy: after the end, the chat’s address shows the teammate nothing of it',
  );
  check((await refused(bob.me.getChat(launch))) >= 400, 'privacy: and the server refuses it');
  await look(bobs, 'let-in-ended', [WIDE]);
  check(
    !(await texts(bobs)).includes('42 crates'),
    'privacy: a chat they were never let into was never on their screen',
  );

  // ------------------------------------------------------------------ 3: who knows a path
  await go(bobs, `/chats/${total}`);
  const box = bobs.locator('[data-composer] textarea').first();
  await box.waitFor();
  await box.click();
  await box.pressSequentially('@cart');
  const file = bobs.getByRole('option', { name: /cart\.ts/ });
  await file.waitFor();
  await look(bobs, 'who-knows-files', [WIDE]);
  await file.getByRole('button', { name: 'Ask who knows it' }).click();
  await bobs.getByText('To Maya’s AI, who last worked on src/cart.ts').waitFor();
  check(true, 'who knows: before anything is sent it says whose AI is asked, and why');
  await look(bobs, 'who-knows-asked');
  await box.pressSequentially(' why is the total rounded here?');
  await box.press('Enter');
  await bobs
    .locator('#chat')
    .getByText(/why is the total rounded here\?/)
    .first()
    .waitFor();
  await bobs.locator('#chat').getByText(/Maya/).first().waitFor();
  check(
    (await his.work()).calls.length === 0 && (await hers.work()).calls.length === 0,
    'who knows: no AI answers before the other person allowed it',
  );
  await go(mayas, '/');
  const asks = mayas.getByRole('region', { name: 'Questions' });
  await asks.getByText(/why is the total rounded here\?/).waitFor();
  check(
    (await asks.getByText('Bob asks', { exact: true }).count()) === 1 &&
      !/Bob’s Bob/.test(await asks.innerText()),
    'who knows: she is told that Bob asks, not an AI of his name',
  );
  await look(mayas, 'who-knows-allow');
  await mayas.setViewportSize(WIDE);
  const line = await Promise.all(
    [/^Allow /, /^Always allow /, /^Dismiss /].map((name) =>
      asks.getByRole('button', { name }).boundingBox(),
    ),
  );
  check(
    line.every((b) => !!b && Math.abs(b.y - line[0]!.y) < 2),
    `who knows: Allow, Always allow and Dismiss stand on one line in the sidebar at 1280 (${line.map((b) => b && `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}`).join(' | ')})`,
  );
  await asks.getByRole('button', { name: /^Allow / }).click();
  let solved = 0;
  for (let i = 0; i < 20 && !solved; i++) {
    for (const ai of [hers, gpt])
      solved += (await ai.work({ ok: { reply: 'Cents are rounded half up.' } })).calls.length;
    if (!solved) await mayas.waitForTimeout(300);
  }
  await bobs.locator('#chat').getByText('Cents are rounded half up.').first().waitFor();
  check(
    solved === 1,
    'who knows: after her Allow her AI answers, and the answer arrives in his chat',
  );
  check(
    !(await texts(bobs)).includes('secret plan'),
    'privacy: the answer brings nothing of her chat along',
  );
  await look(bobs, 'who-knows-answer');

  // ------------------------------------------------------------------ 4: the owner's rules
  const menuOf = async (page: Page) => {
    await page.getByRole('button', { name: /^Model: / }).click();
    const names = await page.getByRole('dialog', { name: 'Model' }).innerText();
    await page.keyboard.press('Escape');
    return names;
  };
  await go(mayas, '/');
  await mayas.getByRole('button', { name: /^Model: / }).waitFor();
  check(/ChatGPT/.test(await menuOf(mayas)), 'rules: before any, the member’s menu offers ChatGPT');

  await go(adams, '/projects');
  await adams.getByRole('button', { name: 'shop', exact: true }).click();
  const rulesFold = fold(adams, 'Owner’s rules');
  await rulesFold.click();
  const gptBox = adams.getByRole('checkbox', { name: 'ChatGPT' });
  await gptBox.waitFor();
  check(await gptBox.isChecked(), 'rules: every maker’s AI is used until the owner says otherwise');
  await gptBox.uncheck();
  await adams.getByLabel('Paths that need your yes').fill('billing/');
  await look(adams, 'rules-owner');
  await adams.getByRole('button', { name: 'Save' }).click();
  await adams.getByRole('button', { name: 'Save' }).waitFor({ state: 'detached' });
  check(!(await gptBox.isChecked()), 'rules: saved, the form shows what holds');

  await go(mayas, '/projects');
  await mayas.getByRole('button', { name: 'shop', exact: true }).click();
  await mayas.getByText('Not used here: ChatGPT. The owner looks at: billing/.').waitFor();
  check(
    (await fold(mayas, 'Owner’s rules').count()) === 0 &&
      (await mayas.getByRole('checkbox', { name: 'ChatGPT' }).count()) === 0,
    'rules: a member reads them and has nothing to change them with',
  );
  check(
    (await refused(
      maya.me.setProjectRules(project, { as: maya.as, blockedMakers: [], ownerPaths: [] }),
    )) === 403,
    'rules: the server refuses a member who tries',
  );
  await look(mayas, 'rules-member');
  await go(mayas, '/');
  await mayas.getByRole('button', { name: /^Model: / }).waitFor();
  check(!/ChatGPT/.test(await menuOf(mayas)), 'rules: the member’s menu offers ChatGPT no longer');
  await mayas.getByRole('button', { name: /^Model: / }).click();
  await look(mayas, 'rules-menu', [WIDE]);
  await mayas.keyboard.press('Escape');

  // A change on a path of the owner's: the pull request waits for the owner's yes.
  const billing = await chatOf(hers, 'Raise the price', write('billing/plan.ts', 'Raised.'));
  await go(mayas, `/chats/${billing}`);
  await mayas.getByText('Create PR waits for the owner’s yes').waitFor();
  check(
    (await mayas.getByRole('button', { name: 'Create PR' }).count()) === 0,
    'owner’s yes: the member’s chat says that it waits, and offers no "Create PR"',
  );
  check(
    (await refused(maya.me.approveOwnerLook(billing, { as: maya.as }))) === 403,
    'owner’s yes: the member cannot say it themselves',
  );
  const ink = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color);
  const warns = await ink(
    mayas.getByText('Changes billing/plan.ts, which the owner looks at first.'),
  );
  await look(mayas, 'owner-yes-waits');
  // The owner's week names it, with whom it waits for.
  await go(adams, '/team');
  const week = adams.locator('main section').filter({
    has: adams.getByRole('heading', { name: 'This week', exact: true }),
  });
  const stuck = week.getByRole('link', { name: /Raise the price/ });
  await stuck.waitFor();
  check(
    /Waits for your yes/.test(await stuck.innerText()) &&
      (await week.getByRole('heading', { name: 'Waiting on a person' }).count()) === 1,
    'week: the founder sees what waits on a person in the repository, and that it is them',
  );
  await look(adams, 'week-founder');
  await go(adams, '/');
  const looks = needs(adams).locator('[data-need]').filter({ hasText: 'Raise the price' });
  await looks.getByText('Maya changed billing/plan.ts').waitFor();
  await look(adams, 'owner-yes-needs');
  await looks.getByRole('button', { name: 'Yes' }).click();
  await looks.waitFor({ state: 'detached' });
  await mayas.getByText('Adam said yes to the changes in billing/plan.ts.').waitFor();
  await mayas.getByRole('button', { name: 'Create PR' }).waitFor();
  check(true, 'owner’s yes: once said, the member’s chat says who said it and offers "Create PR"');
  check(
    (await ink(mayas.getByText('Adam said yes to the changes in billing/plan.ts.'))) !== warns,
    'owner’s yes: what is settled is not written as a warning any more',
  );
  await look(mayas, 'owner-yes-said');
  await mayas.getByRole('button', { name: 'Create PR' }).click();
  await mayas
    .locator('#chat')
    .getByRole('link', { name: /#\d+|pull request|PR/i })
    .first()
    .waitFor();
  check(repo.pulls.length === 1, 'owner’s yes: and then the pull request is made on GitHub');
  check(
    (await needs(bobs).getByText('Raise the price').count()) === 0 &&
      (await refused(bob.me.ownerLooks())) === 403,
    'owner’s yes: another member is neither asked nor told',
  );

  // ------------------------------------------------------------------ 5: limits and the week
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  await hers.client.reportUsage(hers.id, {
    source: 'observed',
    windows: [
      { kind: 'five_hour', usedPercent: 40, resetsAt: inHours(2) },
      { kind: 'week', usedPercent: 86, resetsAt: inHours(60) },
    ],
  } as Parameters<typeof hers.client.reportUsage>[1]);
  await go(adams, '/team');
  const hersOnTeam = adams.locator('main section').filter({
    has: adams.getByRole('heading', { name: 'Maya', exact: true }),
  });
  const limitsFold = fold(hersOnTeam, 'Limits');
  await limitsFold.click();
  await hersOnTeam.getByText('86% used').waitFor();
  check(
    (await hersOnTeam.getByRole('progressbar').count()) >= 2,
    'limits: the founder sees each AI’s limits, per person',
  );
  await week.getByText('4 weeks: 1 opened, 0 merged').waitFor();
  check(
    (await week.getByText('Waits for your yes').count()) === 0,
    'week: what the owner said yes to waits for them no longer, and the pull request is counted',
  );
  check(
    !/secret plan|Falcon|42 crates/.test(await week.innerText()),
    'week: titles and states only, nothing of a chat’s text',
  );
  // What a person asked a teammate's AI themselves is theirs, not "Bob's Bob".
  const between = adams.locator('main section').filter({
    has: adams.getByRole('heading', { name: 'Between AIs', exact: true }),
  });
  await between.getByText('Bob asks Maya', { exact: true }).waitFor();
  check(
    !/Bob’s Bob/.test(await between.innerText()),
    'team: a question that a person asked is named as theirs, not as an AI’s of their name',
  );
  await look(adams, 'team-founder');
  await go(mayas, '/team');
  await mayas
    .locator('main section')
    .filter({ has: mayas.getByRole('heading', { name: 'Maya', exact: true }) })
    .waitFor();
  check(
    (await fold(mayas, 'Limits').count()) === 0 &&
      (await mayas.getByRole('heading', { name: 'This week' }).count()) === 0,
    'limits and week: a member sees neither',
  );
  check(
    (await refused(maya.me.teamLimits())) === 403 && (await refused(maya.me.teamWeek())) === 403,
    'limits and week: and the server refuses both to a member',
  );
  await look(mayas, 'team-member');

  // ------------------------------------------------------------------ 7: Slack
  await go(adams, '/projects');
  await adams.getByRole('button', { name: 'shop', exact: true }).click();
  await fold(adams, 'Slack').click();
  const hook = adams.getByLabel('Slack webhook address');
  await hook.waitFor();
  check(
    (await hook.getAttribute('type')) === 'password',
    'Slack: the address is typed as a secret',
  );
  check(
    (await adams.getByRole('button', { name: 'Connect' }).count()) === 0,
    'Slack: nothing to press before there is an address',
  );
  await hook.fill('https://example.test/not-slack');
  await adams.getByRole('button', { name: 'Connect' }).click();
  await adams.getByRole('alert').filter({ hasText: /\S/ }).first().waitFor();
  check(
    (await adams.getByText('Connected', { exact: true }).count()) === 0,
    'Slack: an address that is not Slack’s is refused, and it says so',
  );
  const HOOK = [
    'https://hooks.slack.com',
    'services',
    'T00000000',
    'B00000000',
    'X'.repeat(24),
  ].join('/');
  await hook.fill(HOOK);
  await look(adams, 'slack-owner');
  await adams.getByRole('button', { name: 'Connect' }).click();
  await adams.getByText('Connected', { exact: true }).waitFor();
  check(
    !(await adams.content()).includes('T00000000'),
    'Slack: connected, and the address is not on the page any more',
  );
  const says = adams.getByRole('checkbox', { name: /Say when something waits for somebody/ });
  check(!(await says.isChecked()), 'Slack: telling who is waited for is off until switched on');
  // Checked once the server has it, not before.
  await says.click();
  await adams.getByRole('checkbox', { name: /Say when something waits/, checked: true }).waitFor();
  check(
    (await adam.me.slackLink(project)).needs === true,
    'Slack: the switch is kept by the server',
  );
  await look(adams, 'slack-connected');
  const toSlack = posted.filter((p) => p.url === HOOK).map((p) => p.body);
  check(
    !toSlack.some((b) => /secret plan|Falcon|42 crates|Tidy the cart|Plan the launch/.test(b)),
    `Slack: what went there has no chat’s title or text (${toSlack.length} lines)`,
  );
  await go(mayas, '/projects');
  await mayas.getByRole('button', { name: 'shop', exact: true }).click();
  await mayas.getByText('Not used here: ChatGPT. The owner looks at: billing/.').waitFor();
  check(
    (await fold(mayas, 'Slack').count()) === 0 &&
      (await mayas.getByLabel('Slack webhook address').count()) === 0 &&
      !/Slack/.test(await mayas.locator('#main').innerText()),
    'Slack: a member sees no such control',
  );
  check(
    (await refused(maya.me.slackLink(project))) === 403,
    'Slack: and the server does not tell a member whether there is one',
  );

  // ------------------------------------------------------------------ 6: on a phone
  // Something waits for Bob again: Maya hands the billing chat over.
  await maya.me.handOverChat(billing, { as: maya.as, to: bob.id, note: 'Please check the price.' });
  const phone = await open(bob.token, { phone: true, notices: true });
  contexts.push(phone.context());
  const onTop = phone.locator('[data-phone-needs]');
  await onTop.getByText('Maya hands over').waitFor();
  const [needBox, writeBox] = [
    await onTop.boundingBox(),
    await phone.locator('[data-composer]').first().boundingBox(),
  ];
  check(
    !!needBox && !!writeBox && needBox.y < writeBox.y && needBox.y < 200,
    'phone: what needs the person is the first thing on the start page',
  );
  check(
    (await onTop.getByRole('button', { name: 'Take' }).count()) === 1 &&
      (await onTop.getByRole('button', { name: 'Dismiss' }).count()) === 1,
    'phone: with its buttons, without opening the drawer',
  );
  {
    const small = await onTop
      .getByRole('button')
      .evaluateAll((all) =>
        all
          .map((b) => ({ name: b.textContent, h: b.getBoundingClientRect().height }))
          .filter((b) => b.h < 24),
      );
    check(!small.length, `phone: each of them can be hit with a finger (${JSON.stringify(small)})`);
  }
  await look(phone, 'phone-needs-you', [PHONE]);
  const manifestHref = await phone.locator('link[rel=manifest]').getAttribute('href');
  const manifest = (await (await fetch(base + manifestHref!)).json()) as {
    display: string;
    start_url: string;
    icons: Array<{ src: string; sizes: string }>;
  };
  check(
    manifest.display === 'standalone' && manifest.start_url === '/',
    'phone: the page names a manifest that opens it without the browser’s bars, at "Needs you"',
  );
  {
    const sizes = await Promise.all(
      manifest.icons.map(async (i) => {
        const res = await fetch(base + i.src);
        const png = Buffer.from(await res.arrayBuffer());
        return res.ok && `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` === i.sizes;
      }),
    );
    check(
      sizes.length >= 2 && sizes.every(Boolean),
      `phone: each icon of the manifest is there, in the size it says (${manifest.icons.map((i) => i.sizes).join()})`,
    );
  }
  check(
    (await phone.locator('link[rel=apple-touch-icon]').count()) > 0,
    'phone: an iPhone gets an icon for its Home Screen',
  );

  // The switch for push messages, on a server that has keys for them.
  await go(phone, '/settings');
  const pushRow = phone.getByRole('listitem').filter({ hasText: 'Notifications when closed' });
  await pushRow.waitFor();
  check(
    /Off/.test(await pushRow.innerText()) &&
      (await pushRow.getByRole('button', { name: 'Turn on' }).count()) === 1,
    'push, with keys: the switch is there, and off until the person turns it on',
  );
  await look(phone, 'phone-push-off', [PHONE]);
  await pushRow.getByRole('button', { name: 'Turn on' }).click();
  await phone
    .waitForFunction(
      () => {
        const row = [...document.querySelectorAll('li')].find((l) =>
          l.textContent?.includes('Notifications when closed'),
        );
        return !!row && !/…/.test(row.querySelector('button')?.textContent ?? '');
      },
      undefined,
      { timeout: 20_000 },
    )
    .catch(() => {});
  const after = (await pushRow.innerText()).replace(/\s+/g, ' ');
  const subscribed = app.db.all<{ n: number }>('SELECT count(*) AS n FROM push_subscriptions')[0]!
    .n;
  console.log(
    `      (this browser after "Turn on": "${after}", ${subscribed} subscription(s) on the server)`,
  );
  check(
    subscribed > 0
      ? /On/.test(after) && /Turn off on this device/.test(after)
      : !/\bOn\b/.test(after.replace('Notifications when closed', '')),
    'push, with keys: it says "On" only when the server really has this browser',
  );
  await look(phone, 'phone-push-after', [PHONE]);

  // And on a server without keys: nothing offers them, and nothing says they come.
  {
    const db = plain.db;
    const nowIso = new Date().toISOString();
    const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', nowIso));
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      'zoe',
      JSON.stringify({
        schemaVersion: 1,
        id,
        handle: 'zoe',
        displayName: 'Zoe',
        createdAt: nowIso,
      }),
    );
    addMember(db, ws.id, id, 'owner', nowIso);
    const { token } = issueCredential(db, {
      ...{ kind: 'human', workspaceId: ws.id, developerId: id, label: 'e2e', nowIso },
    });
    const bare = await open(token, {
      phone: true,
      notices: true,
      apiUrl: plainApi,
      path: '/settings',
    });
    contexts.push(bare.context());
    await bare
      .getByRole('listitem')
      .filter({ hasText: /^Notifications/ })
      .first()
      .waitFor();
    await bare.waitForTimeout(800);
    const all = await bare.locator('#main').innerText();
    check(
      !/when closed|Home Screen/i.test(all) &&
        (await bare.getByRole('button', { name: 'Turn on' }).count()) === 0,
      'push, without keys: nothing offers messages for when the page is closed',
    );
    const notices = bare.getByRole('listitem').filter({ hasText: /^Notifications/ });
    await notices.getByRole('button', { name: 'Notify me' }).click();
    await notices.getByText('On', { exact: true }).waitFor();
    await bare.waitForTimeout(600);
    check(
      plain.db.all<{ n: number }>('SELECT count(*) AS n FROM push_subscriptions')[0]!.n === 0 &&
        !/when closed/i.test(await bare.locator('#main').innerText()),
      'push, without keys: turning notices on promises nothing for a closed page',
    );
    await look(bare, 'phone-no-push-keys', [PHONE]);
    await go(bare, '/');
    await bare.locator('[data-composer]').first().waitFor();
    await look(bare, 'phone-start-empty', [PHONE]);
  }

  // ------------------------------------------------------------------ 8 (second half)
  // While Bob looks at the page, nothing is told; and the same thing is never told twice.
  await go(bobs, '/');
  await needs(bobs).getByText('Maya hands over').waitFor();
  await bobs.waitForTimeout(800);
  check(
    (await toldTo(bobs)).length === 0,
    'notices: what came while the page was looked at is not told, then or later',
  );
  await away(bobs, true);
  await maya.me.handOverChat(launch, { as: maya.as, to: bob.id });
  await bobs.waitForFunction(
    () => (window as unknown as { __told: unknown[] }).__told.length > 0,
    undefined,
    { timeout: 8000 },
  );
  await bobs.waitForTimeout(800);
  const again = await toldTo(bobs);
  check(
    again.length === 1 && again[0]!.body === 'Plan the launch',
    `notices: only what is new is told, once (${JSON.stringify(again)})`,
  );
  await away(bobs, false);

  await look(adams, 'projects-owner-end', [PHONE]);

  // ------------------------------------------------------------------ a teammate who has no part
  // Cara is in the project. She goes wherever a member can, and to the addresses of the others' chats.
  const caras = await open(cara.token);
  contexts.push(caras.context());
  let seen = '';
  for (const path of [
    '/',
    '/team',
    '/projects',
    `/chats/${cart}`,
    `/chats/${launch}`,
    `/chats/${billing}`,
    `/chats/${total}`,
  ]) {
    await go(caras, path);
    await caras.waitForTimeout(1200);
    seen += ` ${await texts(caras)}`;
  }
  await go(caras, '/');
  await caras.getByRole('region', { name: 'Channels' }).getByRole('link', { name: /shop/ }).click();
  await caras.waitForURL('**/channels/*');
  await caras.waitForTimeout(1500);
  const inChannel = await texts(caras);
  await look(caras, 'third-member-channel');
  await go(caras, '/team');
  await caras.getByRole('heading', { name: 'Cara', exact: true }).waitFor();
  await look(caras, 'third-member-team');
  const WRITTEN = [
    'secret plan',
    'Falcon',
    '42 crates',
    'In June',
    'second week',
    'Which week in June',
    'Rounding is not done',
    'Only the rounding is left',
    'Math.round',
    'Please check the price',
    'Tidied.',
    'Raised.',
    // What Bob typed in his own chat for whoever knows the file, and what Maya's AI answered.
    'why is the total rounded',
    'Cents are rounded',
  ];
  const leaked = WRITTEN.filter((t) => `${seen} ${inChannel}`.includes(t));
  check(
    !leaked.length,
    `privacy: a teammate with no part sees nothing written in the others’ chats${leaked.length ? ` (saw: ${leaked.join(', ')})` : ''}`,
  );
  check(
    (await needs(caras).count()) === 0 &&
      (await caras.getByRole('region', { name: 'Shared with you' }).count()) === 0,
    'privacy: and nothing waits for them or is shared with them',
  );
  check(
    /Asks Maya’s Claude/.test(inChannel) && !/Bob’s Claude/.test(inChannel),
    'channel: what Bob asked himself stands there as his, not as his AI’s',
  );
  // What a person typed in their own chat for a teammate's AI is of those two chats: the project is
  // told that it was asked, and nothing of what.
  check(
    /Bob asked Maya's AI\./.test(inChannel) &&
      !/why is the total rounded|Cents are rounded/.test(`${seen} ${inChannel}`),
    'privacy: of what Bob asked whoever knows the file, a teammate with no part sees that he asked, and neither the question nor the answer',
  );
  // Who asked, whose AI answered and the owner read both where they did before.
  const readers: string[] = [];
  for (const page of [bobs, mayas, adams]) {
    await go(page, '/team');
    await page
      .getByText(/why is the total rounded here\?/)
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {});
    readers.push(await texts(page));
  }
  check(
    readers.every((t) => /why is the total rounded here\?/.test(t) && /Cents are rounded/.test(t)),
    'privacy: Bob, Maya and the owner still read the question and its answer on the Team page',
  );
  check(
    !errors.length,
    `no errors on any page${errors.length ? `: ${[...new Set(errors)].join(' | ')}` : ''}`,
  );
} catch (e) {
  failures.push(String(e));
  console.error(e);
  console.error(`at ${shown?.url()}`);
  console.error(
    (
      await shown
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 2500),
  );
  if (shots && shown) await shown.screenshot({ path: join(shots, 'failed.png') }).catch(() => {});
} finally {
  await browser.close();
  setRepoAllowlistFile(null);
  await app.close();
  await plain.close();
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nWhat people do with each other behaved as expected.');
