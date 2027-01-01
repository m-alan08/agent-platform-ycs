/**
 * The mirror (1.19.0) for Gemini and Grok: an answer of their own programs with their person's setup.
 * With a stand-in that says what the real ones say, and with the real ones before a stand-in for
 * their models when TEST_AGY_BIN and TEST_GROK_BIN name them. No account in either case.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSetup, AskAnswer, ChatPart, PartOf } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import {
  AcpExecutor,
  type AcpExecutorOptions,
  OwnAcp,
  type OwnAcpApp,
  type OwnAcpOptions,
  type OwnInput,
  OwnTools,
  PartBook,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { grokBegins } from '../packages/client/src/runtime/own/acp';
import { hunksOf } from '../packages/client/src/runtime/own/acp-parts';
import { startServer } from '../packages/backend/test/helpers';
import { scriptedModelApi, use } from './setup/scripted-model-api';

const STAND_IN = fileURLToPath(new URL('./setup/scripted-acp.mjs', import.meta.url));
const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-own-acp-'));
  ends.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
};
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
async function until<T>(look: () => T | undefined | false | Promise<T | undefined | false>) {
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    const v = await look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('it did not happen');
}
const of = <K extends ChatPart['kind']>(parts: ChatPart[], kind: K) =>
  parts.filter((p): p is PartOf<K> => p.kind === kind);

type Step = [what: string, ...with: unknown[]];
type Logged = {
  method?: string;
  params: Record<string, unknown>;
  reply?: unknown;
  start?: string[];
};

/** The program, and what it is asked and says. */
function program(app: OwnAcpApp, opts: (root: string) => OwnAcpOptions) {
  const root = folder();
  const workdir = join(root, 'work');
  mkdirSync(workdir);
  const own = new OwnAcp(app, opts(root));
  ends.push(() => own.close());
  let last: { session?: string } = {};
  const setups: AgentSetup[] = [];
  const models: string[] = [];
  const say = (prompt: string, more: Partial<OwnInput> = {}) => {
    const stop = new AbortController();
    const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
    const all = new Map<string, ChatPart>();
    const set = book.set.bind(book);
    book.set = (p) => {
      set(p);
      all.set(p.id, book.get(p.id)!);
    };
    const parts = () => [...all.keys()].map((id) => book.get(id)!);
    let mode: (m: string) => void = () => {};
    const done = own
      .answer({
        ...{
          chatId: 'c',
          prompt,
          whole: prompt.startsWith('/') ? prompt : `whole: ${prompt}`,
          workdir,
          book,
          about: '',
        },
        ...(last.session ? { session: last.session, stays: true } : { stays: false }),
        ...{ readDirs: [], unasked: false, trusted: true, scratch: join(root, 'scratch') },
        tools: { url: 'http://127.0.0.1:9/mcp', key: 'KEY' },
        onMode: (f) => (mode = f),
        signal: stop.signal,
        onSession: () => {},
        onUsage: () => {},
        onModel: (m) => models.push(m),
        onSetup: (s) => setups.push(s),
        ...more,
      })
      .then((r) => (last = r))
      .finally(() => book.end());
    done.catch(() => {});
    return {
      ...{ done, parts, stop: () => stop.abort(), mode: (m: string) => mode(m) },
      ask: () => until(() => of(parts(), 'ask').find((p) => p.state === 'open')),
      answer: (askId: string, answer: AskAnswer) =>
        book.answer({ n: 1, kind: 'answer', askId, answer }),
    };
  };
  return { root, workdir, own, setups, models, say, forget: () => (last = {}) };
}

/** With the stand-in: one list of steps for each prompt. */
function scripted(app: OwnAcpApp, turns: Step[][], settings: object = {}) {
  const x = program(app, (root) => {
    writeFileSync(join(root, 'turns'), JSON.stringify(turns));
    writeFileSync(join(root, 'settings'), JSON.stringify(settings));
    return {
      bin: process.execPath,
      script: STAND_IN,
      env: { ACP_DIR: root, ACP_APP: app, HOME: root },
    };
  });
  const log = () =>
    readFileSync(join(x.root, 'log'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Logged & { env?: Record<string, string> });
  return {
    ...x,
    log,
    calls: (method: string) =>
      log()
        .filter((l) => l.method === method)
        .map((l) => l.params),
    starts: () => log().filter((l) => l.start).length,
    replies: () => log().flatMap((l) => ('reply' in l ? [l.reply] : [])),
    said: () =>
      log()
        .filter((l) => l.method === 'session/prompt')
        .map((l) => (l.params.prompt as Array<{ text: string }>)[0]!.text),
  };
}

const chunk = (kind: 'message' | 'thought', text: string, messageId?: string): Step => [
  'update',
  {
    ...{ sessionUpdate: `agent_${kind}_chunk`, content: { type: 'text', text } },
    ...(messageId ? { messageId } : {}),
  },
];
const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];
/** As agy says a tool: everything, each time. */
const agy = (id: string, name: string, kind: string, rawInput: object, more: object): Step => [
  'update',
  {
    ...{ sessionUpdate: 'tool_call_update', toolCallId: id, name, kind, rawInput },
    ...{ title: `Run ${name}`, ...more },
  },
];
/** As Grok does: its name first, a title later, then only what changed. */
const grok = (id: string, more: object, name?: string): Step => [
  'update',
  {
    ...{ sessionUpdate: name ? 'tool_call' : 'tool_call_update', toolCallId: id },
    ...(name ? { title: name, _meta: { 'x.ai/tool': { name } } } : {}),
    ...more,
  },
];
const AGY_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];
const GROK_OPTIONS = [
  { optionId: 'always-allow', name: 'always allow', kind: 'allow_always' },
  { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' },
  {
    optionId: 'reject-once',
    name: 'No, and tell Grok what to do differently',
    kind: 'reject_once',
  },
];

describe('changes of a text', () => {
  it('are hunks with their places, and few unchanged lines around them', () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
    const after = before.map((l) => (l === 'l5' ? 'five' : l)).filter((l) => l !== 'l25');
    expect(hunksOf(before.join('\n'), after.join('\n'))).toEqual([
      '@@ -2,7 +2,7 @@',
      ...[' l2', ' l3', ' l4', '-l5', '+five', ' l6', ' l7', ' l8'],
      '@@ -22,7 +22,6 @@',
      ...[' l22', ' l23', ' l24', '-l25', ' l26', ' l27', ' l28'],
    ]);
    expect(hunksOf('', 'a\nb\n')).toEqual(['@@ -0,0 +1,2 @@', '+a', '+b']);
    expect(hunksOf('two', 'three', 7, 7)).toEqual(['@@ -7,1 +7,1 @@', '-two', '+three']);
    expect(hunksOf('a\n', 'a\n')).toEqual([]);
  });
});

describe('Gemini’s own program', () => {
  it('shows what it thinks, says and does, and asks its person', async () => {
    const run = { CommandLine: 'echo hi', toolSummary: 'Say hi' };
    const edit = { Path: '/w/e.txt', Edits: [{ Target: 'two', Replacement: 'three' }] };
    const mcp = { ServerName: 'agentycs', ToolName: 'remember', Arguments: { text: 'x' } };
    const steps = {
      steps: [
        { title: 'Look', status: 'done' },
        { title: 'Do', status: 'pending' },
      ],
    };
    const x = scripted('gemini', [
      [
        chunk('thought', 'I ', 'step-1'),
        chunk('thought', 'think.', 'step-1'),
        chunk('message', '\n\nI run ', 'step-1'),
        chunk('message', 'it.', 'step-1'),
        agy('u', 'update_steps', 'other', steps, { status: 'completed' }),
        agy('t1', 'run_command', 'execute', run, { status: 'pending' }),
        [
          'ask',
          'session/request_permission',
          {
            toolCall: { toolCallId: 't1', name: 'run_command', rawInput: run },
            options: AGY_OPTIONS,
          },
        ],
        agy('t1', 'run_command', 'execute', run, {
          status: 'completed',
          rawOutput: { output: 'x', exit_code: 0 },
          content: text('Command exited with code 0.\n\nCommand output:\nhi\r\n'),
        }),
        agy('t2', 'edit_file', 'edit', edit, {
          ...{ status: 'completed', locations: [{ path: '/w/e.txt' }], rawOutput: {} },
          content: [
            { type: 'diff', path: '/w/e.txt', oldText: 'one\ntwo\n', newText: 'one\nthree\n' },
          ],
        }),
        [
          'ask',
          'session/request_permission',
          {
            toolCall: { toolCallId: 't3', name: 'call_mcp_tool', rawInput: mcp },
            options: AGY_OPTIONS,
          },
        ],
        agy('t3', 'call_mcp_tool', 'execute', mcp, {
          ...{ status: 'completed', rawOutput: 'Remembered.', content: text('Remembered.') },
        }),
        ['update', { sessionUpdate: 'usage_update', used: 1, size: 2 }],
        ['update', { sessionUpdate: 'something_new', x: 1 }],
        chunk('message', 'Done.', 'step-9'),
      ],
    ]);
    const a = x.say('Go', {
      about: 'Likes blue.',
      readDirs: ['/files'],
      model: 'two',
      effort: 'low',
    });
    const ask = await a.ask();
    expect(ask).toMatchObject({
      ...{ about: 'tool', title: 'Run this command?', detail: 'echo hi' },
      options: [
        { id: 'allow', label: 'Allow', kind: 'yes' },
        { id: 'deny', label: 'Deny', kind: 'no' },
      ],
    });
    a.answer(ask.id, { option: 'allow' });
    expect(await a.done).toEqual({ provider: 'gemini-own', session: 'ses-1' });
    expect(a.parts().map(({ at: _at, ...p }) => p)).toEqual([
      expect.objectContaining({ kind: 'thinking', text: 'I think.', seconds: 0 }),
      expect.objectContaining({ kind: 'text', text: 'I run it.' }),
      {
        ...{ id: 'todo', kind: 'todo' },
        items: [
          { text: 'Look', state: 'done' },
          { text: 'Do', state: 'open' },
        ],
      },
      expect.objectContaining({
        ...{ id: 't1', act: 'code', title: 'Say hi', input: 'echo hi', output: 'hi\n' },
        state: 'done',
      }),
      expect.objectContaining({ kind: 'ask', state: 'answered' }),
      expect.objectContaining({
        ...{ id: 't2', act: 'file', title: '/w/e.txt', state: 'done' },
        files: [
          { path: '/w/e.txt', diff: '@@ -1,2 +1,2 @@\n one\n-two\n+three', added: 1, removed: 1 },
        ],
      }),
      expect.objectContaining({ title: 'agentycs: remember', output: 'Remembered.' }),
      expect.objectContaining({ kind: 'notice', level: 'detail', text: 'something_new' }),
      expect.objectContaining({ kind: 'text', text: 'Done.' }),
    ]);
    expect(x.calls('session/new')[0]).toMatchObject({
      cwd: x.workdir,
      mcpServers: [
        {
          ...{ type: 'http', name: 'agentycs', url: 'http://127.0.0.1:9/mcp' },
          headers: [{ name: 'Authorization', value: 'Bearer KEY' }],
        },
      ],
      additionalDirectories: ['/files'],
      _meta: { antigravity: { systemPrompt: { append: 'Likes blue.' } } },
    });
    expect(x.calls('session/set_config_option').map((c) => c.value)).toEqual(['two', 'low']);
    expect(x.models).toEqual(['two']);
    expect(x.said()).toEqual(['whole: Go']);
    expect(x.setups.at(-1)).toMatchObject({
      own: true,
      mode: 'auto',
      modes: [
        { id: 'default' },
        { id: 'accept-edits' },
        { id: 'plan' },
        { id: 'auto', unasked: true },
      ],
      commands: [{ name: 'compact' }, { name: 'greet', hint: 'Says hello', input: 'whom' }],
    });
  });

  it('brings its questions and those of connectors back in their own words', async () => {
    const q = (title: string) => ({
      title,
      oneOf: [
        { const: '1', title: 'a' },
        { const: '2', title: 'b' },
      ],
    });
    const agyForm = {
      mode: 'form',
      message: 'The agent has 2 questions.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: { type: 'string', ...q('Which?') },
          q1_other: { type: 'string', title: 'Other' },
          q2: { type: 'array', title: 'Many?', items: { anyOf: q('').oneOf } },
          q2_other: { type: 'string', title: 'Other' },
        },
      },
    };
    const connector = {
      mode: 'form',
      message: 'Where to?',
      requestedSchema: {
        properties: {
          city: { type: 'string', enum: ['Rome', 'Oslo'] },
          days: { type: 'integer' },
          rail: { type: 'boolean' },
          name: { type: 'string' },
        },
        required: ['city'],
      },
    };
    const x = scripted('gemini', [
      [
        ['ask', 'elicitation/create', agyForm],
        ['ask', 'elicitation/create', agyForm],
        ['ask', 'elicitation/create', connector],
        ['ask', 'elicitation/create', { mode: 'url', message: 'Sign in', url: 'https://a.test/x' }],
        ['ask', 'something/else', {}],
        ['say', 'Done.'],
      ],
    ]);
    const a = x.say('Go');
    const one = await a.ask();
    expect(one).toMatchObject({
      ...{ about: 'choice', title: 'A few questions' },
      questions: [
        { id: 'f0', text: 'Which?', other: true, choices: [{ id: '1', label: 'a' }, { id: '2' }] },
        { id: 'f1', text: 'Many?', many: true, other: true },
      ],
    });
    a.answer(one.id, { answers: { f0: ['2'], f1: ['1', 'my own'] } });
    const two = await a.ask();
    a.answer(two.id, { answers: {} });
    const three = await a.ask();
    expect(three).toMatchObject({ about: 'form', title: 'Where to?' });
    expect(three.questions!.map((f) => [f.type, f.optional])).toEqual([
      [undefined, undefined],
      ['number', true],
      ['yes_no', true],
      ['text', true],
    ]);
    a.answer(three.id, { option: 'yes', answers: { f0: ['Oslo'], f1: ['3'], f2: ['no'] } });
    const four = await a.ask();
    expect(four).toMatchObject({ detail: 'https://a.test/x' });
    a.answer(four.id, { option: 'no' });
    await a.done;
    expect(x.replies()).toEqual([
      { action: 'accept', content: { q1: '2', q2: ['1'], q2_other: 'my own' } },
      { action: 'decline' },
      { action: 'accept', content: { city: 'Oslo', days: 3, rail: false } },
      { action: 'decline' },
      { error: { code: -32601, message: 'Not possible here' } },
    ]);
  });

  it('shows what was refused, and tells it what the person wants instead', async () => {
    const run = { CommandLine: 'rm x' };
    const x = scripted('gemini', [
      [
        agy('t1', 'run_command', 'execute', run, { status: 'pending' }),
        [
          'ask',
          'session/request_permission',
          { toolCall: { toolCallId: 't1' }, options: AGY_OPTIONS },
        ],
        agy('t1', 'run_command', 'execute', run, { status: 'failed', rawOutput: 'denied' }),
      ],
      [['say', 'Moved it.']],
    ]);
    const a = x.say('Go');
    a.answer((await a.ask()).id, { option: 'deny', note: 'Move it' });
    await a.done;
    expect(of(a.parts(), 'tool')[0]).toMatchObject({ state: 'denied', title: 'rm x' });
    expect(of(a.parts(), 'text')[0]).toMatchObject({ text: 'Moved it.' });
    expect(of(a.parts(), 'notice')).toEqual([]);
    expect(x.said()).toEqual(['whole: Go', 'Move it']);
  });

  it('is held back when it would ask nothing, unless that is allowed here', async () => {
    const x = scripted('gemini', [], { mode: 'auto' });
    await x.say('One').done;
    expect(x.calls('session/set_mode').map((c) => c.modeId)).toEqual(['default']);
    await x.say('Two', { mode: 'plan' }).done;
    await x.say('Three', { mode: 'auto' }).done;
    await x.say('Four', { mode: 'auto', unasked: true }).done;
    expect(x.calls('session/set_mode').map((c) => c.modeId)).toEqual([
      'default',
      'plan',
      'default',
    ]);

    // Its own setting overrules every mode, so it is not even started.
    put(
      join(x.root, '.gemini/antigravity-cli/settings.json'),
      '{"toolPermission":"always-proceed"}',
    );
    const starts = x.starts();
    await expect(x.say('Five').done).rejects.toMatchObject({ kind: 'forbidden' });
    expect(x.starts()).toBe(starts);
    await x.say('Six', { unasked: true }).done;
    const setup = await x.own.setup(new AbortController().signal);
    expect(setup!.modes.every((m) => m.unasked)).toBe(true);
  });

  it('begins in the mode in which its person’s own program begins', async () => {
    const x = scripted('gemini', []);
    const file = join(x.root, '.gemini/antigravity-cli/settings.json');
    const begun = async (more: Partial<OwnInput>) => {
      const before = existsSync(join(x.root, 'log')) ? x.calls('session/set_mode').length : 0;
      x.forget();
      await x.say('Go', more).done;
      return x
        .calls('session/set_mode')
        .slice(before)
        .map((c) => c.modeId);
    };
    // Nothing set: agy itself begins with "auto", but says "default" over the protocol.
    expect(await begun({ unasked: true })).toEqual(['auto']);
    expect(x.setups.at(-1)!.mode).toBe('auto');
    expect(await begun({ unasked: false })).toEqual([]);
    expect(await begun({ unasked: true, mode: 'default' })).toEqual([]);
    put(file, '{"agentMode":""}');
    expect(await begun({ unasked: true })).toEqual([]);
    expect(x.setups.at(-1)!.mode).toBe('default');
    put(file, '{"agentMode":"accept-edits"}');
    expect(await begun({ unasked: false })).toEqual(['accept-edits']);
    // Also when it goes on in a new program, which says "default" again.
    await x.say('More', { stays: false }).done;
    expect(x.calls('session/set_mode').at(-1)!.modeId).toBe('accept-edits');
    expect(x.calls('session/resume')).toHaveLength(1);
  });

  it('does not tell the mode of one chat as that of all', async () => {
    const x = scripted('gemini', [], { mode: 'plan' });
    await x.say('Go', { mode: 'plan' }).done;
    expect(x.setups.at(-1)!.mode).toBe('auto');
  });

  it('goes on asking where "auto" is not to be had', async () => {
    const x = scripted('gemini', [], { modes: ['default', 'accept-edits', 'plan'] });
    await x.say('Go', { unasked: true }).done;
    expect(x.calls('session/set_mode')).toEqual([]);
    const y = scripted('gemini', [], { refuses: 'auto' });
    const quiet = y.say('Go', { unasked: true });
    await quiet.done;
    expect(of(quiet.parts(), 'notice')).toEqual([]);
    const chosen = y.say('Go', { unasked: true, mode: 'auto' });
    await chosen.done;
    expect(of(chosen.parts(), 'notice')[0]!.text).toContain('It stays in its mode');
    // One that asks more has to hold.
    const z = scripted('gemini', [], { refuses: 'plan' });
    await expect(z.say('Go', { mode: 'plan' }).done).rejects.toMatchObject({ kind: 'error' });
  });

  it('says so when a chosen mode is held back', async () => {
    const x = scripted('gemini', []);
    const a = x.say('Go', { mode: 'auto' });
    await a.done;
    expect(of(a.parts(), 'notice').map((p) => p.text)).toEqual([
      'This answer asks first: the chosen mode is not allowed for it.',
    ]);
  });

  it('starts nothing that a repository brings before that is allowed', async () => {
    const x = scripted('gemini', []);
    put(join(x.workdir, '.agents/hooks.json'), '{}');
    await expect(x.say('Go', { trusted: false }).done).rejects.toMatchObject({
      kind: 'forbidden',
      message: expect.stringContaining('.agents/hooks.json') as string,
    });
    expect(existsSync(join(x.root, 'log'))).toBe(false);
    await x.say('Go').done;
  });

  it('tells an error from an answer', async () => {
    const x = scripted('gemini', [
      [chunk('message', '⚠ You have reached your quota.', 'step-1')],
      [['error', { code: -32000, message: 'Authentication required' }]],
      [['exit', 'It broke']],
      [chunk('message', 'Half', 'step-1'), ['end', 'max_tokens']],
    ]);
    const one = x.say('Go');
    await expect(one.done).rejects.toMatchObject({ kind: 'usage_limit' });
    expect(one.parts()).toEqual([]);
    await expect(x.say('Go').done).rejects.toMatchObject({ kind: 'auth' });
    await expect(x.say('Go').done).rejects.toMatchObject({ kind: 'error', message: 'It broke' });
    const four = x.say('Go');
    await four.done;
    expect(of(four.parts(), 'notice')[0]!.text).toContain('longest answer');
    await expect(x.say('Go', { model: 'three' }).done).rejects.toMatchObject({ model: 'unknown' });
  });

  it('puts what a helper does under it', async () => {
    const x = scripted('gemini', [
      [
        agy(
          'h',
          'invoke_subagent',
          'other',
          { Role: 'Finder', Prompt: 'Find' },
          { status: 'completed' },
        ),
        agy('c1:t', 'run_command', 'execute', { CommandLine: 'ls' }, { status: 'completed' }),
        ['say', 'Done.'],
      ],
    ]);
    const a = x.say('Go');
    await a.done;
    expect(of(a.parts(), 'tool')).toMatchObject([
      { id: 'h', act: 'helper', title: 'Finder', input: 'Find' },
      { id: 'c1:t', parent: 'h' },
    ]);
  });
});

describe('Grok’s own program', () => {
  it('shows what it does the way it says it, bit by bit', async () => {
    const bash = { variant: 'Bash', command: 'echo hi', description: 'Say hi' };
    const out = (t: string, exit_code = 0) => ({
      content: text(t),
      rawOutput: { type: 'Bash', exit_code },
    });
    const entries = [
      { content: 'Look', status: 'completed' },
      { content: 'Do', status: 'in_progress' },
    ];
    const plan: Step = [
      'update',
      { sessionUpdate: 'plan', entries },
      { _meta: { eventId: 'e-1' } },
    ];
    const mcp = { variant: 'UseTool', tool_name: 'agentycs__remember', tool_input: { text: 'x' } };
    const x = scripted('grok', [
      [
        chunk('message', 'I run it.'),
        [
          'notify',
          '_x.ai/session_notification',
          { update: { sessionUpdate: 'tool_call_delta_chunk' } },
        ],
        ['notify', '_x.ai/mcp/server_status', { name: 'a' }],
        ['notify', '_x.ai/brand_new', { a: 1 }],
        grok('c1', { rawInput: { command: 'echo hi' } }, 'run_terminal_command'),
        // What it will do, where later the output stands.
        grok('c1', {
          kind: 'execute',
          title: 'Execute `echo hi`',
          content: text('Say hi'),
          rawInput: bash,
        }),
        grok('c1', { status: 'in_progress', ...out('h') }),
        grok('c1', { status: 'completed', ...out('hi\n') }),
        grok(
          'c2',
          { kind: 'execute', rawInput: { ...bash, command: 'false' } },
          'run_terminal_command',
        ),
        grok('c2', { status: 'completed', ...out('', 1) }),
        grok(
          'c3',
          { kind: 'edit', rawInput: { variant: 'SearchReplace', file_path: '/w/e' } },
          'search_replace',
        ),
        grok('c3', {
          status: 'completed',
          content: [
            {
              ...{ type: 'diff', path: '/w/e', oldText: 'two', newText: 'three' },
              _meta: {
                details: [{ old_string: 'two', old_line: 2, new_string: 'three', new_line: 2 }],
              },
            },
          ],
        }),
        [
          'ask',
          'session/request_permission',
          { toolCall: { toolCallId: 'c4', rawInput: mcp }, options: GROK_OPTIONS },
        ],
        grok('c4', { rawInput: mcp }, 'use_tool'),
        grok('c4', {
          status: 'completed',
          rawOutput: { type: 'MCP', output: { OkayOutput: 'Remembered.' } },
        }),
        grok('c5', { rawInput: { variant: 'TodoWrite' }, status: 'completed' }, 'todo_write'),
        plan,
        chunk('message', 'Done.'),
      ],
      [chunk('message', 'Again.'), plan],
    ]);
    const a = x.say('Go', { about: 'Likes blue.' });
    await a.done;
    expect(of(a.parts(), 'text').map((p) => p.text)).toEqual(['I run it.', 'Done.']);
    expect(of(a.parts(), 'tool')).toMatchObject([
      {
        ...{ id: 'c1', name: 'run_terminal_command', title: 'Say hi' },
        output: 'hi\n',
        state: 'done',
      },
      { id: 'c2', state: 'failed' },
      { id: 'c3', title: '/w/e', files: [{ diff: '@@ -2,1 +2,1 @@\n-two\n+three' }] },
      { id: 'c4', title: 'agentycs: remember', output: 'Remembered.' },
    ]);
    expect(of(a.parts(), 'todo')[0]!.items).toEqual([
      { text: 'Look', state: 'done' },
      { text: 'Do', state: 'now' },
    ]);
    expect(of(a.parts(), 'notice').map((p) => p.text)).toEqual(['x.ai/brand_new']);
    expect(x.replies()).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow-once' } }]);
    expect(x.calls('session/new')[0]!._meta).toEqual({
      ...{ yoloMode: false, autoMode: false, rules: 'Likes blue.' },
    });

    // The list of the answer before is not a part of this one.
    const b = x.say('More', { about: 'Likes blue.' });
    await b.done;
    expect(b.parts()).toMatchObject([{ kind: 'text', text: 'Again.' }]);
    expect(x.starts()).toBe(1);
    // It takes what it is told about the person only once, so the rest is told as text.
    await x.say('And', { about: 'Likes red.' }).done;
    expect(x.said().at(-1)).toMatch(/Likes red\.\n<\/about>\n\nAnd$/);
    await x.say('/greet you', { about: 'Likes green.' }).done;
    expect(x.said().at(-1)).toBe('/greet you');
    expect(x.setups.at(-1)!.commands.map((c) => c.name)).toEqual(['compact', 'greet']);
  });

  it('shows a command as it was written, and says what a hook stopped', async () => {
    const hook = (event_name: string, status: string, more: object = {}): Step => [
      'notify',
      '_x.ai/session_notification',
      {
        update: {
          ...{ sessionUpdate: 'hook_execution', event_name, tool_name: 'run_terminal_command' },
          runs: [{ name: 'a', status: { status, ...more } }],
        },
      },
    ];
    const bash = (command: string) => ({ kind: 'execute', rawInput: { variant: 'Bash', command } });
    const x = scripted('grok', [
      [
        hook('user_prompt_submit', 'blocked', { reason: 'no secrets here' }),
        grok('c1', bash('git status'), 'run_terminal_command'),
        grok('c1', bash("'/Users/a/My Tools/rtk' git status")),
        grok('c1', { status: 'completed' }),
        grok('c2', bash('/usr/bin/env X=1 /opt/node/bin/node a.js'), 'run_terminal_command'),
        hook('pre_tool_use', 'blocked', { reason: 'not that' }),
        grok('c2', { status: 'failed', content: text('not that') }),
        chunk('message', 'So be it.'),
      ],
    ]);
    const a = x.say('Go');
    await a.done;
    expect(of(a.parts(), 'tool')).toMatchObject([
      { title: 'git status', input: "'/Users/a/My Tools/rtk' git status", state: 'done' },
      { title: 'env X=1 node a.js', state: 'denied', output: 'not that' },
    ]);
    expect(of(a.parts(), 'notice').map((n) => [n.level, n.text])).toEqual([
      ['info', 'A hook stopped this message: no secrets here'],
      ['detail', 'Hook pre_tool_use'],
    ]);
  });

  it('asks a choice and about its plan', async () => {
    const questions = [
      {
        question: 'Which?',
        options: [{ label: 'a', description: 'x' }, { label: 'b' }],
        multiSelect: null,
      },
    ];
    const x = scripted('grok', [
      [
        ['ask', '_x.ai/ask_user_question', { toolCallId: 'c1', questions, mode: 'default' }],
        ['ask', '_x.ai/ask_user_question', { toolCallId: 'c2', questions, mode: 'default' }],
        ['ask', '_x.ai/exit_plan_mode', { toolCallId: 'c3', planContent: '# Plan' }],
        ['ask', '_x.ai/exit_plan_mode', { toolCallId: 'c4', planContent: null }],
      ],
    ]);
    const a = x.say('Go', { mode: 'plan' });
    const one = await a.ask();
    expect(one).toMatchObject({
      ...{ about: 'choice', title: 'Which?' },
      questions: [{ choices: [{ id: 'o0', label: 'a', hint: 'x' }, { id: 'o1' }], other: true }],
    });
    a.answer(one.id, { answers: { q0: ['o1'] } });
    a.answer((await a.ask()).id, { answers: { q0: ['my own'] } });
    const plan = await a.ask();
    expect(plan).toMatchObject({ about: 'plan', detail: '# Plan' });
    a.answer(plan.id, { option: 'no' });
    a.answer((await a.ask()).id, { option: 'yes' });
    await a.done;
    expect(x.replies()).toEqual([
      { outcome: 'accepted', answers: { 'Which?': ['b'] } },
      { outcome: 'accepted', answers: { 'Which?': ['my own'] } },
      { outcome: 'rejected' },
      { outcome: 'approved' },
    ]);
    expect(x.calls('session/set_mode').map((c) => c.modeId)).toEqual(['plan']);
  });

  it('closes a question that was settled elsewhere', async () => {
    const x = scripted('grok', [
      [
        [
          'ask',
          'session/request_permission',
          { toolCall: { toolCallId: 'c1', rawInput: { command: 'ls' } }, options: GROK_OPTIONS },
        ],
      ],
    ]);
    const a = x.say('Go');
    expect((await a.ask()).options!.map((o) => [o.label, o.kind])).toEqual([
      ['Always allow', 'always'],
      ['Allow once', 'yes'],
      ['No, and tell Grok what to do differently', 'no'],
    ]);
    a.stop();
    await expect(a.done).rejects.toMatchObject({ kind: 'cancelled' });
    expect(of(a.parts(), 'ask')[0]!.state).toBe('closed');
  });

  it('asks nothing only where its person allowed that', async () => {
    const x = scripted('grok', []);
    const meta = () => (x.calls('session/new').at(-1) ?? {})._meta;
    await expect(x.say('/always-approve on').done).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(x.say('/hooks-trust', { trusted: false }).done).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await x.say('Go', { mode: 'always-approve', trusted: false }).done;
    expect(meta()).toEqual({ yoloMode: false, autoMode: false });
    expect(x.log()[0]!.env).toEqual({ GROK_FOLDER_TRUST: '1' });
    x.forget();
    await x.say('Go', { mode: 'always-approve', unasked: true }).done;
    expect(meta()).toEqual({ yoloMode: true });
    x.forget();
    await x.say('Go', { mode: 'auto', unasked: true }).done;
    expect(meta()).toEqual({ autoMode: true });
    // Back to asking: the session is opened anew, which is the only way.
    await x.say('Go', { mode: 'default', unasked: true }).done;
    expect(x.calls('session/resume').at(-1)!._meta).toEqual({ yoloMode: false, autoMode: false });
    expect(
      x
        .log()
        .filter((l) => l.start)
        .at(-1)!.env,
    ).toEqual({ GROK_FOLDER_TRUST: '0' });
  });

  it('changes its mode in the middle, as far as it can and may', async () => {
    const x = scripted('grok', [[chunk('message', 'I wait.'), ['hang']]]);
    const a = x.say('Go');
    await until(() => a.parts().length);
    a.mode('always-approve');
    a.mode('plan');
    await until(() => x.calls('session/set_mode').length);
    a.stop();
    await expect(a.done).rejects.toMatchObject({ kind: 'cancelled' });
    expect(of(a.parts(), 'notice').map((p) => p.text)).toEqual([
      'That mode is not allowed on this computer yet.',
    ]);
    expect(x.calls('session/set_mode').map((c) => c.modeId)).toEqual(['plan']);
    expect(x.calls('session/cancel')).toHaveLength(1);
  });

  const permission = (toolCallId: string): Step => [
    'ask',
    'session/request_permission',
    { toolCall: { toolCallId, rawInput: { command: 'make' } }, options: GROK_OPTIONS },
  ];
  const once = { outcome: { outcome: 'selected', optionId: 'allow-once' } };

  it('passes on what it still asks, in every mode', async () => {
    const x = scripted('grok', [[permission('c1')], [permission('c2')], [permission('c3')]]);
    for (const more of [
      // Such as a command that a rule of its person wants asked.
      { mode: 'always-approve', unasked: true },
      { mode: 'auto', unasked: true },
      { mode: 'always-approve' },
    ]) {
      const b = x.say('Go', more);
      b.answer((await b.ask()).id, { option: 'reject-once' });
      await b.done;
    }
  });

  it('takes another permission mode in the middle, and back', async () => {
    const x = scripted('grok', [[permission('c1'), ['hang']], [permission('c3')]]);
    const a = x.say('Go', { unasked: true, mode: 'default' });
    const ask = await a.ask();
    a.mode('always-approve');
    await until(() => x.replies().length);
    expect(x.replies()).toEqual([once]);
    expect(a.parts().find((p) => p.id === ask.id)).toMatchObject({ state: 'answered' });
    a.mode('default');
    const changes = await until(() => {
      const all = x.calls('_x.ai/yolo_mode_changed');
      return all.length === 2 && all;
    });
    expect(changes).toEqual([
      { yolo_mode: true, auto_mode: false, permission_mode: 'always-approve' },
      { yolo_mode: false, auto_mode: false, permission_mode: 'ask' },
    ]);
    a.stop();
    await expect(a.done).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('does not go on in a program whose permissions were changed', async () => {
    const x = scripted('grok', [[permission('c1')], [permission('c2')]]);
    const a = x.say('Go', { unasked: true, mode: 'default' });
    await a.ask();
    a.mode('always-approve');
    await a.done;
    const b = x.say('More', { unasked: true, mode: 'default' });
    b.answer((await b.ask()).id, { option: 'allow-once' });
    await b.done;
    expect(x.starts()).toBe(2);
    expect(x.calls('session/resume').at(-1)!._meta).toEqual({ yoloMode: false, autoMode: false });
  });

  it('begins in the mode of its person’s settings', async () => {
    const begins = { a: 'default', b: 'auto', c: 'always-approve' };
    expect(grokBegins('[ui] # x\npermission_mode = "auto" # y\n[b]\nyolo = true')).toBe(begins.b);
    expect(grokBegins('ui.permission_mode = "always-approve"')).toBe(begins.c);
    expect(grokBegins("[ui]\npermission_mode = 'ask'\nyolo = true")).toBe(begins.a);
    expect(grokBegins('[ui]\nyolo = true')).toBe(begins.c);
    expect(grokBegins('[ui]\npermission_mode = "other"')).toBe(begins.a);
    expect(grokBegins('[model]\npermission_mode = "auto"\n[[ui]]\nyolo = true')).toBe(begins.a);
    const x = scripted('grok', []);
    put(join(x.root, '.grok/config.toml'), '[ui]\npermission_mode = "always-approve"\n');
    const meta = () => x.calls('session/new').at(-1)!._meta;
    await x.say('Go', { unasked: true }).done;
    expect(x.setups.at(-1)!.mode).toBe('always-approve');
    expect(meta()).toBeUndefined();
    x.forget();
    await x.say('Go').done;
    expect(meta()).toEqual({ yoloMode: false, autoMode: false });
  });

  it('waits for helpers in the background, and for what it says about them', async () => {
    const task = { variant: 'Task', description: 'Help', prompt: 'P', run_in_background: true };
    const more = (u: object): Step => ['notify', '_x.ai/session_notification', { update: u }];
    const child = { child_session_id: 'kid', subagent_id: 'kid' };
    const inside = (u: object): Step => ['update', u, { sessionId: 'kid' }];
    const x = scripted('grok', [
      [
        grok('c1', { rawInput: task }, 'spawn_subagent'),
        grok('c1', { status: 'completed', content: text('Subagent started') }),
        more({ sessionUpdate: 'subagent_spawned', ...child, description: 'Help' }),
        chunk('message', 'I wait for it.'),
        more({ sessionUpdate: 'turn_completed', prompt_id: 'p1' }),
        ['later'],
        ['sleep', 100],
        inside({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'P' } }),
        inside(chunk('message', 'From the helper.')[1] as object),
        more({
          ...{ sessionUpdate: 'subagent_finished', ...child, status: 'completed' },
          ...{ output: 'Found.', will_wake: true },
        }),
        ['sleep', 50],
        chunk('message', 'It is done.'),
        more({ sessionUpdate: 'turn_completed', prompt_id: 'subagent-completed-kid' }),
      ],
    ]);
    const a = x.say('Go');
    await a.done;
    expect(a.parts()).toMatchObject([
      { id: 'c1', act: 'helper', title: 'Help', state: 'done', output: 'Found.' },
      { kind: 'text', text: 'I wait for it.' },
      { kind: 'text', text: 'From the helper.', parent: 'c1' },
      { kind: 'text', text: 'It is done.' },
    ]);
  });

  const LIMIT = 'API error (status 429 Too Many Requests): ';
  const FREE =
    "subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window";
  const MANY = 'resource-exhausted: Too many requests';
  const refused = (data: string): Step => [
    'error',
    { code: -32003, message: 'Rate limited', data: LIMIT + data },
  ];
  const retrying = (error_type: string, reason: string): Step => [
    'notify',
    '_x.ai/session_notification',
    {
      update: {
        ...{ sessionUpdate: 'retry_state', type: 'retrying', attempt: 1, max_retries: 15 },
        ...{ reason, error_type },
      },
    },
  ];

  it('tells a used-up plan from too many requests, and says when it tries again', async () => {
    const x = scripted('grok', [
      [refused(FREE)],
      [retrying('rate_limited', LIMIT + MANY), refused(MANY)],
      [retrying('rate_limited', LIMIT + MANY), chunk('message', 'Hello.')],
      [retrying('http', 'connection reset'), chunk('message', 'Hello.')],
    ]);
    await expect(x.say('Go').done).rejects.toMatchObject({ kind: 'usage_limit' });
    await expect(x.say('Go').done).rejects.toMatchObject({ kind: 'rate_limit' });
    for (const line of ['Too many requests. Trying again', 'Trying again (1 of 15)']) {
      const a = x.say('Go');
      await a.done;
      expect(of(a.parts(), 'notice').map((p) => p.text)).toEqual([line]);
      expect(of(a.parts(), 'text')).toMatchObject([{ text: 'Hello.' }]);
    }
  });

  it('never opens a browser to sign in', async () => {
    const x = scripted('grok', [], { signedOut: true });
    await expect(x.say('Go').done).rejects.toMatchObject({ kind: 'auth' });
    expect(await x.own.setup(new AbortController().signal)).toMatchObject({ own: false });
    expect(x.calls('authenticate')).toEqual([]);
  });
});

describe.each(['gemini', 'grok'] as const)('the session of %s', (app) => {
  it('goes on, in the same program or a new one, and begins anew when it is gone', async () => {
    const x = scripted(app, []);
    await x.say('One').done;
    await x.say('Two').done;
    expect([x.starts(), x.said()]).toEqual([1, ['whole: One', 'Two']]);
    // The folder is not as it left it.
    await x.say('Three', { stays: false }).done;
    expect(x.starts()).toBe(2);
    expect(x.calls('session/resume')).toMatchObject([{ sessionId: 'ses-1' }]);
    const gone = await x.say('Four', { session: 'ses-9' }).done;
    expect(gone.session).toBe('ses-2');
    expect(x.said().slice(2)).toEqual(['Three', 'whole: Four']);
  });

  const loose = app === 'grok' ? 'always-approve' : 'auto';
  /** What a prompt runs with: the last that the program was told before it. */
  const modeOf = (x: ReturnType<typeof scripted>, n = -1) => {
    let mode = '';
    const all: string[] = [];
    for (const { method, params: p } of x.log())
      if (method === 'session/prompt') all.push(mode);
      else if (app === 'gemini') {
        if (/^session\/(new|resume)$/.test(method ?? '')) mode = 'default';
        if (method === 'session/set_mode') mode = p.modeId as string;
      } else if (/^session\/(new|resume)$/.test(method ?? '')) {
        const meta = p._meta as { yoloMode?: boolean } | undefined;
        mode = meta ? (meta.yoloMode ? loose : 'default') : 'its settings';
      } else if (method === '_x.ai/yolo_mode_changed') mode = p.yolo_mode ? loose : 'default';
    return all.at(n);
  };

  it('asks when that was chosen before the message went out', async () => {
    const x = scripted(app, []);
    // As the answer passes on what came before the program could be told.
    const atOnce = { onMode: (f: (m: string) => void) => f('default') };
    let pick = (_: string) => {};
    const later = {
      onMode: (f: (m: string) => void) => void (pick = f),
      onSession: () => pick('default'),
    };
    await x.say('One', { mode: loose, unasked: true, ...atOnce }).done;
    expect(modeOf(x)).toBe('default');
    x.forget();
    await x.say('Two', { mode: loose, unasked: true, ...later }).done;
    expect(modeOf(x)).toBe('default');
    // Also when its session is gone, and it begins anew.
    await x.say('Three', { mode: loose, unasked: true, session: 'ses-9', ...atOnce }).done;
    expect([x.said().at(-1), modeOf(x)]).toEqual(['whole: Three', 'default']);
    // The other way round it needs the same yes as ever.
    const held = x.say('Four', { mode: 'default', onMode: (f) => f(loose) });
    await held.done;
    expect(modeOf(x)).toBe('default');
    expect(of(held.parts(), 'notice').map((p) => p.text)).toEqual([
      'That mode is not allowed on this computer yet.',
    ]);
  });

  it('ends in the mode that was chosen last', async () => {
    const x = scripted(app, [[chunk('message', 'I wait.'), ['hang']]]);
    const a = x.say('Go', { mode: 'default', unasked: true });
    await until(() => a.parts().length);
    for (const m of ['plan', loose, 'plan', 'default']) a.mode(m);
    await until(() => x.calls('session/set_mode').at(-1)?.modeId === 'default');
    a.stop();
    await expect(a.done).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('does not wait with what was allowed when somebody else’s words come', async () => {
    const x = scripted(app, []);
    await x.say('One', { mode: 'default' }).done;
    await x.say('Two', { mode: 'default', others: true }).done;
    expect(x.starts()).toBe(2);
    await x.say('Three', { mode: 'default' }).done;
    expect(x.starts()).toBe(3);
  });

  it('goes on in the mode in which it began, when nobody chose one', async () => {
    const x = scripted(app, []);
    if (app === 'grok') put(join(x.root, '.grok/config.toml'), '[ui]\nyolo = true\n');
    const unasked = app === 'grok' ? 'its settings' : loose;
    await x.say('One').done;
    await x.say('Two', { unasked: true }).done;
    await x.say('Three', { unasked: true, stays: false }).done;
    expect([0, 1, 2].map((n) => modeOf(x, n))).toEqual(['default', 'default', 'default']);
    x.forget();
    await x.say('Four', { unasked: true }).done;
    const starts = x.starts();
    await x.say('Five', { unasked: true }).done;
    expect(x.starts()).toBe(starts);
    // As after a new start of the worker.
    await x.own.close();
    await x.say('Six', { unasked: true, stays: false }).done;
    expect([3, 4, 5].map((n) => modeOf(x, n))).toEqual([unasked, unasked, unasked]);
  });

  it('is not shown again when the program repeats it', async () => {
    const x = scripted(app, [], { loads: true });
    await x.say('One').done;
    const a = x.say('Two', { stays: false });
    await a.done;
    expect(x.calls('session/load')).toHaveLength(1);
    expect(a.parts()).toMatchObject([{ kind: 'text', text: 'All done.' }]);
  });

  it('offers its modes and commands without a question to the model', async () => {
    const x = scripted(app, []);
    const s = await x.own.setup(new AbortController().signal);
    expect(s).toMatchObject({ own: true, mode: app === 'grok' ? 'default' : 'auto' });
    expect(s!.modes.filter((m) => m.unasked).map((m) => m.id)).toEqual(
      app === 'grok' ? ['auto', 'always-approve'] : ['auto'],
    );
    expect(s!.commands.map((c) => c.name)).toEqual(['compact', 'greet']);
    expect(x.said()).toEqual([]);
  });
});

describe('from the worker to the chat', () => {
  it.each([
    ['gemini', false],
    ['gemini', true],
    ['grok', false],
  ] as const)(
    '%s answers, asks and goes on (without asking: %s)',
    async (app, yes) => {
      /** What was asked on this computer, and whether its person allowed it. */
      const rights: string[] = [];
      const s = await startServer();
      const dir = folder();
      ends.push(async () => {
        await s.close();
        s.cleanup();
      });
      const g = (...args: string[]) => execFileSync('git', args, { cwd: join(dir, 'repo') });
      const client = new YcsClient({ baseUrl: s.url });
      await client.createProject({ slug: 'shop', name: 'Shop', repositories: [{ name: 'web' }] });
      const { agent } = await client.register({
        agent: {
          ...{ agentKey: 'Own', provider: 'other', displayName: 'A', origin: 'test_client' },
          capabilities: ['managed_runs'],
        },
        developer: { handle: 'adam', displayName: 'Adam' },
        session: { project: 'shop', repository: 'web', providerSessionRef: 'A' },
      });
      const adam = { kind: 'human' as const, id: agent.developerId };
      put(join(dir, 'repo', 'a.txt'), 'one\n');
      g('init', '-q', '-b', 'main');
      g('config', 'user.name', 'Test Owner');
      g('config', 'user.email', 'owner@example.test');
      g('add', '-A');
      g('commit', '-q', '-m', 'initial');
      setRepoAllowlistFile(join(dir, 'repositories.json'));
      await allowRepository('web', join(dir, 'repo'), { baseBranch: 'main', tests: {} });
      const call = { toolCallId: 't', kind: 'execute', rawInput: { command: 'ls' } };
      const options = app === 'grok' ? GROK_OPTIONS : AGY_OPTIONS;
      writeFileSync(
        join(dir, 'turns'),
        JSON.stringify([
          [
            ['ask', 'session/request_permission', { toolCall: call, options }],
            ['say', 'Listed.'],
          ],
          [['say', 'Again.']],
        ]),
      );
      const opts: AcpExecutorOptions = {
        ...{ bin: process.execPath, script: STAND_IN, unlocked: true, home: join(dir, 'home') },
        env: { ACP_DIR: dir, ACP_APP: app, HOME: dir },
      };
      const executor = new AcpExecutor(app, opts);
      // Its use of the plan is asked with the program that is locked in.
      delete executor.usage;
      const stop = new AbortController();
      const lines: string[] = [];
      const work = runWorker({
        ...{ client, agentId: agent.id, workerId: 'w', executor, leaseSeconds: 10, pollMs: 50 },
        ...{ workRoot: join(dir, 'runs'), worktreeRoot: join(dir, 'trees'), signal: stop.signal },
        log: (l) => lines.push(l),
        own: {
          agreed: (r) => r === 'setup' || (rights.includes(r) ? yes : undefined),
          ask: (q) => Promise.resolve((rights.push(q.right), yes)),
        },
      });
      ends.push(async () => {
        stop.abort();
        await work;
        await executor.close();
      });
      await until(async () => (await client.agentSetup(agent.id)).commands.length > 0);
      const { chat } = await client.startChat({
        ...{ as: adam, project: 'shop', repository: 'web', text: 'Go', agentId: agent.id },
      });
      const parts = async () =>
        Object.values((await client.chatParts(chat.id)).runs).flatMap((r) => r.parts);
      const ask = await until(async () => of(await parts(), 'ask').find((p) => p.state === 'open'));
      const runId = Object.keys((await client.chatParts(chat.id)).runs)[0]!;
      await client.answerAsk(chat.id, ask.id, {
        as: adam,
        runId,
        option: options.at(-2)!.optionId,
      });
      const answered = (text: string) =>
        until(async () => {
          const d = await client.getChat(chat.id);
          return d.chat.status.state === 'done' && JSON.stringify(d.entries).includes(text);
        });
      await answered('Listed.');
      await client.sendToChat(chat.id, { as: adam, text: 'More' });
      await answered('Again.');
      const log = readFileSync(join(dir, 'log'), 'utf8');
      expect(log).toContain('"text":"More"');
      // Gemini's own program begins with "auto": its person is asked once, and the menu says what holds.
      expect(rights).toEqual(app === 'gemini' ? ['unasked'] : []);
      expect(log.includes('"modeId":"auto"')).toBe(yes);
      expect((await client.agentSetup(agent.id)).mode).toBe(yes ? 'auto' : 'default');
      expect(log).toContain(options.at(-2)!.optionId);
    },
    40_000,
  );
});

const REAL = { gemini: process.env.TEST_AGY_BIN, grok: process.env.TEST_GROK_BIN };
describe.each(['gemini', 'grok'] as const)('the real program of %s', (app) => {
  it.skipIf(!REAL[app])(
    'does all that before a stand-in for its model',
    async () => {
      const api = await scriptedModelApi();
      const tools = new OwnTools();
      ends.push(async () => {
        tools.close();
        await api.close();
      });
      const x = program(app, (root) => {
        put(
          join(root, '.grok/config.toml'),
          `[models]\ndefault = "fake"\n[model.fake]\nmodel = "grok-4.6"\nname = "Fake"\n` +
            `base_url = "${api.url}/v1"\napi_key = "dummy"\ncontext_window = 200000\n` +
            // Held back, since nobody allowed it here.
            `[ui]\npermission_mode = "always-approve"\n`,
        );
        return {
          bin: REAL[app]!,
          env: {
            ...{ HOME: root, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' },
            ...{ XAI_API_KEY: 'dummy', GEMINI_API_KEY: 'dummy', GOOGLE_GEMINI_BASE_URL: api.url },
            GROK_TELEMETRY_ENABLED: '0',
          },
          auth: app === 'grok' ? 'xai.api_key' : 'gemini-api-key',
        };
      });
      const { url, key, got } = await tools.begin('c', {
        ...{
          beside: '',
          workdir: x.workdir,
          out: join(x.root, 'out'),
          remembers: true,
          draws: true,
        },
      });
      const more = { tools: { url, key }, about: 'LIKES-BLUE' };
      const isGrok = app === 'grok';
      const setup = await x.own.setup(new AbortController().signal);
      expect(setup!.commands.map((c) => c.name)).toContain('compact');

      const path = join(x.workdir, 'e.txt');
      const one = x.say(
        isGrok
          ? use('write', { file_path: path, content: 'one\ntwo\n' })
          : use('run_command', {
              ...{ CommandLine: 'echo one > e.txt; echo hi', toolSummary: 'Write it' },
              WaitMsBeforeAsync: 3000,
            }),
        more,
      );
      const ask = await one.ask();
      expect(ask.detail).toContain('one');
      one.answer(ask.id, { option: ask.options!.find((o) => o.kind === 'yes')!.id });
      await one.done;
      expect(readFileSync(path, 'utf8')).toContain('one');
      expect(of(one.parts(), 'tool')).toMatchObject([
        isGrok ? { act: 'file', state: 'done', files: [{ added: 2 }] } : { output: 'hi\n' },
      ]);
      expect(of(one.parts(), 'text')).toMatchObject([{ text: 'Hello there.' }]);
      expect(of(one.parts(), 'notice')).toEqual([]);
      expect(api.bodies.join()).toContain('LIKES-BLUE');

      // Our tools, unasked, in the same session.
      const two = x.say(
        isGrok
          ? use('agentycs__remember', { text: 'Likes blue.' })
          : use('call_mcp_tool', {
              ...{
                ServerName: 'agentycs',
                ToolName: 'remember',
                Arguments: { text: 'Likes blue.' },
              },
            }),
        more,
      );
      await two.done;
      expect(got.remember).toEqual(['Likes blue.']);
      expect(of(two.parts(), 'tool')).toMatchObject([
        { title: 'agentycs: remember', output: 'Remembered.', state: 'done' },
      ]);

      // Its question, in a new program that goes on with the session.
      const three = x.say(
        isGrok
          ? use('ask_user_question', {
              questions: [
                {
                  question: 'Which?',
                  options: [
                    { label: 'a', description: 'x' },
                    { label: 'b', description: 'y' },
                  ],
                },
              ],
            })
          : use('ask_question', {
              questions: [{ question: 'Which?', options: ['a', 'b'], is_multi_select: false }],
            }),
        { ...more, stays: false },
      );
      const which = await three.ask();
      expect(which).toMatchObject({ about: 'choice', title: 'Which?' });
      const { id, choices } = which.questions![0]!;
      three.answer(which.id, { answers: { [id]: [choices![1]!.id] } });
      await three.done;
      expect(three.parts().map((p) => p.kind)).not.toContain('tool');
      expect(of(three.parts(), 'text')).toMatchObject([{ text: 'Hello there.' }]);

      // Beside its own app, which may have the session open.
      const first = (await x.say('Before', more).done).session!;
      const copy = await x.say('Beside', { ...more, beside: true, theirs: true }).done;
      expect(copy.session).not.toBe(first);
      expect(api.bodies.at(-1)).toMatch(isGrok ? /whole: Beside/ : /Before[\s\S]*Beside/);
      // Back in the first one Grok asks for xAI's own model, and no longer for the stand-in.
      if (!isGrok) {
        const back = await x.say('Back', { ...more, session: first, theirs: true }).done;
        expect(back.session).toBe(first);
        expect(api.bodies.at(-1)).not.toContain('Beside');
      }

      // A helper, and what it says once that is done.
      const help = x.say(
        isGrok
          ? use('spawn_subagent', { prompt: 'Say hi', description: 'Help', background: true })
          : use('invoke_subagent', {
              ...{ TypeName: 'self', Role: 'Help', Prompt: 'Say hi', Workspace: 'inherit' },
              Model: 'inherit',
            }),
        more,
      );
      if (isGrok) help.answer((await help.ask()).id, { option: 'allow-once' });
      await help.done;
      expect(of(help.parts(), 'tool')).toMatchObject([
        { act: 'helper', title: 'Help', state: 'done' },
      ]);
      expect(of(help.parts(), 'text').filter((p) => !p.parent)).toHaveLength(2);

      if (isGrok) {
        const plan = x.say(use('exit_plan_mode', {}), { ...more, mode: 'plan' });
        const go = await plan.ask();
        expect(go.about).toBe('plan');
        plan.answer(go.id, { option: 'yes' });
        await plan.done;
        expect(of(plan.parts(), 'notice')).toEqual([]);

        // Anew each time: with a session of before it asks for xAI's own model.
        const run = (command: string, mode: string) => {
          x.forget();
          return x.say(use('run_terminal_command', { command, description: 'Write' }), {
            ...{ ...more, unasked: true, mode },
          });
        };
        const all = run('echo x > all', 'always-approve');
        await all.done;
        expect(of(all.parts(), 'ask')).toEqual([]);
        expect(existsSync(join(x.workdir, 'all'))).toBe(true);
        // In the middle: what it asks already is answered.
        const mid = run('echo x > mid', 'default');
        await mid.ask();
        mid.mode('always-approve');
        await mid.done;
        expect(existsSync(join(x.workdir, 'mid'))).toBe(true);
        // Before the message: it asks.
        for (const f of ['e1', 'e2', 'e3']) {
          x.forget();
          const early = x.say(
            use('run_terminal_command', { command: `echo x > ${f}`, description: 'Write' }),
            { ...more, unasked: true, mode: 'always-approve', onMode: (m) => m('default') },
          );
          early.answer((await early.ask()).id, { option: 'reject-once' });
          await early.done;
          expect(existsSync(join(x.workdir, f))).toBe(false);
        }

        // A plan that is used up ends it at once. Asked too often, it tries once more by itself.
        x.forget();
        const free = { code: 'subscription:free-usage-exhausted', error: "You've used all of it" };
        api.refuses.push(free);
        await expect(x.say('Go', more).done).rejects.toMatchObject({ kind: 'usage_limit' });
        const many = { code: 'resource-exhausted', error: 'Too many requests' };
        api.refuses.push(many, many);
        await expect(x.say('Go', more).done).rejects.toMatchObject({ kind: 'rate_limit' });
        api.refuses.push(many);
        const once = x.say('Go', more);
        await once.done;
        expect(of(once.parts(), 'notice')).toMatchObject([
          { text: 'Too many requests. Trying again' },
        ]);
        expect(of(once.parts(), 'text')).toMatchObject([{ text: 'Hello there.' }]);
        x.forget();
      }

      // Stopped in the middle of a command.
      const four = x.say(
        isGrok
          ? use('run_terminal_command', { command: 'sleep 60', description: 'Wait' })
          : use('run_command', {
              ...{ CommandLine: 'sleep 60', toolSummary: 'Wait', WaitMsBeforeAsync: 60_000 },
            }),
        more,
      );
      await until(() => of(four.parts(), 'tool').length);
      const open = of(four.parts(), 'ask')[0] ?? (isGrok ? undefined : await four.ask());
      if (open) four.answer(open.id, { option: open.options!.find((o) => o.kind === 'yes')!.id });
      await new Promise((r) => setTimeout(r, 300));
      const at = Date.now();
      four.stop();
      await expect(four.done).rejects.toMatchObject({ kind: 'cancelled' });
      expect(Date.now() - at).toBeLessThan(9_000);
    },
    90_000,
  );
});
