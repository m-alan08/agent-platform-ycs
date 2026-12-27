/**
 * What a person sees when a teammate's AI changes the same: the line in the chat, and (1.20.0) the
 * question when git could not merge the two. In real Chrome against an ISOLATED shared server; the AIs
 * are played by this script. The dashboard must already run (default http://127.0.0.1:3317;
 * YCS_DASHBOARD_URL). Usage: pnpm test:e2e:overlap. YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { newId } from '../../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src/index';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-overlap-'));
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
  return { id, handle, token, ref: { kind: 'human' as const, id }, call: caller(token) };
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
  return { p, as, project, call: caller(r.credential.token) };
};
type Bot = Awaited<ReturnType<typeof bot>>;
type Held = { id: string; lease: { token: string } };
const chat = async (b: Bot, text: string) =>
  (
    await b.p.call<{ chat: { id: string } }>('POST', '/chats', {
      ...{ as: b.p.ref, project: b.project, repository: 'shop-web', text, agentId: b.as.id },
    })
  ).chat.id;
const claim = async (b: Bot) => {
  const can = ['files', 'questions'];
  return (await b.call<{ run: Held }>('POST', '/runs/claim', { as: b.as, workerId: 'e2e', can }))
    .run;
};
const finish = (b: Bot, r: Held, body: object) =>
  b.call('POST', `/runs/${r.id}/complete`, { as: b.as, leaseToken: r.lease.token, ...body });
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
const open = async (p: Person, theme: 'dark' | 'light', path: string) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
  return (shown = page);
};

const FILE = 'src/checkout/cart.ts';
const work = (b: Bot, r: Held, at: number, count: number, mark: string) =>
  b.call<{ pause: boolean }>('POST', `/runs/${r.id}/work`, {
    ...{ as: b.as, leaseToken: r.lease.token },
    files: [{ path: FILE, from: 'a'.repeat(40), hunks: [[at, count, mark]], lines: 2 * count }],
  });

try {
  const adam = person('Adam', 'owner');
  const maya = person('Maya', 'member');
  await adam.call('POST', '/projects', {
    ...{ slug: 'shop', name: 'Shop', repositories: [{ name: 'shop-web' }] },
  });
  await adam.call('POST', '/projects/shop/access', { developer: maya.handle });
  const claude = await bot(adam, 'Claude', 'claude-code');
  const codex = await bot(maya, 'Codex', 'codex');
  const his = await chat(claude, 'Show the opening hours');
  const hers = await chat(codex, 'Offer free shipping');
  const [a, m] = [await claim(claude), await claim(codex)];
  await work(claude, a, 10, 8, 'aaaaaaaa');

  const page = await open(maya, 'light', `/chats/${hers}`);
  await work(codex, m, 60, 1, 'bbbbbbbb');
  const line = page.locator('main').getByText(`Adam’s AI is changing ${FILE} too`);
  await line.waitFor();
  check(
    (await page.getByRole('button', { name: 'Leave it' }).count()) === 0,
    'other lines of the same file: a line, and no question',
  );
  const look = async (p: Page, name: string) => {
    for (const theme of ['light', 'dark'])
      for (const width of [360, 1280]) {
        await p.setViewportSize({ width, height: width === 360 ? 800 : 900 });
        await p.evaluate(
          (t) => document.documentElement.classList.toggle('dark', t === 'dark'),
          theme,
        );
        await p.waitForTimeout(300);
        const wide = await p.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        check(wide <= 0, `${name}: nothing sticks out at ${width}, ${theme}`);
        if (shots) await p.screenshot({ path: join(shots, `${name}-${width}-${theme}.png`) });
      }
  };
  await look(page, 'line');

  const said = await work(codex, m, 12, 1, 'bbbbbbbb');
  check(said.pause, 'the same lines: her AI, which changed less, is told to stop');
  await finish(codex, m, { outcome: 'failed', errorKind: 'overlap', message: 'x' });
  const card = page.getByRole('region', { name: `Adam’s AI changed the same lines of ${FILE}` });
  await card.waitFor();
  check((await line.count()) === 0, 'the question stands in place of the line');
  check(/Goes on by itself at \d/.test(await card.innerText()), 'it says when it goes on');
  check((await card.getByRole('button').count()) === 3, 'three answers');
  await page.getByRole('img', { name: 'Waits for an answer' }).first().waitFor();
  check(true, 'the list of chats says that it waits');
  await look(page, 'question');

  const other = await open(adam, 'dark', `/chats/${hers}`);
  await other.getByText('Waits for Maya. Goes on by itself at').waitFor();
  check(
    (await other.getByRole('button', { name: 'Leave it' }).count()) === 0,
    'a teammate sees it, and cannot answer',
  );
  await other.goto(`${base}/chats/${his}`);
  await other.getByText(`Maya’s AI changed the same lines of ${FILE}`).waitFor();
  check(true, 'he is told in his own chat, where nothing stops');

  shown = page;
  await card.getByRole('link', { name: 'Show the opening hours' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await card.waitFor({ state: 'detached' });
  await page.getByText(`Adam’s AI changed the same lines of ${FILE}`).waitFor();
  check(true, 'answered with the keyboard: the question goes, the warning stays');
  const next = await codex.call<{ run: { id: string; instructions: string } }>(
    ...(['POST', '/runs/claim', { as: codex.as, workerId: 'e2e', can: ['files'] }] as const),
  );
  check(
    next.run.id === m.id && /leave these files to that AI/.test(next.run.instructions),
    'the same answer goes on at once, and knows what she chose',
  );
  await page.getByRole('link', { name: 'Show the opening hours' }).last().click();
  await page.waitForURL(`**/chats/${his}`);
  check(true, 'the other chat is one click away');
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures.push(String(e));
  console.error(e);
  console.error((await shown?.locator('body').innerText())?.slice(0, 1500));
} finally {
  await browser.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nThe overlap screens behaved as expected.');
