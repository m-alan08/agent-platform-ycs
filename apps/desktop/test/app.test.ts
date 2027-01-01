/** The parts of the app that need no window. The rest is in tests/e2e/app.e2e.ts. */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppAis, OwnAiKey } from '@ycs/protocol';
import { wayOf } from '@ycs/client/connect';
import { agreedTo, recordAgreed } from '@ycs/client/runtime';
import { Ais, type AisOptions } from '../src/ais';
import { mayAsk, serverOf } from '../src/bridge';
import { AiFiles, computerId } from '../src/places';
import { isNewer, newerVersion, Offer } from '../src/update';

describe('E29: updates', () => {
  it('knows a newer version, and nothing else', () => {
    for (const v of ['v0.1.1', '0.2.0', 'v1.0.0', '0.1.10']) expect(isNewer(v, '0.1.0')).toBe(true);
    for (const v of ['0.1.0', 'v0.0.9', 'nightly', 'v1.0.0-beta', '', '1.0', 'v9999999.0.0'])
      expect(isNewer(v, '0.1.0')).toBe(false);
  });
  const leads = (location: string | null, status = 302) =>
    (() =>
      Promise.resolve(
        new Response(null, { status, headers: location ? { location } : {} }),
      )) as unknown as typeof fetch;
  it('asks where the newest one is, and is silent when nobody answers', async () => {
    const at = 'https://github.com/m-alan08/agent-platform-ycs/releases';
    expect(await newerVersion('0.1.0', leads(`${at}/tag/v0.2.0`))).toBe('0.2.0');
    expect(await newerVersion('0.2.0', leads(`${at}/tag/v0.2.0`))).toBeNull();
    // Without any release it leads to the list of them.
    expect(await newerVersion('0.1.0', leads(at))).toBeNull();
    expect(await newerVersion('0.1.0', leads(`${at}/tag/v0.2.0-beta`))).toBeNull();
    expect(await newerVersion('0.1.0', leads(null, 404))).toBeNull();
    expect(await newerVersion('0.1.0', leads(null, 429))).toBeNull();
    const offline = (() => Promise.reject(new Error('offline'))) as typeof fetch;
    expect(await newerVersion('0.1.0', offline)).toBeNull();
  });
  it('does not ask GitHub’s API, which stops answering after 60 times an hour', async () => {
    const asked: string[] = [];
    const get = ((url: string) => {
      asked.push(new URL(url).host);
      return leads('https://github.com/x/y/releases/tag/v0.2.0')(url);
    }) as typeof fetch;
    expect(await newerVersion('0.1.0', get)).toBe('0.2.0');
    expect(asked).toEqual(['github.com']);
  });
});

describe('the offer of a newer version', () => {
  const offers = (yes: boolean, install = async (_: string, __: (p: number) => void) => {}) => {
    const file = join(mkdtempSync(join(tmpdir(), 'ycs-offer-')), 'update.json');
    const [asked, told, installed]: [string[], unknown[], string[]] = [[], [], []];
    const start = () =>
      new Offer({
        file,
        ask: async (v) => (asked.push(v), yes),
        install: (v, loaded) => (installed.push(v), install(v, loaded)),
        changed: (now) => told.push(now),
      });
    return { file, asked, told, installed, start };
  };
  it('is asked once, and stays in the window after "Later", also after a restart', async () => {
    const x = offers(false);
    const first = x.start();
    expect(first.now()).toBeNull();
    await first.found('0.5.0');
    await first.found('0.5.0');
    expect(first.now()).toEqual({ version: '0.5.0', loading: null });
    // Nobody could say whether there is one: it is still there.
    await first.found(null);
    expect(first.now()).toEqual({ version: '0.5.0', loading: null });
    const second = x.start();
    await second.found('0.5.0');
    expect(second.now()).toEqual({ version: '0.5.0', loading: null });
    expect(x.asked).toEqual(['0.5.0']);
    expect(x.installed).toEqual([]);
    // The next one is asked about again.
    await second.found('0.6.0');
    expect(x.asked).toEqual(['0.5.0', '0.6.0']);
    expect(second.now()?.version).toBe('0.6.0');
  });
  it('is asked again when the file is damaged', async () => {
    const x = offers(false);
    writeFileSync(x.file, '{');
    await x.start().found('0.5.0');
    expect(x.asked).toEqual(['0.5.0']);
  });
  it('is taken with the button, once, and says how far it is', async () => {
    let end = () => {};
    const x = offers(false, async (_, loaded) => {
      for (const p of [0, 0.004, 0.42, 0.421, 1]) loaded(p);
      await new Promise<void>((r) => (end = r));
    });
    const o = x.start();
    await o.take(); // nothing is offered yet
    expect(x.installed).toEqual([]);
    await o.found('0.5.0');
    x.told.length = 0;
    const taking = o.take();
    await o.take();
    await o.found('0.6.0'); // not in the middle of it
    expect(x.installed).toEqual(['0.5.0']);
    expect(x.told).toEqual([0, 0.42, 1].map((loading) => ({ version: '0.5.0', loading })));
    // It did not work, or the person did not want to stop an answer: the button is back.
    end();
    await taking;
    expect(o.now()).toEqual({ version: '0.5.0', loading: null });
  });
  it('is taken right away after "Update"', async () => {
    const x = offers(true);
    await x.start().found('0.5.0');
    expect(x.installed).toEqual(['0.5.0']);
  });
});

describe('N3: who may ask', () => {
  const server = 'https://team.example';
  it('only the page of the server itself', () => {
    expect(mayAsk({ url: 'https://team.example/connect', parent: null }, server)).toBe(true);
    for (const url of [
      'https://team.example.evil.test/',
      'http://team.example/',
      'https://team.example:444/',
      'file:///x/offline.html',
      'about:blank',
      '',
    ])
      expect(mayAsk({ url, parent: null }, server)).toBe(false);
    expect(mayAsk({ url: 'https://team.example/', parent: {} }, server)).toBe(false);
    expect(mayAsk(null, server)).toBe(false);
  });
  it('is never spoken to in clear text over a network', () => {
    expect(serverOf('https://team.example/x')).toBe(server);
    expect(serverOf('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    for (const bad of ['http://team.example', 'ftp://x', 'team.example'])
      expect(() => serverOf(bad)).toThrow();
  });
});

describe('the AIs of this computer', () => {
  let dir: string;
  let ais: Ais[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-app-'));
    ais = [];
  });
  afterEach(async () => {
    await Promise.all(ais.map((a) => a.close()));
    rmSync(dir, { recursive: true, force: true });
  });
  const until = async (what: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await what()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('waited too long');
  };

  /** `worker`: what stands in for it. */
  function setUp(
    worker: string,
    o: Partial<AisOptions> & { workspace?: () => string; person?: () => string } = {},
  ) {
    const file = join(dir, `worker-${ais.length}.mjs`);
    writeFileSync(file, worker);
    const said: AppAis[] = [];
    const log: string[] = [];
    const removed: string[] = [];
    let n = 0;
    const workspace = o.workspace ?? (() => 'wsp_a');
    const person = o.person ?? (() => 'dev_a');
    const a = new Ais({
      apiUrl: 'http://127.0.0.1:1/v1',
      client: {
        me: () =>
          Promise.resolve({
            workspace: { id: workspace() },
            developer: { id: person() },
          }) as never,
        addOwnAi: ({ ai }) =>
          Promise.resolve<OwnAiKey>({
            agentId: `agt_${ai}_${workspace()}`,
            token: `key-${++n}`,
            credentialId: 'c',
            workspaceId: workspace(),
          }),
        removeOwnAi: (id) => (removed.push(id), Promise.resolve({ removed: true as const })),
      },
      state: dir,
      work: join(dir, 'work'),
      node: process.execPath,
      worker: file,
      computer: 'Test',
      open: () => {},
      copy: () => {},
      ask: () => Promise.resolve(true),
      changed: (x) => void said.push(x),
      log: (l) => void log.push(l),
      connector: {
        way: (ai) => ({
          ...wayOf(ai),
          find: () => '/bin/true',
          signedIn: () => Promise.resolve('yes' as const),
        }),
      },
      ...o,
    });
    ais.push(a);
    return { a, said, log, removed };
  }
  const STAYS =
    "console.log('up'); process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1e3);";
  const kept = () => readdirSync(join(dir, 'ais'));

  it('E19: says that one does not start, and goes on trying', async () => {
    const { a, said, log } = setUp("console.log('no luck'); process.exit(1);");
    await a.connect('claude', false);
    await until(() => said.at(-1)?.claude?.state === 'off');
    expect(said.at(-1)!.claude).toEqual({ state: 'off', problem: 'failed' });
    expect(log.filter((l) => l === 'Claude: no luck').length).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('E19: says so no longer once it is up', async () => {
    const marks = JSON.stringify(join(dir, 'tries'));
    const { a, said } = setUp(
      `import { appendFileSync, readFileSync } from 'node:fs';
       appendFileSync(${marks}, 'x');
       if (readFileSync(${marks}, 'utf8').length < 4) process.exit(1);
       setTimeout(() => console.log('@up'), 300);
       process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1e3);`,
    );
    await a.connect('claude', false);
    await until(() => said.at(-1)?.claude?.state === 'off');
    await until(() => said.at(-1)?.claude?.state === 'connected');
  }, 30_000);

  it('E23: a sign-out also ends what was just being registered', async () => {
    let where = 'wsp_a';
    const { a, removed } = setUp(STAYS, { workspace: () => where });
    await a.connect('claude', false);
    where = 'wsp_b';
    const listed = a.list();
    await a.signOut();
    await listed;
    expect(kept()).toEqual([]);
    expect(removed).toContain('agt_claude_wsp_a');
    expect(a.answering()).toEqual([]);
  });

  it('is never the AI of somebody else who signs in to the same window', async () => {
    let who = 'dev_a';
    const { a } = setUp(STAYS, { person: () => who });
    await a.connect('claude', false);
    who = 'dev_b';
    expect((await a.list()).claude).toEqual({ state: 'off' });
    expect(kept()).toEqual([]);
  });

  it('E22: gives up when its key was ended', async () => {
    const { a, said } = setUp('process.exit(3);');
    await a.connect('claude', false);
    await until(() => kept().length === 0);
    await until(() => said.at(-1)?.claude?.state === 'off');
    expect(said.at(-1)!.claude).toEqual({ state: 'off' });
  });

  it('knows when one answers', async () => {
    const at: boolean[] = [];
    const { a } = setUp(
      "console.log('@at-work'); setTimeout(() => console.log('@idle'), 200); setInterval(() => {}, 1e3); process.on('SIGTERM', () => process.exit(0));",
      { atWork: (x) => void at.push(x) },
    );
    await a.connect('claude', false);
    await until(() => at.includes(true));
    expect(a.answering()).toEqual(['Claude']);
    await until(() => at.at(-1) === false);
    expect(a.answering()).toEqual([]);
  });

  it('answers in the next organization too, without another question', async () => {
    let where = 'wsp_a';
    let asked = 0;
    const { a, log, removed } = setUp(STAYS, {
      workspace: () => where,
      ask: () => (asked++, Promise.resolve(true)),
    });
    await a.connect('claude', false);
    where = 'wsp_b';
    expect((await a.list()).claude).toEqual({ state: 'connected' });
    expect(asked).toBe(1);
    expect(kept()).toHaveLength(2);
    await until(() => log.filter((l) => l === 'Claude: up').length === 2);
    for (const f of kept()) expect(statSync(join(dir, 'ais', f)).mode & 0o077).toBe(0);
    await a.disconnect('claude');
    expect(removed.sort()).toEqual(['agt_claude_wsp_a', 'agt_claude_wsp_b']);
    expect(kept()).toEqual([]);
  });

  it('goes on after the app was closed, and not with a damaged file or without a yes', async () => {
    const first = setUp(STAYS);
    await first.a.connect('claude', false);
    await first.a.close();
    writeFileSync(join(dir, 'ais', 'broken.json'), '{');
    const second = setUp(STAYS);
    second.a.start();
    await until(() => second.log.includes('Claude: up'));
    await second.a.close();
    rmSync(join(dir, 'agreed.json'));
    const third = setUp(STAYS, { ask: () => Promise.resolve(false) });
    third.a.start();
    expect((await third.a.list()).claude).toEqual({ state: 'off' });
    expect(third.log).toEqual([]);
  });

  it('answers again after a newer version asked for a new yes', async () => {
    const first = setUp(STAYS);
    await first.a.connect('claude', false);
    await first.a.close();
    // What the person agreed to was less than this version does.
    const agreed = join(dir, 'agreed.json');
    const was = JSON.parse(readFileSync(agreed, 'utf8')) as { claude: { version: number } };
    was.claude.version--;
    writeFileSync(agreed, JSON.stringify(was));

    // Whoever opens it is asked, and need not find out why nobody answers.
    const asked: string[] = [];
    let yes = false;
    const ask: AisOptions['ask'] = (q) => (asked.push(q.title), Promise.resolve(yes));
    const no = setUp(STAYS, { ask });
    no.a.start();
    await until(() => asked.length === 1);
    expect((await no.a.list()).claude).toEqual({ state: 'off' });
    expect(no.log).toEqual([]);
    await no.a.close();

    yes = true;
    const { a, log } = setUp(STAYS, { ask });
    a.start();
    await until(() => log.includes('Claude: up'));
    expect(asked).toEqual(['May Claude answer here?', 'May Claude answer here?']);
    expect((await a.list()).claude).toEqual({ state: 'connected' });
    await a.close();

    const third = setUp(STAYS, { ask });
    third.a.start();
    await until(() => third.log.includes('Claude: up'));
    expect(asked).toHaveLength(2);
  });

  it('answers when its person said yes and then stopped the rest', async () => {
    const first = setUp(STAYS);
    await first.a.connect('claude', false);
    await first.a.close();
    rmSync(join(dir, 'agreed.json'));

    let looks = 0;
    const { a, log } = setUp(STAYS, {
      connector: {
        way: (ai) => ({
          ...wayOf(ai),
          find: () => '/bin/true',
          signedIn: () => {
            // While it looks whether the maker's sign-in is there, after the yes.
            if (++looks === 1) void a.cancel('claude');
            return Promise.resolve('yes' as const);
          },
        }),
      },
    });
    expect((await a.list()).claude).toEqual({ state: 'off' });
    expect(await a.connect('claude', false)).toEqual({ state: 'off' });
    expect((await a.list()).claude).toEqual({ state: 'connected' });
    await until(() => log.includes('Claude: up'));
  });

  it('asks about their own setup once, keeps the answer, and asks anew after a disconnect', async () => {
    const asks = (q: object) => `console.log('@asks ' + ${JSON.stringify(JSON.stringify(q))});`;
    const trust = { right: 'trust:p/shop:1', repository: 'acme/shop\nyes', files: ['.mcp.json'] };
    const asked: string[] = [];
    const { a } = setUp(asks({ right: 'setup' }).repeat(2) + asks(trust) + STAYS, {
      ask: (q) => {
        asked.push(`${q.title} ${q.text}`);
        return Promise.resolve(!q.title.startsWith('Trust'));
      },
    });
    await a.connect('claude', false);
    await until(() => agreedTo('claude', 'trust:p/shop:1') !== undefined);
    expect(agreedTo('claude', 'setup')).toBe(true);
    expect(agreedTo('claude', 'trust:p/shop:1')).toBe(false);
    expect(asked.map((q) => q.split('?')[0])).toEqual([
      'May Claude answer here',
      'Use your own Claude setup here',
      'Trust acme/shop',
    ]);
    expect(asked[2]).toContain('.mcp.json');
    expect(asked[2]).not.toContain('\n');
    await a.disconnect('claude');
    expect(agreedTo('claude', 'setup')).toBeUndefined();
  });

  it('is the same computer each time', () => {
    const id = computerId(dir);
    expect(id).toMatch(/^[a-z0-9]{24}$/);
    expect(computerId(dir)).toBe(id);
    writeFileSync(join(dir, 'computer.json'), 'broken');
    expect(computerId(dir)).not.toBe(id);
    expect(new AiFiles(dir).all('http://127.0.0.1:1/v1')).toEqual([]);
  });

  describe('the chats of an AI’s own app', () => {
    const asked = (yes: () => boolean) => {
      const all: Array<{ title: string; text: string }> = [];
      return {
        all,
        ask: (q: { title: string; text: string }) => (all.push(q), Promise.resolve(yes())),
      };
    };
    const LISTS = `
if (process.argv[5] !== 'earlier') { ${STAYS} }
else console.log('noise\\n@earlier ' + JSON.stringify([{ id: 'one', title: 'First', repository: 'web' }, { id: 'two', title: 'Second', repository: 'web' }]));`;

    it('are shown only after a yes to the app, and no more after switching it off', async () => {
      let yes = true;
      const q = asked(() => yes);
      const { a } = setUp(LISTS, { ask: q.ask });
      expect(await a.follow('claude', true)).toEqual({});
      await a.connect('claude', false);
      expect(a.follows()).toEqual({ claude: 'off' });
      yes = false;
      expect(await a.follow('claude', true)).toEqual({ claude: 'off' });
      expect(q.all.at(-1)!.text).toContain('Your team can read it');
      yes = true;
      recordAgreed('claude', 'folder', false);
      expect(await a.follow('claude', true)).toEqual({ claude: 'on' });
      expect(agreedTo('claude', 'folder')).toBeUndefined();
      const n = q.all.length;
      expect(await a.follow('claude', false)).toEqual({ claude: 'off' });
      expect(q.all).toHaveLength(n);
      expect(agreedTo('claude', 'follow')).toBe(false);
    });

    it('from before are brought in when they were listed, and the person says yes', async () => {
      let yes = true;
      const q = asked(() => yes);
      const { a } = setUp(LISTS, { ask: q.ask });
      await a.connect('claude', false);
      expect(await a.earlier('claude')).toEqual([]);
      await a.follow('claude', true);
      expect((await a.earlier('claude')).map((c) => c.id)).toEqual(['one', 'two']);
      const n = q.all.length;
      expect(await a.bringIn('claude', ['other', '../x'])).toBe(false);
      expect(q.all).toHaveLength(n);
      yes = false;
      expect(await a.bringIn('claude', ['one'])).toBe(false);
      const file = join(dir, 'followed', 'claude', 'asked-agt_claude_wsp_a.json');
      expect(() => readFileSync(file)).toThrow();
      yes = true;
      expect(await a.bringIn('claude', ['one', 'other'])).toBe(true);
      expect(q.all.at(-1)!.text).toContain('“First”');
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(['one']);
    });

    it('say when a newer version of it is not understood', async () => {
      const { a } = setUp(`console.log('@odd'); ${STAYS}`);
      await a.connect('claude', false);
      await a.follow('claude', true);
      await until(() => a.follows().claude === 'odd');
    });

    it('open there, when they are on this computer', async () => {
      const opened: string[] = [];
      const copied: string[] = [];
      const { a } = setUp(STAYS, { open: (u) => opened.push(u), copy: (t) => copied.push(t) });
      const at = join(dir, "it's here");
      mkdirSync(at);
      const id = '01a2ae59-ac5d-7611-b84b-7bdf0ad5bf4b';
      for (const ai of ['codex', 'grok', 'gemini']) {
        const name = createHash('sha256').update(id).digest('hex').slice(0, 32);
        mkdirSync(join(dir, 'followed', ai), { recursive: true });
        writeFileSync(join(dir, 'followed', ai, `${name}.json`), JSON.stringify({ at }));
      }
      expect(await a.openIn('codex', id)).toBe('opened');
      expect(opened).toEqual([`codex://threads/${id}`]);
      expect(await a.openIn('grok', id)).toBe('copied');
      expect(copied[0]).toBe(`cd '${dir}/it'\\''s here' && grok --resume ${id}`);
      expect(await a.openIn('claude', id)).toBe('missing');
      expect(await a.openIn('grok', `${id}; rm -rf x`)).toBe('missing');
    });
  });
});
