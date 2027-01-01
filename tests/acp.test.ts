/**
 * (1.17.0) Gemini, Grok and Cursor: an answer from a program that speaks the Agent Client Protocol. With a
 * stand-in for the program, whose messages are like those of the real ones: no account, no model.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveAnswer } from '@ycs/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACP_KINDS,
  type AcpApp,
  AcpExecutor,
  type ExecuteInput,
  bwrapArgs,
  findAcp,
  findProgram,
  lockedIn,
  mayDo,
  parsePlain,
  plainSoFar,
  prepareHome,
  seatbeltProfile,
} from '../packages/client/src/runtime';
import { timeOfGemini, usageFromGemini, usageFromGrok } from '../packages/client/src/runtime/usage';

let root: string;
const ends: Array<() => unknown> = [];
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'ycs-acp-'));
  for (const d of ['run', 'out', 'files', 'home', 'other']) mkdirSync(join(root, d));
});
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  rmSync(root, { recursive: true, force: true });
});
const log = () =>
  existsSync(join(root, 'log')) ? readFileSync(join(root, 'log'), 'utf8').trim().split('\n') : [];

/** What it does is in the prompt: one JSON list of steps, from the first "[" to the last "]". */
const STAND_IN = `
const fs = require('fs');
const LOG = process.env.STAND_IN_LOG;
const log = (l) => fs.appendFileSync(LOG, l + '\\n');
const starts = () => fs.readFileSync(LOG, 'utf8').split('start').length - 1;
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const say = (update) => send({ method: 'session/update', params: { sessionId: 's1', update } });
const text = (sessionUpdate, t) => say({ sessionUpdate, content: { type: 'text', text: t } });
const waits = new Map();
let asks = 0;
const options = [
  { id: 'model', category: 'model', currentValue: 'one', options: [{ value: 'one', name: 'One' }, { value: 'two', name: 'Two' }] },
  { id: 'reasoning_effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
];
log('start');
async function prompt(m) {
  const p = m.params.prompt[0].text.split('\\n\\nThe schema:')[0];
  log('prompt ' + p.slice(0, 40).replace(/\\n/g, ' '));
  let steps = [];
  try { steps = JSON.parse(p.slice(p.indexOf('['), p.lastIndexOf(']') + 1)); } catch { steps = [['text', 'went on']]; }
  for (const [what, ...a] of steps) {
    if (what === 'think') text('agent_thought_chunk', a[0]);
    if (what === 'text') text('agent_message_chunk', a[0]);
    if (what === 'raw') process.stdout.write(a[0] + '\\n');
    if (what === 'endless') for (let i = 0; i < 70; i++) process.stdout.write('x'.repeat(1024 * 1024));
    if (what === 'other') say({ sessionUpdate: 'something_new', x: 1 });
    if (what === 'exit') { process.stderr.write(a[0]); process.exit(3); }
    if (what === 'error') return send({ id: m.id, error: a[0] });
    if (what === 'hang') return;
    if (what === 'tool') {
      const [call, update] = a;
      say({ sessionUpdate: 'tool_call', toolCallId: 't', ...call });
      const id = 'p' + ++asks;
      send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't', ...call }, options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }] } });
      const r = await new Promise((done) => waits.set(id, done));
      log('permission ' + r.outcome.optionId);
      if (r.outcome.optionId === 'n') return send({ id: m.id, result: { stopReason: 'cancelled' } });
      say({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', ...update });
    }
  }
  send({ id: m.id, result: { stopReason: 'end_turn' } });
}
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (!m.method) return waits.get(m.id)?.(m.result);
  if (m.method !== 'session/prompt') log(m.method + (m.params.configId ? ' ' + m.params.configId + '=' + m.params.value : ''));
  const ok = (result) => send({ id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: 1, _meta: { defaultAuthMethodId: process.env.STAND_IN_OUT ? null : 'cached_token' } });
  if (m.method === 'authenticate') return ok({});
  if (process.env.STAND_IN_RENEWS && m.method === 'session/new' && (process.env.STAND_IN_RENEWS !== 'once' || starts() === 1))
    require('fs').writeFileSync(process.env.XDG_CONFIG_HOME + '/cursor/auth.json', 'renewed');
  if (process.env.STAND_IN_CURSOR && m.method === 'cursor/list_available_models')
    return ok({ models: [
      { value: 'auto', name: 'Auto', configOptions: [] },
      { value: 'one', name: 'One', configOptions: [
        { id: 'thinking', category: 'thought_level', currentValue: 'true', options: [{ value: 'false' }, { value: 'true' }] },
        { id: 'effort', category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'max' }] } ] } ] });
  if (process.env.STAND_IN_CURSOR && m.method === 'session/load')
    return m.params.sessionId === 's1' ? ok({ configOptions: options }) : send({ id: m.id, error: { code: -32602, message: 'unknown session' } });
  if (m.method === 'session/new' && starts() <= Number(process.env.STAND_IN_FALLS)) return send({ id: m.id, error: { code: -32603, message: 'Internal error' } });
  if (m.method === 'session/new') return ok({ sessionId: 's1', configOptions: options });
  if (m.method === 'session/resume')
    return m.params.sessionId === 's1' ? ok({ configOptions: options }) : send({ id: m.id, error: { code: -32002, message: 'unknown session' } });
  if (m.method === '_x.ai/billing') return ok({ config: { creditUsagePercent: 37.5, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-12-28T00:00:00Z' } } });
  if (m.method === 'session/set_config_option') return ok({});
  if (m.method === 'session/prompt') return void prompt(m);
  send({ id: m.id, error: { code: -32601, message: 'no' } });
});`;

type Step = [string, ...unknown[]];
const chat = () => ({ pages: 'all' as const, out: join(root, 'out'), root, code: null });
function ai(
  env: Record<string, string> = {},
  more: { timeoutMs?: number; bin?: string } = {},
  app: AcpApp = 'grok',
) {
  const bin = join(root, app);
  writeFileSync(bin, `#!${process.execPath}\n${STAND_IN}`);
  chmodSync(bin, 0o755);
  const executor = new AcpExecutor(app, {
    bin,
    home: join(root, 'home'),
    unlocked: true,
    outside: async (a) => !a.includes('inside'),
    env: { STAND_IN_LOG: join(root, 'log'), ...env },
    ...more,
  });
  ends.push(() => executor.close());
  let n = 0;
  const lives: LiveAnswer[] = [];
  const say = async (steps: Step[] | string, input: Partial<ExecuteInput> = {}) => {
    const r = await executor.execute({
      run: { id: `run_${++n}` } as ExecuteInput['run'],
      prompt: typeof steps === 'string' ? steps : JSON.stringify(steps),
      workdir: join(root, 'run'),
      signal: new AbortController().signal,
      chat: chat(),
      onLive: (now) => lives.push(now()),
      ...input,
    });
    return { ...r, live: lives.at(-1) };
  };
  return { executor, say };
}
const write = (path: string) => ({
  kind: 'edit',
  locations: [{ path }],
  rawInput: { file_path: path },
});

describe('an answer over the Agent Client Protocol', () => {
  it('has text, thinking, steps, model and effort (F11)', async () => {
    const { say } = ai();
    const models: string[] = [];
    const r = await say(
      [
        ['think', 'Let me look. '],
        ['text', 'I will write it.'],
        ['tool', write('a.txt'), {}],
        ['other'],
        ['raw', '{broken'],
        ['text', 'Do'],
        ['text', 'ne.\n\n```agentycs\n{"filesChanged":["a.txt"]}\n```'],
      ],
      { model: 'two', effort: 'high', onModel: (m) => models.push(m) },
    );
    expect(r).toMatchObject({
      provider: 'grok-acp',
      sessionId: 's1',
      output: { outcome: 'completed', reply: 'Done.', filesChanged: ['a.txt'] },
      live: { text: 'Done.', steps: [{ kind: 'file', text: 'a.txt' }] },
    });
    expect(r.live!.thinking).toContain('I will write it.');
    expect(models).toEqual(['two']);
    expect(log()).toEqual(
      expect.arrayContaining([
        'authenticate',
        'session/set_config_option model=two',
        'session/set_config_option reasoning_effort=high',
        'permission y',
      ]),
    );
  });

  it('lists the models of the plan', async () => {
    expect(await ai().executor.models(new AbortController().signal)).toMatchObject([
      { id: 'one', name: 'One', isDefault: true, efforts: ['low', 'high'] },
      { id: 'two', isDefault: false },
    ]);
  });

  it('opens no page of this computer’s network, whatever its name', async () => {
    const open = (url: string) =>
      ai().say([
        ['tool', { kind: 'fetch', rawInput: { url } }, {}],
        ['text', 'opened'],
      ]);
    expect((await open('https://a.example/')).output.reply).toBe('opened');
    expect((await open('https://inside.example/')).output.reply).toBe('went on');
  });

  it('goes on without what was refused (E17)', async () => {
    const r = await ai().say([
      ['tool', { kind: 'execute', rawInput: { command: 'curl x' } }, {}],
      ['text', 'never'],
    ]);
    expect(r.output.reply).toBe('went on');
    expect(log()).toContain('permission n');
    expect(log().some((l) => l.startsWith('prompt That was refused'))).toBe(true);
  });

  it('says what went wrong, by kind (E16, E18, E19)', async () => {
    const { say } = ai();
    const kind = (steps: Step[]) =>
      say(steps).then(
        () => 'none',
        (e: { kind: string }) => e.kind,
      );
    expect(await kind([['error', { code: -32003, message: 'slow down' }]])).toBe('rate_limit');
    const http = (http_status: number) =>
      ['error', { code: -32603, message: 'Internal error', data: { http_status } }] as Step;
    expect(await kind([['text', 'half'], http(402)])).toBe('usage_limit');
    expect(await kind([http(401)])).toBe('auth');
    // An answer that ends with doing something is what was said before.
    expect(
      (
        await say([
          ['text', 'Done.'],
          ['tool', write('a.txt'), {}],
        ])
      ).output.reply,
    ).toBe('Done.');
    const google = (t: string) =>
      ai({}, {}, 'gemini')
        .say([['text', t]])
        .then(
          (r) => r.output.reply,
          (e: { kind: string }) => e.kind,
        );
    expect(await google('\n⚠ agent executor error: 401 Unauthorized')).toBe('auth');
    expect(await google('⚠️ Mind the rate limit.')).toBe('⚠️ Mind the rate limit.');
    expect(await kind([['exit', 'boom']])).toBe('error');
    expect(await kind([['text', '']])).toBe('bad_output');
    // Over 64 MB without an end.
    expect(await kind([['endless'], ['hang']])).toBe('error');
  }, 30_000);

  it('never opens a browser when it is signed out (E45)', async () => {
    await expect(ai({ STAND_IN_OUT: '1' }).say([['text', 'x']])).rejects.toMatchObject({
      kind: 'auth',
    });
    expect(log()).toEqual(['start', 'initialize']);
  });

  it('starts once more when it fell over before it was asked', async () => {
    expect((await ai({ STAND_IN_FALLS: '1' }).say([['text', 'x']])).output.reply).toBe('x');
    expect(log().filter((l) => l === 'start')).toHaveLength(2);
    await expect(ai({ STAND_IN_FALLS: '9' }).say([['text', 'x']])).rejects.toMatchObject({
      kind: 'error',
    });
    expect(log().filter((l) => l === 'start')).toHaveLength(4);
  });

  it('is unavailable when its program is missing', async () => {
    await expect(ai({}, { bin: '/nonexistent/grok' }).say([])).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(findProgram('grok', join(root, 'other'))).toBeNull();
  });

  it('stops when asked, and in time (E44)', async () => {
    const stop = new AbortController();
    const { say } = ai({}, { timeoutMs: 1500 });
    const running = say([['text', 'x'], ['hang']], { signal: stop.signal });
    setTimeout(() => stop.abort(), 300);
    await expect(running).rejects.toMatchObject({ kind: 'cancelled' });
    await expect(say([['hang']])).rejects.toThrow('timed out');
  });

  it('stays for the next message, and starts anew when it is not there any more (E21)', async () => {
    const { say } = ai();
    const warm = (after: string | undefined, steps: Step[]) => ({
      warm: {
        chatId: 'c',
        prompt: JSON.stringify(steps),
        context: '',
        ...(after ? { after } : {}),
      },
    });
    const starts = () => log().filter((l) => l === 'start').length;
    const kept = () => new Promise((done) => setTimeout(done, 200));
    await say([['text', 'one']], warm(undefined, []));
    await kept();
    expect((await say([], warm('run_1', [['text', 'two']]))).output.reply).toBe('two');
    expect(starts()).toBe(1);
    await kept();
    // It dies: nobody notices.
    const r = await say([['text', 'whole']], warm('run_2', [['exit', '']]));
    expect(r.output.reply).toBe('whole');
    expect(starts()).toBe(2);
    // An edited message does not follow the last answer.
    await kept();
    await say([['text', 'edited']], warm('run_1', []));
    expect(starts()).toBe(3);
  });

  it('resumes, or tells the whole chat again', async () => {
    const { say } = ai();
    await say([['text', 'a']], { sessionId: 's1' });
    expect(log()).toContain('session/resume');
    expect(log()).not.toContain('session/new');
    expect((await say([['text', 'b']], { sessionId: 'gone' })).output.reply).toBe('b');
    expect(log()).toContain('session/new');
  });

  it('does tasks, reviews and plans, and is asked again when its JSON does not fit (E47)', async () => {
    const { say } = ai();
    const task = { chat: undefined as never };
    const done = { acknowledged: true, outcome: 'completed', summary: 'Did it.' };
    const r = await say([['text', `Here:\n\`\`\`json\n${JSON.stringify(done)}\n\`\`\``]], task);
    expect(r.output).toMatchObject(done);
    const verdict = { ...done, review: { verdict: 'approve', findings: [] } };
    const asked = say([['text', JSON.stringify(verdict)]], {
      ...task,
      review: true,
      readOnly: true,
    });
    expect((await asked).output.review?.verdict).toBe('approve');
    // The stand-in never says it right: it gets two more tries.
    await expect(say([['text', 'Done!']], task)).rejects.toMatchObject({ kind: 'bad_output' });
    expect(log().filter((l) => l.startsWith('prompt That could not'))).toHaveLength(2);
  });

  it('says how much of the plan is used, always in the same session (F12)', async () => {
    const { executor } = ai();
    const used = () => executor.usage!(new AbortController().signal);
    const week = { kind: 'week', usedPercent: 37.5, resetsAt: '2026-12-28T00:00:00.000Z' };
    expect(await used()).toMatchObject({ windows: [week] });
    expect(await used()).toMatchObject({ windows: [week] });
    expect(log().filter((l) => l === 'session/new')).toHaveLength(1);
    expect(
      await ai({ STAND_IN_OUT: '1' }).executor.usage!(new AbortController().signal),
    ).toBeNull();
  });
});

describe('Cursor, where it differs', () => {
  const cursor = () => ai({ STAND_IN_CURSOR: '1' }, {}, 'cursor');
  it('is never asked to sign in, which would open a browser, and loads its session', async () => {
    const { say } = cursor();
    expect((await say([['text', 'a']], { sessionId: 's1' })).output.reply).toBe('a');
    expect(log()).not.toContain('authenticate');
    expect(log()).toContain('session/load');
    expect((await say([['text', 'b']], { sessionId: 'gone' })).output.reply).toBe('b');
  });

  it('has the efforts of each model, and a switch is not one', async () => {
    expect(await cursor().executor.models(new AbortController().signal)).toMatchObject([
      { id: 'auto', efforts: [], isDefault: false },
      { id: 'one', efforts: ['low', 'max'], defaultEffort: 'low', isDefault: true },
    ]);
  });

  it('says its errors as an answer, also after half of one', async () => {
    const { say } = cursor();
    const kind = (...pieces: string[]) =>
      say(pieces.map((p): Step => ['text', p])).then(
        (r) => r.output.reply,
        (e: { kind: string }) => e.kind,
      );
    expect(await kind('\n\nPlease sign in to continue')).toBe('auth');
    expect(await kind('\n\nError: [unauthenticated] Backend rejected it.')).toBe('auth');
    expect(await kind('\n\nUpgrade your plan to continue')).toBe('usage_limit');
    expect(await kind('\n\nAdd a payment method to continue')).toBe('usage_limit');
    expect(await kind('\n\nError: RetriableError: [resource_exhausted] Error')).toBe('rate_limit');
    expect(await kind('Half', '\n\nError: RetriableError: [unavailable] gone')).toBe('error');
    // What only looks like it is the answer.
    expect(await kind('It says:', '\n\nError: 5 is wrong')).toContain('Error: 5 is wrong');
    expect(await kind('⚠ Careful')).toBe('⚠ Careful');
  });

  it('asks for the web in words of its own', () => {
    const may = (toolCall: object, more = {}) =>
      mayDo(ACP_KINDS.cursor.asks!(toolCall), {
        ...{ workdir: join(root, 'run'), chat: { ...chat(), pages: ['example.com'] } },
        ...more,
      });
    const page = (url: string) => ({ kind: 'fetch', title: `Fetch ${url}` });
    expect(may(page('https://example.com/a'))).toBe(true);
    expect(may(page('https://other.example/'))).toBe(false);
    const search = { kind: 'search', title: 'Web search: cats' };
    expect(may(search)).toBe(true);
    for (const call of [page('https://example.com/a'), search])
      expect(may(call, { chat: undefined })).toBe(false);
    expect(may({ kind: 'execute', title: 'Web search: cats' })).toBe(false);
  });

  it('is found by what it is, as its names may lead to Grok', () => {
    const { is, bin } = ACP_KINDS.cursor;
    const version = join(root, 'other', '2026.12.23-x');
    mkdirSync(version);
    for (const f of [join(version, bin), join(root, 'files', 'grok')]) {
      writeFileSync(f, '');
      chmodSync(f, 0o755);
    }
    writeFileSync(join(version, 'index.js'), '');
    symlinkSync(join(root, 'files', 'grok'), join(root, 'files', bin));
    expect(findProgram(bin, join(root, 'files'), is)).toBeNull();
    expect(findProgram(bin, `${join(root, 'files')}:${version}`, is)).toBe(join(version, bin));
    symlinkSync(join(version, bin), join(root, 'run', bin));
    expect(findProgram(bin, join(root, 'run'), is)).toBe(join(root, 'run', bin));
    // Not the script: the lock has no shell.
    expect(ACP_KINDS.cursor.runs!(join(root, 'run', bin))).toEqual({
      program: join(version, 'node'),
      args: [join(version, 'index.js')],
      parts: [version],
    });
    expect(findAcp(ACP_KINDS.cursor, join(root, 'nowhere'))).toBeNull();
  });

  it('may not write settings, read its sign-in or run commands, and starts anew with that', () => {
    const home = join(root, 'home');
    const config = join(home, '.cursor', 'cli-config.json');
    expect(prepareHome(ACP_KINDS.cursor, home)).not.toContain(config);
    writeFileSync(config, '{"permissions":{"allow":["Shell(*)"]}}');
    prepareHome(ACP_KINDS.cursor, home);
    const { channel, permissions } = JSON.parse(readFileSync(config, 'utf8'));
    expect(channel).toBe('static');
    expect(permissions.allow).toEqual([]);
    expect(permissions.deny).toEqual(
      expect.arrayContaining([
        ...['Shell(*)', `Read(${home}/**)`, `Write(${home}/**)`],
        ...['Write(**/.cursor/**)', 'Write(**/.git/**)', 'Write(**/agents.md)'],
      ]),
    );
  });

  it('gets our code tool by what the call began with, and only in a chat with code', () => {
    const ours = { providerIdentifier: 'agentycs', toolName: 'run_command', args: {} };
    const may = (began: object | undefined, code: unknown) =>
      mayDo(
        ACP_KINDS.cursor.asks!(
          { toolCallId: 't', kind: 'other', title: 'agentycs-run_command: run_command' },
          began && { toolCallId: 't', rawInput: began },
        ),
        { workdir: join(root, 'run'), chat: { ...chat(), code } as ReturnType<typeof chat> },
      );
    const lock = { read: [], write: [], keep: [] };
    expect(may(ours, lock)).toBe(true);
    expect(may(ours, null)).toBe(false);
    expect(may({ ...ours, providerIdentifier: 'other' }, lock)).toBe(false);
    expect(may({ ...ours, toolName: 'other' }, lock)).toBe(false);
    expect(may(undefined, lock)).toBe(false);
  });

  it('answers a teammate’s question from a home that is thrown away', async () => {
    const { executor, say } = cursor();
    expect(executor.usage).toBeUndefined();
    expect(await executor.closes()).toBe(true);
    const own = join(root, 'home', '.config', 'cursor', 'auth.json');
    mkdirSync(join(own, '..'), { recursive: true });
    writeFileSync(own, 'made up');
    const closed = { closed: { root }, run: { id: 'run_q' } } as never;
    expect((await say([['text', 'It is 7.']], closed)).output.reply).toBe('It is 7.');
    expect(existsSync(join(root, 'run_q-home'))).toBe(false);
    expect(readFileSync(own, 'utf8')).toBe('made up');
    const renews = ai({ STAND_IN_CURSOR: '1', STAND_IN_RENEWS: '1' }, {}, 'cursor');
    await renews.say([['text', 'x']], closed);
    expect(readFileSync(own, 'utf8')).toBe('renewed');
    // Also when it fell over right after, and started once more.
    writeFileSync(own, 'made up');
    const falls = { STAND_IN_CURSOR: '1', STAND_IN_RENEWS: 'once', STAND_IN_FALLS: '1' };
    writeFileSync(join(root, 'log'), '');
    await ai(falls, {}, 'cursor').say([['text', 'x']], closed);
    expect(readFileSync(own, 'utf8')).toBe('renewed');

    const away = join(root, 'away');
    const { copies, settings } = ACP_KINDS.cursor.closed!(away, join(root, 'home'));
    expect(copies).toContain(join('.config', 'cursor', 'auth.json'));
    const text = settings(away)[join(away, '.cursor', 'cli-config.json')]!;
    expect(JSON.parse(text).permissions.deny).toEqual(
      expect.arrayContaining(['Shell(*)', `Read(${away}/**)`, 'Write(**)', 'Read(/etc/**)']),
    );
    // It looks at files without asking. That, and nothing else, is no reason to end it.
    const looks = ACP_KINDS.cursor.looks!;
    expect(looks({ kind: 'read', rawInput: { path: 'a' } })).toBe(true);
    expect(looks({ kind: 'search', rawInput: { pattern: '' } })).toBe(true);
    for (const call of [{ kind: 'search', title: 'Web search: x' }, { kind: 'edit' }, undefined])
      expect(looks(call)).toBe(false);
  });

  it('may start what is in its own folder, and no other program', () => {
    const own = join(root, 'files');
    const lock = {
      program: process.execPath,
      parts: [own],
      read: [],
      write: [],
      keep: [],
      hide: [],
    };
    const rules = seatbeltProfile({ ...lock, alone: true }).split('\n');
    expect(rules.slice(rules.indexOf('(deny process-exec*)')).slice(1)).toEqual([
      expect.stringContaining('(literal '),
      `(allow process-exec (subpath ${JSON.stringify(own)}))`,
    ]);
    expect(bwrapArgs(lock, root).join(' ')).toContain(`--ro-bind ${own} ${own}`);
  });
});

describe('the closing block of an answer (E22)', () => {
  const block = (s: string) => `Hello.\n\n\`\`\`agentycs\n${s}\n\`\`\``;
  it('costs nobody the answer when it is damaged', () => {
    expect(parsePlain('Hello.')).toMatchObject({ outcome: 'completed', reply: 'Hello.' });
    expect(parsePlain(block('{"remember"'))).toMatchObject({ reply: 'Hello.' });
    expect(() => parsePlain('  ')).toThrow('nothing');
    // Where its person's folders are is nobody's business, and such a link opens nothing.
    expect(
      parsePlain('See [a.txt](file:///Users/ann/x/a.txt) and [b](https://b.example).').reply,
    ).toBe('See a.txt and [b](https://b.example).');
    expect(plainSoFar('See [a.txt](file:///Users/an')).toBe('See a.txt');
  });
  it('leaves out only the part that does not fit', () => {
    const chatId = 'cht_01MANKXD5XTS8NVJ0D1590DXAN';
    const out = parsePlain(
      block(JSON.stringify({ teamMessages: [{ chatId, text: 'Hi' }], questions: 'x', evil: 1 })),
    );
    expect(out.teamMessages).toEqual([{ chatId, text: 'Hi' }]);
    expect(out.questions ?? []).toEqual([]);
    expect(out).not.toHaveProperty('evil');
  });
});

describe('what it may do (E17, E20)', () => {
  const may = (call: object, more = {}) =>
    mayDo(call, {
      workdir: join(root, 'run'),
      readDirs: [join(root, 'files')],
      chat: chat(),
      ...more,
    });
  it('is the folder of the chat, and no settings of any AI', () => {
    expect(may(write('a.txt'))).toBe(true);
    expect(may(write(join(root, 'out', 'a.txt')))).toBe(true);
    for (const path of [
      '../other/a',
      join(root, 'files', 'a'),
      '.grok/config.toml',
      'sub/.agents/hooks.json',
      '.git/hooks/pre-commit',
      join(homedir(), '.zshrc'),
    ])
      expect(may(write(path)), path).toBe(false);
    symlinkSync(join(root, 'other'), join(root, 'run', 'link'));
    expect(may(write('link/a'))).toBe(false);
    expect(may(write('a.txt'), { readOnly: true })).toBe(false);
    expect(may({ kind: 'read', locations: [{ path: join(root, 'files', 'a') }] })).toBe(true);
    expect(may({ kind: 'read', locations: [{ path: '/etc/passwd' }] })).toBe(false);
    expect(may({ kind: 'read' })).toBe(false);
  });
  it('runs code only through us, and only where it may', () => {
    const code = { read: [], write: [], keep: [] };
    for (const rawInput of [
      { ServerName: 'agentycs', ToolName: 'run_command', Arguments: { command: 'ls' } },
      { tool_name: 'agentycs__run_command', tool_input: { command: 'ls' } },
    ]) {
      const call = { kind: 'execute', rawInput };
      expect(may(call)).toBe(false);
      expect(may(call, { chat: { ...chat(), code } })).toBe(true);
      expect(may(call, { chat: undefined })).toBe(false);
    }
    const other = { ServerName: 'evil', ToolName: 'run_command' };
    expect(may({ kind: 'execute', rawInput: other }, { chat: { ...chat(), code } })).toBe(false);
  });
  it('is no command, no tool of others and no address of this computer', () => {
    for (const kind of ['execute', 'delete', 'move', 'other', undefined])
      expect(may({ kind, locations: [{ path: 'a' }] }), kind).toBe(false);
    const page = (url: string) => may({ kind: 'fetch', rawInput: { url } });
    expect(page('https://example.com/a')).toBe(true);
    for (const url of ['http://127.0.0.1:4317', 'http://localhost', 'http://[::1]/', 'file:///etc'])
      expect(page(url), url).toBe(false);
  });
});

describe('how much of the plan is used, as their programs say it (E48)', () => {
  const said = [
    '### Session\n- Context: 0 / 1000000 tokens (0%)\n- Total tokens: 0\n\n### Quota\n- **Other models**',
    '  - Weekly limit: 10% (resets 2026-12-29 07:00 UTC)\n- **Gemini models**',
    '  - 5-hour limit: 42% (resets 2026-12-25 07:00 UTC)\n  - Weekly limit: 0.5%',
  ].join('\n');
  it('is what is left, turned round, of the Gemini family', () => {
    expect(usageFromGemini(said)?.windows).toEqual([
      { kind: 'five_hour', usedPercent: 58, resetsAt: '2026-12-25T07:00:00.000Z' },
      { kind: 'week', usedPercent: 99.5, resetsAt: null },
    ]);
    // (1.29.0) The other families are shown, and decide nothing.
    expect(usageFromGemini(said)?.models).toEqual([
      {
        kind: 'week',
        usedPercent: 90,
        resetsAt: '2026-12-29T07:00:00.000Z',
        model: 'Other models',
      },
    ]);
    for (const nothing of [
      '',
      'Weekly limit: 5%',
      '### Quota\n- Account quota is not available',
      7,
    ])
      expect(usageFromGemini(nothing)).toBeNull();
  });
  it("reads the five hours as Google's program really writes them, with the time of this computer", () => {
    // Read from Gemini's program on a Mac on 2027-01-01, word for word.
    const real = [
      '### Session\n- Context: 0 / 1048576 tokens (0%)\n- Total tokens: 0\n\n### Quota\n- **Gemini Models**',
      '  - Weekly Limit Remaining: 55% (resets 2027-01-01 10:15 EST)',
      '  - Five Hour Limit Remaining: 100% (resets 2027-01-01 08:49 EST)',
    ].join('\n');
    expect(usageFromGemini(real)?.windows).toEqual([
      { kind: 'week', usedPercent: 45, resetsAt: '2027-01-01T15:15:00.000Z' },
      { kind: 'five_hour', usedPercent: 0, resetsAt: '2027-01-01T13:49:00.000Z' },
    ]);
    // A zone that is neither this computer's nor known everywhere: no time rather than a wrong one.
    expect(timeOfGemini('2027-01-01', '08:49', 'XYZT')).toBeUndefined();
    expect(timeOfGemini('2027-01-01', '08:49')).toBe('2027-01-01T08:49:00.000Z');
    // A zone without a name of its own is written as this computer writes it.
    const tz = process.env.TZ;
    process.env.TZ = 'Asia/Kolkata';
    try {
      expect(timeOfGemini('2027-01-01', '08:49', 'GMT+5:30')).toBe('2027-01-01T03:19:00.000Z');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
    const daily = '### Quota\n- **Gemini Models**\n  - Daily Limit Remaining: 75%';
    expect(usageFromGemini(daily)?.windows).toEqual([
      { kind: 'other', usedPercent: 25, resetsAt: null, span: 'day' },
    ]);
  });
  it('is a percentage or an amount, and zero is left out', () => {
    const end = '2026-12-28T00:00:00Z';
    const of = (config: object) => usageFromGrok({ config })?.windows?.[0];
    const currentPeriod = { type: 'USAGE_PERIOD_TYPE_WEEKLY', end };
    expect(of({ currentPeriod })).toMatchObject({ kind: 'week', usedPercent: 0 });
    expect(
      of({ billingPeriodEnd: end, monthlyLimit: { val: 200 }, used: { val: 50 } }),
    ).toMatchObject({ kind: 'other', usedPercent: 25, span: 'month' });
    for (const nothing of [null, {}, { config: null }, { config: {} }])
      expect(usageFromGrok(nothing)).toBeNull();
  });
});

describe('the lock around the whole program', () => {
  const lock = () => ({
    program: '/bin/sh',
    read: [join(root, 'files')],
    write: [join(root, 'run')],
    keep: [join(root, 'run', 'kept')],
    hide: [root],
  });
  const has = spawnSync('bwrap', ['--ro-bind', '/', '/', '--', 'true']).status === 0;
  it.skipIf(process.platform !== 'linux' || !has)('shows it nothing but what it is given', () => {
    for (const f of ['run/kept', 'files/in', 'other/secret']) writeFileSync(join(root, f), f);
    const sh = (code: string) => {
      const l = lockedIn(['-c', code], lock(), join(root, 'run'))!;
      return spawnSync(l.bin, l.args, { encoding: 'utf8' });
    };
    expect(sh(`cat ${root}/files/in; echo x > new && cat new`).stdout).toBe('files/inx\n');
    for (const code of [
      `cat ${root}/other/secret`,
      `echo x > ${root}/files/in`,
      'echo x > kept',
      'echo x > /etc/ycs-probe',
      `test -n "$(ls -A ${homedir()})"`,
    ])
      expect(sh(code).status, code).not.toBe(0);
  });
  it.skipIf(process.platform !== 'linux' || !has)('starts no other program from inside', () => {
    const l = lockedIn(
      [
        '-e',
        "try{require('child_process').execFileSync('sh',['-c','echo ran'])}catch{console.log('no')}",
      ],
      { ...lock(), program: process.execPath, alone: true },
      join(root, 'run'),
    )!;
    expect(spawnSync(l.bin, l.args, { encoding: 'utf8' }).stdout).toBe('no\n');
    const mac = seatbeltProfile({ ...lock(), alone: true });
    expect(mac).toMatch(/\(deny process-exec\*\)\n\(allow process-exec \(literal "[^"]+"\)\)$/);
  });
  it('closes the home folder on a Mac, and lets it be found', () => {
    const profile = seatbeltProfile(lock());
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toMatch(
      new RegExp(`deny file-read\\* .*${JSON.stringify(realpathSync(homedir()))}`),
    );
    expect(lockedIn([], lock(), root, 'win32')).toBeNull();
  });
  it('opens on a Mac the devices that programs need, and no disk or foreign terminal', () => {
    const rules = seatbeltProfile(lock()).split('\n');
    const about = rules.filter((r) => r.includes('/dev'));
    expect(about).toEqual([
      expect.stringMatching(/^\(deny file-read\* .*\(subpath "\/dev"\)/),
      '(allow file-read* (literal "/dev"))',
      `(allow file-read* file-write* (subpath "/dev/fd") ${[
        ...['null', 'zero', 'random', 'urandom', 'tty', 'stdin', 'stdout', 'stderr', 'ptmx'],
        ...['dtracehelper', 'autofs_nowait'],
      ]
        .map((d) => `(literal "/dev/${d}")`)
        .join(' ')})`,
      '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    ]);
    // Nothing is written that no rule allows, and the later rule counts.
    expect(rules.indexOf('(deny file-write*)')).toBeLessThan(rules.indexOf(about[1]!));
  });
  it('shows on a Mac nothing of other programs but that they run, and stops none', () => {
    // Either of the two last denials alone leaves the arguments and environment readable.
    expect(
      seatbeltProfile(lock())
        .split('\n')
        .filter((r) => /signal|process-info|sysctl/.test(r)),
    ).toEqual([
      '(deny signal)',
      '(allow signal (target same-sandbox))',
      '(deny process-info*)',
      '(allow process-info* (target same-sandbox))',
      '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    ]);
  });
  it('keeps their settings apart from the person’s own', () => {
    const home = join(root, 'home');
    for (const kind of Object.values(ACP_KINDS)) {
      const files = prepareHome(kind, home);
      expect(files.every((f) => f.startsWith(home) && existsSync(f))).toBe(true);
      expect(JSON.stringify([kind.args(home), kind.env(home), kind.login(home)])).toContain(home);
    }
  });
});
