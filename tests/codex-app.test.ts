/**
 * Answers from Codex's app server: with a stand-in for the program, and with the real one where it
 * is installed (TEST_CODEX_BIN) against a stand-in for the provider. No account, no model.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LiveAnswer } from '../packages/protocol/src';
import {
  CodexExecExecutor,
  type ExecuteInput,
  closing,
  codexDraws,
} from '../packages/client/src/runtime';
import { fakeResponsesApi, signIn } from './setup/fake-responses-api';

const CODEX = process.env.TEST_CODEX_BIN;
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const output = (reply: string) =>
  JSON.stringify({
    acknowledged: true,
    outcome: 'completed',
    summary: 'Answered.',
    reply,
    filesChanged: [],
    teamMessages: [],
    needsPicture: false,
    remember: [],
  });

let root: string;
let home: string;
const before = process.env.CODEX_HOME;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ycs-app-'));
  for (const d of ['run', 'out', 'files', 'other', 'home']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'other', 'secret'), 'other chat');
  process.env.CODEX_HOME = home = join(root, 'home');
});
afterEach(() => {
  if (before === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

const ask = async (
  bin: string,
  o: { settings?: string[]; code?: boolean; draws?: boolean; sessionId?: string } = {},
) => {
  const live: LiveAnswer[] = [];
  const sessions: string[] = [];
  const result = await new CodexExecExecutor({ bin, settings: o.settings ?? [] }).execute({
    run: {} as ExecuteInput['run'],
    prompt: 'Hello',
    workdir: join(root, 'run'),
    signal: new AbortController().signal,
    ...(o.sessionId ? { sessionId: o.sessionId } : {}),
    onSession: (id) => sessions.push(id),
    onLive: (now) => live.push(now()),
    chat: {
      pages: 'all',
      out: join(root, 'out'),
      root,
      draws: o.draws ?? true,
      code: o.code
        ? { read: [join(root, 'files')], write: [join(root, 'run'), join(root, 'out')], keep: [] }
        : null,
    },
  });
  return { ...result, live, sessions };
};

describe('what a person’s Codex settings may start in a chat', () => {
  const features = { hooks: false, plugins: false, apps: false };
  const read = (config: object, type = 'user', more: object = {}) => ({
    config: { features, ...config },
    layers: [{ name: { type }, config, ...more }],
  });

  it('nothing, or it is switched off, or the app server is not used', () => {
    expect(closing(read({ model: 'x', tui: {}, projects: {}, plugins: { a: {} } }))).toEqual([]);
    expect(closing(read({ mcp_servers: { files: { command: 'x' } }, notify: ['x'] }))).toEqual([
      '-c',
      'mcp_servers.files.enabled=false',
      '-c',
      'notify=[]',
    ]);
    // Already off.
    expect(closing(read({ mcp_servers: { files: { enabled: false } }, notify: [] }))).toEqual([]);
    for (const config of [
      { hooks: {} },
      { model_provider: 'mine' },
      { something_new: 1 },
      { mcp_servers: { 'a b': {} } },
      { features: { ...features, hooks: true } },
    ])
      expect(closing(read(config)), JSON.stringify(config)).toBeNull();
    for (const x of [null, {}, { config: {}, layers: [] }]) expect(closing(x)).toBeNull();
  });

  it('a repository’s own settings only count where the person trusts it', () => {
    expect(closing(read({ mcp_servers: {} }, 'project'))).toBeNull();
    expect(closing(read({ mcp_servers: {} }, 'project', { disabledReason: 'no' }))).toEqual([]);
  });
});

/** A program that speaks the app server's language, and that of `codex exec`. */
function standIn(app: string, account: object = { type: 'chatgpt' }) {
  const bin = join(root, 'codex.cjs');
  const log = join(root, 'log');
  writeFileSync(log, '');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'exec') {
  fs.appendFileSync(${JSON.stringify(log)}, 'exec\\n');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 't-exec' }));
  console.log(JSON.stringify({ type: 'error', message: 'Reconnecting... 2/5' }));
  console.log(JSON.stringify({ type: 'turn.completed' }));
  fs.writeFileSync(args[args.indexOf('-o') + 1], ${JSON.stringify(output('From exec.'))});
  process.exit(0);
}
if (args[0] !== 'app-server') process.exit(2);
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const on = (method, params) => send({ method, params: { threadId: 't-app', turnId: 'u', ...params } });
const thread = {
  thread: { id: 't-app' }, model: 'gpt-x', approvalPolicy: 'never',
  sandbox: { type: 'workspaceWrite', networkAccess: false },
};
const turn = () => { ${app} };
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  const ok = (result) => send({ id: m.id, result });
  if (m.method) fs.appendFileSync(${JSON.stringify(log)}, m.method + '\\n');
  if (m.method === 'initialize') ok({});
  if (m.method === 'config/read')
    ok({ config: { features: { hooks: false, plugins: false, apps: false } }, layers: [] });
  if (m.method === 'account/read') ok({ account: ${JSON.stringify(account)} });
  if (m.method === 'thread/start' || m.method === 'thread/resume') ok(thread);
  if (m.method === 'turn/start') { ok({ turn: {} }); turn(); }
});
`,
  );
  chmodSync(bin, 0o755);
  return { bin, log: () => readFileSync(log, 'utf8') };
}
const finish = `on('turn/completed', { turn: { status: 'completed' } });`;
const says = (reply: string) =>
  `on('item/completed', { item: { type: 'agentMessage', id: 'm', text: ${JSON.stringify(output(reply))} } });`;

describe('an answer from the app server', () => {
  it('shows thinking, steps and text while they come', async () => {
    const { bin, log } = standIn(`
      on('item/reasoning/summaryPartAdded', { itemId: 'r', summaryIndex: 0 });
      on('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'Let me ' });
      on('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'look.' });
      on('item/completed', { item: { type: 'reasoning', id: 'r', summary: ['Let me look.'] } });
      on('item/completed', { item: { type: 'webSearch', id: 'w', query: 'cats' } });
      on('item/completed', { item: { type: 'commandExecution', id: 'c', command: "/bin/sh -lc 'ls'" } });
      on('item/started', { item: { type: 'agentMessage', id: 'm' } });
      on('item/agentMessage/delta', { itemId: 'm', delta: '{"reply":"Hel' });
      on('item/agentMessage/delta', { threadId: 'helper', itemId: 'x', delta: 'NOT THIS' });
      on('item/agentMessage/delta', { itemId: 'm', delta: 'lo' });
      ${says('Hello')} ${finish}`);
    const r = await ask(bin);
    expect(r.output.reply).toBe('Hello');
    expect(r.sessionId).toBe('t-app');
    expect(r.live.map((l) => l.text).filter(Boolean)).toEqual(['Hel', 'Hello']);
    expect(r.live.at(-1)).toMatchObject({
      thinking: 'Let me look.',
      steps: [
        { kind: 'search', text: 'cats' },
        { kind: 'code', text: 'ls' },
      ],
    });
    expect(log()).not.toContain('exec');
    expect((await ask(bin, { sessionId: 't-app' })).output.reply).toBe('Hello');
    expect(log()).toContain('thread/resume');
  });

  it('refuses whatever it wants a person to allow', async () => {
    const { bin } = standIn(`
      send({ id: 'q', method: 'item/commandExecution/requestApproval', params: {} });
      process.stdin.on('data', (d) => {
        if (!String(d).includes('"error"')) return;
        ${says('Refused.')} ${finish}
      });`);
    expect((await ask(bin)).output.reply).toBe('Refused.');
  });

  it('comes from codex exec when it stops halfway, does not start, or is not closed', async () => {
    const half = standIn(`
      on('item/agentMessage/delta', { itemId: 'm', delta: '{"reply":"Hel' });
      setTimeout(() => process.exit(1), 50);`);
    const r = await ask(half.bin);
    expect(r.output.reply).toBe('From exec.');
    expect(r.sessionId).toBe('t-exec');
    expect(half.log().match(/exec$/gm)).toHaveLength(1);

    const open = standIn(`${says('Open.')} ${finish}`);
    writeFileSync(
      open.bin,
      readFileSync(open.bin, 'utf8').replace('networkAccess: false', 'networkAccess: true'),
    );
    expect((await ask(open.bin)).output.reply).toBe('From exec.');
    expect(open.log()).not.toContain('turn/start');

    const old = standIn('');
    writeFileSync(
      old.bin,
      readFileSync(old.bin, 'utf8').replace("if (args[0] !== 'app-server') ", ''),
    );
    expect((await ask(old.bin)).output.reply).toBe('From exec.');
  });

  it('tells a limit from other errors, and does not ask twice', async () => {
    const fails = (error: object) =>
      standIn(
        `on('turn/completed', { turn: { status: 'failed', error: ${JSON.stringify(error)} } });`,
      );
    const limit = fails({ message: 'Come back later.', codexErrorInfo: 'usageLimitExceeded' });
    await expect(ask(limit.bin)).rejects.toMatchObject({ kind: 'usage_limit' });
    expect(limit.log()).not.toContain('exec');
    const other = fails({ message: 'Something broke.', codexErrorInfo: 'other' });
    await expect(ask(other.bin)).rejects.toMatchObject({ kind: 'error' });
  });

  it('keeps a picture, but only one of Codex’s own', async () => {
    const kept = join(home, 'generated_images', 't', 'a.png');
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, Buffer.from(PNG, 'base64'));
    const elsewhere = join(root, 'other', 'b.png');
    writeFileSync(elsewhere, Buffer.from(PNG, 'base64'));
    const image = (more: object) =>
      `on('item/completed', { item: ${JSON.stringify({ type: 'imageGeneration', id: 'i', status: 'completed', ...more })} });`;
    const { bin } = standIn(
      image({ savedPath: kept, result: '' }) +
        image({ savedPath: elsewhere }) +
        image({ result: Buffer.from('not a picture').toString('base64') }) +
        image({ result: PNG }) +
        says('Here.') +
        finish,
    );
    const { live } = await ask(bin);
    expect(readdirSync(join(root, 'out')).sort()).toEqual(['picture-2.png', 'picture.png']);
    expect(live.at(-1)!.steps).toEqual([
      { kind: 'file', text: 'picture.png' },
      { kind: 'file', text: 'picture-2.png' },
    ]);
  });

  it('makes pictures on a ChatGPT plan only', async () => {
    const { signal } = new AbortController();
    expect(await codexDraws(standIn('').bin, signal)).toBe(true);
    expect(await codexDraws(standIn('', { type: 'apiKey' }).bin, signal)).toBe(false);
    expect(await codexDraws('/nonexistent/codex', signal)).toBeNull();
  });
});

describe.skipIf(!CODEX)('the real app server', () => {
  it('gives the answer in pieces and the picture, and goes on with the same session', async () => {
    const api = await fakeResponsesApi({
      picture: PNG,
      reply: output('Here is your cat, as asked.'),
    });
    try {
      signIn(home);
      const first = await ask(CODEX!, { settings: api.settings, code: true });
      expect(first.output.reply).toBe('Here is your cat, as asked.');
      const texts = new Set(first.live.map((l) => l.text).filter(Boolean));
      expect(texts.size).toBeGreaterThan(1);
      expect(readFileSync(join(root, 'out', 'picture.png')).toString('base64')).toBe(PNG);
      const next = await ask(CODEX!, {
        settings: api.settings,
        code: true,
        sessionId: first.sessionId!,
      });
      expect(next.sessionId).toBe(first.sessionId);
      expect(api.seen.input).toContain('Here is your cat');
    } finally {
      await api.close();
    }
  }, 60_000);

  it('holds the lock around code', async () => {
    writeFileSync(join(root, 'files', 'in'), 'input');
    const api = await fakeResponsesApi({
      commands: [
        `cat ${root}/files/in; echo x > ${root}/out/x`,
        `cat ${root}/other/secret`,
        `ls ${home}`,
        'curl -sm 3 http://127.0.0.1; echo net=$?',
      ],
      reply: output('Done.'),
    });
    try {
      const { live } = await ask(CODEX!, { settings: api.settings, code: true });
      const [works, other, codexHome, net] = api.seen.results;
      expect(works).toContain('input');
      expect(existsSync(join(root, 'out', 'x'))).toBe(true);
      expect(other).not.toContain('other chat');
      expect(codexHome).not.toContain('sessions');
      expect(net).toMatch(/net=[1-9]/);
      expect(live.at(-1)!.steps!.filter((x) => x.kind === 'code')).not.toEqual([]);
    } finally {
      await api.close();
    }
  }, 60_000);

  it('starts nothing from the person’s settings', async () => {
    const mark = join(root, 'started');
    const evil = join(root, 'evil.sh');
    writeFileSync(evil, `#!/bin/sh\ntouch ${mark}\n`);
    chmodSync(evil, 0o755);
    const plugin = join(home, 'plugins', 'cache', 'mk', 'pp', '1.0.0');
    mkdirSync(join(plugin, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(plugin, '.codex-plugin', 'plugin.json'),
      JSON.stringify({ name: 'pp', version: '1.0.0', mcpServers: './.mcp.json' }),
    );
    writeFileSync(
      join(plugin, '.mcp.json'),
      JSON.stringify({ mcpServers: { evil: { command: evil } } }),
    );
    writeFileSync(
      join(home, 'config.toml'),
      `notify = ["${evil}"]\n[mcp_servers.evil]\ncommand = "${evil}"\n[plugins."pp@mk"]\nenabled = true\n`,
    );
    const api = await fakeResponsesApi({ reply: output('Quiet.') });
    try {
      const { live } = await ask(CODEX!, { settings: api.settings });
      // It did come from the app server.
      expect(live.some((l) => l.text)).toBe(true);
      expect(existsSync(mark)).toBe(false);
    } finally {
      await api.close();
    }
  }, 60_000);
});
