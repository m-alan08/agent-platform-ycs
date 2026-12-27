/** Replacing the app: src/replace.ts with real files, renames and processes, and sign-update.mjs. */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type UpdateOptions,
  appOf,
  goHome,
  handOver,
  mayEnd,
  prepare,
  replaceable,
  settle,
} from '../src/replace';
import { signedText } from '../src/update-key';
// @ts-expect-error: a script, without types
import { signUpdate } from '../sign-update.mjs';

const run = promisify(execFile);
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    open: publicKey.export({ type: 'spki', format: 'pem' }) as string,
    secret: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  };
};
const ours = pair();

let dir: string;
let home: string;
let previous: string;
let stage: string;
let left: ChildProcess[];
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ycs it's an update ")));
  mkdirSync(join(dir, 'Applications'));
  home = join(dir, 'Applications', 'Agentycs.app');
  previous = join(dir, 'Applications', 'Agentycs (previous).app');
  stage = join(dir, 'Applications', '.Agentycs-update');
  left = [];
  makeApp(home, '0.3.0');
});
afterEach(async () => {
  for (const c of left) c.kill('SIGKILL');
  await run('pkill', ['-9', '-f', dir.replace(/[()]/g, '.')]).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

/** Its program says that it runs, and stays (or not). */
function makeApp(at: string, version: string, { id = 'com.agentycs.app', stays = true } = {}) {
  mkdirSync(join(at, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(
    join(at, 'Contents', 'Info.plist'),
    `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string>
     <key>CFBundleShortVersionString</key>\n<string>${version}</string></dict></plist>`,
  );
  const program = join(at, 'Contents', 'MacOS', 'Agentycs');
  writeFileSync(
    program,
    `#!/bin/sh\necho ${version} >> "${join(dir, 'started')}"\n${stays ? 'while :; do sleep 0.2; done' : 'exit 3'}\n`,
  );
  chmodSync(program, 0o755);
}
const versionOf = (app: string) =>
  existsSync(app) &&
  /String<\/key>\s*<string>([^<]*)/.exec(
    readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8'),
  )![1];
const started = () =>
  existsSync(join(dir, 'started'))
    ? readFileSync(join(dir, 'started'), 'utf8').trim().split('\n')
    : [];
const lies = () => readdirSync(join(dir, 'Applications')).sort();
const until = async (what: () => unknown) => {
  for (let i = 0; i < 300; i++) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waited too long');
};

/** Instead of macOS's `open`. */
function opener(text = '') {
  const file = join(dir, 'open');
  writeFileSync(
    file,
    `#!/bin/sh\n${text}\n[ -d "$1" ] || exit 1\n"$1/Contents/MacOS/Agentycs" >/dev/null 2>&1 &\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
/** Instead of the app that is about to end. */
function running() {
  const c = spawn('sleep', ['60']);
  left.push(c);
  return { pid: c.pid!, end: () => c.kill() };
}

/** What a release has. tar instead of ditto, and no codesign. */
async function release(
  o: { inside?: string; signed?: string; secret?: string; id?: string; damage?: boolean } = {},
) {
  const { inside = '0.4.0', signed = '0.4.0', secret = ours.secret, id, damage } = o;
  const made = join(dir, 'made');
  makeApp(join(made, 'Agentycs.app'), inside, id ? { id } : {});
  const zip = join(dir, 'Agentycs.zip');
  await run('tar', ['-cf', zip, '-C', made, 'Agentycs.app']);
  const sum = createHash('sha256').update(readFileSync(zip)).digest('hex');
  const by = sign(null, Buffer.from(signedText(signed, sum)), secret).toString('base64');
  const bytes = readFileSync(zip);
  if (damage) bytes[600] = bytes[600]! ^ 1;
  return { bytes, sig: Buffer.from(`${sum}\n${by}\n`) };
}
function setUp(r: { bytes: Buffer; sig: Buffer }, o: Partial<UpdateOptions> = {}) {
  const asked: string[] = [];
  const ran: string[] = [];
  const options: UpdateOptions = {
    version: '0.4.0',
    mine: '0.3.0',
    app: home,
    key: ours.open,
    get: ((url: string) => {
      asked.push(url);
      return Promise.resolve(
        new Response(new Uint8Array(url.endsWith('.sig') ? r.sig : r.bytes), {
          headers: {
            'content-length': String(url.endsWith('.sig') ? r.sig.length : r.bytes.length),
          },
        }),
      );
    }) as typeof fetch,
    run: async (program, args) => {
      ran.push(program);
      if (program !== '/usr/bin/ditto') return;
      mkdirSync(args[3]!);
      await run('tar', ['-xf', args[2]!, '-C', args[3]!]);
    },
    ...o,
  };
  return { asked, ran, options };
}

describe('E34: only the version that was offered, whole and signed', () => {
  it('is loaded and checked beside the app, which stays as it is', async () => {
    const parts: number[] = [];
    const x = setUp(await release(), { loaded: (p) => parts.push(p) });
    const ready = await prepare(x.options);
    expect(x.asked).toEqual(
      ['.sig', ''].map(
        (e) =>
          `https://github.com/m-alan08/agent-platform-ycs/releases/download/v0.4.0/Agentycs.zip${e}`,
      ),
    );
    expect(x.ran).toEqual(['/usr/bin/ditto', '/usr/bin/codesign']);
    expect(parts.at(-1)).toBe(1);
    expect(versionOf(home)).toBe('0.3.0');
    expect(versionOf(join(stage, 'new', 'Agentycs.app'))).toBe('0.4.0');
    await ready.drop();
    expect(lies()).toEqual(['Agentycs.app']);
  });

  const refused = async (
    r: { bytes: Buffer; sig: Buffer },
    why: RegExp,
    o: Partial<UpdateOptions> = {},
  ) => {
    const x = setUp(r, o);
    await expect(prepare(x.options)).rejects.toThrow(why);
    expect(lies()).toEqual(['Agentycs.app']);
    expect(versionOf(home)).toBe('0.3.0');
    return x;
  };
  it('refuses a wrong signature before it loads or unpacks anything', async () => {
    for (const r of [
      await release({ secret: pair().secret }),
      // An old file, signed as what it is, offered as a new one.
      await release({ inside: '0.2.0', signed: '0.2.0' }),
      { ...(await release()), sig: Buffer.from('<html>') },
      { ...(await release()), sig: Buffer.alloc(20_000, 'a') },
    ]) {
      const x = await refused(r, /signature is wrong|too big/);
      expect(x.asked).toHaveLength(1);
      expect(x.ran).toEqual([]);
    }
  });
  it('refuses a damaged, half or too big file before it unpacks it', async () => {
    const good = await release();
    const not = /not the file that was signed/;
    expect((await refused(await release({ damage: true }), not)).ran).toEqual([]);
    expect((await refused({ ...good, bytes: good.bytes.subarray(0, 900) }, not)).ran).toEqual([]);
    expect((await refused(good, /too big/, { most: 2_000 })).ran).toEqual([]);
  });
  it('refuses another app, another version, an older one, and one that Apple’s check refuses', async () => {
    await refused(await release({ id: 'com.example.app' }), /another app/);
    await refused(await release({ inside: '0.3.9' }), /another version/);
    const old = await release({ inside: '0.2.0', signed: '0.2.0' });
    for (const version of ['0.2.0', '0.3.0'])
      expect((await refused(old, /not newer/, { version })).asked).toEqual([]);
    const { options } = setUp(await release());
    await refused(await release(), /code object is not signed/, {
      run: (program, args) =>
        program === '/usr/bin/codesign'
          ? Promise.reject(new Error('code object is not signed at all'))
          : options.run!(program, args),
    });
  });
  it('leaves nothing over without space, without an answer, or when it is not https', async () => {
    const good = await release();
    await refused(good, /ENOSPC/, { run: () => Promise.reject(new Error('ENOSPC')) });
    await refused(good, /404/, {
      get: (() => Promise.resolve(new Response('', { status: 404 }))) as typeof fetch,
    });
    await refused(good, /https/, {
      get: (() => {
        const r = new Response(new Uint8Array(good.sig));
        Object.defineProperty(r, 'url', { value: 'http://elsewhere.example/x' });
        return Promise.resolve(r);
      }) as typeof fetch,
    });
    await refused(good, /hung up/, {
      get: ((url: string) =>
        Promise.resolve(
          new Response(
            url.endsWith('.sig')
              ? new Uint8Array(good.sig)
              : new ReadableStream({
                  start: (c) => c.enqueue(new Uint8Array(500)),
                  pull: (c) => c.error(new Error('hung up')),
                }),
          ),
        )) as typeof fetch,
    });
  });
});

describe('E35: where it cannot be replaced', () => {
  it('says so, and also as long as there is no key', () => {
    const yes = () => true;
    expect(appOf('/Applications/Agentycs.app/Contents/MacOS/Agentycs')).toBe(
      '/Applications/Agentycs.app',
    );
    expect(replaceable(home, ours.open)).toBe(true);
    expect(replaceable(home, '')).toBe(false);
    for (const at of [
      '/Volumes/Agentycs/Agentycs.app',
      '/private/var/folders/x/T/AppTranslocation/1-2/d/Agentycs.app',
      '/Applications/Agentycs (previous).app',
      '/usr/lib/electron',
    ])
      expect(replaceable(at, ours.open, yes)).toBe(false);
    expect(replaceable(home, ours.open, (p) => p === home)).toBe(false);
    expect(replaceable(home, ours.open, (p) => p !== home)).toBe(false);
    expect(replaceable('/nowhere/Agentycs.app', ours.open)).toBe(false);
  });
});

describe('E36: the change', () => {
  it('asks first when an AI is answering; with "Later" nothing is left over', async () => {
    const ready = await prepare(setUp(await release()).options);
    const asked: unknown[] = [];
    const says = (yes: boolean) => (q: unknown) => (asked.push(q), Promise.resolve(yes));
    expect(await mayEnd([], says(false), ready)).toBe(true);
    expect(asked).toEqual([]);
    expect(await mayEnd(['Claude'], says(true), ready)).toBe(true);
    expect(lies()).toHaveLength(2);
    expect(await mayEnd(['Claude'], says(false), ready)).toBe(false);
    expect(asked[1]).toEqual({
      title: 'Claude is answering',
      text: 'It stops when you update.',
      yes: 'Update',
      no: 'Later',
    });
    expect(lies()).toEqual(['Agentycs.app']);
    expect(await mayEnd(['Claude'], says(true))).toBe(true);
    expect(asked.at(-1)).toMatchObject({ yes: 'Quit', no: 'Cancel' });
  });

  /** Ready, with the old app still running. */
  async function ready(o: { stays?: boolean } = {}) {
    const next = join(stage, 'new', 'Agentycs.app');
    mkdirSync(stage);
    makeApp(next, '0.4.0', o);
    return { next, old: running() };
  }

  it('waits for the old app to end, opens the new one, and then the old one goes', async () => {
    const { next, old } = await ready();
    handOver(home, next, { pid: old.pid, opener: opener() });
    await new Promise((r) => setTimeout(r, 500));
    expect(versionOf(home)).toBe('0.3.0');
    old.end();
    await until(() => started().includes('0.4.0'));
    expect(versionOf(home)).toBe('0.4.0');
    expect(versionOf(previous)).toBe('0.3.0');
    // What the new one does once it has started.
    expect(await settle(home)).toBe(false);
    expect(lies()).toEqual(['Agentycs.app']);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(started()).toEqual(['0.4.0']);
    expect(lies()).toEqual(['Agentycs.app']);
  });

  const isBack = async () => {
    await until(() => started().includes('0.3.0'));
    expect(versionOf(home)).toBe('0.3.0');
    expect(existsSync(previous)).toBe(false);
    // The old one says it, once.
    expect(await settle(home)).toBe(true);
    expect(lies()).toEqual(['Agentycs.app']);
    expect(await settle(home)).toBe(false);
  };
  it('opens the old one again when it cannot be moved', async () => {
    const { next, old } = await ready();
    // mv would put the app into it.
    mkdirSync(previous);
    handOver(home, next, { pid: old.pid, opener: opener() });
    old.end();
    await until(() => started().includes('0.3.0'));
    expect(versionOf(home)).toBe('0.3.0');
    expect(readdirSync(previous)).toEqual([]);
  });
  it('puts the old one back when the new one cannot be moved', async () => {
    const { next, old } = await ready();
    rmSync(next, { recursive: true });
    handOver(home, next, { pid: old.pid, opener: opener() });
    old.end();
    await isBack();
  });
  it('puts the old one back when macOS does not open the new one', async () => {
    const { next, old } = await ready();
    const no = opener('grep -q 0.4.0 "$1/Contents/Info.plist" && exit 1');
    handOver(home, next, { pid: old.pid, opener: no });
    old.end();
    await isBack();
    expect(started()).toEqual(['0.3.0']);
  });
  it('puts the old one back when the new one ends at once', async () => {
    const { next, old } = await ready({ stays: false });
    handOver(home, next, { pid: old.pid, opener: opener(), patience: 1 });
    old.end();
    await isBack();
    expect(started()).toEqual(['0.4.0', '0.3.0']);
  });
  it('does not take a slow one away while it runs', async () => {
    const { next, old } = await ready();
    handOver(home, next, { pid: old.pid, opener: opener(), patience: 1 });
    old.end();
    await until(() => started().includes('0.4.0'));
    await new Promise((r) => setTimeout(r, 4_000));
    expect(versionOf(home)).toBe('0.4.0');
    expect(started()).toEqual(['0.4.0']);
  });

  it('power lost before the first rename: the old app opens, and cleans up without a word', async () => {
    await ready();
    expect(goHome(home)).toBe(false);
    expect(await settle(home)).toBe(false);
    expect(lies()).toEqual(['Agentycs.app']);
    expect(versionOf(home)).toBe('0.3.0');
  });
  it('power lost between the two: the previous app opens, goes back to its place and says it', async () => {
    const { old } = await ready();
    renameSync(home, previous);
    expect(goHome(previous, old.pid, opener())).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(started()).toEqual([]);
    old.end();
    await isBack();
  });
  it('power lost after the second: either of the two opens, and the new one cleans up', async () => {
    const { next } = await ready();
    renameSync(home, previous);
    renameSync(next, home);
    expect(goHome(previous)).toBe(false);
    expect(await settle(previous)).toBe(false);
    expect(lies()).toHaveLength(3);
    expect(goHome(home)).toBe(false);
    expect(await settle(home)).toBe(false);
    expect(lies()).toEqual(['Agentycs.app']);
    expect(versionOf(home)).toBe('0.4.0');
  });
});

describe('sign-update.mjs', () => {
  const script = join(__dirname, '..', 'sign-update.mjs');
  it('signs what the app then takes', async () => {
    const { bytes } = await release();
    const zip = join(dir, 'Agentycs.zip');
    await signUpdate(zip, '0.4.0', ours.secret, ours.open);
    const x = setUp({ bytes, sig: readFileSync(`${zip}.sig`) });
    await (await prepare(x.options)).drop();
  });
  it('refuses a key that is not the app’s, and never shows it', async () => {
    await release();
    const zip = join(dir, 'Agentycs.zip');
    await expect(signUpdate(zip, '0.4.0', pair().secret, ours.open)).rejects.toThrow('not belong');
    await expect(signUpdate(zip, '0.4.0', ours.secret, '')).rejects.toThrow('no key yet');
    for (const secret of [ours.secret, 'not a key', '']) {
      const e = (await run(process.execPath, [script, zip, '0.4.0'], {
        env: { PATH: process.env.PATH, AGENTYCS_UPDATE_KEY: secret },
      }).catch((x: unknown) => x)) as { code: number; stdout: string; stderr: string };
      expect(e.code).toBe(1);
      const line = ours.secret.split('\n')[1]!;
      expect(e.stdout + e.stderr).toContain('sign-update: ');
      expect(e.stdout + e.stderr).not.toContain(line);
    }
    expect(existsSync(`${zip}.sig`)).toBe(false);
  });
});
