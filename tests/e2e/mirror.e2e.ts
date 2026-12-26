/**
 * The mirror in a real browser: an answer of an AI's own program, step by step as it happens, its
 * questions answered in the chat, and how it stands there afterwards. The program is played by this
 * test; server, worker and dashboard are the real ones. Usage: pnpm test:e2e:mirror
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
const turns: Array<(i: OwnInput) => unknown> = [first, second];
class Played extends SimulatedExecutor {
  own: OwnProgram = {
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
  await main.getByText('src/greeting.ts').last().click();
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
