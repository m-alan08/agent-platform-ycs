/**
 * Every published app updates itself to the newest one, as a person does it: opened, its question answered
 * with "Later", opened again, updated. Real apps, real files, real clicks. It replaces /Applications/Agentycs.app
 * and what the app keeps, so it runs only on a computer that is thrown away: GitHub's (`updates.yml`).
 * Usage: node tests/e2e/published-updates.mjs [version ...]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';

if (process.platform !== 'darwin' || !process.env.GITHUB_ACTIONS)
  throw new Error('only on a Mac of GitHub Actions: it replaces the installed app');

const REPO = 'https://github.com/m-alan08/agent-platform-ycs/releases';
const APP = '/Applications/Agentycs.app';
const KEPT = `${homedir()}/Library/Application Support/Agentycs`;
const LOG = `${homedir()}/Library/Logs/Agentycs/agentycs.log`;
const run = (program, ...args) =>
  execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, look, ms) {
  for (const end = Date.now() + ms; ; await sleep(500)) {
    const x = look();
    if (x) return x;
    if (Date.now() > end) throw new Error(`waited too long: ${what}`);
  }
}

const version = () => {
  try {
    return run(
      ...['/usr/bin/plutil', '-extract', 'CFBundleShortVersionString', 'raw'],
      `${APP}/Contents/Info.plist`,
    );
  } catch {
    return 'none';
  }
};
const runs = () =>
  run('/bin/ps', '-axww', '-o', 'pid=,args=')
    .split('\n')
    .find((l) => l.trim().endsWith(`${APP}/Contents/MacOS/Agentycs`));
/** The buttons of the app's own dialog; presses the one called `press`. */
const buttons = (press = '') => {
  if (!runs()) return [];
  try {
    return run(
      '/usr/bin/osascript',
      ...['-l', 'JavaScript', '-e'],
      `const p = Application('System Events').processes.whose({ bundleIdentifier: 'com.agentycs.app' })[0];
       const all = p.windows().flatMap((w) => [w, ...w.sheets()]).flatMap((w) => [w, ...w.groups()]).flatMap((w) => w.buttons());
       const named = all.map((b) => [b, b.name() || b.title()]).filter(([, n]) => n);
       const hit = named.find(([, n]) => n === ${JSON.stringify(press)});
       if (hit) hit[0].click();
       named.map(([, n]) => n).join('|');`,
    ).split('|');
  } catch (e) {
    return [`? ${String(e.stderr ?? e.message).trim()}`];
  }
};
const question = () => buttons().includes('Later');
const open = async () => {
  run('/usr/bin/open', APP);
  await until('the app', runs, 30_000);
};
const quit = async () => {
  run('/usr/bin/osascript', '-e', 'tell application id "com.agentycs.app" to quit');
  await until('its end', () => !runs(), 30_000);
};
const settled = () =>
  !existsSync('/Applications/Agentycs (previous).app') &&
  !existsSync('/Applications/.Agentycs-update');

const newest = run(
  ...['/usr/bin/curl', '-sLo', '/dev/null', '-w', '%{url_effective}', `${REPO}/latest`],
)
  .split('/v')
  .at(-1);
const failures = [];
for (const old of process.argv.slice(2)) {
  // The apps up to 0.4.8 ask GitHub's API, which answers one address 60 times an hour.
  // GitHub's computers share theirs: then it waits for the next hour.
  for (;;) {
    const { rate } = JSON.parse(run('/usr/bin/curl', '-sf', 'https://api.github.com/rate_limit'));
    console.log(`     GitHub's API answers ${rate.remaining} more times`);
    if (rate.remaining >= 5) break;
    await sleep(Math.max(20_000, rate.reset * 1000 - Date.now() + 2_000));
  }
  const from = Date.now();
  try {
    for (const p of [APP, KEPT, LOG]) rmSync(p, { recursive: true, force: true });
    const dir = `/tmp/published-${old}`;
    mkdirSync(dir);
    run('/usr/bin/curl', '-sfLo', `${dir}/a.zip`, `${REPO}/download/v${old}/Agentycs.zip`);
    run('/usr/bin/ditto', '-x', '-k', `${dir}/a.zip`, '/Applications');
    rmSync(dir, { recursive: true });
    if (version() !== old) throw new Error(`installed is ${version()}`);

    await open();
    await until('the question', question, 60_000);
    buttons('Later');
    await until('the question to go', () => !question(), 10_000);
    if (version() !== old || !runs()) throw new Error('"Later" changed something');
    await quit();

    // The older ones ask at every start. Since 0.4.4 it is a button in the window, for who is signed in.
    await open();
    const again = await until('the question again', question, 20_000).catch(() => false);
    const asked = existsSync(`${KEPT}/state/update.json`);
    if (again === asked) throw new Error(`after "Later": asks again ${again}, remembers ${asked}`);
    if (!again) {
      await quit();
      rmSync(`${KEPT}/state/update.json`);
      await open();
      await until('the question', question, 60_000);
    }
    buttons('Update');
    await until('the new version', () => version() === newest && runs() && settled(), 240_000);
    await sleep(5_000);
    if (!runs()) throw new Error('the new one did not stay');
    await quit();
    const how = again ? 'asked again' : 'remembered';
    console.log(
      `ok   ${old} -> ${newest}, "Later" ${how} (${Math.round((Date.now() - from) / 1000)} s)`,
    );
  } catch (e) {
    failures.push(old);
    console.log(`FAIL ${old}: ${e.message}; now ${version()}, ${runs() ?? 'does not run'}`);
    console.log(`     buttons: ${buttons().join('|')}`);
    if (existsSync(LOG)) console.log(readFileSync(LOG, 'utf8').slice(-1500));
    try {
      run('/usr/bin/pkill', '-f', `${APP}/Contents/MacOS/Agentycs`);
    } catch {
      /* it ended already */
    }
    await sleep(2_000);
  }
}
console.log(failures.length ? `${failures.length} failed` : 'all good');
process.exit(failures.length ? 1 : 0);
