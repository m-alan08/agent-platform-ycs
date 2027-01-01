/**
 * The mirror in a real browser: an answer of an AI's own program, step by step as it happens, its
 * questions answered in the chat, and how it stands there afterwards. The program is played by this
 * test; server, worker and dashboard are the real ones. Usage: pnpm test:e2e:mirror
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { type Page, chromium } from 'playwright-core';
import { createApp } from '../../packages/backend/src/app';
import { YcsClient } from '../../packages/client/src';
import {
  type OwnInput,
  type OwnProgram,
  SimulatedExecutor,
  runWorker,
} from '../../packages/client/src/runtime';

const base = process.env.YCS_DASHBOARD_URL ?? 'http://127.0.0.1:3317';
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-mirror-'));
const app = createApp({
  dbPath: join(dir, 'e2e.sqlite'),
  dataMode: 'live',
  allowedOrigins: [base, base.replace('127.0.0.1', 'localhost')],
});
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
const client = new YcsClient({ baseUrl: api });
const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const seen = async (page: Page, text: string | RegExp, ms = 8_000) =>
  page
    .locator('#main')
    .getByText(text)
    .first()
    .waitFor({ timeout: ms })
    .then(
      () => true,
      () => false,
    );

/** The next step of the program happens when the test says so. */
let go: () => void = () => {};
const step = () => new Promise<void>((r) => (go = r));
const got: unknown[] = [];
const modes: Array<string | undefined> = [];
const first = async ({ book }: OwnInput) => {
  book.set({ id: 'th', kind: 'thinking', text: 'The person wants a greeting.' });
  await step();
  book.update('th', 'thinking', { seconds: 4 });
  book.set({ id: 'a', kind: 'text', text: 'I look at the **project** ' });
  await step();
  book.append('a', 'text', 'first.');
  book.settle('a');
  book.set({
    ...{ id: 'read', kind: 'tool', name: 'Read', act: 'read', title: 'src/greeting.ts' },
    ...{ state: 'done', output: 'export const greeting = "Hi";' },
  });
  book.set({
    id: 'todo',
    kind: 'todo',
    items: [
      { text: 'Read the greeting', state: 'done' },
      { text: 'Change it', state: 'now' },
      { text: 'Run the tests', state: 'open' },
    ],
  });
  got.push(
    await book.ask({
      id: 'q1',
      about: 'choice',
      title: 'Which greeting?',
      questions: [
        {
          id: 'q0',
          text: 'Which greeting?',
          choices: [
            { id: 'o0', label: 'Hello', hint: 'Fits everywhere' },
            { id: 'o1', label: 'Good day', hint: 'More formal' },
          ],
          other: true,
        },
      ],
    }),
  );
  book.set({
    ...{ id: 'edit', kind: 'tool', name: 'Edit', act: 'file', title: 'src/greeting.ts' },
    state: 'done',
    files: [
      {
        ...{ path: 'src/greeting.ts', added: 1, removed: 1 },
        diff: '@@ -1,1 +1,1 @@\n-export const greeting = "Hi";\n+export const greeting = "Good day";',
      },
    ],
  });
  got.push(
    await book.ask({
      id: 'q2',
      about: 'tool',
      title: 'Run the tests',
      detail: 'pnpm test',
      options: [
        { id: 'yes', label: 'Allow once', kind: 'yes' },
        { id: 'always', label: 'Always allow Bash: pnpm test', kind: 'always' },
        { id: 'no', label: 'Deny', kind: 'no' },
      ],
    }),
  );
  book.set({
    ...{ id: 'help', kind: 'tool', name: 'Agent', act: 'helper', title: 'Check the wording' },
    state: 'done',
  });
  book.set({ id: 'h1', kind: 'text', parent: 'help', text: 'The wording is fine.' });
  book.set({ id: 'n', kind: 'notice', level: 'detail', text: 'something_internal' });
  book.set({ id: 'z', kind: 'text', text: 'Done: it says “Good day” now.' });
};
const second = ({ book, prompt }: OwnInput) => {
  got.push(prompt);
  book.set({ id: 'b', kind: 'text', text: 'And that too.' });
};
/** Two files: one that the AI makes, and one that was there before. */
const tea = join(dir, 'tea.pdf');
const notes = join(dir, 'my notes.md');
writeFileSync(notes, '# Notes\n\nGreen tea, 80 degrees.\n');
const NAMED = [
  `Made [tea.pdf](file://${tea}) from **[my notes](file://${encodeURI(notes)})**, and it costs $5 and not $10 when $T = 5n + 10m$.`,
  '> [!WARNING]\n> Do not run it twice.',
  '<details>\n<summary>How it works</summary>\n\nIt has **two** steps, H<sub>2</sub>O and <kbd>Ctrl</kbd>.\n\n</details>',
  '<img src=x onerror=alert(1)>',
  '::git-commit{cwd="/w"}',
  '::code-comment{title="Say hello" body="This greets nobody." file="/w/src/greeting.ts" start=2 end=2}',
  '::codex-followup[Shall I add a test?]{prompt="Add a test for it."}',
  '::codex-something-new{title="Something new"} and [nobody knows this](ycs-ref:7).',
].join('\n\n');
/** As ChatGPT gives a file: a mark alone in its line. */
const fourth = ({ book }: OwnInput) => {
  const essay = join(dir, 'world_war_ii_essay.pdf');
  copyFileSync('tests/fixtures/previews/thirty.pdf', essay);
  book.set({
    ...{ id: 'e', kind: 'text' },
    text: `The essay is done.\n\n::codex-file-citation{path="${essay}" purpose="output"}\n\nShall I make it shorter?`,
  });
};
/** Many steps between two texts, one after the other. */
const third = async ({ book }: OwnInput) => {
  const run = (id: string, title: string, state: 'running' | 'done' | 'failed' | 'denied') =>
    book.set({
      ...{ id, kind: 'tool', name: 'Bash', act: 'code', title, state },
      ...(state === 'running' ? {} : { output: `out of ${id}` }),
    });
  book.set({ id: 'x', kind: 'text', text: 'I test it.' });
  run('t1', 'npm test', 'running');
  await step();
  run('t1', 'npm test', 'done');
  run(
    't2',
    'npm run a-command-with-a-very-long-name-that-does-not-fit-on-a-phone --all',
    'running',
  );
  await step();
  run('t2', 'npm run a-command-with-a-very-long-name-that-does-not-fit-on-a-phone --all', 'failed');
  run('t3', 'rm -r build', 'denied');
  for (const f of ['a.ts', 'b.ts', 'c.ts'])
    book.set({
      ...{ id: f, kind: 'tool', name: 'Read', act: 'read', title: f, state: 'done', output: f },
    });
  await step();
  book.set({
    ...{ id: 'hook', kind: 'notice', level: 'detail', text: 'Hook stop failed' },
    data: 'it said this',
  });
  copyFileSync('tests/fixtures/previews/one.pdf', tea);
  book.set({ id: 'named', kind: 'text', text: NAMED });
};
/** Told something while it works. */
const fifth = async ({ book, onSay }: OwnInput) => {
  book.set({ id: 's1', kind: 'text', text: 'I make the tea.' });
  onSay?.((text, read) => {
    void step().then(() => {
      read();
      book.set({ id: 's2', kind: 'text', text: `Understood: ${text}` });
      last();
    });
  });
  await new Promise<void>((r) => (last = r));
};
let last: () => void = () => {};
const turns: Array<(i: OwnInput) => unknown> = [first, second, third, fourth, fifth];
/** Earlier turns are played by a program that cannot be told anything. */
let gives = false;
class Played extends SimulatedExecutor {
  own: OwnProgram = {
    get takesMore() {
      return gives;
    },
    setup: () =>
      Promise.resolve({
        own: true,
        modes: [
          { id: 'default', name: 'Ask before changes' },
          { id: 'plan', name: 'Plan' },
        ],
        mode: 'default',
        commands: [{ name: 'compact' }, { name: 'review', hint: 'Looks at the changes' }],
      }),
    close: () => Promise.resolve(),
    answer: async (i) => {
      i.onMode((m) => modes.push(m));
      modes.push(i.mode);
      await turns.shift()?.(i);
      return { provider: 'played', session: 's' };
    },
  };
}

const stop = new AbortController();
let work: Promise<unknown> | undefined;
const browser = await chromium.launch({
  ...(process.env.YCS_E2E_CHROME_PATH
    ? { executablePath: process.env.YCS_E2E_CHROME_PATH }
    : { channel: 'chrome' }),
  headless: true,
});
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
  work = runWorker({
    client,
    agentId: agent.id,
    workerId: 'w',
    executor: new Played([{ ok: { reply: 'locked in' } }]),
    workRoot: join(dir, 'runs'),
    signal: stop.signal,
    own: { agreed: (r) => r === 'setup', ask: () => Promise.resolve(false) },
  });
  while (!(await client.agentSetup(agent.id)).commands.length)
    await new Promise((r) => setTimeout(r, 50));
  const { chat } = await client.startChat({
    ...{ as: adam, project: 'shop', text: 'Change the greeting', agentId: agent.id },
  });

  const errors: string[] = [];
  const open = async (width: number) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      ([apiUrl, me]) => {
        localStorage.setItem('ycs.connection', JSON.stringify({ apiUrl }));
        localStorage.setItem('ycs.me', me!);
      },
      [api, adam.id],
    );
    await page.goto(`${base}/chats/${chat.id}`, { waitUntil: 'domcontentloaded' });
    return page;
  };
  const page = await open(1280);
  const shot = (name: string, p = page) =>
    shots ? p.screenshot({ path: join(shots, `${name}.png`) }) : undefined;
  check(await seen(page, 'Thinking'), 'its thinking shows while it thinks');
  go();
  check(await seen(page, /^I look at the/), 'its words come as it writes them');
  check(await seen(page, 'Thought for 4s'), 'the thinking is one line afterwards');
  go();
  check(await seen(page, 'Which greeting?'), 'its question stands in the chat');
  check(await seen(page, 'Run the tests'), 'its list shows');
  const main = page.locator('#main');
  const send = main.getByRole('button', { name: 'Send', exact: true }).first();
  check(await send.isDisabled(), 'nothing can be sent before something is chosen');
  await shot('question');
  await main.getByRole('radio', { name: /Good day/ }).check();
  await send.click();
  check(await seen(page, 'pnpm test'), 'the next question shows what it wants to run');
  check(JSON.stringify(got[0]) === '{"answers":{"q0":["o1"]}}', 'the program got the choice');
  await main.getByRole('combobox', { name: 'Mode' }).selectOption('plan');
  for (let i = 0; i < 50 && modes.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  check(modes.at(-1) === 'plan', 'another mode reaches it while it works');
  await shot('permission');
  // Elsewhere it waits in the sidebar: a small row, and not a card that is in the way.
  const needs = (p: typeof page) => p.getByRole('region', { name: 'Needs you' });
  check(!(await needs(page).count()), 'the chat that is open is not in the sidebar as well');
  for (const width of [1280, 360]) {
    const away = await open(width);
    await away.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' });
    if (width < 768) await away.getByRole('button', { name: /^Menu/ }).click();
    const row = needs(away).getByRole('listitem');
    await row.getByRole('button', { name: 'Allow once' }).waitFor();
    await away.waitForTimeout(400);
    const { height } = (await row.boundingBox())!;
    check(height <= (width < 768 ? 140 : 120), `what it asks is a small row (${height} px)`);
    check(
      (await row.getByText('Run the tests').isVisible()) &&
        (await row.getByText('pnpm test', { exact: true }).isVisible()) &&
        (await row.getByRole('button', { name: 'Deny' }).isVisible()),
      'with what it asks, the command itself, and every answer',
    );
    await shot(`needs-${width}`, away);
    await away.close();
  }
  const box = main.getByLabel('Reply', { exact: true });
  await box.fill('/');
  const options = main.getByRole('listbox', { name: 'Commands' }).getByRole('option');
  await options
    .first()
    .waitFor({ timeout: 5_000 })
    .catch(() => {});
  check((await options.count()) === 2, '"/" lists its commands');
  await box.press('ArrowDown');
  await shot('commands');
  await box.press('Enter');
  check((await box.inputValue()) === '/review ', 'and one is taken with the keyboard');
  check(await main.getByRole('button', { name: 'Stop' }).isVisible(), 'it can still be stopped');
  await box.fill('/review the rest');
  await box.press('Enter');
  check(await seen(page, 'Sent after this answer'), 'what is written meanwhile waits');
  await shot('waits');
  await main.getByRole('button', { name: 'Edit', exact: true }).last().click();
  for (let i = 0; i < 50 && !(await box.inputValue()); i++) await page.waitForTimeout(100);
  check((await box.inputValue()) === '/review the rest', 'and can be taken back');
  check(!(await main.getByText('Sent after this answer').count()), 'then it does not wait');
  await box.press('Enter');
  check(await seen(page, 'Sent after this answer'), 'or be sent again');
  const narrow = await open(360);
  check(await seen(narrow, 'pnpm test'), 'the question is there on a phone too');
  await shot('permission-360', narrow);
  check(
    await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'nothing is wider than a phone',
  );
  await narrow
    .locator('#main')
    .getByRole('textbox', { name: 'Say what to do instead' })
    .fill('Not now');
  await narrow.keyboard.press('Enter');
  check(await seen(page, 'Done: it says “Good day” now.'), 'it goes on after the answer');
  check(JSON.stringify(got[1]) === '{"option":"no","note":"Not now"}', 'and knows what was said');
  check(await seen(page, 'Deny: Not now'), 'the answer stands where the question was');
  check(await seen(page, 'And that too.'), 'then it is answered');
  check(got[2] === '/review the rest', 'as it was written');
  for (let i = 0; i < 50; i++) {
    if ((await client.getChat(chat.id)).chat.status.state === 'done') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  check(await seen(page, 'Good day'), 'everything is there after a reload');
  check(await seen(page, /Used 1 helper|Helper/), 'one step alone is its own line');
  await main.getByText('Changed', { exact: true }).last().click();
  check(await seen(page, /^\+export const greeting/), 'a change opens');
  await main.getByText('Check the wording').click();
  check(await seen(page, 'The wording is fine.'), 'what a helper did stands under it');
  check(!(await main.getByText('something_internal').count()), 'nothing internal shows');
  check(
    (await main.getByText('Done: it says “Good day” now.').count()) === 1,
    'the answer stands there once',
  );
  await shot('done');
  const menu = async () => {
    await main.getByRole('button', { name: 'Change the greeting' }).first().click();
    await main.getByRole('menuitemcheckbox', { name: 'Show everything' }).click();
  };
  await menu();
  check(await seen(page, 'something_internal'), 'everything shows for who wants it');
  check(await seen(page, 'export const greeting = "Hi";'), 'opened');
  await shot('everything');
  await page.reload({ waitUntil: 'domcontentloaded' });
  check(await seen(page, 'something_internal'), 'also the next time');
  await menu();
  check(!(await main.getByText('something_internal').count()), 'until they do not');

  // Many steps, and what stands in a text beside words.
  await client.sendToChat(chat.id, { as: adam, text: 'Test it' });
  check(await seen(page, 'npm test'), 'the step under way shows');
  await shot('step');
  await main.locator('summary', { hasText: 'npm test' }).click();
  go();
  const line = main.locator('summary', { hasText: 'a-command-with' }).first();
  await line.waitFor();
  check(await seen(page, 'out of t1'), 'what the reader opened stays open when more comes');
  await shot('steps-open');
  go();
  await main.getByText('Ran', { exact: true }).first().waitFor();
  go();
  const sum = 'Ran 2 commands, read 3 files, 1 failed, 1 not allowed';
  check(await seen(page, sum), 'afterwards one line says what was done');
  check(await seen(page, 'out of t1'), 'still open');
  for (let i = 0; i < 80; i++) {
    if ((await client.getChat(chat.id)).chat.status.state === 'done') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check(await seen(page, 'out of t1'), 'also when the answer is over');
  await main.locator('summary', { hasText: sum }).click();
  // It takes half a second to close and to open.
  const soon = (text: string, state: 'visible' | 'hidden') =>
    main
      .getByText(text, { exact: true })
      .waitFor({ state, timeout: 2000 })
      .then(
        () => true,
        () => false,
      );
  check(await soon('b.ts', 'hidden'), 'and closes');
  check(!(await main.getByText('ycs-ref').count()), 'no mark is raw');
  check((await main.getByText('tea.pdf').count()) === 2, 'a file is named, and stands below once');
  check(await seen(page, 'costs $5 and not $10 when'), 'money is money');
  check((await main.locator('.katex').count()) === 1, 'and a formula a formula');
  check(await main.getByRole('note', { name: 'Warning' }).isVisible(), 'a note has its kind');
  check(!(await main.getByText('two', { exact: true }).isVisible()), 'what folds is folded');
  await main.locator('summary', { hasText: 'How it works' }).focus();
  await page.keyboard.press('Enter');
  check(await soon('two', 'visible'), 'and opens with the keyboard');
  check(await seen(page, '<img src=x onerror=alert(1)>'), 'other HTML is text');
  check(await seen(page, 'greeting.ts:2'), 'a comment says where');
  await box.fill('Yes.');
  await main.getByRole('button', { name: 'Shall I add a test?' }).click();
  await main.getByRole('button', { name: 'Shall I add a test?' }).click();
  check(
    (await box.inputValue()) === 'Add a test for it.\nYes.',
    'a proposal goes in the box, once',
  );
  check(
    await box.evaluate((b) => b === document.activeElement),
    'where the person goes on writing',
  );
  await box.fill('');
  // The file that it made shows its first page; the other one waits for a click.
  const card = main.getByRole('button', { name: 'Open tea.pdf' });
  check(
    await card.waitFor().then(
      () => true,
      () => false,
    ),
    'the file it made shows by itself',
  );
  await main.locator('span:has(> button[aria-label="Open tea.pdf"]) canvas').waitFor();
  await main.getByRole('button', { name: 'Show my notes' }).click();
  const named = main.getByRole('button', { name: 'my notes', exact: true });
  check(
    await named.waitFor().then(
      () => true,
      () => false,
    ),
    'one click brings the other one',
  );
  check(
    await page
      .getByText('Green tea, 80 degrees.')
      .first()
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      ),
    'and opens it beside the chat',
  );
  await page.keyboard.press('Escape');
  await shot('named');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot('named-other');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await narrow.reload({ waitUntil: 'domcontentloaded' });
  check(await seen(narrow, sum), 'the line fits on a phone');
  await narrow.locator('#main summary', { hasText: sum }).click();
  await narrow.locator('#main summary', { hasText: 'How it works' }).click();
  check(
    await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'and nothing is wider than it',
  );
  await narrow.locator('#main summary', { hasText: sum }).scrollIntoViewIfNeeded();
  await shot('steps-360', narrow);
  await narrow.evaluate(() => document.documentElement.classList.toggle('dark'));
  await shot('steps-360-other', narrow);
  check(!(await main.getByText('Hook stop failed').count()), 'a hook is not shown');
  await menu();
  check(await seen(page, 'it said this'), 'but for who wants everything');
  await menu();
  await client.sendToChat(chat.id, { as: adam, text: 'Now an essay' });
  const essay = main.getByRole('button', { name: 'Open world_war_ii_essay.pdf' });
  // What is shown live gives way to the answer.
  while ((await client.getChat(chat.id)).chat.status.state !== 'done')
    await page.waitForTimeout(100);
  await main.getByText('Shall I make it shorter?').waitFor();
  await page.waitForTimeout(500);
  // It is drawn once it is near.
  await essay.scrollIntoViewIfNeeded();
  await main
    .locator('span:has(> button[aria-label="Open world_war_ii_essay.pdf"]) canvas')
    .waitFor();
  check((await essay.count()) === 1, 'a PDF that ChatGPT gives shows its first page, once');
  check(!(await main.getByText('codex-file').count()), 'and not its mark');
  const above = await main.getByText('The essay is done.').boundingBox();
  const below = await main.getByText('Shall I make it shorter?').boundingBox();
  const at = await essay.boundingBox();
  check(above!.y < at!.y && at!.y < below!.y, 'where the mark stood');
  await shot('essay');
  await narrow
    .getByRole('button', { name: 'Open world_war_ii_essay.pdf' })
    .scrollIntoViewIfNeeded();
  await narrow.waitForTimeout(500);
  await shot('essay-360', narrow);
  gives = true;
  await client.sendToChat(chat.id, { as: adam, text: 'Make tea' });
  check(await seen(page, 'I make the tea.'), 'it is at work again');
  const later = main.getByRole('textbox', { name: 'Reply' });
  await later.fill('With milk, please');
  await later.press('Enter');
  check(await seen(page, 'Read at the next step'), 'a correction goes to it at once');
  await page.waitForTimeout(500);
  const told = await main.getByText('Read at the next step').boundingBox();
  const under = await main.locator('[data-composer]').boundingBox();
  check(told!.y + told!.height <= under!.y, 'which is seen above the box');
  await shot('correction');
  await shot('correction-360', narrow);
  go();
  check(await seen(page, 'Understood: With milk, please'), 'and it goes on with it');
  await main.getByText('Read at the next step').waitFor({ state: 'detached' });
  const words = await main.innerText();
  check(
    words.indexOf('I make the tea.') <
      words.lastIndexOf('With milk, please', words.indexOf('Understood')) &&
      words.split('With milk, please').length === 3,
    'it stands once, where it was read',
  );
  await shot('correction-read');
  check(!errors.length, `no errors on the pages ${errors.join(' ')}`);
} finally {
  go();
  stop.abort();
  await work?.catch(() => {});
  await browser.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failure(s)` : 'all good');
process.exit(failures.length ? 1 : 0);
