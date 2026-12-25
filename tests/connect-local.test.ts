/** Connecting an AI on this computer without a terminal: install, agree, sign in, answer. */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ConnectHost,
  type ConnectState,
  Connector,
  installProgram,
  pageIn,
  safePage,
  shellPath,
  wayOf,
} from '../packages/client/src/connect';
import { hasConsent, recordConsent, revokeConsent } from '../packages/client/src/runtime';
import type { StartExecutor } from '../packages/client/src/start';

let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-connect-'));
  bin = join(dir, 'program.mjs');
  for (const ai of ['claude', 'codex'] as const) revokeConsent(ai);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = () => {
  copyFileSync(join(__dirname, 'setup', 'fake-sign-in.mjs'), bin);
  chmodSync(bin, 0o755);
};
const plan = (p: object) => writeFileSync(join(dir, 'plan.json'), JSON.stringify(p));
const signedIn = () => writeFileSync(join(dir, 'signed-in'), 'yes');
const calls = () =>
  existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '';

function setUp(
  how: object,
  o: {
    missing?: boolean;
    host?: Partial<ConnectHost>;
    signInMs?: number;
    install?: () => void;
  } = {},
) {
  if (!o.missing) put();
  plan(how);
  const opened: string[] = [];
  const states: ConnectState[] = [];
  const here = new Set<StartExecutor>();
  const connector = new Connector(
    {
      open: (url) => void opened.push(url),
      agree: (ai) => (recordConsent(ai), Promise.resolve(true)),
      mayInstall: () => Promise.resolve(true),
      registered: (ai) => here.has(ai),
      register: (ai) => (here.add(ai), Promise.resolve()),
      unregister: (ai) => (here.delete(ai), Promise.resolve()),
      changed: (_, s) => void states.push(s),
      ...o.host,
    },
    {
      // The real way of each AI, with a stand-in for its program.
      way: (ai) => ({ ...wayOf(ai), find: () => (existsSync(bin) ? bin : null) }),
      install: () => (o.install?.(), Promise.resolve(null)),
      ...(o.signInMs ? { signInMs: o.signInMs } : {}),
    },
  );
  const until = async (state: ConnectState['state']) => {
    for (let i = 0; i < 400 && states.at(-1)?.state !== state; i++)
      await new Promise((r) => setTimeout(r, 25));
    expect(states.at(-1)?.state).toBe(state);
    return states.at(-1)!;
  };
  return { connector, opened, states, here, until };
}

describe('connecting an AI on this computer', () => {
  it('uses the sign-in that is there already', async () => {
    const t = setUp({});
    signedIn();
    expect(await t.connector.look('claude')).toEqual({ state: 'off' });
    expect(await t.connector.connect('claude')).toEqual({ state: 'connected' });
    expect(calls()).not.toContain('auth login');
    expect(t.opened).toEqual([]);
    expect([hasConsent('claude'), t.here.has('claude')]).toEqual([true, true]);
    expect(await t.connector.look('claude')).toEqual({ state: 'connected' });
  });

  it('is done when the browser comes back, with nothing typed', async () => {
    const t = setUp({ returns: 300 });
    const over = t.connector.connect('claude');
    expect(await t.until('waiting')).toEqual({
      state: 'waiting',
      url: 'https://claude.ai/oauth/authorize?code=true&x=1',
      wantsCode: 'perhaps',
    });
    // Claude Code opens the browser by itself: a second window would confuse.
    expect(t.opened).toEqual([]);
    expect(await over).toEqual({ state: 'connected' });
  });

  it('takes the code (E7), and says when it was not the right one', async () => {
    const t = setUp({});
    const first = t.connector.connect('claude');
    expect(t.connector.code('claude', 'good-code#state')).toBe(false);
    await t.until('waiting');
    for (const no of ['', '   ', 'two\nlines', 'x'.repeat(3_000), 'näh'])
      expect(t.connector.code('claude', no)).toBe(false);
    expect(t.connector.code('claude', 'wrong')).toBe(true);
    expect(t.connector.code('claude', 'wrong')).toBe(false);
    expect(await first).toEqual({ state: 'off', problem: 'code' });
    expect(t.here.size).toBe(0);
    // Said until the next try.
    expect(await t.connector.look('claude')).toEqual({ state: 'off', problem: 'code' });

    const second = t.connector.connect('claude');
    await t.until('waiting');
    expect(t.connector.code('claude', ' good-code#state ')).toBe(true);
    expect(await second).toEqual({ state: 'connected' });
    // (E35) Neither the code nor what the program says of it is passed on.
    expect(JSON.stringify(t.states)).not.toMatch(/good-code|wrong|accepted/);
  });

  it('asks ChatGPT for a page, and for one with a code when it cannot come back (E9)', async () => {
    const t = setUp({ returns: 100 });
    expect(await t.connector.connect('codex')).toEqual({ state: 'connected' });
    expect(t.opened).toEqual(['https://auth.openai.com/oauth/authorize?x=1']);

    rmSync(join(dir, 'signed-in'));
    plan({ returns: 100, portTaken: true });
    expect(await t.connector.connect('codex')).toEqual({ state: 'connected' });
    expect(t.opened[1]).toBe('https://auth.openai.com/codex/device');
    expect(t.states).toContainEqual({
      state: 'waiting',
      url: 'https://auth.openai.com/codex/device',
      wantsCode: 'no',
      showsCode: 'ABCD-1234',
    });

    rmSync(join(dir, 'signed-in'));
    plan({ returns: 10, refuses: true });
    expect(await t.connector.connect('codex')).toEqual({ state: 'off', problem: 'failed' });
  });

  it('installs a missing program only after a yes, and goes on (E3)', async () => {
    const no = setUp({}, { missing: true, host: { mayInstall: () => Promise.resolve(false) } });
    expect(await no.connector.connect('claude')).toEqual({ state: 'off' });

    const asked: string[] = [];
    const t = setUp(
      { returns: 10 },
      {
        missing: true,
        install: put,
        host: {
          mayInstall: (_, installer) => (asked.push(installer), Promise.resolve(true)),
        },
      },
    );
    expect(await t.connector.connect('claude')).toEqual({ state: 'connected' });
    expect(asked).toEqual(['https://claude.ai/install.sh']);

    rmSync(bin);
    // It ran, and there is still nothing.
    const none = setUp({}, { missing: true });
    expect(await none.connector.connect('claude')).toEqual({ state: 'off', problem: 'install' });
  });

  it('starts nothing without the person’s yes', async () => {
    const t = setUp({ returns: 10 }, { host: { agree: () => Promise.resolve(false) } });
    expect(await t.connector.connect('claude')).toEqual({ state: 'off' });
    expect(calls()).toBe('');
    expect([hasConsent('claude'), t.here.size]).toEqual([false, 0]);
  });

  it('is one sign-in, however often it is asked for (E8), and can be cancelled (E6)', async () => {
    const t = setUp({});
    const a = t.connector.connect('claude');
    await t.until('waiting');
    const b = t.connector.connect('claude');
    expect(t.opened).toHaveLength(1); // their window may be gone
    await t.connector.cancel('claude');
    expect(await Promise.all([a, b])).toEqual([{ state: 'off' }, { state: 'off' }]);
    expect(calls().match(/auth login/g)).toHaveLength(1);
  });

  it('ends by itself when nobody finishes it (E6)', async () => {
    const t = setUp({}, { signInMs: 300 });
    expect(await t.connector.connect('claude')).toEqual({ state: 'off', problem: 'expired' });
    expect(await t.connector.connect('codex')).toEqual({ state: 'off', problem: 'expired' });
  });

  it('names a plan that is missing (E10), and no network', async () => {
    const t = setUp({ returns: 10, free: true });
    expect(await t.connector.connect('claude')).toEqual({ state: 'off', problem: 'plan' });
    rmSync(join(dir, 'signed-in'));
    plan({ offline: true });
    expect(await t.connector.connect('claude')).toEqual({ state: 'off', problem: 'network' });
  });

  it('opens no page but the maker’s (E11)', async () => {
    const t = setUp(
      { page: 'https://claude.ai.evil.example/oauth/authorize?a=1' },
      { signInMs: 600 },
    );
    expect(await t.connector.connect('claude')).toMatchObject({ state: 'off' });
    expect(await t.connector.connect('codex')).toMatchObject({ state: 'off' });
    expect(t.states.some((s) => s.state === 'waiting' && s.url.includes('evil'))).toBe(false);
    expect(t.opened.some((u) => u.includes('evil'))).toBe(false);
  });

  it('disconnects: nothing answers any more, and the sign-in stays the person’s', async () => {
    const t = setUp({});
    signedIn();
    await t.connector.connect('claude');
    expect(await t.connector.disconnect('claude')).toEqual({ state: 'off' });
    expect([hasConsent('claude'), t.here.size]).toEqual([false, 0]);
    expect(existsSync(join(dir, 'signed-in'))).toBe(true);
  });
});

describe('what a maker’s program says', () => {
  it('is searched for the maker’s own address, whole', () => {
    const google = 'https://accounts.google.com/o/oauth2/auth?a=1&scope=x+y&state=z';
    expect(pageIn(`log in with Google:\n\n  ${google}\n\nThen`, ['accounts.google.com'])).toBe(
      google,
    );
    expect(pageIn(`visit ${google}`, ['accounts.google.com'])).toBe(null);
    expect(safePage('http://claude.ai/x', ['claude.ai'])).toBe(null);
    expect(safePage('https://a:b@claude.ai/x', ['claude.ai'])).toBe(null);
    expect(safePage('https://claude.ai:8443/x', ['claude.ai'])).toBe(null);
    expect(safePage('javascript:alert(1)', ['claude.ai'])).toBe(null);
  });
});

describe('the maker’s installer', () => {
  const page =
    (text: string, o: ResponseInit = {}) =>
    () =>
      Promise.resolve(new Response(text, o));
  const install = (get: typeof fetch) =>
    installProgram('https://maker.example/install.sh', new AbortController().signal, get);

  it('runs whole or not at all', async () => {
    const out = join(dir, 'ran');
    expect(await install(page(`#!/bin/bash\n[[ 1 ]] && echo yes > '${out}'\n`))).toBe(null);
    expect(readFileSync(out, 'utf8')).toBe('yes\n');
    expect(await install(page('#!/bin/sh\nexit 3\n'))).toBe('install');
    expect(await install(page('<html>Not in your country</html>'))).toBe('install');
    expect(await install(page('#!/bin/sh\n', { status: 500 }))).toBe('network');
    expect(await install(() => Promise.reject(new Error('offline')))).toBe('network');
  });
});

it('reads the PATH of a new terminal, whatever else that prints (E4)', async () => {
  const shell = join(dir, 'shell');
  const make = (text: string) => writeFileSync(shell, `#!/bin/sh\n${text}`, { mode: 0o755 });
  make('echo Welcome; PATH=/from/profile:$PATH; eval "$2"\n');
  expect(await shellPath(shell)).toMatch(/^\/from\/profile:/);
  make('exit 1\n');
  expect(await shellPath(shell)).toBe(null);
  expect(await shellPath('/not/there')).toBe(null);
});
