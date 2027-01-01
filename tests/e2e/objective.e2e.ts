/**
 * The Objective of master-plans/2026-12-24-works-like-a-normal-ai.md, from the first sign-in to the
 * pull request, in real Chrome on ONE shared, ISOLATED server: two people, a stand-in GitHub with a
 * real git server, and stand-ins for `docker` and `claude`, so no container, no sign-in and no
 * provider. Everything a person does is a click or a key in the page. The dashboard must already run
 * (default http://127.0.0.1:3317; YCS_DASHBOARD_URL). Usage: pnpm test:e2e:objective.
 * YCS_E2E_SHOTS=<folder> keeps screenshots.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { DockerComputers } from '../../packages/backend/src/computers/docker';
import { startFakeGithub } from '../../packages/backend/test/fake-github';
import { YcsClient } from '../../packages/client/src/index';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { issueCredential } from '../../packages/storage/src/index';
import { standIns } from '../setup/cloud';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-objective-'));
setRepoAllowlistFile(join(dir, 'repositories.json'));
/** 60 characters without a space: the hardest names to fit (E54). */
const ANN = 'Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauern';
const LONG = 'Wolfeschlegelsteinhausenbergerdorffwelchevoralternwarengewis';
/** What only the stand-in says. Any other answer in a chat ends the test. */
const STAND_IN = /^Answered by \d+ with Bash: (true|false), process (\d+)$/;
const FROM_MAC = 'Simulated answer from the Mac.';

// What the server says from here on, for the search at the end.
const said: string[] = [];
for (const m of ['log', 'info', 'warn', 'error'] as const) {
  const print = console[m].bind(console);
  console[m] = (...a: unknown[]) => {
    said.push(a.map(String).join(' '));
    print(...a);
  };
}
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const gh = await startFakeGithub();
gh.account('ann', ANN);
gh.account('ben', LONG);
const repo = gh.repo('acme/shop', { ann: 'admin', ben: 'push' });
gh.serve(repo, join(dir, 'github.git'));
const clone = join(dir, 'mac');
git(dir, 'clone', '-q', repo.dir!, clone);
git(clone, 'checkout', '-q', '-B', 'main');
writeFileSync(join(clone, 'a.txt'), 'one\n');
git(clone, 'add', '-A');
git(clone, 'commit', '-q', '-m', 'initial');
git(clone, 'push', '-q', 'origin', 'main');
git(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git');

const computers = standIns(dir);
const provider = new DockerComputers({ image: 'stand-in', bin: computers.bin });
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  managedRuns: 'on',
  computers: {
    ...{ image: 'unused', provider, signInForAll: true, folder: join(dir, 'c') },
    times: { tickMs: 200 },
  },
  ...gh.options(base),
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
let shown: Page | undefined;
const WIDE = { width: 1280, height: 800 };
/** A new browser of somebody who is signed in to GitHub, and to nothing else. */
async function person(login: string, theme: 'dark' | 'light') {
  const context = await browser.newContext({ viewport: WIDE });
  // tsx names the functions that `overlaps` sends to the page with a helper of its own.
  await context.addInitScript('globalThis.__name = (f) => f');
  // Where the server is, which a real installation knows from its build. No key, no sign-in.
  await context.addInitScript((t) => localStorage.setItem('ycs.theme', t), theme);
  await context.addInitScript((apiUrl) => {
    if (!localStorage.getItem('ycs.connection'))
      localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
  }, `${origin}/v1`);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(`${login}: ${e.message}`));
  gh.browser = gh.account(login);
  return { context, page: (shown = page) };
}

/** Pieces of text, or controls, that lie on each other. What scrolls away under a bar does not count. */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('dialog[open]') ?? document.body;
    type Part = { on: Element; what: string; l: number; t: number; r: number; b: number };
    const parts: Part[] = [];
    const add = (on: Element, what: string, box: DOMRect) => {
      // Also not what a closed "More" keeps to itself.
      if (!on.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
      let [l, t, r, b] = [box.left, box.top, box.right, box.bottom];
      // Only what is seen: a shortened name is cut off by the element around it.
      for (let e: Element | null = on; e; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const c = e.getBoundingClientRect();
        [l, t] = [Math.max(l, c.left), Math.max(t, c.top)];
        [r, b] = [Math.min(r, c.right), Math.min(b, c.bottom)];
      }
      if (r - l > 2 && b - t > 2) parts.push({ on, what, l, t, r, b });
    };
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const text = n.textContent!.trim();
      if (!text || n.parentElement!.closest('option, script, style')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const box of range.getClientRects()) add(n.parentElement!, text.slice(0, 40), box);
    }
    for (const e of root.querySelectorAll('button, select, input, textarea'))
      add(e, e.getAttribute('aria-label') ?? e.tagName, e.getBoundingClientRect());
    const bar = (e: Element | null): Element | null =>
      !e || e === root
        ? null
        : /sticky|absolute|fixed/.test(getComputedStyle(e).position)
          ? e
          : bar(e.parentElement);
    const found: string[] = [];
    parts.forEach((x, i) => {
      for (const y of parts.slice(i + 1)) {
        if (x.on.contains(y.on) || y.on.contains(x.on) || bar(x.on) !== bar(y.on)) continue;
        const wide = Math.min(x.r, y.r) - Math.max(x.l, y.l);
        const high = Math.min(x.b, y.b) - Math.max(x.t, y.t);
        if (wide > 3 && high > 5) found.push(`"${x.what}" on "${y.what}"`);
      }
    });
    return found;
  });
const look = async (page: Page, name: string) => {
  await page.waitForTimeout(600); // what opens has opened
  const extra = await page.evaluate(() =>
    [document.documentElement, document.getElementById('main')!, document.querySelector('dialog')]
      .filter((e) => !!e)
      .reduce((most, e) => Math.max(most, e.scrollWidth - e.clientWidth), 0),
  );
  check(extra <= 0, `${name}: nothing wider than the screen${extra > 0 ? ` (${extra} px)` : ''}`);
  const on = await overlaps(page);
  check(!on.length, `${name}: nothing overlaps${on.length ? ` (${on.join('; ')})` : ''}`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
/** The same page on a phone (E54), and back. */
const phone = async (page: Page, name: string, menu = false) => {
  await page.setViewportSize({ width: 360, height: 760 });
  if (menu) await page.getByRole('button', { name: /^Menu/ }).click();
  await look(page, `${name}-360`);
  if (menu) await page.keyboard.press('Escape');
  await page.setViewportSize(WIDE);
};

const answers = (page: Page) => page.getByText(/^(Answered by|Simulated answer)/);
/** The nth answer of the chat on the page: which process gave it. */
async function answer(page: Page, n: number): Promise<string> {
  const text = await answers(page)
    .nth(n - 1)
    .innerText({ timeout: 40_000 });
  const by = STAND_IN.exec(text.trim())?.[2];
  if (!by) throw new Error(`this answer did not come from the stand-in: ${text}`);
  return by;
}
const say = async (page: Page, text: string) => {
  // While an answer is under way the button stops it.
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('textbox', { name: /^(Describe a task|Reply)$/ }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
};
/** The chat that was open stays for a moment, with a menu and a message box of its own. */
const newPage = async (page: Page) => {
  await page.getByRole('link', { name: 'New chat' }).first().click();
  await page.getByRole('heading', { name: 'What are we building?' }).waitFor();
};
const newChat = async (page: Page, text: string) => {
  await newPage(page);
  await say(page, text);
  await page.waitForURL(/\/chats\/cht_/);
};
/** From the first page to a Claude that is signed in on a computer in the cloud. */
async function signInClaude(page: Page) {
  await page.getByRole('link', { name: 'Connect', exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Sign in Claude').click();
  await button('Continue').click();
  const to = await page.getByRole('link', { name: 'Open Claude' }).getAttribute('href');
  check(to!.startsWith('https://claude.ai/'), 'the page of the provider is one click away');
  await page.getByRole('textbox', { name: 'Code from Claude' }).fill('good-code');
  await button('Sign in').click();
  await button('Connected Claude').waitFor();
}

const mac = new AbortController();
let working: Promise<unknown> = Promise.resolve();
/** Ann's own Codex, on a computer of hers that is on, with a week that is nearly used up. */
async function codexOnMac() {
  const row = app.db.get<{ id: string }>("SELECT id FROM developers WHERE handle = 'ann'")!;
  const { token } = issueCredential(app.db, {
    kind: 'human',
    workspaceId: app.db.get<{ id: string }>(
      'SELECT workspace_id AS id FROM projects ORDER BY rowid DESC LIMIT 1',
    )!.id,
    developerId: row.id,
    label: 'mac',
    nowIso: new Date().toISOString(),
  });
  const baseUrl = `${origin}/v1`;
  const ann = new YcsClient({ baseUrl, token });
  const { developer } = await ann.me();
  const [project] = await ann.listProjects();
  const r = await ann.register({
    agent: {
      ...{ agentKey: 'codex:ann:mac', provider: 'codex', displayName: 'Codex' },
      ...{ origin: 'test_client', capabilities: ['managed_runs'] },
    },
    developer: { handle: developer!.handle, displayName: developer!.displayName },
    session: { project: project!.id, repository: 'shop', providerSessionRef: 'mac' },
  } as Parameters<typeof ann.register>[0]);
  const own = new YcsClient({ baseUrl, token: r.credential!.token });
  await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  await own.reportUsage(r.agent.id, {
    source: 'observed',
    windows: [
      { kind: 'five_hour', usedPercent: 0, resetsAt: inHours(5) },
      { kind: 'week', usedPercent: 98, resetsAt: inHours(50) },
    ],
  });
  const executor = new SimulatedExecutor([{ ok: { reply: FROM_MAC } }]);
  working = runWorker({
    ...{ client: own, agentId: r.agent.id, workerId: 'mac', executor, signal: mac.signal },
    ...{ workRoot: join(dir, 'mac-runs'), worktreeRoot: join(dir, 'mac-trees') },
  });
  working.catch((e: Error) => failures.push(`the Mac stopped: ${e.message}`));
  return executor;
}

/** The provider's own login, on the person's own disk: the one place for it. And the stand-in itself. */
const NOT_SEARCHED = new Set(['.credentials.json', 'claude']);
/** Every file below `at` as text. Git packs what it keeps, so its objects are read by git. */
function everything(at: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile() && !NOT_SEARCHED.has(e.name)) out.push(readFileSync(path, 'latin1'));
      if (e.isDirectory() && e.name === 'objects')
        out.push(
          execFileSync('git', ['cat-file', '--batch', '--batch-all-objects'], {
            cwd: dirname(path),
            encoding: 'latin1',
            maxBuffer: 1 << 28,
          }),
        );
    }
  };
  walk(at);
  return out.join('\n');
}

try {
  // 1. Nothing installed: GitHub, a computer in the cloud, Claude on it, an answer.
  const ann = await person('ann', 'light');
  await ann.page.goto(base);
  await ann.page.getByRole('link', { name: 'Use in browser' }).first().click();
  await ann.page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await ann.page.getByRole('heading', { name: 'Connect a repository' }).waitFor();
  await ann.page.getByRole('button', { name: 'Connect', exact: true }).click();
  // Without an AI the page to connect one follows soon.
  await ann.page
    .getByRole('heading', { name: /^(What are we building\?|Connect your AI)$/ })
    .first()
    .waitFor();
  await signInClaude(ann.page);
  await newChat(ann.page, 'Which price does the shop show?');
  const first = await answer(ann.page, 1);
  const annsChat = ann.page.url();
  check(true, '1: signed in, got a computer in the cloud, signed in to Claude, got an answer');
  await look(ann.page, 'first-answer-1280');

  // 2. The program that answered is still there and takes the next message.
  await say(ann.page, 'And tomorrow?');
  check((await answer(ann.page, 2)) === first, '2: the same running process answered again');

  // 3. A week at 98 % is still hours of work.
  const codex = await codexOnMac();
  await newPage(ann.page);
  await ann.page.getByRole('button', { name: 'Model: Auto' }).click();
  const choice = ann.page.getByRole('radio', { name: /ChatGPT/ });
  await choice.waitFor();
  // The page shows what it knew, and what the server says as soon as that is there.
  const left = choice.filter({ hasText: '2% left this week' }).waitFor({ timeout: 5_000 });
  check(await left.then(() => true).catch(() => false), '3: the page says what is left of it');
  await look(ann.page, 'codex-98-1280');
  await choice.click();
  await say(ann.page, 'Now you');
  await ann.page.waitForURL(/\/chats\/cht_/);
  await ann.page.getByText(FROM_MAC).first().waitFor();
  await ann.page.reload();
  await ann.page.getByRole('button', { name: 'Model: ChatGPT' }).waitFor();
  await say(ann.page, 'And again');
  await ann.page.getByText(FROM_MAC).nth(1).waitFor();
  check(codex.calls.length === 2, '3: Codex at 98 % of its week is still used');

  // 4. A teammate, whom GitHub already lets in, asks about Ann's chat.
  const ben = await person('ben', 'dark');
  await ben.page.goto(base);
  await ben.page.getByRole('link', { name: 'Use in browser' }).first().click();
  await ben.page.getByRole('button', { name: 'Continue with GitHub' }).click();
  // Without an AI the page to connect one follows soon.
  await ben.page
    .getByRole('heading', { name: /^(What are we building\?|Connect your AI)$/ })
    .first()
    .waitFor();
  await signInClaude(ben.page);
  await newChat(ben.page, 'ASK Which price is it now?');
  const bens = await answer(ben.page, 1);
  check(bens !== first, 'each person has a computer of their own');
  await ben.page.getByText(`Claude asks ${ANN}`).waitFor();
  await phone(ben.page, 'asking');
  shown = ann.page;
  const allow = ann.page.getByRole('button', { name: `Allow ${LONG}’s question` });
  await allow.first().waitFor();
  await phone(ann.page, 'question-menu', true);
  // The one place that is there on every page. After this click nobody does anything.
  await allow.first().click();
  shown = ben.page;
  await ben.page.getByText(`${ANN}’s Claude answers`).waitFor({ timeout: 40_000 });
  const reply = await answer(ben.page, 2);
  const after = await answer(ben.page, 3);
  check(reply !== bens, '4: one click on Allow, and the answer of Ann’s AI arrives in Ben’s chat');
  check(
    computers
      .prompts()
      .some((p) => p.includes(`Claude (${ANN}) answers the question: Answered by`)) &&
      /^\d+$/.test(after),
    '4: his chat goes on by itself, with that answer',
  );
  await look(ben.page, 'answered-1280');
  await phone(ben.page, 'answered');
  await phone(ben.page, 'member-menu', true);

  // 5. Changes made in the cloud become a pull request.
  shown = ann.page;
  await ann.page.goto(annsChat);
  await say(ann.page, 'WRITE price.txt');
  const create = ann.page.getByRole('button', { name: 'Create PR' });
  await create.waitFor({ timeout: 40_000 });
  const branch = git(repo.dir!, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/agentycs');
  check(
    git(repo.dir!, 'show', `${branch}:price.txt`) === 'written by the stand-in',
    '5: the cloud computer cloned the repository and pushed the change',
  );
  await create.click();
  await ann.page.getByRole('link', { name: /^PR #\d+ open$/ }).waitFor();
  check(
    repo.pulls.length === 1 && repo.pulls[0]!.head === branch,
    '5: one click on Create PR opened the pull request',
  );
  await look(ann.page, 'pull-request-1280');
  await phone(ann.page, 'pull-request');

  // 6. The founder looks at one person's chats.
  const sidebar = ann.page.getByRole('navigation', { name: 'Primary' });
  const team = sidebar.getByRole('region', { name: 'Team' });
  const row = (at: typeof sidebar) =>
    at.getByRole('region', { name: 'Team' }).getByRole('button', { name: new RegExp(LONG) });
  await row(sidebar).click();
  await team.getByRole('link', { name: /Which price is it now/ }).waitFor();
  check((await team.getByRole('link').count()) === 1, '6: the founder sees that person’s chats');
  await look(ann.page, 'whose-chats-1280');
  await sidebar.getByRole('searchbox', { name: 'Search chats' }).fill('price');
  await sidebar.getByRole('combobox', { name: 'Whose chats' }).selectOption({ label: LONG });
  const found = sidebar.getByRole('list', { name: 'Found' });
  await found.getByRole('link', { name: /Which price is it now/ }).waitFor();
  check((await found.getByRole('link').count()) === 1, '6: search can be for one person');
  await look(ann.page, 'whose-search-1280');
  await sidebar.getByRole('combobox', { name: 'Whose chats' }).selectOption({ label: 'Everyone' });
  await found.getByRole('link', { name: /Which price does the shop show/ }).waitFor();
  check((await found.getByRole('link').count()) === 2, '6: and finds everybody’s without one');
  await sidebar.getByRole('searchbox', { name: 'Search chats' }).fill('');
  // On a phone the menu has the same list.
  await ann.page.setViewportSize({ width: 360, height: 760 });
  await ann.page.getByRole('button', { name: 'Menu' }).click();
  const menu = ann.page.getByRole('dialog', { name: 'Menu' });
  await row(menu).click();
  await menu.getByRole('link', { name: /Which price is it now/ }).waitFor();
  await look(ann.page, 'whose-chats-360');
  await menu.getByRole('link', { name: /Which price is it now/ }).click();
  await ann.page.getByText(`Only ${LONG} can write here.`).waitFor();
  await look(ann.page, 'their-chat-360');
  for (const path of ['connect', 'team', 'settings']) {
    await ann.page.goto(`${base}/${path}`);
    await ann.page.getByRole('heading', { level: 1 }).waitFor();
    await ann.page
      .getByText(LONG)
      .first()
      .waitFor({ state: 'attached' })
      .catch(() => {});
    await look(ann.page, `${path}-360`);
  }
  shown = ben.page;
  await ben.page.getByRole('searchbox', { name: 'Search chats' }).fill('price');
  const hits = ben.page.getByRole('list', { name: 'Found' }).getByRole('link');
  await hits.first().waitFor();
  // (1.26.0) A chat is its person's and the founder's: a teammate does not find it.
  check((await hits.count()) === 1, '6: a member finds their own chats only');
  check(
    (await ben.page.getByRole('combobox', { name: 'Whose chats' }).count()) === 0,
    '6: a member has no such choice, also when searching',
  );
  await ben.page.getByRole('searchbox', { name: 'Search chats' }).fill('');
  await ben.page.getByRole('region', { name: 'Team' }).waitFor();
  check(
    (await ben.page.getByRole('combobox', { name: 'Whose chats' }).count()) === 0,
    '6: nor in the list',
  );

  // 7. (N2) What was used to sign in is nowhere but where it belongs.
  const cookies = (await Promise.all([ann, ben].map((p) => p.context.cookies()))).flat();
  const secrets = [
    ...gh.secrets,
    ...cookies.map((c) => c.value),
    ...['LOGIN-OF', 'good-code', gh.app.clientSecret],
  ];
  const kinds = ['ghs_', 'ghu_', 'code_'].every((k) => gh.secrets.some((s) => s.startsWith(k)));
  check(kinds && cookies.some((c) => c.name === 'ycs_session'), 'N2: there is something to find');
  const storage = await Promise.all(
    [ann, ben].map((p) => p.page.evaluate(() => JSON.stringify({ ...localStorage }))),
  );
  const chats = app.db.all<{ doc: string }>('SELECT doc FROM runs').map((r) => r.doc);
  const places: Record<string, [text: string, has: string]> = {
    // Everything on the server's disk and on the computers: database, their log, clones, worktrees.
    'the disk': [everything(dir), 'written by the stand-in'],
    'the server log': [said.join('\n'), '1: signed in'],
    prompts: [computers.prompts().join('\n'), 'Which price is it now?'],
    'prompts on the Mac': [codex.calls.map((c) => c.prompt).join('\n'), 'And again'],
    answers: [chats.join('\n'), 'Answered by'],
    'commands for docker': [JSON.stringify(computers.calls()), '"login"'],
    'the pages’ own storage': [storage.join('\n'), 'apiUrl'],
  };
  for (const [name, [text, has]] of Object.entries(places)) {
    // A search that cannot find what is there proves nothing.
    check(text.includes(has), `N2: ${name} can be searched`);
    const hits = secrets.filter((s) => s && text.includes(s)).map((s) => s.slice(0, 8));
    check(
      !hits.length,
      `N2: no token, cookie or login in ${name}${hits.length ? `: ${hits}` : ''}`,
    );
  }
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (e) {
  failures.push(String(e));
  console.error(e);
  console.error((await shown?.locator('body').innerText())?.slice(0, 1_500));
  if (shots) await shown?.screenshot({ path: join(shots, 'failure.png') });
} finally {
  await browser.close();
  mac.abort();
  await working.catch(() => {});
  for (const c of app.db.all<{ id: string; uid: number }>('SELECT id, uid FROM computers'))
    await provider.remove({ ...c, folder: '' }).catch(() => {});
  app.server.closeAllConnections();
  await app.close();
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\n${failures.length} failure(s)`);
  process.exit(1);
}
console.log('\nThe whole Objective works.');
process.exit(0);
