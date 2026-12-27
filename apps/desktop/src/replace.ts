/**
 * Puts a newer app in the place of this one. Everything happens in a folder beside the installed app, so
 * that two renames are all that is left to do, by a small script once this app has ended:
 *
 *   Agentycs.app -> "Agentycs (previous).app", then the new one -> Agentycs.app
 *
 * Whenever the power goes, an app that opens is there: before, between and after the two. The previous one
 * goes when the new one has started. If that does not happen, the script puts it back.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { isNewer } from './update';
import { signedText } from './update-key';

const FILES = 'https://github.com/m-alan08/agent-platform-ycs/releases/download';
const PREVIOUS = ' (previous).app';
const MOST = 800_000_000;
/** Without a byte for so long, the loading is given up. */
const SILENCE = 60_000;

type Run = (program: string, args: string[]) => Promise<unknown>;
const runs: Run = (program, args) => promisify(execFile)(program, args, { timeout: 600_000 });
// Not Node's own: in Electron that takes app.asar for a folder.
const remove = (path: string) => runs('/bin/rm', ['-rf', path]);

/** The places of an update, for the installed app or the previous one beside it. */
function around(app: string) {
  const name = basename(app).replace(app.endsWith(PREVIOUS) ? PREVIOUS : /\.app$/, '');
  const at = (x: string) => join(dirname(app), x);
  const stage = at(`.${name}-update`);
  return {
    home: at(`${name}.app`),
    previous: at(name + PREVIOUS),
    stage,
    failed: join(stage, 'failed'),
  };
}

/** The app that `exe` is in: X.app/Contents/MacOS/x. */
export const appOf = (exe: string) => dirname(dirname(dirname(exe)));

const mayWrite = (path: string) => {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** Whether the app can be replaced where it is. Not on its disk image, nor where macOS only shows a copy. */
export const replaceable = (app: string, key: string, may = mayWrite) =>
  !!key &&
  app.endsWith('.app') &&
  !app.endsWith(PREVIOUS) &&
  !app.startsWith('/Volumes/') &&
  !app.includes('/AppTranslocation/') &&
  may(dirname(app)) &&
  may(app);

export interface UpdateOptions {
  /** Offered, and the one that runs. */
  version: string;
  mine: string;
  /** The installed app. */
  app: string;
  key: string;
  /** From 0 to 1. */
  loaded?: (part: number) => void;
  get?: typeof fetch;
  run?: Run;
  most?: number;
}
export interface Ready {
  /** Right before this app ends. */
  go: () => void;
  /** Not now: nothing is left of it. */
  drop: () => Promise<unknown>;
}

/** Loads and checks the new version. This app is not touched yet. Fails with nothing left over. */
export async function prepare(o: UpdateOptions): Promise<Ready> {
  const run = o.run ?? runs;
  const { stage, previous } = around(o.app);
  if (!isNewer(o.version, o.mine)) throw new Error(`${o.version} is not newer`);
  if (existsSync(previous)) throw new Error(`${previous} is in the way`);
  const drop = () => remove(stage);
  await drop();
  try {
    mkdirSync(stage, { mode: 0o700 });
    const zip = join(stage, 'Agentycs.zip');
    const from = `${FILES}/v${o.version}/Agentycs.zip`;
    let said = '';
    await load(`${from}.sig`, 10_000, o, (part) => void (said += part.toString('utf8')));
    const [, sha256, signature] = /^([0-9a-f]{64})\n([\w+/]{86}==)\n$/.exec(said) ?? [];
    const text = Buffer.from(signedText(o.version, sha256 ?? ''));
    if (!signature || !verify(null, text, o.key, Buffer.from(signature, 'base64')))
      throw new Error('the signature is wrong');

    const sum = createHash('sha256');
    const file = await open(zip, 'wx', 0o600);
    try {
      await load(from, o.most ?? MOST, o, (part) => (sum.update(part), all(file, part)), o.loaded);
    } finally {
      await file.close();
    }
    if (sum.digest('hex') !== sha256) throw new Error('this is not the file that was signed');

    await run('/usr/bin/ditto', ['-x', '-k', zip, join(stage, 'new')]);
    const app = join(stage, 'new', 'Agentycs.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const info = readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8');
    const is = (k: string) =>
      new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(info)?.[1];
    if (is('CFBundleIdentifier') !== 'com.agentycs.app') throw new Error('this is another app');
    if (is('CFBundleShortVersionString') !== o.version) throw new Error('this is another version');
    return { go: () => handOver(o.app, app), drop };
  } catch (e) {
    await drop();
    throw e;
  }
}

/** Asks first when an AI is answering. `next`: the new version waits for this app to end. */
export async function mayEnd(
  answering: string[],
  ask: (q: { title: string; text: string; yes: string; no: string }) => Promise<boolean>,
  next?: Ready,
): Promise<boolean> {
  if (!answering.length) return true;
  const yes = await ask({
    title: `${answering[0]} is answering`,
    text: `It stops when you ${next ? 'update' : 'quit'}.`,
    yes: next ? 'Update' : 'Quit',
    no: next ? 'Later' : 'Cancel',
  });
  if (!yes) await next?.drop();
  return yes;
}

const all = async (file: FileHandle, part: Buffer) => {
  for (let at = 0; at < part.length;) at += (await file.write(part, at)).bytesWritten;
};

async function load(
  url: string,
  most: number,
  { get = fetch }: UpdateOptions,
  each: (part: Buffer) => unknown,
  loaded?: (part: number) => void,
) {
  const stop = new AbortController();
  const late = setTimeout(() => stop.abort(new Error('nothing more came')), SILENCE);
  try {
    const r = await get(url, { signal: stop.signal });
    if (!r.ok || !r.body) throw new Error(`${basename(url)}: ${r.status}`);
    if (!(r.url || url).startsWith('https://')) throw new Error(`${basename(url)}: not over https`);
    const size = Number(r.headers.get('content-length')) || 0;
    let have = 0;
    for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) {
      late.refresh();
      have += part.length;
      if (have > most) throw new Error(`${basename(url)} is too big`);
      await each(Buffer.from(part));
      if (size) loaded?.(have / size);
    }
  } finally {
    clearTimeout(late);
    stop.abort();
  }
}

// --- the change itself

const WAIT = `
  i=0
  while kill -0 "$pid" 2>/dev/null; do
    i=$((i + 1)); [ $i -gt 600 ] && exit 1
    sleep 0.1
  done
  # Right after an app has ended, macOS may not open it yet.
  start() { for i in 1 2 3; do "$open" "$1" && return 0; sleep 1; done; return 1; }`;

/** `mv` moves into a folder that is there already: so each looks first. */
const CHANGE = `
  pid=$1 app=$2 previous=$3 new=$4 stage=$5 open=$6 patience=$7
  ${WAIT}
  fail() { touch "$stage/failed"; start "$app" || start "$previous"; exit 1; }
  back() {
    [ -e "$previous" ] || exit 0
    [ -e "$app" ] && mv "$app" "$stage/bad"
    [ ! -e "$app" ] && mv "$previous" "$app"
    fail
  }
  sync
  [ ! -e "$previous" ] && mv "$app" "$previous" || fail
  [ ! -e "$app" ] && mv "$new" "$app" || back
  start "$app" || back
  # The new one takes the previous one away when it has started.
  i=0
  while [ -e "$previous" ]; do
    i=$((i + 1)); [ $i -gt 900 ] && exit 0
    if [ $i -gt "$patience" ]; then
      case "$(ps -axww -o args=)" in *"$app/Contents/"*) ;; *) back ;; esac
    fi
    sleep 1
  done`;

const script = (text: string, ...args: (string | number)[]) =>
  spawn('/bin/sh', ['-c', text, 'agentycs-update', ...args.map(String)], {
    cwd: '/',
    detached: true,
    stdio: 'ignore',
  }).unref();

/** Starts the script that waits for this app (`pid`) to end, and then changes the two. */
export function handOver(
  app: string,
  next: string,
  { pid = process.pid, opener = '/usr/bin/open', patience = 30 } = {},
) {
  const { previous, stage } = around(app);
  script(CHANGE, pid, app, previous, next, stage, opener, patience);
}

/**
 * First thing in a start: the previous app was opened because the power went between the two renames. It
 * goes back to its own place. True: end this one, it is opened again from there.
 */
export function goHome(app: string, pid = process.pid, opener = '/usr/bin/open') {
  const { home, stage, failed } = around(app);
  if (!app.endsWith(PREVIOUS) || existsSync(home)) return false;
  try {
    renameSync(app, home);
  } catch {
    // It works from here just as well.
    return false;
  }
  script(`pid=$1 open=$3 ${WAIT}\n start "$2"`, pid, home, opener);
  try {
    mkdirSync(stage, { recursive: true, mode: 0o700 });
    writeFileSync(failed, '');
  } catch {
    // Then it does not say so.
  }
  return true;
}

/** Once the app has started: what an update left goes. True when it did not work and this is the old app. */
export async function settle(app: string): Promise<boolean> {
  const { previous, stage, failed } = around(app);
  if (app === previous) return false;
  const didNot = existsSync(failed);
  if (existsSync(previous)) {
    mkdirSync(stage, { recursive: true, mode: 0o700 });
    // At once out of the script's sight, and then slowly gone.
    renameSync(previous, join(stage, `old-${Date.now()}`));
  }
  if (existsSync(stage)) await remove(stage);
  return didNot;
}
