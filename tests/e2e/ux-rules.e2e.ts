/**
 * The risky parts of feeling fast, in real Chrome against an ISOLATED backend (temporary database,
 * random port): skeletons on a slow first load, checking a field when it is left, tidying what is
 * typed, live steps and elapsed time, "More", one task from two presses, a message shown before the server agrees and given back when it
 * refuses, never a second copy when only the reply got lost, and recent chats by keyboard.
 * The dashboard must already run (default http://127.0.0.1:3317). Usage: pnpm test:e2e:ux
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Locator } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-ux-'));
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
type Detail = { chat: Id; entries: Array<{ type: string; text?: string }> };
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});

try {
  await call('POST', '/projects', { slug: 'first', name: 'First project' });
  const ai = (
    await call<{ agent: Id }>('POST', '/agents/register', {
      agent: {
        agentKey: 'first-ai',
        provider: 'other',
        displayName: 'First AI',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'owner', displayName: 'Owner' },
      session: { project: 'first', providerSessionRef: 'first-ai-1' },
    })
  ).agent;
  const me = (await call<Id[]>('GET', '/developers'))[0]!.id;
  const answer = async () => {
    const as = { kind: 'agent', id: ai.id };
    const { run } = await call<{ run: Id & { lease: { token: string } } }>('POST', '/runs/claim', {
      as,
      workerId: 'e2e',
      can: ['files', 'questions'],
    });
    await call('POST', `/runs/${run.id}/complete`, {
      as,
      leaseToken: run.lease.token,
      outcome: 'succeeded',
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: 'Done', reply: 'Done.' },
      },
    });
  };

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(
    ([apiUrl, id]) => {
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
      localStorage.setItem('ycs.me', id!);
    },
    [api, me],
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  /** Holds back the answers to one kind of request. */
  const slow = async (url: string, ms: number, method = 'GET') => {
    await page.route(url, async (route) => {
      if (route.request().method() === method) await pause(ms);
      await route.continue().catch(() => {});
    });
    return () => page.unroute(url);
  };

  /** The names of the animations that have run on the page since it was last asked. */
  await context.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seen });
    document.addEventListener('animationstart', (e) => seen.add(e.animationName), true);
  });
  const moved = () => page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen]);

  // Skeletons: the shape of the page while it first loads, gone when it is there.
  let stop = await slow('**/v1/tasks?*', 1500);
  await page.goto(base + '/tasks', { waitUntil: 'domcontentloaded' });
  const skeleton = page.locator('main').getByTestId('skeleton');
  await skeleton.first().waitFor({ state: 'visible', timeout: 10000 });
  await pause(200);
  check((await moved()).includes('shimmer'), 'motion: a light passes over the skeleton');
  await page.getByText('No tasks yet').waitFor({ timeout: 10000 });
  check((await skeleton.count()) === 0, 'skeleton: shown while loading, gone when it has');
  await stop();

  // A field is checked when it is left, not while it is first typed.
  await page.goto(base + '/projects', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New project' }).click({ timeout: 30000 });
  const short = page.getByLabel('Short name');
  await short.pressSequentially('x');
  check((await short.getAttribute('aria-invalid')) === null, 'validation: nothing while typing');
  await short.press('Tab');
  const problem = page.getByText('At least 2 characters');
  await problem.waitFor({ timeout: 5000 });
  const describedBy = await short.getAttribute('aria-describedby');
  await pause(150);
  check((await moved()).includes('shake'), 'motion: a wrong field shakes');
  check(
    (await short.getAttribute('aria-invalid')) === 'true' &&
      !!describedBy &&
      (await page.locator(`[id="${describedBy}"]`).innerText()) === 'At least 2 characters',
    'validation: said under the field and linked to it, on leaving',
  );
  await short.fill('Web Shop');
  await problem.waitFor({ state: 'detached' }).catch(() => {});
  check((await problem.count()) === 0, 'validation: cleared once fixed');
  await short.press('Tab');
  check(
    (await short.inputValue()) === 'web-shop',
    'tidying: the short name is shown as it is sent',
  );
  const repo = page.getByLabel('Repository', { exact: true });
  await repo.fill(' https://github.com/acme/web-shop.git ');
  await repo.press('Tab');
  check((await repo.inputValue()) === 'acme/web-shop', 'tidying: a GitHub address is owner/name');

  // A space between two words is pointed out, never closed up into one host.
  await page.goto(base + '/settings', { waitUntil: 'domcontentloaded' });
  await page.locator('main summary', { hasText: 'More' }).click({ timeout: 30000 });
  const server = page.getByLabel('Server URL');
  if (!(await server.isVisible()))
    await page.getByRole('button', { name: 'Change: Server' }).click();
  await server.fill('ycs example.com');
  await server.press('Tab');
  await page.getByText('Remove the space').waitFor({ timeout: 5000 });
  check((await server.inputValue()) === 'ycs example.com', 'tidying: two words are not one host');

  // Two presses make one.
  await page.goto(base + '/tasks', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New task' }).click({ timeout: 30000 });
  await page.getByLabel('Task title').fill('Only once');
  stop = await slow('**/v1/tasks', 800, 'POST');
  const create = page.getByRole('button', { name: /^Creat/ });
  await create.dblclick();
  check((await create.getAttribute('aria-busy')) === 'true', 'double submit: the button is busy');
  check((await create.locator('.spinner').count()) === 1, 'motion: a busy button turns');
  await create.click({ force: true }).catch(() => {});
  await page.waitForURL('**/tasks?id=*', { timeout: 15000 });
  await stop();
  const tasks = await call<Array<{ title: string }>>('GET', '/tasks?projectId=first').catch(() =>
    call<Array<{ title: string }>>('GET', '/tasks'),
  );
  check(tasks.filter((t) => t.title === 'Only once').length === 1, 'double submit: one task');

  // A new chat shows the message at once, and only once.
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const first = page.getByLabel('Describe a task');
  await first.fill('Explain the build');
  await page.getByRole('button', { name: 'Send' }).and(page.locator(':enabled')).waitFor();
  stop = await slow('**/v1/chats', 1200, 'POST');
  await first.press('Enter');
  await page.getByTestId('sending').getByText('Explain the build').waitFor({ timeout: 1000 });
  check((await first.inputValue()) === '', 'optimistic: shown at once and the box is empty');
  check(
    await page
      .getByTestId('sending')
      .evaluate((e) => e.getAnimations().some((a) => a.playState === 'running')),
    'motion: the message comes out of the box',
  );
  await page.waitForURL('**/chats/cht_*', { timeout: 15000 });
  await stop();
  const chatId = page.url().split('/').at(-1)!;
  const said = async (text: string) =>
    (await call<Detail>('GET', `/chats/${chatId}`)).entries.filter(
      (e) => e.type === 'message' && e.text === text,
    ).length;
  await answer();
  await page.locator('main').getByText('Done.', { exact: true }).waitFor({ timeout: 15000 });

  // Refused: the words come back with the reason.
  const reply = page.getByLabel('Reply');
  await page.route('**/v1/chats/*/messages', async (route) => {
    await pause(500);
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'conflict', message: 'Wait for the answer' } }),
    });
  });
  await reply.fill('This one is refused');
  await reply.press('Enter');
  await page.getByTestId('sending').waitFor({ timeout: 1000 });
  check((await reply.inputValue()) === '', 'refused send: shown as on its way first');
  await page.getByRole('alert').filter({ hasText: 'Wait for the answer' }).waitFor();
  check(
    (await reply.inputValue()) === 'This one is refused' &&
      (await page.getByTestId('sending').count()) === 0 &&
      (await said('This one is refused')) === 0,
    'refused send: the words are back, the bubble is gone, nothing was sent',
  );
  await page.unroute('**/v1/chats/*/messages');

  // It arrived but the reply was lost: not given back, so it is not sent twice.
  await page.route('**/v1/chats/*/messages', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await reply.fill('Only the reply gets lost');
  await reply.press('Enter');
  await page
    .locator('main')
    .getByText('Only the reply gets lost', { exact: true })
    .waitFor({ timeout: 15000 });
  await page.getByText('Delivered').waitFor({ timeout: 15000 });
  await pause(500);
  check(
    (await reply.inputValue()) === '' && (await said('Only the reply gets lost')) === 1,
    'lost reply: counted as sent, once',
  );
  await page.unroute('**/v1/chats/*/messages');

  // While the AI works: its steps, finished ones checked, and the time it has taken going on.
  const as = { kind: 'agent', id: ai.id };
  await reply.fill('Show your steps');
  await reply.press('Enter');
  await page.getByText(/^Waiting for First AI to start/).waitFor({ timeout: 15000 });
  check(true, 'waiting: says what for');
  const { run } = await call<{ run: Id & { lease: { token: string } } }>('POST', '/runs/claim', {
    as,
    workerId: 'e2e',
    can: ['files', 'questions'],
  });
  let seq = 0;
  const report = (more: object) =>
    call('POST', `/runs/${run.id}/live`, {
      as,
      leaseToken: run.lease.token,
      seq: ++seq,
      text: '',
      thinking: '',
      thinkingSeconds: 5,
      ...more,
    });
  await report({
    steps: [
      { kind: 'search', text: 'coupons' },
      { kind: 'file', text: 'src/checkout.ts' },
    ],
  });
  const steps = page.locator('main li', { hasText: /, (done|now)$/ });
  await steps.nth(1).waitFor({ timeout: 15000 });
  const current = page.locator('main li[aria-current="step"]');
  check(
    (await steps.first().innerText()).startsWith('Searched the web for “coupons”') &&
      (await current.innerText()).startsWith('Writing src/checkout.ts') &&
      (await current.count()) === 1,
    'steps: the finished one is over, the newest is going on',
  );
  const time = async () =>
    Number(/(\d+)s/.exec(await page.locator('main summary').last().innerText())?.[1] ?? 0);
  const before = await time();
  await pause(2200);
  check((await time()) >= before + 2, 'elapsed: the seconds go on');
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('ul.divide-y > li, nav li, ul[aria-label] > li')].map(
      (e) => getComputedStyle(e).animationName,
    ),
  );
  check(
    rows.length > 0 && rows.every((n) => n === 'none'),
    `motion: rows of a list are just there (${rows.length})`,
  );
  const done = await moved();
  check(
    done.includes('draw') && done.includes('spin'),
    'motion: checks draw, the current one turns',
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await pause(100);
  const still = await page.evaluate(
    () => document.getAnimations().filter((a) => a.playState === 'running').length,
  );
  check(still === 0, `motion: none for those who ask for less (${still} running)`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await report({
    steps: Array.from({ length: 100 }, (_, i) => ({ kind: 'code', text: `step ${i}` })),
    now: { kind: 'code', text: 'npm test' },
  });
  await page.getByText('Running code: npm test').waitFor({ timeout: 15000 });
  check(
    (await page.getByText('More earlier').count()) === 1,
    'steps: past what is kept, no count is made up',
  );
  await call('POST', `/runs/${run.id}/complete`, {
    as,
    leaseToken: run.lease.token,
    outcome: 'succeeded',
    result: {
      output: { acknowledged: true, outcome: 'completed', summary: 'Done', reply: 'Shown.' },
    },
  });

  // The pages few people need are behind "More", and still open from there.
  await call('POST', '/evidence', {
    project: 'first',
    as,
    kind: 'file',
    ref: 'src/checkout.ts',
    summary: 'Checkout',
  });
  await page.goto(`${base}/agents/${ai.id}`, { waitUntil: 'domcontentloaded' });
  const rest = page.locator('main').getByRole('combobox', { name: 'More' });
  await rest.waitFor({ timeout: 30000 });
  const value = await rest.locator('option:not([disabled])').first().getAttribute('value');
  await rest.selectOption(value!);
  check((await rest.inputValue()) === value, 'More: an extra tab of an agent opens from it');

  // Recent chats by keyboard, from the empty search box.
  const search = page.locator('aside').first().getByRole('searchbox', { name: 'Search chats' });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('aside').first().getByRole('link', { name: 'Explain the build' }).waitFor();
  await search.focus();
  const recent = page.locator('aside').first().getByRole('listbox', { name: 'Recent' });
  await recent.waitFor({ timeout: 5000 });
  await search.press('ArrowDown');
  check(
    (await recent.getByRole('option', { selected: true }).innerText()).includes(
      'Explain the build',
    ),
    'recent: arrows move through it',
  );
  await search.press('Enter');
  await page.waitForURL(`**/chats/${chatId}`, { timeout: 10000 });
  check(true, 'recent: Enter opens the chat');

  // --- the ring: none after a click, one grey one for the keyboard, and it covers nobody
  const ring = () =>
    page.evaluate(() => {
      const e = document.activeElement as HTMLElement;
      const label = e.closest('label') ?? e;
      const c = getComputedStyle(e);
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--muted)';
      const grey = getComputedStyle(probe).color;
      probe.remove();
      const box = e.getBoundingClientRect();
      const out = Math.max(0, parseFloat(c.outlineOffset) + parseFloat(c.outlineWidth));
      const near = [
        ...document.querySelectorAll('a, button, input, select, textarea, summary'),
      ].filter((o) => {
        if (o === e || o.contains(e) || e.contains(o) || !o.checkVisibility()) return false;
        const b = o.getBoundingClientRect();
        return (
          b.width > 2 &&
          b.left < box.right + out - 0.5 &&
          b.right > box.left - out + 0.5 &&
          b.top < box.bottom + out - 0.5 &&
          b.bottom > box.top - out + 0.5
        );
      });
      return {
        who: `${e.tagName} ${e.getAttribute('aria-label') ?? e.textContent?.slice(0, 24)}`,
        types: e.matches('textarea, input:not([type=checkbox], [type=radio])'),
        none: [c, getComputedStyle(label)].every(
          (x) => x.outlineStyle === 'none' && x.boxShadow === 'none',
        ),
        grey: c.outlineStyle === 'solid' && c.outlineColor === grey,
        over: near.map((o) => o.getAttribute('aria-label') ?? o.textContent?.slice(0, 24)).join(),
      };
    });
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const finds = page.getByRole('searchbox', { name: 'Search chats' });
  await finds.click();
  await finds.pressSequentially('zz');
  check((await ring()).none, 'ring: none around the search');
  const [above, below] = [
    (await page.getByRole('link', { name: 'New chat' }).first().boundingBox())!,
    (await finds.locator('xpath=ancestor::label').boundingBox())!,
  ];
  check(below.y > above.y + above.height, 'ring: New chat and Search do not touch');
  await finds.fill('');
  await page.getByRole('link', { name: 'New chat' }).first().click();
  // A menu begins where its button does.
  const edge = async (button: Locator, menu: Locator) => {
    await button.click();
    await pause(500);
    const [a, b] = [(await button.boundingBox())!, (await menu.boundingBox())!];
    await page.keyboard.press('Escape');
    return Math.abs(a.x - b.x);
  };
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const menus = [
    await edge(
      page.getByRole('button', { name: /^Model/ }),
      page.getByRole('dialog', { name: 'Model' }),
    ),
  ];
  await page.locator('nav a[href^="/chats/"]').first().click();
  menus.push(
    await edge(
      page.locator('main h1 button[aria-haspopup=menu]'),
      page.getByRole('menu', { name: 'Chat' }),
    ),
  );
  check(
    menus.every((d) => d < 1),
    `menus: begin where their button does (${menus.join(' and ')} px off)`,
  );
  // On a filled button the ring lies around it, where it can be seen.
  await page.locator('main h1 button[aria-haspopup=menu]').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const remove = page.getByRole('dialog').getByRole('button', { name: 'Delete' });
  await remove.waitFor();
  for (let i = 0; i < 4 && !(await remove.evaluate((b) => b === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  const around = await remove.evaluate((b) => {
    const { outlineStyle, outlineOffset } = getComputedStyle(b);
    return b === document.activeElement && outlineStyle === 'solid' ? outlineOffset : 'no ring';
  });
  await page.keyboard.press('Escape');
  check(around === '2px', `ring: around the red Delete button, not on it (${around})`);
  const wrong: string[] = [];
  for (const path of ['/', '/tasks', '/settings']) {
    await page.goto(base + path, { waitUntil: 'domcontentloaded' });
    await page.getByRole('searchbox', { name: 'Search chats' }).click();
    await page.keyboard.type('z');
    // A click, right after something was typed.
    for (const b of (await page.locator('main button:visible:enabled').all()).slice(0, 4)) {
      await b.click({ timeout: 2000 }).catch(() => {});
      const r = await ring();
      if (!r.none) wrong.push(`click ${path} ${r.who}`);
      await page.keyboard.press('Escape');
    }
    await page.goto(base + path, { waitUntil: 'domcontentloaded' });
    await page.getByRole('searchbox', { name: 'Search chats' }).waitFor();
    await pause(500);
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      const r = await ring();
      if (r.who.startsWith('BODY')) continue;
      if (r.types ? !r.none : !r.grey) wrong.push(`Tab ${path} ${r.who}`);
      if (!r.types && r.over) wrong.push(`Tab ${path} ${r.who} lies over ${r.over}`);
    }
  }
  check(!wrong.length, `ring: only for the keyboard, grey, over nobody (${wrong.join(' | ')})`);

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} finally {
  await browser.close();
  await new Promise<void>((r) => app.server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
}
console.log(
  failures.length
    ? `\n${failures.length} failure(s)`
    : '\nFeeling fast holds where it could break.',
);
process.exit(failures.length ? 1 : 0);
