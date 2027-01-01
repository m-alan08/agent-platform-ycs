/**
 * The team page, in real Chrome against an ISOLATED shared server: nobody working, 25 working, what
 * waits and why, what AIs told each other, the current step while it changes, how often it asks, and
 * a teammate who may not see all of it. The dashboard must already run (default
 * http://127.0.0.1:3317; YCS_DASHBOARD_URL). Usage: pnpm test:e2e:team. YCS_E2E_SHOTS=<folder> keeps
 * screenshots.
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
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-team-'));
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
      ...{ as: b.p.ref, project: b.project, text, agentId: b.as.id },
    })
  ).chat.id;
const claim = async (b: Bot) => {
  const can = ['files', 'questions'];
  return (await b.call<{ run: Held }>('POST', '/runs/claim', { as: b.as, workerId: 'e2e', can }))
    .run;
};
const finish = (b: Bot, r: Held, body: object) =>
  b.call('POST', `/runs/${r.id}/complete`, { as: b.as, leaseToken: r.lease.token, ...body });
const replied = (reply: string, more = {}) => ({
  outcome: 'succeeded',
  result: { output: { acknowledged: true, outcome: 'completed', summary: reply, reply, ...more } },
});
let seq = 0;
const live = (b: Bot, r: Held, more: object) =>
  b.call('POST', `/runs/${r.id}/live`, {
    ...{ as: b.as, leaseToken: r.lease.token, seq: ++seq },
    ...{ text: '', thinking: 'Hm.', thinkingSeconds: 4, ...more },
  });

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
const open = async (p: Person, theme: 'dark' | 'light') => {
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
  await page.goto(`${base}/team`, { waitUntil: 'domcontentloaded' });
  return (shown = page);
};
const part = (page: Page, title: string) =>
  page.locator('main section').filter({ has: page.getByRole('heading', { name: title }) });

try {
  const fay = person('Fay', 'owner');
  const maya = person('Maya', 'member');
  const bob = person('Bob', 'member');
  await fay.call('POST', '/projects', { slug: 'shop', name: 'Shop' });
  await maya.call('POST', '/projects', { slug: 'lab', name: 'Lab' });
  for (const p of [maya, bob])
    await fay.call('POST', '/projects/shop/access', { developer: p.handle });
  const claude = await bot(fay, 'Claude', 'claude-code');
  const codex = await bot(maya, 'Codex', 'codex');
  const bobs = await bot(bob, 'Claude', 'claude-code');
  const secret = await bot(maya, 'Claude', 'claude-code', 'lab');

  const page = await open(fay, 'light');
  await page.getByText('Nobody is working right now.').waitFor();
  check((await part(page, 'Waiting').count()) === 0, 'nobody working: says so, and nothing more');
  check((await part(page, 'Between AIs').count()) === 0, 'nothing said: no empty part');

  // What waits: a question, a limit, a computer that is off, a sign-in.
  const theirs = await chat(bobs, 'Choose the port');
  await finish(bobs, await claim(bobs), replied('The port is 81.'));
  await chat(claude, 'Set up the proxy for the shop');
  await finish(
    claude,
    await claim(claude),
    replied('I wait.', {
      questions: [{ chatId: theirs, text: 'Which port do you use, and may I change it?' }],
      teamMessages: [{ chatId: theirs, text: 'The proxy now listens on its own network.' }],
    }),
  );
  const failed = { outcome: 'failed', message: 'x' };
  await chat(bobs, 'Translate the start page');
  await finish(bobs, await claim(bobs), { ...failed, errorKind: 'auth' });
  await chat(claude, 'Compare three payment providers');
  await finish(claude, await claim(claude), {
    ...{ ...failed, errorKind: 'usage_limit', retryAfterSeconds: 3600 },
  });
  const off = await bot(bob, 'Codex', 'codex');
  await chat(off, 'Write the newsletter');
  const waiting = part(page, 'Waiting');
  for (const label of ['Waits for Bob', /^At its limit until /, 'Computer off', 'Signed out'])
    await waiting.getByText(label, { exact: true }).waitFor();
  check(true, 'waiting: each says why, without a reload');

  await chat(secret, 'Secret plan of the lab');
  await claim(secret);
  await chat(codex, 'Find out why the checkout is slow on phones');
  const run = await claim(codex);
  const working = part(page, 'Working now');
  await working.getByText('Find out why the checkout is slow').waitFor();
  await working.getByText('Secret plan of the lab').waitFor();
  await live(codex, run, { steps: [{ kind: 'search', text: 'slow checkout' }] });
  await working.getByText('Searched the web for “slow checkout”').waitFor({ timeout: 6000 });
  check(true, 'working: the step shows by itself');
  await live(codex, run, { steps: [{ kind: 'code', text: '<img src=x onerror=alert(1)>' }] });
  await working.getByText('Ran code: <img src=x').waitFor({ timeout: 6000 });
  check((await page.locator('main img').count()) === 0, 'working: a step is never HTML');

  // Reports twice a second for eight seconds: no more than one request every two.
  let asked = 0;
  page.on('request', (r) => {
    if (r.method() === 'GET' && r.url().endsWith('/v1/team')) asked++;
  });
  const busy = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(400))
      await live(codex, run, { steps: [{ kind: 'file', text: `part-${seq}.md` }] });
  };
  await busy(8000);
  check(asked >= 2 && asked <= 5, `live: at most one request every 2 s (${asked} in 8 s)`);
  const hide = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await page.waitForTimeout(500);
  asked = 0;
  await busy(4000);
  check(asked === 0, 'live: a hidden page asks nothing');
  await live(codex, run, { steps: [{ kind: 'page', text: 'https://web.dev/articles/inp' }] });
  await hide(false);
  await working.getByText('Opened web.dev/articles/inp').waitFor({ timeout: 6000 });
  check(true, 'live: and catches up when it is seen again');

  const between = part(page, 'Between AIs');
  await between.getByText('Fay’s Claude asks Bob').waitFor();
  await between.getByText('Fay’s Claude tells Bob').waitFor();
  check((await between.getByText('Waits for Bob').count()) === 1, 'between AIs: state and names');

  // The founder adds people from here: the audit of 30 December found no way to on this page.
  await page.getByRole('button', { name: 'Add people' }).click();
  await page
    .getByRole('region', { name: 'Add people' })
    .getByRole('button', { name: 'Copy link' })
    .waitFor();
  await page.getByRole('button', { name: 'Add people' }).click();
  check(true, 'founder: adds people from the team page');

  const look = async (p: Page, name: string) => {
    for (const width of [360, 1280]) {
      await p.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      await p.waitForTimeout(400);
      const wide = await p.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      check(wide <= 0, `${name}, ${width} px: nothing wider than the screen`);
      if (shots) await p.screenshot({ path: join(shots, `${name}-${width}.png`) });
    }
  };
  await look(page, 'founder-light');

  // A member sees the chats of their projects, and no trace of the rest.
  const other = await open(bob, 'dark');
  await part(other, 'Working now').getByText('Find out why the checkout is slow').waitFor();
  check(
    !/secret/i.test(await other.locator('main').innerText()),
    'member: nothing of a project of others',
  );
  check(
    (await other.getByRole('button', { name: 'Add people' }).count()) === 0,
    'member: cannot add people',
  );
  await look(other, 'member-dark');
  await other.context().close();
  shown = page;

  // Many at once.
  for (let i = 1; i <= 24; i++) {
    await chat(codex, `Batch ${i}`);
    await claim(codex);
  }
  const all = working.getByRole('button', { name: 'Show all 26' });
  await all.waitFor();
  check((await working.getByRole('listitem').count()) === 20, 'many: the newest 20');
  await all.press('Enter');
  check((await working.getByRole('listitem').count()) === 26, 'many: one key shows all');
  check(
    await working
      .getByRole('button', { name: 'Show less' })
      .evaluate((b) => b === document.activeElement),
    'many: the focus stays',
  );
  await working.getByRole('link', { name: 'Batch 24' }).press('Enter');
  await page.waitForURL('**/chats/cht_*');
  check(true, 'many: a title opens its chat');
  // The ring beside the name: every limit of the AI in use, in that AI's own words.
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const report = (b: Bot, body: object) =>
    b.call('POST', `/agents/${b.as.id}/usage`, { source: 'observed', ...body });
  await report(secret, {
    windows: [
      { kind: 'five_hour', usedPercent: 40, resetsAt: inHours(2) },
      { kind: 'week', usedPercent: 86, resetsAt: inHours(60) },
    ],
    models: [{ kind: 'week', usedPercent: 12, resetsAt: inHours(60), model: 'fable' }],
  });
  await report(codex, { windows: [{ kind: 'week', usedPercent: 97, resetsAt: inHours(30) }] });
  await chat(secret, 'Plan the lab');
  const hers = await open(maya, 'light');
  const ring = hers.getByRole('button', { name: 'Usage' });
  await ring.waitFor();
  const name = hers.getByRole('link', { name: 'Settings' });
  const [nameBox, ringBox] = [await name.boundingBox(), await ring.boundingBox()];
  check(
    !!nameBox && !!ringBox && Math.abs(ringBox.x - (nameBox.x + nameBox.width)) < 8,
    'usage: the ring stands right beside the name',
  );
  await ring.click();
  const limits = hers.getByRole('dialog', { name: 'Usage' });
  const bars = () => limits.getByRole('progressbar').evaluateAll((l) => l.map((b) => b.ariaLabel));
  const pick = (ai: string) => limits.getByRole('radio', { name: ai }).click();
  await pick('Claude');
  await limits.getByText('Weekly · Fable').waitFor();
  check(
    (await bars()).join() === 'Current session,Weekly · All models,Weekly · Fable',
    `usage: Claude's session, week and the model's own limit (${(await bars()).join()})`,
  );
  check(
    (await limits.getByText('86% used').count()) === 1 &&
      (await limits.getByText(/^Resets /).count()) === 3,
    'usage: how much is used, and when each resets',
  );
  if (shots) await hers.screenshot({ path: join(shots, 'usage-claude.png') });
  await pick('ChatGPT');
  await limits.getByText('97% used').waitFor();
  check((await bars()).join() === 'Weekly limit', 'usage: another AI has its own limits');
  if (shots) await hers.screenshot({ path: join(shots, 'usage-codex.png') });
  const onTop = await limits.evaluate((d) => {
    const r = d.getBoundingClientRect();
    for (let x = r.left + 4; x < r.right; x += 16)
      for (let y = r.top + 4; y < r.bottom; y += 16)
        if (!d.contains(document.elementFromPoint(x, y))) return false;
    return r.left >= 0 && r.right <= innerWidth;
  });
  check(onTop, 'usage: nothing of the page lies over it, and none of it is cut off');
  await limits.getByRole('radio', { name: 'ChatGPT' }).press('ArrowLeft');
  await limits.getByText('Weekly · Fable').waitFor();
  check(true, 'usage: the arrow keys go from one AI to the next');
  await hers.keyboard.press('Escape');
  await limits.waitFor({ state: 'detached' });
  check(
    await ring.evaluate((b) => b === document.activeElement),
    'usage: Escape closes it and gives the focus back',
  );
  // Her chats stand under the repository they work in, each of which folds.
  const yours = hers.getByRole('region', { name: 'Yours' });
  const lab = yours.getByRole('group', { name: 'Lab' });
  await lab.getByRole('link', { name: 'Plan the lab' }).waitFor();
  const shop = yours.getByRole('group', { name: 'Shop' });
  check((await shop.getByRole('link').count()) === 5, 'repositories: the newest five of each');
  await shop.getByRole('button', { name: 'Shop' }).click();
  await shop.getByRole('button', { name: 'Shop', expanded: false }).waitFor();
  check(
    (await shop.getByRole('link').count()) === 0 && (await lab.getByRole('link').count()) > 0,
    'repositories: one folds, the other stays',
  );
  await shop.getByRole('button', { name: 'Shop' }).click();
  const box = async (name: string) =>
    (await hers.getByRole('region', { name }).first().boundingBox())?.y ?? 0;
  check(
    (await box('Yours')) < (await box('Team')),
    'sidebar: one’s own chats stand above the team',
  );
  // What waits for her stands on top: a chat whose AI could not answer.
  await report(codex, { windows: [{ kind: 'week', usedPercent: 10, resetsAt: inHours(30) }] });
  const broken = await chat(codex, 'Rename the tax helper');
  const stateOf = async (id: string) =>
    (await maya.call<Array<{ id: string; status: { state: string } }>>('GET', '/chats')).find(
      (c) => c.id === id,
    )!.status.state;
  // Whatever else of hers still waits for a computer is taken first. `forbidden` is not tried again.
  for (let i = 0; i < 40 && (await stateOf(broken)) !== 'failed'; i++)
    await finish(codex, await claim(codex), {
      ...{ outcome: 'failed', errorKind: 'forbidden', message: 'It broke.' },
    });
  const needs = hers.getByRole('region', { name: 'Needs you' });
  await needs.getByRole('link', { name: /Rename the tax helper/ }).waitFor();
  check(
    (await box('Needs you')) < (await box('Yours')),
    'needs you: what waits for the person stands above their chats',
  );
  // She hands it to Bob, who takes it into a chat of his own.
  await hers.goto(`${base}/chats/${broken}`);
  await hers
    .locator('header')
    .getByRole('button', { name: /Rename the tax helper/ })
    .click();
  await hers.getByRole('menuitem', { name: 'Hand over' }).click();
  const give = hers.getByRole('dialog', { name: 'Hand over' });
  await give.getByLabel('What is left to do').fill('Only the tests are left.');
  check(
    (await give.getByRole('button', { name: 'Maya' }).count()) === 0,
    'hand over: not to oneself',
  );
  await give.getByRole('button', { name: 'Bob' }).click();
  await hers
    .getByText(/Handed to Bob|Waiting on Bob/)
    .first()
    .waitFor();
  check(true, 'hand over: from the chat’s own menu, to a teammate');
  const his = await open(bob, 'light');
  const waits = his.getByRole('region', { name: 'Needs you' });
  await waits.getByText('Maya hands over').waitFor();
  await waits.getByText('Only the tests are left.').waitFor();
  if (shots) await his.screenshot({ path: join(shots, 'needs-you.png') });
  await waits.getByRole('button', { name: 'Take' }).click();
  await his.waitForURL('**/chats/cht_*');
  await his
    .locator('#chat')
    .getByText(/hands this work over to me/)
    .first()
    .waitFor();
  check(!his.url().endsWith(broken), 'hand over: the teammate goes on in a chat of their own');
  check(
    (await his.getByRole('region', { name: 'Needs you' }).getByText('Maya hands over').count()) ===
      0,
    'hand over: once taken it waits no longer',
  );
  const denied = await bob.call('GET', `/chats/${broken}`).then(
    () => false,
    () => true,
  );
  check(denied, 'hand over: the first chat stays private');
  await his.context().close();
  shown = hers;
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
console.log('\nThe team page behaved as expected.');
