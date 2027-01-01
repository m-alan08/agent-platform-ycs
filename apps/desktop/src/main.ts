/**
 * The Agentycs app: a window with the pages of the team's server, and behind it the person's own AIs.
 * The pages are not part of the app and are treated like any website: they get `window.agentycs`
 * (bridge.ts) and nothing else of this computer.
 */
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerSaveBlocker,
  session,
  shell,
  systemPreferences,
  Tray,
  type Session,
} from 'electron';
import { APP_LINK, type AppAi, type AppBridge } from '@ycs/protocol';
import { YcsClient } from '@ycs/client';
import { shellPath } from '@ycs/client/connect';
import { canLockIn, howToLock, mergePaths } from '@ycs/client/runtime';
import { AIS, Ais } from './ais';
import { type Call, mayAsk, serverOf } from './bridge';
import { contextMenu } from './context';
import { Dictating } from './dictation';
import { INSET_CSS } from './inset';
import { type LimitsFile, fullest, limitsOf, notices, readLimitsFile, ringBitmap } from './limits';
import { type Ready, appOf, goHome, mayEnd, prepare, replaceable, settle } from './replace';
import { LinuxAutostart, autostartFile, linkIn, lockNotice, nodeIn, workFolder } from './system';
import { isNewer, newerVersion, Offer } from './update';
import { UPDATE_KEY } from './update-key';

declare const BUILT_FOR: string;
/** This build may be driven by a test. */
declare const FOR_TESTS: boolean;

const HOURS_4 = 4 * 3_600_000;

const SERVER = serverOf(process.env.AGENTYCS_SERVER ?? BUILT_FOR);
const DOWNLOAD = `${SERVER}/download`;
app.setName('Agentycs');
// Tests, and two of them on one computer.
if (process.env.AGENTYCS_DATA) app.setPath('userData', process.env.AGENTYCS_DATA);
const state = join(app.getPath('userData'), 'state');
// Without a space in it: what an AI builds there would stumble over that.
const work = process.env.AGENTYCS_DATA
  ? join(process.env.AGENTYCS_DATA, 'work')
  : workFolder(process.platform, process.env, homedir());
for (const d of [state, work]) mkdirSync(d, { recursive: true, mode: 0o700 });

const logFile = join(app.getPath('logs'), 'agentycs.log');
mkdirSync(app.getPath('logs'), { recursive: true });
if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > 5_000_000) rmSync(logFile);
const out = createWriteStream(logFile, { flags: 'a', mode: 0o600 });
const log = (line: string) => void out.write(`${new Date().toISOString()} ${line}\n`);

const run = join(app.isPackaged ? process.resourcesPath : join(__dirname, '..'), 'run');
const node = nodeIn(run, process.platform);
const worker = join(run, 'packages', 'client', 'src', 'runtime', 'worker.mjs');

const dictating = new Dictating({
  program: (FOR_TESTS && process.env.AGENTYCS_DICTATE) || join(run, 'dictate'),
  chosen: join(state, 'dictation.json'),
  own: () => app.getPreferredSystemLanguages()[0] ?? 'en-US',
  // macOS asks the person, once. Its helper is part of this app and has the same answer.
  mayListen: () =>
    process.platform === 'darwin'
      ? systemPreferences.askForMediaAccess('microphone')
      : Promise.resolve(true),
  say: (d) => win?.webContents.send('dictation', d),
  log,
});

let win: BrowserWindow | null = null;
let ses: Session;
let ais: Ais;
let quitting = false;
/** A link or a second start may come before there is a window to show. */
let started: Promise<void> = Promise.resolve();

// --- the server, as the person who is signed in to the window

const asPerson: typeof fetch = (url, init) =>
  ses.fetch(String(url), {
    ...init,
    credentials: 'include',
    headers: { ...(init?.headers as Record<string, string>), Origin: SERVER },
  });
const client = new YcsClient({ baseUrl: `${SERVER}/v1`, fetch: asPerson });

// --- the window

/** Only a Mac has these windows. The test on Linux asks for the same page. */
const INSET = process.platform === 'darwin' || process.env.AGENTYCS_WINDOW === 'inset';
const ours = (url: string) => URL.parse(url)?.origin === SERVER;
/** Everything else belongs in the person's browser. */
const outside = (url: string) => {
  const u = URL.parse(url);
  if (u?.protocol === 'https:' || u?.protocol === 'mailto:') void shell.openExternal(u.href);
};
const show = () => {
  if (!win) return openWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
};

function openWindow(path = '/') {
  win = new BrowserWindow({
    width: 1_200,
    height: 800,
    minWidth: 360,
    minHeight: 480,
    title: 'Agentycs',
    // Nothing white before the page is there.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0b0d' : '#ffffff',
    ...(INSET ? { titleBarStyle: 'hiddenInset' as const } : {}),
    webPreferences: {
      session: ses,
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--agentycs=${app.getVersion()}`, ...(INSET ? ['--inset'] : [])],
    },
  });
  const w = win;
  const { webContents: page } = w;
  let last = `${SERVER}${path}`;
  let waiting: NodeJS.Timeout | undefined;
  const offline = () => {
    clearTimeout(waiting);
    void w.loadFile(join(__dirname, '..', 'pages', 'offline.html'));
    const look = async () => {
      const up = await client.health().catch(() => null);
      if (w.isDestroyed()) return;
      if (up) return void w.loadURL(last);
      waiting = setTimeout(() => void look(), 3_000);
    };
    waiting = setTimeout(() => void look(), 1_000);
  };
  const go = (e: { preventDefault: () => void }, url: string) => {
    if (ours(url)) {
      // The sign-in is the person's browser's: GitHub's page never opens in here.
      if (!URL.parse(url)!.pathname.startsWith('/auth/')) return;
      e.preventDefault();
      return signIn(url);
    }
    e.preventDefault();
    outside(url);
  };
  page.on('will-navigate', (e) => go(e, e.url));
  page.on('will-redirect', (e) => e.isMainFrame && go(e, e.url));
  page.on('will-attach-webview', (e) => e.preventDefault());
  page.on('context-menu', (_, p) => {
    const items = contextMenu(p);
    if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
  });
  page.setWindowOpenHandler(({ url }) => {
    if (ours(url)) void w.loadURL(url);
    else outside(url);
    return { action: 'deny' };
  });
  page.on('did-navigate', (_, url, status) => {
    if (!ours(url)) return;
    last = url;
    // The host's own page while the server starts.
    if (status >= 502) offline();
  });
  page.on('did-navigate-in-page', (_, url, main) => {
    if (main && ours(url)) last = url;
  });
  page.on('did-fail-load', (_, code, __, url, main) => {
    // -3: another address was opened meanwhile.
    if (main && code !== -3 && ours(url)) offline();
  });
  if (INSET) {
    // In full screen the three buttons are away, and their room is the page's.
    const tell = () => page.send('window', w.isFullScreen() ? 'full' : 'inset');
    page.on('dom-ready', () => {
      tell();
      void page.insertCSS(INSET_CSS).catch(() => {}); // the page is gone already
    });
    w.on('enter-full-screen', tell);
    w.on('leave-full-screen', tell);
  }
  page.on('render-process-gone', () => !w.isDestroyed() && void w.loadURL(last));
  // Nobody is left to read it.
  page.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && dictating.drop());
  page.on('render-process-gone', () => dictating.drop());
  // Its notices go on, as those of other apps do.
  w.on('close', (e) => {
    if (process.platform !== 'darwin' || quitting || FOR_TESTS) return;
    e.preventDefault();
    dictating.drop();
    if (w.isFullScreen()) {
      w.once('leave-full-screen', () => w.hide());
      w.setFullScreen(false);
    } else w.hide();
  });
  w.on('closed', () => {
    dictating.drop();
    clearTimeout(waiting);
    if (win === w) win = null;
  });
  void w.loadURL(last).catch(() => {}); // did-fail-load says it
}

async function ask(q: { title: string; text: string; more?: string; yes: string; no?: string }) {
  for (let text = q.text; ; text = q.more ?? q.text) {
    const details = q.more && text !== q.more;
    const options = {
      type: 'question' as const,
      message: q.title,
      detail: text,
      buttons: [q.yes, q.no ?? 'Cancel', ...(details ? ['Details'] : [])],
      defaultId: 0,
      cancelId: 1,
    };
    // Hidden, it would have the question out of sight.
    const { response } = await (win?.isVisible()
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options));
    if (response !== 2) return response === 0;
  }
}

// --- signing in to Agentycs, in the person's browser

/** Made for one sign-in. Whoever gets hold of the code that comes back has nothing without it. */
let going: { verifier: string; back: string } | undefined;

function signIn(url: string, back = '/') {
  const to = new URL(url, SERVER);
  if (to.origin !== SERVER || to.pathname !== '/auth/github/start') return;
  const verifier = randomBytes(32).toString('base64url');
  going = { verifier, back: ours(new URL(back, SERVER).href) ? back : '/' };
  to.searchParams.delete('return');
  to.searchParams.set('app', createHash('sha256').update(verifier).digest('base64url'));
  void shell.openExternal(to.href);
}

async function signedIn(code: string): Promise<boolean> {
  const mine = going;
  if (!mine || !/^[\w-]{20,200}$/.test(code)) return false;
  try {
    await client.appSignIn({ code, verifier: mine.verifier });
  } catch (e) {
    log(`sign-in: ${(e as Error).message}`);
    return false;
  }
  if (going === mine) going = undefined;
  show();
  await win?.loadURL(new URL(mine.back, SERVER).href).catch(() => {});
  return true;
}

function onLink(link: string) {
  if (!link.startsWith(`${APP_LINK}#`) && !link.startsWith(`${APP_LINK}/#`)) return;
  void started.then(async () => {
    show();
    const code = link.slice(link.indexOf('#') + 1);
    if (!(await signedIn(code)) && going)
      void dialog.showMessageBox({ message: 'That sign-in did not work', detail: 'Try again.' });
  });
}

// --- what the pages may ask

const isAi = (x: unknown): x is AppAi => AIS.includes(x as AppAi);
const calls: { [K in Call]: (...args: unknown[]) => ReturnType<Required<AppBridge>[K]> } = {
  ais: () => ais.list(),
  connect: async (ai, again) => {
    if (!isAi(ai)) return;
    // Not waited for: the page is told what happens as it happens.
    void ais.connect(ai, again === true).then((s) => {
      show();
      if (s.state === 'connected') void needsGit();
    });
  },
  code: async (ai, code) => isAi(ai) && typeof code === 'string' && ais.code(ai, code),
  cancel: async (ai) => void (isAi(ai) && (await ais.cancel(ai))),
  disconnect: async (ai) => void (isAi(ai) && (await ais.disconnect(ai))),
  signIn: async (url, back) =>
    void (typeof url === 'string' && signIn(url, typeof back === 'string' ? back : '/')),
  signInCode: async (code) => typeof code === 'string' && signedIn(code.trim()),
  signOut: () => ais.signOut(),
  follows: () => Promise.resolve(ais.follows()),
  follow: async (ai, on) =>
    isAi(ai) && typeof on === 'boolean' ? ais.follow(ai, on) : ais.follows(),
  earlier: async (ai) => (isAi(ai) ? ais.earlier(ai) : []),
  bringIn: async (ai, ids) =>
    isAi(ai) &&
    Array.isArray(ids) &&
    ais.bringIn(
      ai,
      ids.filter((x) => typeof x === 'string'),
    ),
  openIn: async (ai, session) =>
    isAi(ai) && typeof session === 'string' ? ais.openIn(ai, session) : 'missing',
  dictates: () => dictating.languages(),
  dictationLanguage: async (l) => void (typeof l === 'string' && (await dictating.choose(l))),
  dictate: async (names) => {
    // Only for somebody who looks at it.
    if (win?.isFocused() || FOR_TESTS)
      await dictating.start(
        Array.isArray(names) ? names.filter((x): x is string => typeof x === 'string') : [],
      );
    else win?.webContents.send('dictation', { is: 'end', why: 'stopped' });
  },
  dictated: async (how) => (how === 'drop' ? dictating.drop() : dictating.stop()),
  microphoneSettings: async () => {
    // Only a Mac dictates, and only a Mac has this page.
    if (process.platform === 'darwin')
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
      );
  },
  waiting: async (n) =>
    void app.setBadgeCount(
      Number.isInteger(n) && (n as number) > 0 ? Math.min(n as number, 999) : 0,
    ),
  front: async () => show(),
  update: async () => offer.now(),
  // Not waited for: the page is told how far it is.
  updateNow: async () => void offer.take(),
  startsAtLogin: async (on) => {
    // Linux leaves it to the app: a file in the person's own settings.
    if (autostart) return typeof on === 'boolean' ? autostart.set(on) : autostart.on;
    if (typeof on === 'boolean') app.setLoginItemSettings({ openAtLogin: on });
    return app.getLoginItemSettings().openAtLogin;
  },
};
/** An AppImage is started by its own file, not by what it unpacks each time. */
const autostart =
  process.platform === 'linux'
    ? new LinuxAutostart(
        autostartFile(process.env, homedir()),
        process.env.APPIMAGE ?? app.getPath('exe'),
      )
    : null;

// --- the limits of the person's AIs, beside the clock

/** A test drives the app without such a sign, unless it asks for one. */
const LIMITS = !FOR_TESTS || process.env.AGENTYCS_LIMITS === '1';
const limitsFile = join(state, 'limits.json');
const limits: LimitsFile = readLimitsFile(
  existsSync(limitsFile) ? readFileSync(limitsFile, 'utf8') : null,
);
const keepLimits = () => {
  try {
    writeFileSync(limitsFile, JSON.stringify(limits), { mode: 0o600 });
  } catch (e) {
    log(`limits: ${(e as Error).message}`);
  }
};
let tray: Tray | null = null;
let looking: NodeJS.Timeout | undefined;

function ring(percent: number | null) {
  const mac = process.platform === 'darwin';
  // Twice as fine as it is shown. Black, which a Mac turns into the colour of its menu bar.
  const size = mac ? 36 : 32;
  const image = nativeImage.createFromBitmap(ringBitmap(percent, size, mac ? 0 : 128), {
    width: size,
    height: size,
    scaleFactor: 2,
  });
  if (mac) image.setTemplateImage(true);
  return image;
}

/** What the server has of the AIs of whoever is signed in. Null: nobody is, or it is not reached. */
async function readings() {
  const me = await client.me().catch(() => null);
  if (!me?.developer) return null;
  return client.chatOptions(`human:${me.developer.id}`).then(
    (o) => o.ais,
    () => null,
  );
}

async function lookAtLimits() {
  if (!limits.on || quitting) return;
  const ais = await readings();
  if (!limits.on || quitting) return;
  const now = new Date();
  const all = limitsOf(ais ?? [], now);
  const most = fullest(all);
  try {
    tray ??= new Tray(ring(null));
    tray.setImage(ring(most?.five ?? null));
    tray.setToolTip(most ? `${most.name} · ${most.five}%` : 'Agentycs');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...all.flatMap((a, i) => [
          ...(i ? [{ type: 'separator' as const }] : []),
          ...a.lines.map((label) => ({ label, click: show })),
        ]),
        ...(all.length ? [{ type: 'separator' as const }] : []),
        { label: 'Open Agentycs', click: show },
      ]),
    );
  } catch (e) {
    // A Linux without a place for such signs. The warnings come all the same.
    log(`limits: no sign (${(e as Error).message})`);
  }
  // Offline or signed out, nothing is known: nothing is said, and nothing forgotten.
  if (!ais) return;
  const { said, say } = notices(ais, limits.said, now);
  if (JSON.stringify(said) !== JSON.stringify(limits.said)) {
    limits.said = said;
    keepLimits();
  }
  if (Notification.isSupported())
    for (const n of say) {
      const notice = new Notification({ title: n.title, ...(n.body ? { body: n.body } : {}) });
      notice.on('click', show);
      notice.show();
    }
  else for (const n of say) log(`limits: ${n.title}`);
}

function showLimits(on: boolean) {
  limits.on = on;
  keepLimits();
  clearInterval(looking);
  looking = undefined;
  if (!on) {
    tray?.destroy();
    tray = null;
    return;
  }
  void lookAtLimits();
  looking = setInterval(() => void lookAtLimits(), 60_000);
  looking.unref();
}

/** Said once, by the app: what does not work on a computer that cannot lock a program in. */
async function tellAboutLock() {
  const can = await canLockIn();
  const told = join(state, 'lock-told');
  const notice = lockNotice(can, process.platform, howToLock());
  if (!notice) return rmSync(told, { force: true });
  log(`lock: ${notice.text.replace(/\s+/g, ' ')}`);
  if (existsSync(told) || FOR_TESTS) return;
  writeFileSync(told, '');
  void dialog.showMessageBox({ type: 'info', message: notice.title, detail: notice.text });
}

/** Without Apple's tools there is no git, and so no chat about a repository. */
let askedForGit = false;
async function needsGit() {
  if (process.platform !== 'darwin' || askedForGit) return;
  askedForGit = true;
  const there = await new Promise<boolean>((done) =>
    execFile('/usr/bin/xcode-select', ['-p'], (e) => done(!e)),
  );
  if (there) return;
  const yes = await ask({
    title: "Install Apple's developer tools?",
    text: 'Chats about a repository need them. Other chats work without.',
    yes: 'Install',
  });
  if (yes) spawn('/usr/bin/xcode-select', ['--install'], { stdio: 'ignore' }).unref();
}

// --- updates

const installed = appOf(app.getPath('exe'));
/** Only a Mac has a file to update from so far. Elsewhere the server still says when this app is too old. */
const updates = app.isPackaged && !process.env.AGENTYCS_DATA && process.platform === 'darwin';

/** Puts the new version in place of this one and opens it. Where that cannot be: the page to load it from. */
let updating = false;
async function update(version: string | null, loaded?: (part: number) => void) {
  if (!version || !replaceable(installed, UPDATE_KEY)) return shell.openExternal(DOWNLOAD);
  if (updating) return;
  updating = true;
  try {
    const ready = await prepare({
      version,
      mine: app.getVersion(),
      app: installed,
      key: UPDATE_KEY,
      loaded: (part) => {
        win?.setProgressBar(part);
        loaded?.(part);
      },
    });
    // Somebody quits already: then not now.
    if (quitting) return void (await ready.drop());
    quitting = true;
    await quit(ready);
  } catch (e) {
    log(`update: ${(e as Error).message}`);
    await didNotUpdate();
  } finally {
    updating = false;
    win?.setProgressBar(-1);
  }
}
const didNotUpdate = async () => {
  const text = 'You can download the new version instead.';
  if (await ask({ title: 'The update did not work', text, yes: 'Download', no: 'Later' }))
    await shell.openExternal(DOWNLOAD);
};

const offer = new Offer({
  file: join(state, 'update.json'),
  ask: (version) =>
    ask({
      title: `Agentycs ${version} is there`,
      text: '',
      yes: replaceable(installed, UPDATE_KEY) ? 'Update' : 'Download',
      no: 'Later',
    }),
  install: update,
  changed: (now) => win?.webContents.send('update', now),
});

async function lookForUpdate() {
  if (updating) return;
  const mine = app.getVersion();
  const [newer, server] = await Promise.all([
    updates ? newerVersion(mine) : null,
    client.health().catch(() => null),
  ]);
  const minimum = server?.app?.minimum;
  if (minimum && isNewer(minimum, mine)) {
    const { response } = await dialog.showMessageBox({
      message: 'This version is too old',
      detail: 'Your team’s server needs a newer Agentycs.',
      buttons: [newer && replaceable(installed, UPDATE_KEY) ? 'Update' : 'Download', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await update(newer);
    return app.quit();
  }
  await offer.found(newer);
}

// --- from start to end

const menu = () =>
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      {
        label: 'File',
        submenu: [
          { label: 'New chat', accelerator: 'CmdOrCtrl+N', click: () => openAt('/') },
          { label: 'Show log', click: () => shell.showItemInFolder(logFile) },
          ...(LIMITS
            ? [
                {
                  label:
                    process.platform === 'darwin' ? 'Limits in the menu bar' : 'Limits in the tray',
                  type: 'checkbox' as const,
                  checked: limits.on,
                  click: (item: { checked: boolean }) => showLimits(item.checked),
                },
              ]
            : []),
          { role: process.platform === 'darwin' ? 'close' : 'quit' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
const openAt = (path: string) => {
  if (!win) return openWindow(path);
  show();
  void win.loadURL(`${SERVER}${path}`);
};

async function start() {
  await app.whenReady();
  if (updates && goHome(installed)) return app.exit(0);
  // One from the Dock gets almost none, and the AIs' programs are found through it.
  const path = await shellPath().catch(() => null);
  process.env.PATH = mergePaths([path, process.env.PATH], process.platform);
  ses = session.fromPartition('persist:agentycs');
  // The window is only ever at our server's address, and nothing in a frame may ask.
  const allowed = (what: string, from: string, top: boolean) =>
    what === 'clipboard-sanitized-write' ||
    what === 'fullscreen' ||
    (what === 'notifications' && top && ours(from));
  ses.setPermissionRequestHandler((_, what, done, d) =>
    done(allowed(what, d.requestingUrl, d.isMainFrame)),
  );
  ses.setPermissionCheckHandler((_, what, from, d) => allowed(what, from, d.isMainFrame));
  let awake: number | undefined;
  ais = new Ais({
    apiUrl: `${SERVER}/v1`,
    client,
    state,
    work,
    node,
    worker,
    computer: hostname().replace(/\.local$/, ''),
    open: (url) => void shell.openExternal(url),
    copy: (text) => clipboard.writeText(text),
    ask,
    changed: (now) => win?.webContents.send('changed', now),
    atWork: (some) => {
      // The Mac does not fall asleep in the middle of an answer.
      if (some) awake ??= powerSaveBlocker.start('prevent-app-suspension');
      else if (awake !== undefined) {
        powerSaveBlocker.stop(awake);
        awake = undefined;
      }
    },
    log,
  });
  for (const [name, f] of Object.entries(calls))
    ipcMain.handle(name, (e, ...args: unknown[]) => {
      if (!mayAsk(e.senderFrame, SERVER)) throw new Error('not for this page');
      return f(...args);
    });
  menu();
  openWindow();
  ais.start();
  app.on('activate', show);
  if (LIMITS && limits.on) showLimits(true);
  void tellAboutLock().catch((e: Error) => log(`lock: ${e.message}`));
  if (updates && (await settle(installed).catch((e: Error) => log(`update: ${e.message}`))))
    void didNotUpdate();
  else void lookForUpdate();
  setInterval(() => void lookForUpdate(), HOURS_4).unref();
}

/** `next`: the new version that is opened afterwards. */
async function quit(next?: Ready) {
  if (!(await mayEnd(ais?.answering() ?? [], ask, next))) {
    quitting = false;
    return;
  }
  dictating.drop();
  await Promise.race([ais?.close(), new Promise((r) => setTimeout(r, 10_000))]);
  next?.go();
  app.exit(0);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  // In the packaged app this is also in its Info.plist.
  if (app.isPackaged) app.setAsDefaultProtocolClient('agentycs');
  app.on('open-url', (e, url) => {
    e.preventDefault();
    onLink(url);
  });
  app.on('second-instance', (_, argv) => {
    const link = argv.find((a) => a.startsWith(APP_LINK));
    if (link) onLink(link);
    else void started.then(show);
  });
  // The AIs go on answering without a window.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (e) => {
    e.preventDefault();
    if (quitting) return;
    quitting = true;
    void quit();
  });
  started = start();
  // Windows and Linux start the app with the link, where a Mac hands it over.
  const link = process.platform === 'darwin' ? undefined : linkIn(process.argv, APP_LINK);
  if (link) onLink(link);
}
