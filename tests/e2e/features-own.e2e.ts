/**
 * The screens of 1.32.0 and 1.35.0 in ONE person's chat, clicked through in real Chrome: what a pull
 * request needs ("Fix", "Keep this pull request green"), a second AI's review ("Fix these"), the
 * limits and their pace, "continues at" when every AI is at its limit, the brief at a takeover, going
 * back to an earlier answer, comments on lines, a chat from an issue, a message sent later, the same
 * message to several AIs ("Keep this one"), and a line for the project's guide ("Add").
 *
 * Against an ISOLATED backend with the real worker, stand-ins for the AIs (no model is called) and a
 * stand-in GitHub that has a real git server. The dashboard must already run (default
 * http://127.0.0.1:3317; YCS_DASHBOARD_URL). Usage: pnpm test:e2e:features-own.
 * YCS_E2E_SHOTS=<folder> keeps a screenshot of each screen at 1280x800 and at 390x844.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Locator, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { signIn, startFakeGithub } from '../../packages/backend/test/fake-github';
import { YcsClient } from '../../packages/client/src/index';
import {
  type ExecuteInput,
  type OwnInput,
  type OwnProgram,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-features-own-'));
setRepoAllowlistFile(join(dir, 'repositories.json'));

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
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();

// GitHub: one private repository with an issue, and an App that may read checks and issues.
const gh = await startFakeGithub();
const repo = gh.repo('adam/shop', { adam: 'admin' });
Object.assign(gh.install(repo.owner).rights, { checks: 'read', issues: 'read' });
gh.serve(repo, join(dir, 'github.git'));
const ISSUE = gh.issue(repo, 'The cart loses its items', 'Add two things, reload, one is gone.');
gh.issue(repo, 'A title that is long enough not to fit in one line of a narrow list of issues');
const clone = join(dir, 'mac');
git(dir, 'clone', '-q', repo.dir!, clone);
git(clone, 'config', 'user.name', 'T');
git(clone, 'config', 'user.email', 't@example.test');
git(clone, 'checkout', '-q', '-B', 'main');
writeFileSync(join(clone, 'a.txt'), 'one\n');
git(clone, 'add', '-A');
git(clone, 'commit', '-q', '-m', 'initial');
git(clone, 'push', '-q', 'origin', 'main');
git(clone, 'remote', 'set-url', 'origin', 'https://github.com/adam/shop.git');

const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base],
  managedRuns: 'on',
  ...gh.options(base),
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
const baseUrl = `${origin}/v1`;

type Step = NonNullable<ConstructorParameters<typeof SimulatedExecutor>[0]>[number];
/** A stand-in AI that answers what the test hands it next, and "Done." otherwise. */
class Scripted extends SimulatedExecutor {
  next: Step[] = [];
  /** What it answers to a message with these words, whenever that comes. */
  when = new Map<string, Step>();
  prompts: string[] = [];
  override execute(input: ExecuteInput) {
    this.prompts.push(input.prompt);
    const known = [...this.when].find(([words]) => input.prompt.includes(words))?.[1];
    const step = known ?? this.next.shift() ?? { ok: { reply: 'Done.' } };
    return new SimulatedExecutor([step]).execute(input);
  }
}
const GREETING = [
  '@@ -1,2 +1,2 @@',
  ' // What the shop says first.',
  '-export const greeting = "Hi";',
  '+export const greeting = "Good day";',
].join('\n');
/** An AI whose own program answers: its steps, with the lines that it changed. */
class Played extends Scripted {
  told: string[] = [];
  own: OwnProgram = {
    takesMore: false,
    setup: () => Promise.resolve({ own: true, modes: [], commands: [] }),
    close: () => Promise.resolve(),
    answer: ({ book, prompt }: OwnInput) => {
      this.told.push(prompt);
      if (this.told.length === 1) {
        book.set({ id: 'a', kind: 'text', text: 'I change the greeting.' });
        book.set({
          ...{ id: 'edit', kind: 'tool', name: 'Edit', act: 'file', title: 'src/greeting.ts' },
          state: 'done',
          files: [{ path: 'src/greeting.ts', added: 1, removed: 1, diff: GREETING }],
        });
        book.set({ id: 'z', kind: 'text', text: 'It says “Good day” now.' });
      } else book.set({ id: 'b', kind: 'text', text: 'Changed as you said.' });
      return Promise.resolve({ provider: 'played', session: 's' });
    },
  };
}

const stop = new AbortController();
const workers: Promise<unknown>[] = [];
const first = await signIn(origin, 'adam');
const { token } = await new YcsClient({ baseUrl, token: first.setupToken! }).connectRepo({
  repoId: repo.id,
});
const me = new YcsClient({ baseUrl, token: token! });
const { developer } = await me.me();
const [project] = await me.listProjects();
await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
/** One more AI of Adam's, on a computer that is on. */
async function ai<E extends Scripted>(
  name: string,
  provider: 'claude-code' | 'codex' | 'other',
  executor: E,
) {
  const r = await me.register({
    agent: {
      ...{ agentKey: name, provider, displayName: name, origin: 'test_client' },
      capabilities: ['managed_runs'],
    },
    developer: { handle: developer!.handle, displayName: developer!.displayName },
    session: { project: project!.id, repository: 'shop', providerSessionRef: name },
  } as Parameters<typeof me.register>[0]);
  const client = new YcsClient({ baseUrl, token: r.credential!.token });
  workers.push(
    runWorker({
      ...{ client, agentId: r.agent.id, workerId: name, executor },
      workRoot: join(dir, `${name}-runs`),
      worktreeRoot: join(dir, `${name}-trees`),
      signal: stop.signal,
      ...('own' in executor
        ? { own: { agreed: (x: string) => x === 'setup', ask: () => Promise.resolve(false) } }
        : {}),
    } as Parameters<typeof runWorker>[0]),
  );
  return { id: r.agent.id, client, executor };
}
const claude = await ai('Claude', 'claude-code', new Scripted());
// People call the AI on a ChatGPT plan "ChatGPT"; Codex is the name of its program.
const codex = await ai('Codex', 'codex', new Scripted());
const gemini = await ai('Gemini', 'other', new Played());
while (!(await me.agentSetup(gemini.id)).own) await new Promise((r) => setTimeout(r, 50));

const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
const errors: string[] = [];
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const context = await browser.newContext({ viewport: WIDE, colorScheme: 'light' });
// tsx names the functions that go to the page with a helper of its own.
await context.addInitScript('globalThis.__name = (f) => f');
await context.addInitScript((c) => localStorage.setItem('ycs.connection', JSON.stringify(c)), {
  apiUrl: baseUrl,
  token: token!,
});
const page = await context.newPage();
page.setDefaultTimeout(20_000);
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  // A refused request is the browser's line, not the page's: those are checked where they matter.
  if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
});

const wider = () =>
  page.evaluate(() =>
    [document.documentElement, document.getElementById('main'), document.querySelector('dialog')]
      .filter((e): e is HTMLElement => !!e)
      .reduce((most, e) => Math.max(most, e.scrollWidth - e.clientWidth), 0),
  );
/** The screen as it is, wide and on a phone: nothing wider than it, and a picture of each. */
async function look(name: string, on?: Locator, only?: 'wide' | 'phone') {
  for (const [size, label] of [
    [WIDE, '1280'],
    [PHONE, '390'],
  ] as const) {
    if (only && (only === 'wide') !== (size === WIDE)) continue;
    if (!only) await page.setViewportSize(size);
    await page.waitForTimeout(450); // what opens has opened
    if (on) await on.scrollIntoViewIfNeeded().catch(() => {});
    const extra = await wider();
    check(
      extra <= 0,
      `${name} at ${label}: nothing wider than the screen${extra > 0 ? ` (${extra} px)` : ''}`,
    );
    if (on) {
      const box = await on.boundingBox();
      check(
        !!box && box.x >= -1 && box.x + box.width <= size.width + 1,
        `${name} at ${label}: it is on the screen`,
      );
    }
    if (shots) await page.screenshot({ path: join(shots, `${name}-${label}.png`) });
  }
  if (only) return;
  await page.setViewportSize(WIDE);
  await page.waitForTimeout(250);
}
const main = page.locator('#main');
const box = () => main.getByRole('textbox', { name: /^(Describe a task|Reply)$/ });
const idle = () =>
  main.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
const say = async (text: string) => {
  await idle();
  await box().fill(text);
  await main.getByRole('button', { name: 'Send', exact: true }).click();
};
/** A new chat: which AI answers is chosen in the menu, as a person does. */
const home = async (pick?: string) => {
  await page.goto(base);
  await page.getByRole('heading', { name: 'What are we building?' }).waitFor();
  if (!pick) return;
  await main.getByRole('button', { name: /^Model: / }).click();
  await page.getByRole('dialog', { name: 'Model' }).getByRole('radio', { name: pick }).click();
  await main.getByRole('button', { name: `Model: ${pick}` }).waitFor();
};
const chatId = () => /\/chats\/([^/?#]+)/.exec(page.url())?.[1] ?? '';
const inChat = () => page.waitForURL(/\/chats\/cht_/);
const until = async (what: () => Promise<boolean>, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await what()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};
const seen = (l: Locator, ms = 15_000) =>
  l
    .first()
    .waitFor({ timeout: ms })
    .then(
      () => true,
      () => false,
    );
/** The focus ring of what the keyboard is on. */
const ring = () =>
  page.evaluate(() => {
    const s = getComputedStyle(document.activeElement!);
    return (
      (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) ||
      s.boxShadow !== 'none' ||
      document.activeElement === document.body
    );
  });
/** GitHub is asked ten seconds after the last time at the earliest, when the person comes back. */
const backFromGithub = async () => {
  await page.waitForTimeout(10_500);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
};

try {
  // ── 7. Send later, once ──────────────────────────────────────────────────────────────────────
  await home('Claude');
  const LATER = 'Tidy the notes';
  claude.executor.when.set(`Person: ${LATER}`, { ok: { reply: 'Tidied them.' } });
  await box().fill(LATER);
  const clock = main.getByRole('button', { name: 'Schedule', exact: true });
  await clock.click();
  const later = main.getByRole('dialog', { name: 'Send later' });
  await later.getByLabel('When').waitFor();
  check(
    /T09:00$/.test(await later.getByLabel('When').inputValue()),
    '7: "Send later" proposes tomorrow morning',
  );
  // Ninety seconds from now, to the minute, in the time of this computer.
  const when = await page.evaluate(() => {
    const d = new Date(Date.now() + 90_000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  await later.getByLabel('When').fill(when);
  check(
    (await later.getByLabel('Repeat').inputValue()) === 'once',
    '7: once, unless they say otherwise',
  );
  await look('later', later);
  await later.getByRole('button', { name: 'Schedule' }).click();
  check(
    await seen(main.getByText('Scheduled.')),
    '7: the message is scheduled, and the box says so',
  );
  check((await box().inputValue()) === '', '7: what was scheduled is no longer in the box');
  check(
    (await later.count()) === 0 || !(await later.isVisible()),
    '7: the little window closed by itself',
  );
  const scheduledAt = Date.now();
  await main.getByRole('link', { name: 'See what is scheduled' }).click();
  await page.waitForURL(/\/settings/);
  const row = main.getByRole('button', { name: `Delete: ${LATER}` });
  check(await seen(row), '7: Settings lists it, with a way to delete it');
  check(await seen(main.getByRole('button', { name: `Pause: ${LATER}` })), '7: and to pause it');
  await look('scheduled', row);
  check(
    !(await me.listChats()).some((c) => c.title.includes(LATER)),
    '7: nothing was sent before its time',
  );

  // ── 6. A chat from an issue ──────────────────────────────────────────────────────────────────
  await home('Claude');
  check((await box().inputValue()) === '', '7: and a new chat does not begin with it again');
  const issues = main.getByRole('button', { name: 'Issue', exact: true });
  await issues.click();
  const list = main.getByRole('listbox', { name: 'Issues' });
  check((await list.getByRole('option').count()) === 2, '6: the open issues of the repository');
  await look('issue-pick', list);
  const find = main.getByRole('combobox', { name: 'Find an issue' });
  await find.fill('cart');
  check(
    await until(async () => (await list.getByRole('option').count()) === 1),
    '6: typing finds one by its title',
  );
  await find.press('Enter');
  const chip = main.getByRole('button', { name: new RegExp(`^Issue #${ISSUE.number}: `) });
  check(await seen(chip), '6: Enter takes it, and the box shows its number');
  claude.executor.next.push({
    ok: { reply: 'The cart keeps its items now.', writeFile: { path: 'cart.txt', content: 'x\n' } },
  });
  const send = main.getByRole('button', { name: 'Send', exact: true });
  check(await send.isEnabled(), '6: an issue is enough to send, without a word');
  await send.click();
  await inChat();
  check(await seen(main.getByText('The cart keeps its items now.')), '6: its AI answers');
  const issueLink = main.getByRole('link', { name: new RegExp(`^Issue #${ISSUE.number}: `) });
  check(await seen(issueLink), '6: the chat names the issue it came from');
  check(
    claude.executor.prompts.at(-1)!.includes('Add two things, reload, one is gone.'),
    '6: and its AI was given what the issue says',
  );
  await look('issue-chat', issueLink);

  // ── 9. A line for the guide ──────────────────────────────────────────────────────────────────
  await home('Claude');
  const LINE = 'Run the tests before every push.';
  claude.executor.next.push({
    ok: { reply: 'Added b.', writeFile: { path: 'b.txt', content: 'b\n' }, proposal: LINE },
  });
  await say('Add b');
  await inChat();
  const pr = chatId();
  check(await seen(main.getByText('Added b.')), '9: the answer is there');
  const proposal = main.getByRole('form', { name: 'Add to the project’s guide?' });
  check(await seen(proposal), '9: what its AI proposes for the guide is shown under the answer');
  check(
    (await proposal.getByLabel('The line').inputValue()) === LINE,
    '9: as a line they can change',
  );
  await look('proposal', proposal);
  // Where one types there is no ring: the edge of the box shows it.
  const edge = () =>
    proposal.getByLabel('The line').evaluate((e) => getComputedStyle(e).borderTopColor);
  const plain = await edge();
  await page.keyboard.press('Tab');
  await proposal.getByLabel('The line').focus();
  await page.waitForTimeout(250);
  check((await edge()) !== plain, '9: the edge of the line shows where the keyboard is');
  await proposal.getByRole('button', { name: 'Add', exact: true }).click();
  await proposal.waitFor({ state: 'detached' });
  check(
    (await me.projectGuide(project!.id)).learned?.some((l) => l.text === LINE) === true,
    '9: "Add" puts it in the guide, and the question is gone',
  );

  // ── 1. What the pull request needs ───────────────────────────────────────────────────────────
  await main.getByRole('button', { name: 'Create PR' }).click();
  const link = main.getByRole('link', { name: /^PR #\d+ open$/ });
  await link.waitFor();
  const pull = repo.pulls[0]!;
  const keep = main.getByRole('checkbox', { name: 'Keep this pull request green' });
  check(await seen(keep), '1: "Keep this pull request green" is offered with the pull request');
  check(!(await keep.isChecked()), '1: and is off until they switch it on');
  pull.checks = [
    {
      ...{ name: 'test', status: 'completed', conclusion: 'failure' },
      output: { title: '1 test failed', summary: 'cart.test.ts: expected 2 items, got 1' },
    },
    { name: 'lint', status: 'completed', conclusion: 'success' },
  ];
  pull.comments = [
    { id: 1, login: 'maya', body: 'This file needs a newline at its end.', path: 'b.txt', line: 1 },
  ];
  await backFromGithub();
  const needs = main.locator('[data-pr-line]');
  check(
    await until(async () => /Checks fail: test/.test((await needs.textContent()) ?? '')),
    '1: the failing check is named in the chat',
  );
  check(
    /1 review comment/.test((await needs.textContent()) ?? ''),
    '1: and the review comment is counted',
  );
  const fix = main.getByRole('button', { name: 'Fix', exact: true });
  check(await seen(fix), '1: with "Fix" beside it');
  await look('pr-needs', needs);
  claude.executor.next.push({
    ok: { reply: 'The test passes now.', writeFile: { path: 'b.txt', content: 'b\nb\n' } },
  });
  await fix.click();
  check(
    await seen(main.getByText(new RegExp(`Pull request #${pull.number} of this chat needs work`))),
    '1: "Fix" puts what is wrong in the chat',
  );
  check(await seen(main.getByText('The test passes now.')), '1: and its AI answers');
  const asked = claude.executor.prompts.at(-1)!;
  check(
    asked.includes('> cart.test.ts: expected 2 items, got 1') &&
      asked.includes('> This file needs a newline at its end.'),
    '1: it was given the check’s own words and the comment, as quotations',
  );
  await idle();
  await look('pr-fix-sent');
  // Switched on, the server asks by itself when something else is wrong.
  await keep.check();
  check(
    await until(async () => (await me.getChat(pr)).chat.keepGreen === true),
    '1: the switch is kept',
  );
  await page.reload();
  check((await seen(keep)) && (await keep.isChecked()), '1: and is still on after a reload');
  claude.executor.next.push({ ok: { reply: 'Lint is clean now.' } });
  pull.checks = [
    { name: 'lint', status: 'completed', conclusion: 'failure', output: { summary: 'no-var' } },
  ];
  pull.comments = [];
  await backFromGithub();
  check(
    await seen(
      main.getByText(/Sent by Agentycs because "Keep this pull request green" is on: 1 of 2/),
    ),
    '1: switched on, Agentycs asks the AI itself, and says that it did',
  );
  check(await seen(main.getByText('Lint is clean now.')), '1: and the AI answers that too');
  await idle();
  await look('pr-keep-green', keep);
  pull.checks = [{ name: 'lint', status: 'completed', conclusion: 'success' }];
  await backFromGithub();
  check(
    await until(async () => (await needs.textContent().catch(() => '')) === 'Checks pass'),
    '1: once they pass the line says so',
  );
  check((await fix.count()) === 0, '1: and "Fix" is gone');
  await keep.uncheck();
  check(
    await until(async () => !(await me.getChat(pr)).chat.keepGreen),
    '1: it can be switched off again',
  );

  // ── 2. A second AI reads the changes ─────────────────────────────────────────────────────────
  const review = main.getByRole('button', { name: 'Review', exact: true });
  await review.click();
  const byCodex = main.getByRole('button', { name: /^ChatGPT/ });
  check(await seen(byCodex), '2: "Review" offers another AI of theirs');
  check(
    await seen(main.getByText('Another AI of yours reads them. It uses that AI’s plan.')),
    '2: and says whose plan it uses',
  );
  check((await main.getByRole('button', { name: /^Claude/ }).count()) === 0, '2: not the writer');
  await look('review-ask', byCodex);
  codex.executor.next.push({
    ok: {
      summary: 'Two things.',
      review: {
        verdict: 'request_changes',
        findings: [
          { severity: 'major', summary: 'b.txt is never read', file: 'b.txt', line: 1 },
          { severity: 'nit', summary: 'No test for it' },
        ],
      },
    },
  });
  await byCodex.click();
  const entry = main.getByText('Review by ChatGPT');
  check(await seen(entry), '2: the review has a place in the chat as soon as it is asked for');
  check(await seen(main.getByText('b.txt is never read')), '2: what it found is listed');
  check(await seen(main.getByText('its view, not checked')), '2: as that AI’s view');
  const fixThese = main.getByRole('button', { name: 'Fix these' });
  check(await seen(fixThese), '2: with "Fix these"');
  await look('review-done', fixThese);
  claude.executor.next.push({
    ok: { reply: 'b.txt is read now.', writeFile: { path: 'c.txt', content: 'c\n' } },
  });
  await fixThese.click();
  check(await seen(main.getByText('Sent to Claude')), '2: "Fix these" sends them to the chat’s AI');
  check(await seen(main.getByText('b.txt is read now.')), '2: which answers');
  check(
    claude.executor.prompts.at(-1)!.includes('b.txt is never read'),
    '2: it was given the findings',
  );
  await idle();
  check((await fixThese.count()) === 0, '2: and they cannot be sent twice');
  await look('review-sent');

  // ── 4. Back to an earlier answer ─────────────────────────────────────────────────────────────
  const back = main.getByRole('button', { name: 'Go back to here' });
  check(await seen(back), '4: earlier answers can be gone back to');
  const turns = await back.count();
  // The ring comes with the keys that move the focus, and not with a click.
  await back.first().focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  check(
    (await back.first().evaluate((e) => e === document.activeElement)) && (await ring()),
    '4: the button shows where the keyboard is',
  );
  await back.first().click();
  const went = main.getByRole('status').filter({ hasText: 'Went back to here, files included.' });
  check(await seen(went), '4: the chat says that it went back, files included');
  check(
    await until(async () => !!(await me.getChat(pr)).chat.backTo),
    '4: and the chat goes on from that answer',
  );
  check(
    await until(async () => (await main.getByText('b.txt is read now.').count()) === 0),
    '4: what came after that answer is put away',
  );
  await look('went-back', went);
  await went.getByRole('button', { name: 'Undo' }).click();
  await went.waitFor({ state: 'detached' });
  check(
    !(await me.getChat(pr)).chat.backTo &&
      (await seen(main.getByText('b.txt is read now.'))) &&
      (await back.count()) === turns,
    '4: "Undo" brings it all back',
  );

  // ── 5. Comments on lines, sent as one message ────────────────────────────────────────────────
  await home('Gemini');
  await say('Change the greeting');
  await inChat();
  check(await seen(main.getByText('It says “Good day” now.')), '5: the AI’s own program answered');
  await main.getByText('src/greeting.ts').first().click();
  const added = main.getByRole('button', { name: /^Comment on line 2: \+export/ });
  check(await seen(added), '5: each changed line can be commented on');
  await added.click();
  const write = main.getByRole('textbox', { name: 'Your comment on line 2' });
  await write.fill('Say "Hello" instead.');
  await write.press('Enter');
  await main.getByRole('button', { name: /^Comment on line 1: / }).click();
  await main.getByRole('textbox', { name: 'Your comment on line 1' }).fill('Who is "the shop"?');
  await page.keyboard.press('Enter');
  const sendAll = main.getByRole('button', { name: 'Send 2 comments' });
  check(await seen(sendAll), '5: the comments wait above the box, counted');
  check(
    await seen(main.getByRole('button', { name: 'Change your comment: Say "Hello" instead.' })),
    '5: and each stands under its line',
  );
  await look('line-comments', sendAll);
  await page.reload();
  check(await seen(sendAll), '5: they are still there after a reload');
  const before = (await me.getChat(chatId())).entries.filter((e) => e.type === 'message').length;
  await sendAll.click();
  check(await seen(main.getByText('Changed as you said.')), '5: the AI answers them');
  const sent = (await me.getChat(chatId())).entries.filter((e) => e.type === 'message');
  const text = sent.at(-1)?.type === 'message' ? sent.at(-1)!.text : '';
  check(
    sent.length === before + 1 &&
      text.includes('Say "Hello" instead.') &&
      text.includes('Who is "the shop"?') &&
      text.includes('src/greeting.ts'),
    '5: both went as ONE message that names the file',
  );
  check((await sendAll.count()) === 0, '5: and nothing waits above the box any more');
  await idle();
  await look('line-comments-sent');

  // ── 8. The same message to several AIs ───────────────────────────────────────────────────────
  await home('Claude');
  const also = main.getByRole('combobox', { name: 'Also ask' });
  check(await seen(also), '8: with an AI named, others of theirs can be asked too');
  await also.selectOption({ label: 'and ChatGPT' });
  check(
    await seen(main.getByText('Each AI answers in its own chat and uses its own plan.')),
    '8: the box says that each uses its own plan',
  );
  await look('set-ask', also);
  claude.executor.next.push({
    ok: { reply: 'Claude’s name: Cornershop.', writeFile: { path: 'n.txt', content: 'c\n' } },
  });
  codex.executor.next.push({
    ok: { reply: 'ChatGPT’s name: Basket.', writeFile: { path: 'n.txt', content: 'b\n' } },
  });
  await say('Name the shop');
  await inChat();
  const set = main.getByRole('navigation', { name: 'The same message to several AIs' });
  check(await seen(set), '8: the chat says that it is one of several');
  check(/1 of 2/.test((await set.textContent()) ?? ''), '8: and which one');
  check(await seen(main.getByText('Claude’s name: Cornershop.')), '8: Claude answers here');
  await set.getByRole('link', { name: 'ChatGPT' }).click();
  check(await seen(main.getByText('ChatGPT’s name: Basket.')), '8: and ChatGPT in its own chat');
  check(/2 of 2/.test((await set.textContent()) ?? ''), '8: which is the second of the two');
  const keepOne = set.getByRole('button', { name: 'Keep this one' });
  await look('set', keepOne);
  await keepOne.click();
  check(await seen(set.getByText('Kept')), '8: "Keep this one" marks it as kept');
  check((await keepOne.count()) === 0, '8: and the button is gone');
  const other = set.getByRole('link', { name: 'Claude' });
  check(
    (await other.evaluate((e) => getComputedStyle(e).textDecorationLine)).includes('line-through'),
    '8: the other one is struck through',
  );
  await look('set-kept', set);
  await other.click();
  check(
    (await seen(main.getByText('Claude’s name: Cornershop.'))) && (await seen(keepOne)),
    '8: and stays readable, and can still be kept in its place',
  );

  // The one that was not kept is put away, and nothing calls it merged.
  await page.goto(base);
  const fold = page.getByRole('button', { name: /^Not kept 1$/ });
  check(await seen(fold), '8: the list puts the other one away as "Not kept"');
  check(
    (await page.getByRole('button', { name: /^Merged/ }).count()) === 0,
    '8: and not as merged, which it is not',
  );
  await fold.click();
  check(
    (await page.getByRole('link', { name: 'Name the shop' }).count()) === 2,
    '8: where it can still be opened',
  );
  await look('set-put-away', fold, 'wide');
  await page.setViewportSize(PHONE);
  await page.getByRole('button', { name: /^Menu/ }).click();
  await look('set-put-away', fold, 'phone');
  await page.keyboard.press('Escape');
  await page.setViewportSize(WIDE);

  // ── 7 again: what was sent later arrives ─────────────────────────────────────────────────────
  // The server looks once a minute.
  check(
    await until(
      async () => (await me.listChats()).some((c) => c.title.includes(LATER)),
      Math.max(20_000, scheduledAt + 160_000 - Date.now()),
    ),
    '7: at its time the message starts a chat',
  );
  const arrived = (await me.listChats()).find((c) => c.title.includes(LATER));
  if (arrived) {
    await page.goto(`${base}/chats/${arrived.id}`);
    check(await seen(main.getByText('Tidied them.')), '7: and the AI that was named answers it');
    claude.executor.when.clear();
    await look('later-arrived');
    await page.goto(`${base}/settings`);
    await main.getByRole('heading').first().waitFor();
    await page.waitForTimeout(1500);
    check(
      (await main.getByRole('button', { name: `Delete: ${LATER}` }).count()) === 0,
      '7: sent once, it is no longer on the list',
    );
  }

  // ── 3. Limits: the pace, the brief at a takeover, and "continues at" ─────────────────────────
  // What Claude's limit read in the last half hour, as its worker reported it.
  const resets = soon(3 * HOUR);
  for (const [ago, percent] of [
    [30, 20],
    [20, 30],
    [10, 40],
  ] as const)
    app.db.run(
      'INSERT INTO usage_readings (agent_id, kind, span, used_percent, resets_at, read_at) VALUES (?, ?, NULL, ?, ?, ?)',
      claude.id,
      'five_hour',
      percent,
      resets,
      soon(-ago * MINUTE),
    );
  await claude.client.reportUsage(claude.id, {
    source: 'observed',
    windows: [
      { kind: 'five_hour', usedPercent: 50, resetsAt: resets },
      { kind: 'week', usedPercent: 12, resetsAt: soon(100 * HOUR) },
    ],
  });
  await home('Claude');
  const usage = page.getByRole('button', { name: 'Usage', exact: true });
  await usage.click();
  const limits = page.getByRole('dialog', { name: 'Usage' });
  check(await seen(limits.getByText('Current session')), '3: the ring opens each limit of the AI');
  check(await seen(limits.getByText('50% used')), '3: with how much of it is used');
  check(await seen(limits.getByText(/^Resets /).first()), '3: and when it resets');
  check(
    await seen(limits.getByText(/^Used up about .+ at this pace$/)),
    '3: the pace line says when it is used up',
  );
  check(
    (await limits.getByRole('radio').allTextContents()).toSorted().join() ===
      'ChatGPT,Claude,Gemini',
    '3: one tab for each AI',
  );
  await look('usage-pace', limits, 'wide');
  // On a phone the ring is in the drawer, and its details open over it.
  await page.keyboard.press('Escape');
  await page.setViewportSize(PHONE);
  await page.getByRole('button', { name: /^Menu/ }).click();
  await usage.click();
  check(
    await seen(limits.getByText(/^Used up about .+ at this pace$/)),
    '3: on a phone the same details open from the drawer',
  );
  await look('usage-pace', limits, 'phone');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.setViewportSize(WIDE);
  await usage.click();
  await limits.getByRole('radio', { name: 'ChatGPT' }).click();
  check(await seen(limits.getByText('No reading yet')), '3: an AI that nobody read says so');
  await page.keyboard.press('Escape');
  await limits.waitFor({ state: 'hidden' });
  check(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Usage'),
    '3: Escape closes it and the keyboard is back on the ring',
  );

  // Claude reaches its limit in the middle of an answer: ChatGPT goes on, with a brief. Gemini has
  // no room either, and is back later than ChatGPT.
  await gemini.client.reportUsage(gemini.id, { limited: true, resetsAt: soon(3 * HOUR) });
  claude.executor.next.push({
    error: 'usage_limit',
    message: 'usage limit reached',
    retryAfterSeconds: 4 * 3600,
    writeFiles: [{ path: 'd.txt', content: 'half\n' }],
  });
  codex.executor.next.push({
    ok: { reply: 'Finished d.', writeFile: { path: 'd.txt', content: 'd\n' } },
  });
  await say('Add d, and say why');
  await inChat();
  const limited = chatId();
  check(
    await seen(main.getByText('Claude reached its limit. ChatGPT is continuing.')),
    '3: at a limit the chat says who goes on',
  );
  check(await seen(main.getByText('Finished d.')), '3: and that AI answers');
  const brief = main.getByText('What ChatGPT was given');
  check(await seen(brief), '3: what the next AI was given is one click away');
  await brief.click();
  const given = main.locator('details[open] dl');
  check(await seen(given.getByText('Add d, and say why')), '3: the brief has what was asked');
  check(await seen(given.getByText('The chat so far, too.')), '3: and says that the chat went too');
  check(await seen(given.getByText(/d\.txt/)), '3: and the file that the first AI had begun');
  await idle();
  await look('brief', given);
  await usage.click();
  check(
    await seen(limits.getByRole('progressbar', { name: /Limit reached|Current session/ })),
    '3: the ring’s details now show Claude at its limit',
  );
  check(
    (await limits.getByText(/at this pace/).count()) === 0,
    '3: and no longer estimate when it will be used up',
  );
  await look('usage-limited', limits, 'wide');
  await page.keyboard.press('Escape');

  // Every AI at its limit: the chat waits, and says for whom and until when.
  codex.executor.next.push({
    error: 'usage_limit',
    message: 'usage limit reached',
    retryAfterSeconds: 2 * 3600,
  });
  await say('And e');
  const waits = main.getByText(/^Continues with ChatGPT at \d/);
  check(
    await seen(waits),
    '3: with every AI at its limit the chat says who continues, and at what time',
  );
  const status = (await me.getChat(limited)).chat.status;
  check(
    status.state === 'limited' && status.continues?.agentName === 'ChatGPT',
    '3: which is the AI that has room first',
  );
  const cancel = main.getByRole('button', { name: 'Cancel', exact: true });
  check(await seen(cancel), '3: the wait can be cancelled');
  await look('continues-at', waits);
  await cancel.click();
  check(await seen(main.getByText('Stopped', { exact: true })), '3: "Cancel" ends the wait');
  check(
    await until(async () => (await me.getChat(limited)).chat.status.state === 'stopped'),
    '3: and nothing goes on by itself',
  );
  await look('continues-cancelled');

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
} catch (e) {
  if (shots) await page.screenshot({ path: join(shots, 'failed.png') }).catch(() => {});
  failures.push((e as Error).message);
  console.error(e);
} finally {
  await browser.close();
  stop.abort();
  await Promise.all(workers).catch(() => {});
  app.server.closeAllConnections();
  await app.close();
  await gh.close();
  setRepoAllowlistFile(null);
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failure(s)` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
