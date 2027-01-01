/**
 * The packaged Agentycs app, used like a person does: sign in through the browser, connect an AI,
 * chat, quit. Real server, real pages, one address; GitHub and Claude Code are stand-ins, and nothing
 * leaves this computer. The dashboard must be built with NEXT_PUBLIC_YCS_API_URL=/v1, and the app with
 * `node apps/desktop/build.mjs package` (Linux: --linux, under xvfb-run; Mac: --for-tests). Usage: pnpm test:e2e:app.
 * AGENTYCS_E2E_REAL=Claude (or Gemini, ...) stops after one short answer of the person's real program,
 * with their own sign-in and on their own plan: only for whoever is at that computer.
 * AGENTYCS_E2E_UPDATE=yes goes only the way of "Later" and then the button in the window, and really replaces
 * AGENTYCS_APP: only on a computer that is thrown away (`.github/workflows/updates.yml`).
 * The E numbers are the edge cases of master-plans/2026-12-25-app-without-terminal.md.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, type Page, _electron } from 'playwright-core';
// @ts-expect-error plain JavaScript, as it runs in the container
import { frontOf } from '../../deploy/server/front.mjs';
import { createApp } from '../../packages/backend/src/app';
import { Browser, startFakeGithub } from '../../packages/backend/test/fake-github';

const root = join(import.meta.dirname, '../..');
const release = join(root, 'apps/desktop/release');
const program =
  process.env.AGENTYCS_APP ??
  (process.platform === 'darwin'
    ? join(release, 'for-tests/mac-arm64/Agentycs.app/Contents/MacOS/Agentycs')
    : join(release, 'linux-unpacked/agentycs'));
const real = process.env.AGENTYCS_E2E_REAL;
const updating = process.env.AGENTYCS_E2E_UPDATE;
if (updating && !process.env.GITHUB_ACTIONS) throw new Error('it replaces the installed app');
const shots = process.env.YCS_E2E_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ycs-e2e-app-'));
const home = join(dir, 'home');
const bin = join(dir, 'bin');
for (const d of [home, bin]) mkdirSync(d);
copyFileSync(join(root, 'tests/setup/fake-claude-cli.mjs'), join(bin, 'claude'));
chmodSync(join(bin, 'claude'), 0o755);
copyFileSync(join(root, 'tests/setup/stand-in-dictate.mjs'), join(bin, 'dictate'));
chmodSync(join(bin, 'dictate'), 0o755);
// E4: the app finds it as the person's own terminal does. No real one is ever found first.
writeFileSync(join(home, '.profile'), `PATH="${bin}:${process.env.PATH}"\n`);
// The app reads it before it looks for an update: time for the test to stand in for its dialogs.
if (updating) appendFileSync(join(home, '.profile'), 'sleep 3\n');

const failures: string[] = [];
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
async function until<T>(what: string, look: () => T | Promise<T>, ms = 30_000) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const x = await look();
    if (x) return x;
    if (Date.now() > end) throw new Error(`waited too long: ${what}`);
  }
}

// --- a server with one address

const gh = await startFakeGithub();
const lab = gh.repo('acme/lab', { fay: 'admin' });
gh.serve(lab, join(dir, 'lab.git'));
const seed = join(dir, 'seed');
const git = (...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
    { cwd: existsSync(seed) ? seed : dir, stdio: 'pipe' },
  );
git('clone', '-q', lab.dir!, seed);
writeFileSync(join(seed, 'README.md'), '# Lab\n');
git('checkout', '-q', '-B', 'main');
git('add', '-A');
git('commit', '-q', '-m', 'initial');
git('push', '-q', 'origin', 'main');
const [port, api, pages] = await Promise.all([freePort(), freePort(), freePort()]);
const origin = `http://127.0.0.1:${port}`;
const server = () =>
  createApp({
    dbPath: join(dir, 'e2e.sqlite'),
    dataMode: 'live',
    allowedOrigins: [origin],
    trustProxy: true,
    publicUrl: origin,
    ...gh.options(),
    auth: 'required',
    managedRuns: 'on',
    dashboardUrl: origin,
  });
const listen = (s: { listen: (p: number, h: string, f: () => void) => unknown }, p: number) =>
  new Promise<void>((r) => void s.listen(p, '127.0.0.1', r));
let backend = server();
await listen(backend.server, api);
const front = frontOf({ api, pages });
await listen(front, port);
const dashboard = join(root, 'apps/dashboard');
const next: ChildProcess = spawn(
  process.execPath,
  [
    join(dashboard, 'node_modules/next/dist/bin/next'),
    ...['start', '-p', String(pages), '-H', '127.0.0.1'],
  ],
  { cwd: dashboard, stdio: 'ignore', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } },
);

// --- the app

interface Told {
  opened: string[];
  asked: string[];
  answers: number[];
}
let app!: ElectronApplication;
let page!: Page;
const errors: string[] = [];
/** `link`: what started it, from a page in the browser. */
async function start(link?: string) {
  app = await _electron.launch({
    executablePath: program,
    args: process.platform === 'linux' ? ['--no-sandbox'] : [],
    env: {
      // What a program from the Dock gets, and the Node that the stand-in needs.
      PATH: '/usr/bin:/bin',
      HOME: real ? process.env.HOME! : home,
      SHELL: real ? process.env.SHELL! : '/bin/sh',
      ...(real ? { USER: process.env.USER! } : {}),
      ...Object.fromEntries(
        ['DISPLAY', 'XAUTHORITY'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
      ),
      AGENTYCS_SERVER: origin,
      // With a folder of its own the app looks for no update.
      ...(updating ? {} : { AGENTYCS_DATA: join(dir, 'app') }),
      AGENTYCS_DICTATE: join(bin, 'dictate'),
      AGENTYCS_WINDOW: 'inset',
      DICTATE_SAYS: join(dir, 'dictate.json'),
    },
    timeout: 30_000,
  });
  // The person's browser and what they press in the app's own dialogs.
  await app.evaluate(
    ({ shell, dialog }, answers) => {
      const told: Told = { opened: [], asked: [], answers };
      (globalThis as unknown as { told: Told }).told = told;
      shell.openExternal = (url) => (told.opened.push(url), Promise.resolve());
      dialog.showMessageBox = ((...args: unknown[]) => {
        const o = args.at(-1) as { message: string };
        told.asked.push(o.message);
        return Promise.resolve({ response: told.answers.shift() ?? 0, checkboxChecked: false });
      }) as typeof dialog.showMessageBox;
      // "Later", for as long as only the update asks.
    },
    Array<number>(updating ? 1 : 0).fill(1),
  );
  if (link) await follow(link);
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
}
const told = () => app.evaluate(() => (globalThis as unknown as { told: Told }).told);
/** How often it asked whether Claude may answer here. */
const agreed = async () =>
  (await told()).asked.filter((q) => q === 'May Claude answer here?').length;
const answerWith = (...n: number[]) =>
  app.evaluate((_, n) => {
    (globalThis as unknown as { told: Told }).told.answers = n;
  }, n);
const shot = async (name: string) => {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check(wide <= 0, `${name}: nothing wider than the window`);
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const button = (name: string) => page.getByRole('button', { name, exact: true });
/** What the browser does with the newest address that the app opened: the link back, and the code. */
async function inBrowser(login: string) {
  const { opened } = await told();
  const url = opened.at(-1)!;
  const { res } = await new Browser(login).follow(url);
  const html = await res!.text();
  return { url, link: /href="(agentycs:[^"]+)"/.exec(html)?.[1] ?? '' };
}
const follow = (link: string) =>
  app.evaluate(({ app }, link) => void app.emit('second-instance', {}, ['agentycs', link]), link);
/** Everything the app left running, by the folder that all of it is told. */
const processes = () =>
  execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes('worker.mjs') && l.includes(dir));
const files = (d: string): string[] =>
  existsSync(d)
    ? readdirSync(d, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name))
    : [];

/** Thrown when a short way is done. */
class Done extends Error {}
/** The real one from GitHub takes the place of this one, after "Later" and another start. */
async function laterAndThenTheButton() {
  const offered = page.getByRole('button', { name: /^Update \d/ });
  const asks = async () => (await told()).asked.filter((q) => / is there$/.test(q)).length;
  await until('the question', async () => (await asks()) === 1);
  await offered.waitFor();
  check(true, 'update: after "Later" the button is in the window');
  // Its end, and not only that of its window: until then another one gives way to it.
  const ended = new Promise((r) => app.process().once('exit', r));
  void app.evaluate(({ app }) => app.quit()).catch(() => {});
  await ended;
  await start();
  const still = page.getByRole('button', { name: /^Update \d/ });
  await still.waitFor();
  check((await asks()) === 0, 'update: after another start it is still there, without a question');
  await shot('app-update');
  const newest = /[\d.]+$/.exec((await still.textContent())!)![0];
  const ends = app.waitForEvent('close', { timeout: 300_000 });
  await still.click();
  await page.getByRole('button', { name: /^Updating \d+%$/ }).waitFor();
  check(true, 'update: a click loads it and says how far it is');
  await ends;
  const installed = program.replace(/\/Contents\/.*/, '');
  const version = () => {
    try {
      const info = join(installed, 'Contents/Info.plist');
      return execFileSync(
        '/usr/bin/plutil',
        ['-extract', 'CFBundleShortVersionString', 'raw', info],
        { encoding: 'utf8', stdio: 'pipe' },
      ).trim();
    } catch {
      // Between the two renames there is none.
      return '';
    }
  };
  const beside = join(installed, '..');
  await until(
    'the new one, open, and nothing left of the old one',
    () =>
      existsSync(installed) &&
      version() === newest &&
      execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' }).includes(program) &&
      !readdirSync(beside).some((f) => /^(\.Agentycs-update|Agentycs \(previous\)\.app)$/.test(f)),
    120_000,
  );
  check(true, `update: ${newest} is in its place and runs`);
  throw new Done();
}
async function oneAnswer(ai: string) {
  const before = (await told()).opened.length;
  await button(`Connect ${ai}`).click();
  await button(`Connected ${ai}`).waitFor({ timeout: 60_000 });
  await shot(`real-${ai}-connected`);
  check(
    (await told()).opened.length === before,
    `${ai}: signed in already, so no page and no code`,
  );
  await page.getByRole('link', { name: 'New chat' }).first().click();
  const box = page.getByRole('textbox', { name: 'Describe a task' });
  await box.fill('What is 17 times 3? Answer with the number only.');
  await box.press('Enter');
  await page.getByText('51', { exact: true }).waitFor({ timeout: 120_000 });
  await shot(`real-${ai}-answer`);
  check(true, `${ai}: the real program answered in the app`);
  throw new Done();
}

try {
  await until('the pages', () =>
    fetch(origin).then(
      (r) => r.ok,
      () => false,
    ),
  );
  await start();
  console.log('the app is open');

  // --- F8: sign in through the browser
  await button('Continue with GitHub').click();
  await page.getByRole('heading', { name: 'Finish in your browser' }).waitFor();
  await shot('app-signing-in');
  const first = await inBrowser('fay');
  check(first.url.startsWith(`${origin}/auth/github/start?app=`), 'F8: the browser signs in');
  check(
    !(await page.getByLabel('Code from the browser').isVisible()),
    'F8: no code is asked for unless somebody wants to paste one',
  );
  await button('I have a code').click();
  await page.getByLabel('Code from the browser').fill('not-the-code-at-all-really');
  await button('Continue').click();
  await page.getByText('That code did not work.').waitFor();
  check(true, 'F8: a wrong code says so and can be tried again');
  // E21: a link that somebody else made.
  await follow(`agentycs://signed-in#${'x'.repeat(43)}`);
  await follow(first.link);
  await page.getByRole('heading', { name: 'Connect a repository' }).waitFor();
  check(page.url() === `${origin}/`, 'F8: the link signs the window in');

  await button('Connect').click();

  // --- F9: the first AI
  await page.getByRole('heading', { name: 'Connect your AI' }).waitFor();
  await shot('app-first-ai');
  await button('Continue').click();
  await button('Connect Claude').waitFor();
  await shot('app-connect');
  if (updating) await laterAndThenTheButton();
  if (real) await oneAnswer(real);
  check((await page.getByText('ycs add').count()) === 0, 'F1: no command is on the page');
  check((await page.getByText('Cursor').count()) === 0, 'F15: Cursor is not offered');

  // E13: the page cannot agree for the person.
  await answerWith(1);
  await button('Connect Claude').click();
  await until('the question', async () => (await agreed()) === 1);
  check(true, 'F4: the app asks, not the page');
  await button('Connect Claude').waitFor();
  check(processes().length === 0, 'F4: without a yes nothing runs');

  await button('Connect Claude').click();
  await button('I have a code').click();
  await shot('app-waiting');
  await page.getByLabel('Code from Claude').fill('wrong');
  await button('Continue').click();
  await page.getByText('That code did not work. Connect again for a new one.').waitFor();
  check(true, 'E7: a refused code says so');
  await button('Connect Claude').click();
  await button('I have a code').click();
  await page.getByLabel('Code from Claude').fill('good-code');
  await button('Continue').click();
  await button('Connected Claude').waitFor();
  await shot('app-connected');
  check((await agreed()) === 2, 'F4: asked once, and once more after the no');

  // --- a chat
  // --- the Mac's window: the page goes to the top, under its three buttons
  const top = () =>
    page.evaluate(() => {
      const name = document.querySelector('aside > div')!;
      return {
        how: document.documentElement.dataset.window,
        name: name.getBoundingClientRect().top,
        strip: getComputedStyle(document.documentElement, '::before').getPropertyValue(
          '-webkit-app-region',
        ),
        link: getComputedStyle(document.querySelector('aside a')!).getPropertyValue(
          '-webkit-app-region',
        ),
        long: document.documentElement.scrollHeight - innerHeight,
      };
    });
  await page.locator('aside').first().waitFor({ state: 'attached' });
  await until('the window has its strip', async () => (await top()).strip === 'drag');
  const inset = await top();
  check(
    inset.how === 'inset' && inset.name === 28 && inset.long === 0,
    `window: room for the three buttons, and no more (${inset.name})`,
  );
  check(inset.link === 'no-drag', 'window: what can be pressed there is pressed');
  await shot('app-window');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.send('window', 'full'),
  );
  await until('no room in full screen', async () => (await top()).name === 0);
  check(true, 'window: in full screen the room is the page’s');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.send('window', 'inset'),
  );
  // An older server knows nothing of it.
  const old = await page.evaluate(() => {
    const meta = document.querySelector('meta[name=agentycs-window]')!;
    const rule = document.createElement('style');
    rule.textContent = ':root { --bar: 0px !important }';
    document.head.append(rule);
    const parent = meta.parentElement!;
    meta.remove();
    const at = document.querySelector('aside')!.getBoundingClientRect().top;
    const long = document.documentElement.scrollHeight - innerHeight;
    parent.append(meta);
    rule.remove();
    return { at, long };
  });
  check(old.at === 28 && old.long === 0, `window: an older server’s page goes down (${old.at})`);

  await page.getByRole('link', { name: 'New chat' }).first().click();
  const box = page.getByRole('textbox', { name: 'Describe a task' });

  // --- dictation (master-plans/2026-12-27-as-good-as-their-own-apps.md, F1 to F6)
  const spoken = (say: unknown[], stop?: unknown) =>
    writeFileSync(join(dir, 'dictate.json'), JSON.stringify({ say, stop }));
  const HEARS = [0, { is: 'listening' }];
  const heard = (done: string, now = '') => ({ is: 'text', done, now });
  const ENDED = { is: 'end', why: 'stopped' };
  const holds = (text: string) =>
    until(`the box has "${text}"`, async () => (await box.inputValue()) === text, 6_000);
  const quiet = () => button('Dictate').waitFor();
  const helpers = () =>
    execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes(join(bin, 'dictate')));

  spoken(
    [
      HEARS,
      [30, { is: 'level', level: 0.9 }],
      [45, { is: 'level', level: 0.1 }],
      [60, heard('', 'fix the')],
    ],
    [heard('fix the pool request.'), ENDED],
  );
  await box.fill('Please  now');
  await box.evaluate((b: HTMLTextAreaElement) => b.setSelectionRange(7, 7));
  await button('Dictate').click();
  await holds('Please fix the now');
  await shot('app-dictating');
  const bars = page.locator('[data-levels] > span');
  const tall = () => bars.evaluateAll((all) => all.map((x) => parseInt(x.style.height)));
  check(
    JSON.stringify((await tall()).slice(-3)) === '[3,24,3]',
    'F1: the bars beside the microphone move with the voice',
  );
  await button('Stop dictating').click();
  await quiet();
  await holds('Please fix the pull request. now');
  check((await bars.count()) === 0, 'F1: and are gone when it ends');
  check(true, 'F1, E2: words come live at the cursor, and pressing again ends it');
  check(
    await box.evaluate((b: HTMLTextAreaElement) => document.activeElement === b),
    'F1: the box keeps the cursor',
  );

  spoken([HEARS, [20, heard('', 'one two')]]);
  await box.fill('Before');
  await box.press('Control+m');
  await holds('Before one two');
  await box.press('Escape');
  await holds('Before');
  await quiet();
  check(true, 'F2, F6: the key starts it, and Esc takes the words back');

  await box.press('Control+m');
  await holds('Before one two');
  await box.press('End');
  await box.pressSequentially(' three');
  await quiet();
  await holds('Before one two three');
  check(true, 'E3: typing keeps what was heard, and ends it');

  // A slow window: the cursor is put behind the words only after the person began to type.
  await page.evaluate(`
    window.__fast = [window.requestAnimationFrame, window.cancelAnimationFrame];
    window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 400);
    window.cancelAnimationFrame = (n) => clearTimeout(n);
  `);
  await box.fill('Before');
  await box.press('Control+m');
  await holds('Before one two');
  await box.press('End');
  await box.pressSequentially(' three', { delay: 120 });
  await quiet();
  check(
    (await box.inputValue()) === 'Before one two three',
    `E3: and the cursor stays where the person types (${await box.inputValue()})`,
  );
  await page.evaluate(
    '[window.requestAnimationFrame, window.cancelAnimationFrame] = window.__fast;',
  );
  await box.fill('Before one two three');

  spoken([HEARS], [ENDED]);
  await box.press('Control+m');
  await button('Stop dictating').waitFor();
  await until('it listens', async () => (await page.getByText('Listening').count()) > 0);
  await box.press('Control+m');
  await quiet();
  await holds('Before one two three');
  check(true, 'E5: nothing said, nothing changed');

  await box.fill('');
  for (const [why, line] of [
    ['refused', 'Agentycs may not use the microphone.'],
    ['no-microphone', 'No microphone was found.'],
    ['silent', 'nothing was heard for a minute'],
  ] as const) {
    spoken([HEARS, [20, heard('kept')], [40, { is: 'end', why }]]);
    await box.fill('');
    await button('Dictate').click();
    await page.getByText(line).waitFor();
    await holds('kept');
    if (why === 'refused') {
      await shot('app-dictation-refused');
      const opened = (await told()).opened.length;
      await button('Open settings').click();
      await until('the settings', async () => (await told()).opened.length > opened);
      check(
        (await told()).opened.at(-1)!.endsWith('Privacy_Microphone'),
        'F5: the button opens the right settings',
      );
    }
  }
  check(true, 'F5, E4: each end says why in one line, and the words stay');

  spoken([HEARS, [20, heard('', 'half')], [40, 'crash']]);
  await box.fill('');
  await button('Dictate').click();
  await page.getByText('Dictation did not work. Try again.').waitFor();
  await holds('half');
  check(helpers().length === 0, 'E14: after a crash the words stay and no program is left');

  // Another page: it stops, and the draft has the words.
  spoken([HEARS, [20, heard('', 'draft words')]]);
  await box.fill('');
  await button('Dictate').click();
  await holds('draft words');
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await page.getByLabel('Dictation').selectOption('de-DE');
  await until('it stopped', () => helpers().length === 0);
  await shot('app-settings-dictation');
  await page.keyboard.press('Control+m');
  check(helpers().length === 0, 'E16: without a box the key does nothing');
  await page.getByRole('link', { name: 'New chat' }).first().click();
  await holds('draft words');
  check(true, 'E7: another page stops it, and the draft keeps the words');

  // Enter before the last words are there.
  spoken([HEARS, [20, heard('', 'Say')]], [heard('Say hello'), ENDED]);
  await box.fill('');
  await button('Dictate').click();
  await holds('Say');
  check(
    readFileSync(join(dir, 'dictate.json.log'), 'utf8').includes('de-DE {'),
    'F4: it listens in the chosen language',
  );
  await box.press('Enter');
  await page.getByText('Answered by').waitFor({ timeout: 40_000 });
  check(
    (await page.getByText('Say hello', { exact: true }).count()) > 0,
    'E8: Enter waits for the last words and sends them once',
  );
  await shot('app-chat');
  check(true, 'F5, F10: it answers in a chat about a repository that nobody has here');
  check(
    existsSync(join(dir, 'app/work/repositories')) && !existsSync(join(home, 'repositories')),
    'E28: in a copy of its own',
  );

  // --- the chats of Claude's own app (master-plans/2026-12-25-mirror-every-ai.md, phase 4)
  const lines = (cwd: string, id: string) => {
    const at = join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(at, { recursive: true });
    let parent: string | null = null;
    return (type: 'user' | 'assistant', text: string, stop: string | null = 'end_turn') => {
      const uuid = randomUUID();
      const content = type === 'user' ? text : [{ type: 'text', text }];
      const row = {
        ...{ parentUuid: parent, isSidechain: false, type, uuid, sessionId: id, cwd },
        ...{ entrypoint: 'claude-desktop', timestamp: new Date().toISOString() },
        message: {
          id: `m-${uuid}`,
          role: type,
          content,
          ...(type === 'user' ? {} : { stop_reason: stop }),
        },
      };
      parent = uuid;
      appendFileSync(join(at, `${id}.jsonl`), `${JSON.stringify(row)}\n`);
    };
  };
  const checkout = (name: string, remote: string) => {
    const at = join(home, name);
    mkdirSync(at);
    for (const args of [
      ['init', '-q'],
      ['remote', 'add', 'origin', remote],
      [
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@example.test',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'x',
      ],
    ])
      execFileSync('git', args, { cwd: at });
    return at;
  };
  const mine = checkout('lab', 'git@github.com:acme/lab.git');
  const diary = checkout('diary', 'git@github.com:fay/diary.git');
  const early = lines(mine, randomUUID());
  early('user', 'An early question');
  early('assistant', 'An early answer.');
  await page.goto(`${origin}/connect`);
  await button('Connected Claude').click();
  const box2 = page.getByRole('checkbox', { name: 'Show my Claude chats here' });
  check(
    !(await box2.isChecked()),
    'E17: chats of its own app are not shown before somebody says so',
  );
  const asks = async (q: string) => (await told()).asked.filter((x) => x === q).length;
  await answerWith(1);
  await box2.click();
  await until('the question', async () => (await asks('Show your Claude chats here?')) === 1);
  await until('the switch', async () => !(await box2.isDisabled()));
  check(!(await box2.isChecked()), 'F9: a no to the app leaves it off, whatever the page wants');
  await box2.click();
  await until('the switch', () => box2.isChecked());
  await shot('app-follow');
  await button('Bring in earlier chats').click();
  await page.getByRole('checkbox', { name: /An early question/ }).check();
  await shot('app-earlier');
  await button('Bring in').click();
  const recent = (name: string) => page.getByRole('link', { name: new RegExp(name) }).first();
  await recent('An early question').waitFor();
  check(
    (await asks('Bring in this chat?')) === 1,
    'E17: earlier ones come in when they are picked',
  );
  const secret = lines(diary, randomUUID());
  secret('user', 'MARKER-PRIVATE');
  secret('assistant', 'MARKER-PRIVATE too');
  const session = randomUUID();
  const there = lines(mine, session);
  there('user', 'Asked in the app');
  there('assistant', 'I look at it.', null);
  await recent('Asked in the app').click();
  await page.getByText('I look at it.').waitFor();
  await page.getByText('In Claude', { exact: true }).waitFor();
  check(
    (await button('Stop').count()) === 0,
    'F11: it says where it runs, and cannot be stopped here',
  );
  await shot('app-elsewhere');
  there('assistant', 'Looked in the app.');
  await page.getByText('Looked in the app.').waitFor();
  check(true, 'F10: it grows while it is answered there');
  const reply = page.getByRole('textbox', { name: 'Reply' });
  await reply.fill('Go on here');
  await until('its end', () => button('Send').isEnabled());
  await reply.press('Enter');
  await page.getByText('Answered by').waitFor({ timeout: 40_000 });
  check(
    (await asks('Go on in your own folder?')) === 1,
    'E28: working in their folder is asked once',
  );
  await page.getByRole('button', { name: /^Asked in the app/ }).click();
  await shot('app-open-in');
  await page.getByRole('menuitem', { name: 'Open in Claude' }).click();
  const at = join(home, 'opened');
  await until('its app', () => existsSync(at));
  const [resumed, folder] = JSON.parse(readFileSync(at, 'utf8')) as [string, string];
  check(
    // A Mac's folder for temporary files has two names.
    resumed === session && realpathSync(folder) === realpathSync(mine),
    'F12, F13: it went on in the same session and folder, and opens there',
  );
  check(
    (await page.getByText('MARKER-PRIVATE').count()) === 0,
    'F10: a private folder stays private',
  );
  await recent('Say hello').click();
  // The chat before has such an answer too, and stays until this one is there.
  await page.getByRole('heading', { level: 1, name: 'Say hello' }).waitFor();
  await page.getByText('Answered by').waitFor();

  // --- names of files, keys and finding (F9, F10)
  // Its role is another one while a list is open.
  const field = page.getByLabel('Reply', { exact: true });
  await field.fill('Look at @read');
  await page.getByRole('option', { name: 'README.md' }).waitFor();
  await shot('app-files');
  await field.press('Tab');
  check((await field.inputValue()) === 'Look at @README.md ', 'F9: "@" puts a file in');
  await field.fill('me@read');
  await page.waitForTimeout(400);
  check(
    !(await page.getByRole('listbox', { name: 'Files' }).count()),
    'E28: an address is no file',
  );
  await field.fill('');
  await field.press('ArrowUp');
  check(!!(await field.inputValue()), 'F10: the arrow up brings the last message back');
  await field.fill('');
  const chatNow = page.url();
  await page.keyboard.press('ControlOrMeta+f');
  const find = page.getByRole('textbox', { name: 'Find in this chat' });
  const found = page.getByRole('search').getByRole('status');
  await find.fill('answered BY');
  await until('what is found', async () => /^1 of \d+$/.test((await found.textContent())!));
  await shot('app-find');
  await find.fill('zzz-nothing');
  await until('nothing', async () => (await found.textContent()) === '0');
  await find.press('Escape');
  check(!(await find.count()), 'F10: finding counts, and Escape ends it');
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await until('another chat', () => page.url() !== chatNow);
  await page.keyboard.press('ControlOrMeta+Shift+BracketLeft');
  await until('the chat again', () => page.url() === chatNow);
  await page.keyboard.press('ControlOrMeta+/');
  const keys = page.getByRole('dialog', { name: 'Shortcuts' });
  await keys.waitFor();
  await shot('app-keys');
  await page.keyboard.press('ControlOrMeta+Shift+BracketRight');
  await page.waitForTimeout(200);
  check(page.url() === chatNow, 'E30: an open dialog has the keys');
  await page.keyboard.press('Escape');
  await keys.waitFor({ state: 'detached' });
  await page.keyboard.press('ControlOrMeta+k');
  check(
    await page
      .getByRole('textbox', { name: 'Search chats' })
      .or(page.getByRole('searchbox', { name: 'Search chats' }))
      .or(page.getByRole('combobox', { name: 'Search chats' }))
      .first()
      .evaluate((e) => e === document.activeElement),
    'F10: the search has the cursor',
  );
  await page.keyboard.press('Escape');
  check(
    (await page.evaluate(() => Notification.permission)) === 'granted',
    'F8: the page may show notices',
  );

  // --- E20, E36: what a page can do
  await page.evaluate(() => void window.open('https://example.com/x'));
  await until('the link', async () => (await told()).opened.at(-1) === 'https://example.com/x');
  await page.evaluate(() => void window.open('file:///etc/passwd'));
  await page.evaluate(() => window.location.assign('https://example.com/y'));
  await until('the address', async () => (await told()).opened.at(-1) === 'https://example.com/y');
  check(
    page.url().startsWith(origin) && !(await told()).opened.some((u) => u.startsWith('file:')),
    'E20: the window stays with the server, and only web addresses are opened',
  );
  const bridge = await page.evaluate(async () => {
    const b = (window as unknown as { agentycs: Record<string, (...a: unknown[]) => unknown> })
      .agentycs;
    const node = typeof (window as unknown as { require?: unknown }).require;
    return {
      names: Object.keys(b).sort().join(),
      node,
      odd: await Promise.resolve(b.connect!('../../bin/sh')).then(String, String),
    };
  });
  check(
    bridge.names ===
      'ais,bringIn,cancel,code,connect,dictate,dictated,dictates,dictationLanguage,disconnect,earlier,follow,follows,front,microphoneSettings,onChange,onDictation,onUpdate,openIn,signIn,signInCode,signOut,startsAtLogin,update,updateNow,version,waiting' &&
      bridge.node === 'undefined' &&
      bridge.odd === 'undefined',
    'E36: the page gets these calls and nothing else',
  );
  const before = (await told()).opened.length;
  await page.evaluate(
    () =>
      void (window as unknown as { agentycs: { signIn: (u: string) => void } }).agentycs.signIn(
        'https://evil.example/auth/github/start',
      ),
  );
  await new Promise((r) => setTimeout(r, 300));
  check((await told()).opened.length === before, 'E36: a sign-in somewhere else is not opened');

  // --- E17: the server goes away and comes back
  await backend.close();
  await page.reload().catch(() => {});
  await new Promise((r) => setTimeout(r, 1_500));
  backend = server();
  await listen(backend.server, api);
  await page.getByText('Answered by').waitFor({ timeout: 40_000 });
  check(true, 'E17: a server that restarts is found again');
  await new Promise<void>((r) => {
    front.closeAllConnections();
    front.close(() => r());
  });
  await page.reload().catch(() => {});
  await page.getByRole('heading', { name: 'No connection' }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'app-offline.png') });
  await listen(front, port);
  await page.getByText('Answered by').waitFor({ timeout: 40_000 });
  check(true, 'E17: without a connection the window says so, and comes back by itself');

  // --- keys
  const kept = files(join(dir, 'app/state/ais'));
  check(kept.length === 1 && (statSync(kept[0]!).mode & 0o077) === 0, 'its key is private');
  const { token } = JSON.parse(readFileSync(kept[0]!, 'utf8')) as { token: string };
  const store = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  check(!store.includes(token), 'N1: the page never has the key');
  const all = [...files(join(dir, 'app')), join(dir, 'e2e.sqlite')]
    .map((f) => readFileSync(f, 'latin1'))
    .join('\n');
  check(
    !readFileSync(join(dir, 'e2e.sqlite'), 'latin1').includes('MARKER-PRIVATE') &&
      !all.includes('MARKER-PRIVATE'),
    'F10: nothing of it is with the server or the app',
  );
  check(!all.includes('good-code') && !all.includes('LOGIN-OF'), 'N1: no code or login is kept');

  // --- quit, and open again
  await answerWith(1);
  const again = page.getByRole('textbox').first();
  await again.fill('SLOW please');
  await again.press('Enter');
  await until('the work', () => processes().length === 1);
  await new Promise((r) => setTimeout(r, 2_500));
  await app.evaluate(({ app }) => app.quit());
  await until('the question', async () => (await told()).asked.includes('Claude is answering'));
  await new Promise((r) => setTimeout(r, 300));
  check(
    processes().length === 1,
    'F7: Quit asks while something is answered, and can be taken back',
  );
  const closed = app.waitForEvent('close');
  void app.evaluate(({ app }) => app.quit()).catch(() => {});
  await closed;
  await until('the end of the workers', () => processes().length === 0, 15_000);
  check(true, 'F7: after quitting nothing is left running');

  // The person's shell is slow, and the link is there before the window.
  appendFileSync(join(home, '.profile'), 'sleep 2\n');
  await start(first.link);
  await until('its AI', () => processes().length === 1);
  check(app.windows().length === 1, 'E21: a link that starts the app opens one window');
  await button('Connected Claude')
    .or(page.getByRole('link', { name: 'Connect', exact: true }))
    .first()
    .waitFor();
  await until('its AI', () => processes().length === 1);
  check(true, 'F5: after opening it again the AI answers without a question');
  check((await told()).asked.length === 0, 'F4: what was agreed to is remembered');

  // --- disconnect and sign out
  await page.goto(`${origin}/connect`);
  await button('Connected Claude').click();
  await button('Disconnect').click();
  await button('Connect Claude').waitFor();
  await until('the end of the worker', () => processes().length === 0);
  check(true, 'F5: Disconnect stops it');
  await button('Connect Claude').click();
  await button('Connected Claude').waitFor();
  check((await agreed()) === 1, 'F5: and withdrew the yes; the sign-in stayed');
  await page.goto(`${origin}/settings`);
  await page.getByRole('button', { name: /^Sign out/ }).click();
  await button('Continue with GitHub').waitFor();
  await until('the end of the worker', () => processes().length === 0);
  check(files(join(dir, 'app/state/ais')).length === 0, 'E23: signing out ends the AIs here');
} catch (e) {
  if (!(e instanceof Done)) {
    failures.push((e as Error).message);
    console.error(e);
  }
  if (shots && !(e instanceof Done))
    await page?.screenshot({ path: join(shots, 'app-failed.png') }).catch(() => {});
  const log = files(join(dir, 'app')).find((f) => f.endsWith('agentycs.log'));
  if (log && !(e instanceof Done)) console.log(readFileSync(log, 'utf8').slice(-3_000));
} finally {
  await app?.close().catch(() => {});
  for (const e of errors) failures.push(`page error: ${e}`);
  next.kill();
  front.close();
  await backend.close();
  await gh.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failure(s)` : '\nall good');
for (const f of failures) console.log(`- ${f}`);
process.exit(failures.length ? 1 : 0);
