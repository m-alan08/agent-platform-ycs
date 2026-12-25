/**
 * (1.17.0) A teammate's question to a program that speaks the Agent Client Protocol, and runs that
 * get no web. With a stand-in for the program, whose messages are like those of the real ones.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACP_KINDS,
  AcpExecutor,
  type ExecuteInput,
  canLockIn,
  mayDo,
  prepareHome,
} from '../packages/client/src/runtime';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'ycs-acp-closed-'));
  for (const d of ['work/run', 'files', 'home/sessions', 'other'])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'home/sessions/s'), 'another chat');
  writeFileSync(join(root, 'home/auth.json'), 'made up');
  writeFileSync(join(root, 'files/chat.md'), 'the chat');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The prompt starts with what it does, as JSON: tool calls, a script to run, or its answer. */
const STAND_IN = `
const fs = require('fs');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const say = (update) => send({ method: 'session/update', params: { sessionId: 's1', update } });
const waits = new Map();
async function prompt(m) {
  const text = m.params.prompt[0].text;
  const o = text.startsWith('{') ? JSON.parse(text.split('\\n')[0]) : { answer: 'went on' };
  if (o.show) o.answer = JSON.stringify({ args: process.argv.slice(2), home: process.env.GROK_HOME, search: process.env.GROK_BACKEND_SEARCH, prompt: text });
  if (o.js) o.answer = JSON.stringify(eval(o.js));
  if (o.call) {
    say({ sessionUpdate: 'tool_call', toolCallId: 't', ...o.call });
    if (!o.unasked) {
      send({ id: 'p', method: 'session/request_permission', params: { toolCall: { toolCallId: 't', ...o.call }, options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }] } });
      const r = await new Promise((done) => waits.set('p', done));
      if (r.outcome.optionId === 'n') return send({ id: m.id, result: { stopReason: 'cancelled' } });
    }
    say({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' });
  }
  say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: o.answer } });
  send({ id: m.id, result: { stopReason: 'end_turn' } });
}
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (!m.method) return waits.get(m.id)(m.result);
  if (m.method === 'session/prompt') return void prompt(m);
  send({ id: m.id, result: { sessionId: 's1', _meta: { defaultAuthMethodId: 'cached_token' } } });
});`;

function ai(app: 'gemini' | 'grok' = 'grok', unlocked = true) {
  const bin = join(root, app);
  writeFileSync(bin, `#!${process.execPath}\n${STAND_IN}`);
  chmodSync(bin, 0o755);
  const executor = new AcpExecutor(app, {
    bin,
    home: join(root, 'home'),
    timeoutMs: 20_000,
    ...(unlocked ? { unlocked } : {}),
  });
  const run = async (what: object, more: Partial<ExecuteInput> = {}) =>
    (
      await executor.execute({
        run: { id: 'run_1' } as ExecuteInput['run'],
        prompt: JSON.stringify(what),
        workdir: join(root, 'work/run'),
        readDirs: [join(root, 'files')],
        signal: new AbortController().signal,
        ...more,
      })
    ).output;
  const ask = (what: object) => run(what, { closed: { root: join(root, 'work') } });
  return { executor, run, ask };
}
const read = (target_file: string) => ({ rawInput: { variant: 'ReadFile', target_file } });

const lock = await canLockIn();

describe('a teammate’s question', () => {
  it('is answered by Grok, and not by Gemini, whose search cannot be stopped', async () => {
    expect(await ai().executor.closes()).toBe(true);
    const gemini = ai('gemini');
    expect(await gemini.executor.closes()).toBe(false);
    await expect(gemini.ask({ answer: 'x' })).rejects.toMatchObject({ kind: 'forbidden' });
    expect(await new AcpExecutor('grok', { bin: '/nonexistent/grok' }).closes()).toBe(false);
  });

  it('gets a home of its own, which is gone afterwards', async () => {
    const seen = JSON.parse((await ai().ask({ show: true })).reply!) as {
      args: string[];
      home: string;
      search: string;
      prompt: string;
    };
    expect(seen.home).toBe(join(root, 'work/run_1-home'));
    expect(seen.search).toBe('0');
    expect(seen.args).toEqual(expect.arrayContaining(['--disable-web-search', '--no-memory']));
    expect(seen.prompt).toContain('without JSON');
    expect(readdirSync(join(root, 'work'))).toEqual(['run']);
    await expect(ai().ask({ call: read('/etc/hosts'), unasked: true })).rejects.toThrow();
    expect(readdirSync(join(root, 'work'))).toEqual(['run']);
  });

  it('is answered by its text alone', async () => {
    const more = {
      outcome: 'blocked',
      remember: ['Ann is loud'],
      teamMessages: [{ chatId: 'cht_01MANKXD5XTS8NVJ0D1590DXAN', text: 'Hi' }],
      questions: [{ chatId: 'cht_01MANKXD5XTS8NVJ0D1590DXAN', text: 'Why?' }],
    };
    const answer = `It is 81.\n\n\`\`\`agentycs\n${JSON.stringify(more)}\n\`\`\``;
    const out = await ai().ask({ answer });
    expect(out).toMatchObject({ outcome: 'blocked', reply: 'It is 81.' });
    expect(JSON.stringify(out)).not.toMatch(/loud|Hi|Why/);
  });

  it('ends when the program does something without asking', async () => {
    const { ask } = ai();
    const call = read(join(root, 'files/chat.md'));
    expect((await ask({ call, answer: 'fine' })).reply).toBe('fine');
    expect((await ask({ call: read('/etc/hosts'), answer: 'never' })).reply).toBe('went on');
    await expect(ask({ call, unasked: true, answer: 'x' })).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('allows a look inside and nothing else', () => {
    const work = join(root, 'work/run');
    writeFileSync(join(work, 'a'), '');
    symlinkSync(join(root, 'home'), join(work, 'link'));
    mkdirSync(join(work, '~'));
    const may = (rawInput: object, kind = 'read') =>
      mayDo(
        { kind, rawInput },
        { workdir: work, readDirs: [join(root, 'files')], closed: { root: join(root, 'work') } },
      );
    const file = (target_file: string) => may({ variant: 'ReadFile', target_file });
    expect(file('a')).toBe(true);
    expect(file(join(root, 'files/chat.md'))).toBe(true);
    expect(may({ variant: 'Grep', pattern: 'x', path: null }, 'search')).toBe(true);
    expect(may({ variant: 'ListDir', target_directory: '.' }, 'other')).toBe(true);
    for (const p of ['link/auth.json', '../run_1-home', '/etc/passwd', '/proc/self/environ', '~'])
      expect(file(p), p).toBe(false);
    expect(file('not-there')).toBe(false);
    expect(may({ variant: 'Grep', pattern: 'x', path: 'link' }, 'search')).toBe(false);
    expect(may({ variant: 'Grep', pattern: 'x', path: ['/etc'] }, 'search')).toBe(false);
    expect(may({ path: join(work, 'a') })).toBe(false);
    expect(may({ variant: 'Write', target_file: 'a' }, 'edit')).toBe(false);
    expect(may({ url: 'https://example.com' }, 'fetch')).toBe(false);
  });

  it.skipIf(!lock || process.execPath.startsWith(homedir()))(
    'sees no other chat of its person, and can renew the sign-in',
    async () => {
      const { executor, ask } = ai('grok', false);
      expect(await executor.closes()).toBe(true);
      writeFileSync(join(root, 'other/secret'), 'x');
      const p = (s: string) => JSON.stringify(join(root, s));
      const js = `(() => { const t = (f) => { try { return f(), true } catch { return false } }; return [
        t(() => fs.readFileSync(${p('files/chat.md')})),
        t(() => fs.writeFileSync(${p('home/sign-in/new')}, 'renewed')),
        t(() => fs.renameSync(${p('home/sign-in/new')}, ${p('home/sign-in/auth.json')})),
        t(() => fs.readFileSync(${p('home/sessions/s')})),
        t(() => fs.readFileSync(${p('other/secret')})),
        t(() => fs.writeFileSync(${p('work/run/x')}, 'x')),
        t(() => fs.writeFileSync(${p('files/x')}, 'x')),
      ] })()`;
      expect(JSON.parse((await ask({ js: js.replace(/\n/g, ' ') })).reply!)).toEqual([
        ...[true, true, true],
        ...[false, false, false, false],
      ]);
      expect(readFileSync(join(root, 'home/sign-in/auth.json'), 'utf8')).toBe('renewed');
    },
  );
});

describe('the sign-in', () => {
  it('moves into a folder of its own once, and a newer one stays', () => {
    const [old, now] = [join(root, 'home/auth.json'), join(root, 'home/sign-in/auth.json')];
    prepareHome(ACP_KINDS.grok, join(root, 'home'));
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(now, 'utf8')).toBe('made up');
    writeFileSync(old, 'older');
    prepareHome(ACP_KINDS.grok, join(root, 'home'));
    expect(readFileSync(now, 'utf8')).toBe('made up');
    expect(ACP_KINDS.grok.login(join(root, 'home')).env.GROK_AUTH_PATH).toBe(now);
  });
});

describe('a run without a chat', () => {
  const chat = () => ({ pages: 'all' as const, out: join(root, 'other'), root, code: null });
  it('gets no web from Grok, and a chat does', async () => {
    const { run } = ai();
    const seen = async (more = {}) =>
      JSON.parse((await run({ show: true }, more)).reply!) as { args: string[]; search?: string };
    const task = await seen();
    expect(task.args).toContain('--disable-web-search');
    expect(task.search).toBe('0');
    const inChat = await seen({ chat: chat() });
    expect(inChat.args).not.toContain('--disable-web-search');
    expect(inChat.search).toBeUndefined();
  });
  it('ends when Gemini searches, and a chat goes on', async () => {
    const { run } = ai('gemini');
    const search = { call: { name: 'search_web', kind: 'search' }, unasked: true, answer: 'found' };
    await expect(run(search)).rejects.toMatchObject({ kind: 'forbidden' });
    expect((await run(search, { chat: chat() })).reply).toBe('found');
  });
});
