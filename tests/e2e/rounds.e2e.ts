/**
 * Many rounds of a team in its channel, in real Chrome against an ISOLATED shared server: everybody
 * asks every AI by "@", its person allows it once, always or not at all, and everybody reads the answer.
 * Meanwhile a person joins, an AI connects, one is at its limit, two ask at once and somebody leaves.
 * The AIs are typed answers; no model is called. The dashboard must already run (YCS_DASHBOARD_URL).
 * Usage: pnpm test:e2e:rounds [rounds]. YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { type ChannelsView, newId } from '../../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src/index';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const rounds = Number(process.argv[2] ?? 2);
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-rounds-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  auth: 'required',
  managedRuns: 'on',
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
const db = app.db;
const now = () => new Date().toISOString();
const failures: string[] = [];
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

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
const waits: number[] = [];

async function round(n: number) {
  const phone = n % 2 === 0;
  let asked = 0;
  const check = (ok: boolean, msg: string) => {
    if (ok) return void asked++;
    console.log(`FAIL round ${n}: ${msg}`);
    failures.push(msg);
  };
  const ws = db.tx(() => createWorkspace(db, `acme-${n}`, `Acme ${n}`, now()));
  const person = (name: string, role: 'owner' | 'member' = 'member') => {
    const id = newId('developer');
    const handle = `${name.toLowerCase()}-${n}`;
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: name, createdAt: now() }),
    );
    addMember(db, ws.id, id, role, now());
    const of = { kind: 'human' as const, workspaceId: ws.id, developerId: id };
    const { token } = issueCredential(db, { ...of, label: 'e2e', nowIso: now() });
    return { id, name, handle, token, call: caller(token) };
  };
  type Person = ReturnType<typeof person>;
  const project = `shop-${n}`;
  const bot = async (owner: Person, name: string, provider: string) => {
    const r = await owner.call<{ agent: { id: string }; credential: { token: string } }>(
      'POST',
      '/agents/register',
      {
        agent: {
          ...{ agentKey: `${owner.handle}:${name}`, provider, displayName: name, origin: 'live' },
          capabilities: ['managed_runs'],
        },
        developer: { handle: owner.handle },
        session: { project, status: 'idle' },
      },
    );
    const as = { kind: 'agent' as const, id: r.agent.id };
    return { name, owner, as, call: caller(r.credential.token) };
  };
  type Bot = Awaited<ReturnType<typeof bot>>;
  const open = async (p: Person, path: string, width = 1280) => {
    const context = await browser.newContext({
      viewport: { width, height: 820 },
      ...(width < 500 ? { hasTouch: true, isMobile: true } : {}),
      locale: 'en-GB',
    });
    await context.addInitScript(
      ([apiUrl, token]) =>
        localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl, token })),
      [api, p.token],
    );
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base + path, { waitUntil: 'domcontentloaded' });
    await box(page).waitFor();
    return page;
  };
  const box = (page: Page) => page.getByPlaceholder('Message everyone, or @ an AI');
  const post = (page: Page, text: string) =>
    page.getByRole('log', { name: 'Messages' }).getByRole('article').filter({ hasText: text });

  const maya = person('Maya', 'owner');
  const sam = person('Sam');
  await maya.call('POST', '/projects', { slug: project, name: project });
  const join = (p: Person) =>
    maya.call('POST', `/projects/${project}/access`, { developer: p.handle });
  await join(sam);
  // Now and then among other repositories.
  if (n % 3 === 0)
    for (const other of ['api', 'zoo'])
      await maya.call('POST', '/projects', { slug: `${other}-${n}`, name: other });
  const { projects } = await maya.call<ChannelsView>('GET', `/channels?as=human:${maya.id}`);
  const channel = projects.find((p) => p.name === project)!.channels[0]!;
  const home = `/channels/${channel.id}`;
  const pages = new Map<Person, Page>([
    [maya, await open(maya, home)],
    [sam, await open(sam, home, phone ? 360 : 1280)],
  ]);
  const bots = [
    await bot(maya, 'Claude', 'claude-code'),
    await bot(maya, 'Gemini', 'other'),
    await bot(sam, 'ChatGPT', 'codex'),
    await bot(sam, 'Grok', 'other'),
  ];
  // Somebody joins while the others look, and connects an AI of the same name as another one.
  const priya = person('Priya');
  await join(priya);
  bots.push(await bot(priya, 'Gemini', 'other'));
  pages.set(priya, await open(priya, home));

  const write = async (p: Person, b: Bot, words: string) => {
    const page = pages.get(p)!;
    const label = p === b.owner ? `Your ${b.name}` : `${b.owner.name}’s ${b.name}`;
    await box(page).pressSequentially(`@${b.name}`);
    const row = page
      .getByRole('listbox', { name: 'People and AIs' })
      .getByRole('option', { name: new RegExp(`${b.owner.name}’s ${b.name}`) });
    await row.first().waitFor({ timeout: 6_000 });
    check((await row.count()) === 1, `${p.name}: one row for ${label}`);
    if (page.viewportSize()!.width < 500) await row.tap();
    else await row.click();
    await box(page).pressSequentially(words);
    if (page.viewportSize()!.width < 500)
      await page.getByRole('button', { name: 'Send', exact: true }).tap();
    else await box(page).press('Enter');
    await post(page, words).waitFor();
  };
  const claim = (b: Bot) =>
    b.call<{ run: { id: string; question?: unknown; lease: { token: string } } | null }>(
      'POST',
      '/runs/claim',
      { as: b.as, workerId: 'e2e', can: ['files', 'questions'] },
    );
  const answers = async (b: Bot, words: string) => {
    const from = performance.now();
    let run = (await claim(b)).run;
    while (!run && performance.now() - from < 3_000) {
      await new Promise((ok) => setTimeout(ok, 50));
      run = (await claim(b)).run;
    }
    if (!run) return check(false, `${b.owner.name}’s ${b.name} got nothing to answer`);
    waits.push(performance.now() - from);
    await b.call('POST', `/runs/${run.id}/complete`, {
      ...{ as: b.as, leaseToken: run.lease.token, outcome: 'succeeded' },
      result: {
        output: { acknowledged: true, outcome: 'completed', summary: words, reply: words },
      },
    });
  };
  const reads = async (p: Person, words: string, reply: string) => {
    const page = pages.get(p)!;
    await post(page, words)
      .getByRole('button', { name: /^\d+ repl/ })
      .click();
    const there = page.getByRole('log', { name: 'Replies' }).getByText(reply);
    await there.waitFor();
    check(true, 'read');
    await page.getByRole('button', { name: /^(Close thread|Back)$/ }).click();
    await there.waitFor({ state: 'detached' });
  };

  const always = new Set<string>();
  let turn = n;
  for (const p of pages.keys())
    for (const b of bots) {
      const words = `round ${n} question ${++turn}?`;
      const reply = `Answer ${turn} from ${b.name}.`;
      try {
        await write(p, b, words);
        const key = `${p.id}:${b.owner.id}`;
        if (p !== b.owner && !always.has(key)) {
          check(!(await claim(b)).run, `${b.name} waits for ${b.owner.name}`);
          const card = post(pages.get(b.owner)!, words);
          const what = turn % 4;
          const button = (name: string) => card.getByRole('button', { name }).first();
          await button('Allow').waitFor();
          if (what === 0) {
            await button('Dismiss').click();
            await post(pages.get(p)!, words)
              .getByText(/^Dismissed/)
              .waitFor();
            check(!(await claim(b)).run, `${b.name} was dismissed`);
            continue;
          }
          if (what === 1) always.add(key);
          await button(what === 1 ? 'Always allow' : 'Allow').click();
        }
        await answers(b, reply);
        for (const reader of pages.keys()) await reads(reader, words, reply);
      } catch (e) {
        check(false, `${p.name} asks ${b.owner.name}’s ${b.name}: ${String(e).split('\n')[0]}`);
        if (shots)
          for (const [who, page] of pages)
            await page.screenshot({ path: `${shots}/round-${n}-${turn}-${who.name}.png` });
        for (const page of pages.values()) {
          await page.goto(base + home, { waitUntil: 'domcontentloaded' });
          await box(page).waitFor();
          await box(page).fill('');
        }
      }
    }
  // Two at once, of one AI.
  try {
    const b = bots[4]!;
    const both = [maya, sam].map((p) => [p, `both ${n} ${p.name}?`] as const);
    await Promise.all(both.map(([p, words]) => write(p, b, words)));
    for (const [p, words] of both)
      if (!always.has(`${p.id}:${priya.id}`))
        await post(pages.get(priya)!, words).getByRole('button', { name: 'Allow' }).first().click();
    await answers(b, 'One of two.');
    await answers(b, 'One of two.');
    for (const [p, words] of both) await reads(p, words, 'One of two.');
    // Who left is not offered any more, nor is their AI, while the page stays open.
    db.run('DELETE FROM project_access WHERE developer_id = ?', priya.id);
    const page = pages.get(maya)!;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await box(page).pressSequentially('@');
    const list = page.getByRole('listbox', { name: 'People and AIs' });
    await list.getByRole('option').first().waitFor();
    const names = (await list.getByRole('option').allInnerTexts()).join(' ');
    check(!names.includes('Priya'), `who left is not offered (${names.replace(/\s+/g, ' ')})`);
  } catch (e) {
    check(false, `two at once, one leaves: ${String(e).split('\n')[0]}`);
  }
  if (shots) await pages.get(maya)!.screenshot({ path: `${shots}/round-${n}.png` });
  for (const page of pages.values()) await page.context().close();
  console.log(`ok   round ${n}: ${asked} checks${phone ? ', one on a phone' : ''}`);
}

try {
  // Two rounds at a time.
  for (let n = 1; n <= rounds; n += 2)
    await Promise.all([round(n), ...(n < rounds ? [round(n + 1)] : [])]);
} finally {
  await browser.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
waits.sort((a, b) => a - b);
const slowest = waits.at(-1) ?? 0;
console.log(`from the yes to the AI: at most ${Math.round(slowest)} ms (${waits.length} answers)`);
if (slowest > 500) failures.push(`the AI began after ${Math.round(slowest)} ms`);
if (errors.length) failures.push(`page errors: ${[...new Set(errors)].join(' | ')}`);
if (failures.length) {
  console.log(`\n${failures.length} failure(s)\n${failures.slice(0, 40).join('\n')}`);
  process.exit(1);
}
console.log('\nAll rounds passed.');
