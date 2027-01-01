/**
 * (1.16.0) A question reaches its AI at once: the request for work is held open, and the program of
 * a chat stays for the next message. With stand-ins for the programs: no account, no model.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../packages/backend/src/app';
import { YcsClient } from '../packages/client/src/index';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type ExecuteInput,
  type Executor,
  WarmPrograms,
  runWorker,
} from '../packages/client/src/runtime';
import { codexPlaces } from '../packages/client/src/runtime/sandbox';
import { fakeClaudeApi } from './setup/fake-claude-api';
import { fakeResponsesApi, signIn } from './setup/fake-responses-api';

let root: string;
const ends: Array<() => unknown> = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ycs-speed-'));
  for (const d of ['run', 'out', 'files']) mkdirSync(join(root, d));
});
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  rmSync(root, { recursive: true, force: true });
});

const until = async (what: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; !what();) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the programs that wait', () => {
  const program = (busy = false) => {
    const p = {
      gone: false,
      stop: () => ((p.gone = true), Promise.resolve()),
      busy: () => Promise.resolve(busy),
    };
    return p;
  };
  const warm = (chatId: string, after?: string) => ({
    chatId,
    ...(after ? { after } : {}),
    prompt: '',
    context: '',
  });

  it('are used only for the message right after their answer, under the same rules', async () => {
    const w = new WarmPrograms<ReturnType<typeof program>>();
    for (const [key, after, fits] of [
      ['k', 'run_1', true],
      ['other', 'run_1', false],
      ['k', 'run_0', false],
      ['k', undefined, false],
    ] as const) {
      const p = program();
      await w.keep('c', 'k', 'run_1', p);
      expect(await w.take(warm('c', after), key)).toBe(fits ? p : null);
      expect(p.gone).toBe(!fits);
      expect(await w.take(warm('c', 'run_1'), 'k')).toBeNull();
    }
  });

  it('are two at most, for a while, and not while code still runs', async () => {
    const w = new WarmPrograms<ReturnType<typeof program>>(60);
    const [a, b, c, d] = [program(), program(), program(), program(true)];
    await w.keep('a', '', '1', a);
    await w.keep('b', '', '1', b);
    await w.keep('c', '', '1', c);
    expect([a.gone, b.gone, c.gone]).toEqual([true, false, false]);
    await w.keep('d', '', '1', d);
    expect(d.gone).toBe(true);
    await until(() => b.gone && c.gone);
    // Two answers of one chat end at almost the same time: the older one is not forgotten.
    const [g, h] = [program(), program()];
    await w.keep('g', '', '1', g);
    await w.keep('g', '', '2', h);
    expect([g.gone, h.gone]).toEqual([true, false]);
    const [e, f] = [program(), program()];
    await w.keep('e', '', '1', e);
    await w.close();
    await w.keep('f', '', '1', f);
    expect([e.gone, f.gone]).toEqual([true, true]);
  });

  it('are waited for while it is looked at whether they are done', async () => {
    const w = new WarmPrograms<ReturnType<typeof program>>();
    /** Its check for code that still runs takes until `checked`. */
    const slow = (busy = false) => {
      let checked!: () => void;
      const p = { ...program(), checked: () => checked() };
      p.stop = () => ((p.gone = true), Promise.resolve());
      p.busy = () => new Promise((r) => (checked = () => r(busy)));
      return p;
    };
    // The next message comes before the program is put aside: it gets that one, not a second.
    const a = slow();
    void w.keep('c', 'k', 'run_1', a);
    const next = w.take(warm('c', 'run_1'), 'k');
    a.checked();
    expect(await next).toBe(a);
    // Under other rules it ends, and does not lie around for ever in place of the new one.
    const b = slow();
    void w.keep('c', 'k', 'run_2', b);
    const other = w.take(warm('c', 'run_2'), 'other');
    b.checked();
    expect(await other).toBeNull();
    expect(b.gone).toBe(true);
    // The worker ends meanwhile, and so do they.
    const c = slow();
    void w.keep('c', 'k', 'run_3', c);
    const closed = w.close();
    c.checked();
    await closed;
    expect(c.gone).toBe(true);
  });
});

/** Says in each answer which process it is and what it was asked. */
const answer = (text: string) =>
  `JSON.stringify({ acknowledged: true, outcome: 'completed', summary: 's', reply: process.pid + ' ' + (${text}) })`;
const script = (body: string) => {
  const bin = join(root, 'app.cjs');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs');
const log = (l) => fs.appendFileSync(${JSON.stringify(join(root, 'log'))}, l + '\\n');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const lines = (f) => require('readline').createInterface({ input: process.stdin }).on('line', (l) => f(JSON.parse(l)));
${body}`,
  );
  chmodSync(bin, 0o755);
  return bin;
};
const claude = (more = '') =>
  script(`lines((m) => {
  // It is also asked for its models and its usage, which it does not know.
  if (m.type !== 'user' || m.message.content === '/usage') process.exit(0);
  const { text } = m.message.content[0];
  log(Date.now() + ' ' + process.pid);
  ${more}
  send({ type: 'system', session_id: 's' });
  send({ type: 'result', session_id: 's', structured_output: JSON.parse(${answer('text')}) });
});`);
const codex = () =>
  script(`if (process.argv[2] !== 'app-server') process.exit(2);
lines((m) => {
  const ok = (result) => send({ id: m.id, result });
  const on = (method, params) => send({ method, params: { threadId: 't', ...params } });
  if (m.method === 'initialize') ok({});
  if (m.method === 'config/read')
    ok({ config: { features: { hooks: false, plugins: false, apps: false } }, layers: [] });
  if (m.method === 'thread/start')
    ok({ thread: { id: 't' }, model: 'gpt-x', approvalPolicy: 'never', sandbox: { type: 'workspaceWrite', networkAccess: false } });
  if (m.method === 'turn/start') {
    ok({ turn: {} });
    on('item/completed', { item: { type: 'agentMessage', id: 'm', text: ${answer('m.params.input[0].text')} } });
    on('turn/completed', { turn: { status: 'completed' } });
  }
});`);

/** One chat, message by message. */
const chatWith = (executor: Executor) => {
  ends.push(() => executor.close?.());
  let n = 0;
  return async (o: Partial<ExecuteInput> & { after?: string; context?: string } = {}) => {
    const { after = n ? `run_${n}` : undefined, context = '', ...input } = o;
    const models: string[] = [];
    const r = await executor.execute({
      run: { id: `run_${++n}` } as ExecuteInput['run'],
      prompt: 'whole',
      workdir: join(root, 'run'),
      signal: new AbortController().signal,
      onModel: (m) => models.push(m),
      chat: { pages: 'all', out: join(root, 'out'), root, code: null },
      warm: { chatId: 'c', prompt: 'next', context, ...(after ? { after } : {}) },
      ...input,
    });
    const [pid, text] = r.output.reply!.split(' ');
    return { pid: Number(pid), text, models };
  };
};

describe.each([
  ['Claude Code', () => new ClaudeHeadlessExecutor({ bin: claude() })],
  ['Codex', () => new CodexExecExecutor({ bin: codex() })],
])('%s in a chat', (_, make) => {
  it('stays, and gets only what is new', async () => {
    const say = chatWith(make());
    const first = await say();
    expect(first.text).toBe('whole');
    const second = await say();
    expect(second).toEqual({ ...first, text: 'next' });
    expect(await say()).toEqual(second);
  });

  it('starts anew for another version, other rules or another model', async () => {
    const say = chatWith(make());
    let last = await say();
    for (const o of [{ after: 'run_0' }, { context: 'new' }, { context: 'new', model: 'm2' }]) {
      const r = await say(o);
      expect(r.text, JSON.stringify(o)).toBe('whole');
      expect(alive(last.pid)).toBe(false);
      last = r;
    }
  });

  it('starts anew when it died, and is gone when the worker ends', async () => {
    const executor = make();
    const say = chatWith(executor);
    const { pid } = await say();
    process.kill(pid, 'SIGKILL');
    await until(() => !alive(pid));
    const next = await say();
    expect(next.text).toBe('whole');
    await executor.close!();
    expect(alive(next.pid)).toBe(false);
  });
});

it('a program that dies with the next message is replaced, and one that is stopped ends', async () => {
  const bin = claude(`if (text === 'next') process.exit(1);
  if (text === 'slow') return;`);
  const say = chatWith(new ClaudeHeadlessExecutor({ bin }));
  await say();
  expect((await say()).text).toBe('whole');
  const ac = new AbortController();
  const asked = () => readFileSync(join(root, 'log'), 'utf8').trim().split('\n');
  const before = asked().length;
  const stopped = say({ prompt: 'slow', after: 'none', signal: ac.signal });
  await until(() => asked().length > before);
  ac.abort();
  await expect(stopped).rejects.toMatchObject({ kind: 'cancelled' });
  expect(alive(Number(asked().at(-1)!.split(' ')[1]))).toBe(false);
});

it('code that was left running ends with its program', async () => {
  const bin = claude(
    `const c = require('child_process').spawn('sleep', ['60'], { stdio: 'ignore' }); fs.writeFileSync(${JSON.stringify(join(root, 'left'))}, String(c.pid));`,
  );
  const { pid } = await chatWith(new ClaudeHeadlessExecutor({ bin }))();
  await until(() => !alive(pid) && !alive(Number(readFileSync(join(root, 'left'), 'utf8'))));
});

describe('a request for work', () => {
  const setup = async () => {
    const app = createApp({ dbPath: ':memory:', dataMode: 'live' });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    ends.push(() => app.close());
    const port = (app.server.address() as AddressInfo).port;
    const client = new YcsClient({ baseUrl: `http://127.0.0.1:${port}/v1` });
    await client.createProject({ slug: 'shop', name: 'Shop' });
    const { agent } = await client.register({
      agent: {
        agentKey: 'adam:claude',
        provider: 'claude-code',
        displayName: 'Claude',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'adam', displayName: 'Adam' },
      session: { project: 'shop' },
    });
    const as = { kind: 'human' as const, id: agent.developerId };
    return {
      app,
      client,
      agent,
      // The server listens to its own events too: only the requests that are held count here.
      own: app.bus.size,
      send: (text: string) => client.startChat({ as, project: 'shop', text }),
      more: (id: string, text: string) => client.sendToChat(id, { as, text }),
      claim: (waitSeconds?: number, signal?: AbortSignal) =>
        client.claimRun(
          {
            as: { kind: 'agent', id: agent.id },
            workerId: 'w',
            can: ['files'],
            ...(waitSeconds === undefined ? {} : { waitSeconds }),
          },
          signal,
        ),
    };
  };
  const listeners = (x: Awaited<ReturnType<typeof setup>>) => x.app.bus.size - x.own;

  it('is held until there is some, and one of two gets it', async () => {
    const x = await setup();
    expect((await x.claim()).run).toBeNull(); // an older worker
    const both = [x.claim(1), x.claim(1)];
    await until(() => listeners(x) === 2);
    const sent = Date.now();
    await x.send('Hello');
    const first = await Promise.race(both);
    expect(first.run).not.toBeNull();
    expect(Date.now() - sent).toBeLessThan(500);
    expect((await Promise.all(both)).filter((r) => r.run)).toHaveLength(1);
    expect(listeners(x)).toBe(0);
  });

  it('that nobody waits for any more takes nothing', async () => {
    const x = await setup();
    const ac = new AbortController();
    const held = x.claim(20, ac.signal).catch(() => null);
    await until(() => listeners(x) === 1);
    ac.abort();
    await held;
    await until(() => listeners(x) === 0);
    await x.send('Hello');
    expect((await x.claim()).run).not.toBeNull();
  });

  it('does not keep the server from stopping', async () => {
    const x = await setup();
    const held = Array.from({ length: 100 }, () => x.claim(25).catch(() => null));
    await until(() => listeners(x) === 100);
    const began = Date.now();
    await x.app.close();
    await Promise.all(held);
    expect(Date.now() - began).toBeLessThan(2000);
  });

  it('brings a question to its AI in under a second, and the next one in under 0.3', async () => {
    const x = await setup();
    const executor = new ClaudeHeadlessExecutor({ bin: claude() });
    executor.locksCode = () => Promise.resolve(false);
    const ac = new AbortController();
    const worker = runWorker({
      client: x.client,
      agentId: x.agent.id,
      workerId: 'w',
      executor,
      workRoot: join(root, 'runs'),
      signal: ac.signal,
    });
    ends.push(async () => {
      ac.abort();
      await worker;
    });
    await until(() => listeners(x) === 1);
    const log = join(root, 'log');
    const heard = () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((l) => l.split(' ').map(Number) as [number, number])
        : [];
    const took: number[] = [];
    let id = '';
    for (let i = 0; i < 4; i++) {
      await until(() => listeners(x) === 1);
      await new Promise((r) => setTimeout(r, 200));
      const at = Date.now();
      if (i) await x.more(id, `More ${i}`);
      else id = (await x.send('Hello')).chat.id;
      await until(() => heard().length > i);
      took.push(heard()[i]![0] - at);
      for (;;) if ((await x.client.getChat(id)).chat.status.state === 'done') break;
    }
    expect(new Set(heard().map(([, pid]) => pid)).size).toBe(1);
    expect(took[0]).toBeLessThan(1000);
    // The best of three: this computer has other things to do.
    expect(Math.min(...took.slice(1))).toBeLessThan(300);
    const { entries } = await x.client.getChat(id);
    const last = entries.at(-1)!;
    expect(last.type === 'answer' && last.text).toContain('Person: More 3');
    expect(last.type === 'answer' && last.text).not.toContain('More 2');
    console.log(`from send to the AI: ${took.join(', ')} ms`);
  });
});

/** The real programs, where they are installed, with a stand-in for their provider. */
describe('the real programs', () => {
  const CLAUDE = process.env.TEST_CLAUDE_BIN;
  const CODEX = process.env.TEST_CODEX_BIN;
  const before = process.env.CODEX_HOME;
  afterEach(() => {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
  });
  const code = () => ({
    // `counted` stands in front of Codex, so where it really lies has to be named.
    read: [join(root, 'files'), ...(CODEX ? codexPlaces(CODEX) : [])],
    write: [join(root, 'run'), join(root, 'out')],
    keep: [],
  });
  /** Notes every start that takes a question. */
  const counted = (env: string, bin: string, what: string) => {
    const path = join(root, 'counted');
    const line = `case " $* " in *" ${what}"*) echo x >> '${join(root, 'starts')}';; esac`;
    writeFileSync(path, `#!/bin/sh\n${line}\n${env} exec '${bin}' "$@"\n`, { mode: 0o755 });
    return path;
  };
  const twice = async (executor: Executor) => {
    ends.push(() => executor.close?.());
    const took: number[] = [];
    for (let n = 1; n <= 3; n++) {
      const at = Date.now();
      const { output } = await executor.execute({
        run: { id: `run_${n}` } as ExecuteInput['run'],
        prompt: 'The whole chat',
        workdir: join(root, 'run'),
        signal: new AbortController().signal,
        onLive: () => {},
        chat: { pages: 'all', out: join(root, 'out'), root, code: code() },
        warm: { chatId: 'c', prompt: `More ${n}`, context: '', after: `run_${n - 1}` },
      });
      expect(output).toMatchObject({ outcome: 'completed', reply: 'ok' });
      took.push(Date.now() - at);
      await new Promise((r) => setTimeout(r, 400));
    }
    console.log(`${executor.name}: ${took.join(', ')} ms`);
    return readFileSync(join(root, 'starts'), 'utf8').trim().split('\n').length;
  };

  it.skipIf(!CLAUDE)(
    'Claude Code answers again without a new start',
    async () => {
      const api = await fakeClaudeApi([], true);
      ends.push(() => api.close());
      const env = `ANTHROPIC_BASE_URL=${api.url} ANTHROPIC_API_KEY=none CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`;
      const bin = counted(env, CLAUDE!, '-p ');
      expect(await twice(new ClaudeHeadlessExecutor({ bin, model: 'sonnet' }))).toBe(1);
    },
    60_000,
  );

  it.skipIf(!CODEX)(
    'Codex answers again without a new start',
    async () => {
      const reply = JSON.stringify({
        ...{ acknowledged: true, outcome: 'completed', summary: 's', reply: 'ok' },
        ...{ filesChanged: [], teamMessages: [], needsPicture: false, remember: [] },
      });
      const api = await fakeResponsesApi({ reply });
      ends.push(() => api.close());
      const home = (process.env.CODEX_HOME = join(root, 'home'));
      mkdirSync(home);
      signIn(home);
      const bin = counted('', CODEX!, 'app-server -c default_permissions');
      expect(await twice(new CodexExecExecutor({ bin, settings: api.settings }))).toBe(1);
    },
    60_000,
  );
});
