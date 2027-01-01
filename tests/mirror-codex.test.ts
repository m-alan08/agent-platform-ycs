/**
 * The mirror (1.19.0) with Codex: what its program reports, as parts, and the real program before a
 * stand-in for the model (TEST_CODEX_BIN), from the worker through a backend to an open chat.
 */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatPart, PartOf } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import {
  CodexExecExecutor,
  CodexReader,
  type Executor,
  type OwnInput,
  type OwnRight,
  PartBook,
  allowRepository,
  askOfCodex,
  bare,
  commandTitle,
  configOf,
  inputOf,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { startServer } from '../packages/backend/test/helpers';
import { fakeResponsesApi, signIn } from './setup/fake-responses-api';
import { calls, reasons, scriptedResponsesApi, writes } from './setup/scripted-responses-api';

const CODEX = process.env.TEST_CODEX_BIN;
const REPO = 'shop-web';
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});

async function setup(executor: Executor) {
  const s = await startServer();
  const dir = mkdtempSync(join(tmpdir(), 'ycs-mirror-codex-'));
  ends.push(async () => {
    await s.close();
    s.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = new YcsClient({ baseUrl: s.url });
  await client.createProject({ slug: 'shop', name: 'Shop', repositories: [{ name: REPO }] });
  const ai = (key: string, handle: string) =>
    client
      .register({
        agent: {
          agentKey: key,
          provider: 'other',
          displayName: key,
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle, displayName: handle },
        session: { project: 'shop', repository: REPO, providerSessionRef: key },
      })
      .then((r) => r.agent);
  const codex = await ai('Codex', 'adam');
  const maya = await ai('MayaBot', 'maya');
  const adam = { kind: 'human' as const, id: codex.developerId };
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  setRepoAllowlistFile(join(dir, 'repositories.json'));
  await allowRepository(REPO, repo, { baseBranch: 'main', tests: {} });
  const agreed = new Map<string, boolean>([['setup', true]]);
  const asked: OwnRight[] = [];
  const stop = new AbortController();
  const lines: string[] = [];
  const work = runWorker({
    client,
    agentId: codex.id,
    workerId: 'w',
    executor,
    workRoot: join(dir, 'runs'),
    worktreeRoot: join(dir, 'trees'),
    leaseSeconds: 10,
    pollMs: 50,
    signal: stop.signal,
    log: (l) => lines.push(l),
    own: {
      agreed: (r) => agreed.get(r),
      ask: (q) => {
        asked.push(q.right);
        return Promise.resolve(false);
      },
    },
  });
  ends.push(async () => {
    stop.abort();
    await work;
  });
  const until = async <T>(look: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const v = await look();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`it did not happen\n${lines.join('\n')}`);
  };
  await until(async () => (await client.agentSetup(codex.id)).commands.length > 0);
  const parts = async (chatId: string): Promise<ChatPart[]> =>
    Object.values((await client.chatParts(chatId)).runs).flatMap((r) => r.parts);
  const runId = async (chatId: string) =>
    Object.keys((await client.chatParts(chatId)).runs).at(-1)!;
  const openAsk = (chatId: string) =>
    until(async () =>
      (await parts(chatId)).find((p): p is PartOf<'ask'> => p.kind === 'ask' && p.state === 'open'),
    );
  const over = (chatId: string) =>
    until(async () => {
      const d = await client.getChat(chatId);
      return ['queued', 'working', 'running'].includes(d.chat.status.state) ? false : d;
    });
  return {
    ...{ s, client, codex, maya, adam, repo, dir, agreed, asked, lines },
    ...{ until, parts, runId, openAsk, over },
    start: (text: string, more: object = {}) =>
      client.startChat({ as: adam, project: 'shop', text, agentId: codex.id, ...more }),
    say: (chatId: string, text: string) => client.sendToChat(chatId, { as: adam, text }),
    answer: async (chatId: string, askId: string, a: object) =>
      client.answerAsk(chatId, askId, { as: adam, runId: await runId(chatId), ...a }),
  };
}

const of = <K extends ChatPart['kind']>(parts: ChatPart[], kind: K) =>
  parts.filter((p): p is PartOf<K> => p.kind === kind);

const notices = (book: PartBook) =>
  (book as unknown as { parts: Map<string, ChatPart> }).parts
    .values()
    .flatMap((p) => (p.kind === 'notice' ? [p.text] : []));

describe('what Codex reports', () => {
  function reader() {
    const book = new PartBook({ send: () => Promise.resolve({ took: true }), everyMs: 1e6 });
    ends.push(() => book.close());
    const pictures: Uint8Array[] = [];
    const r = new CodexReader(book, { threadId: 'T', onPicture: (b) => pictures.push(b) });
    const item = (i: object, over = true, threadId = 'T') =>
      r.read(over ? 'item/completed' : 'item/started', { threadId, item: i });
    return { book, r, item, pictures };
  }

  it('makes a part of every kind of item', () => {
    const { book, item, pictures } = reader();
    item({ type: 'webSearch', id: 'w', query: 'tea', action: { type: 'search', query: 'tea' } });
    item({
      ...{ type: 'webSearch', id: 'p', query: '' },
      action: { type: 'open_page', url: 'https://example.test/a' },
    });
    item({ type: 'imageView', id: 'v', path: 'a.png' });
    item({ type: 'sleep', id: 's', durationMs: 1500 }, false);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    item({
      ...{ type: 'imageGeneration', id: 'g', status: 'completed', revisedPrompt: 'A cat' },
      result: png.toString('base64'),
    });
    item({
      ...{ type: 'dynamicToolCall', id: 'd', tool: 'x', arguments: { a: 1 }, status: 'completed' },
      ...{ success: false, contentItems: [{ type: 'inputText', text: 'no' }] },
    });
    item({ type: 'contextCompaction', id: 'c' });
    item({ type: 'somethingNew', id: 'n', text: 'new' });
    expect(
      of(
        ['w', 'p', 'v', 's', 'g', 'd'].map((x) => book.get(x)!),
        'tool',
      ),
    ).toMatchObject([
      { act: 'search', title: 'tea', state: 'done' },
      { act: 'page', title: 'https://example.test/a' },
      { act: 'read', title: 'a.png' },
      { title: 'Wait 1.5 s', state: 'running' },
      { title: 'A cat', state: 'done' },
      { act: 'other', state: 'failed', output: 'no' },
    ]);
    expect(pictures).toHaveLength(1);
    expect(book.get('c')).toMatchObject({ kind: 'notice', text: 'Compacted the conversation' });
    expect(book.get('n')).toMatchObject({
      ...{ kind: 'notice', level: 'detail', text: 'somethingNew' },
      data: expect.stringContaining('"new"'),
    });
  });

  it('shows its list of steps, and the work of a helper under the helper', () => {
    const { book, r, item } = reader();
    r.read('turn/plan/updated', {
      threadId: 'T',
      plan: [
        { step: 'A', status: 'completed' },
        { step: 'B', status: 'inProgress' },
        { step: 'C', status: 'pending' },
      ],
    });
    expect(book.get('todo')).toMatchObject({
      items: [
        { text: 'A', state: 'done' },
        { text: 'B', state: 'now' },
        { text: 'C', state: 'open' },
      ],
    });
    item({ type: 'agentMessage', id: 'm', text: 'I look.' }, true, 'H');
    const spawn = { type: 'collabAgentToolCall', id: 'h', tool: 'spawnAgent', prompt: 'Look' };
    item({ ...spawn, status: 'completed', receiverThreadIds: ['H'], agentsStates: {} });
    expect(book.get('agent:H')).toMatchObject({ act: 'helper', title: 'Look', state: 'running' });
    item({
      ...{ type: 'collabAgentToolCall', id: 'i', tool: 'wait', status: 'completed' },
      ...{ receiverThreadIds: ['H'], agentsStates: { H: { status: 'completed', message: 'Ok' } } },
    });
    expect(book.get('agent:H')).toMatchObject({ state: 'done', output: 'Ok' });
    expect(book.get('m')).toMatchObject({ parent: 'agent:H' });
    expect(book.text()).toBe('');
  });

  it('says what is new to it, and is silent about what nobody would miss', () => {
    const { book, r } = reader();
    const all: ChatPart[] = [];
    const set = book.set.bind(book);
    book.set = (p) => (all.push(p as ChatPart), set(p));
    r.read('thread/tokenUsage/updated', { threadId: 'T' });
    r.read('item/autoApprovalReview/started', { threadId: 'T' });
    r.read('brandNew/thing', { threadId: 'T', x: 1 });
    r.read('mcpServer/startupStatus/updated', { name: 'mail', status: 'failed', error: 'off' });
    r.read('mcpServer/startupStatus/updated', { name: 'agentycs', status: 'failed', error: 'x' });
    expect(all).toMatchObject([
      { level: 'detail', text: 'brandNew/thing' },
      // The person's own: not in the way of the answer, and it opens to what the program said.
      { level: 'detail', text: 'ChatGPT’s own connector mail did not start', data: 'off' },
      { level: 'info', text: 'The tools of Agentycs did not start. Send the message again.' },
    ]);
  });

  const hook = (eventName: string, status: string, text?: string, call = '') => ({
    threadId: 'T',
    run: {
      ...{ id: `x:0:/h/hooks.json${call && `:${call}`}`, eventName, status },
      entries: text ? [{ kind: 'feedback', text }] : [],
    },
  });
  const wrote = (call_id: string, cmd: string) => ({
    threadId: 'T',
    item: { type: 'function_call', call_id, arguments: JSON.stringify({ cmd }) },
  });
  const said = (book: PartBook) =>
    [...(book as unknown as { parts: Map<string, ChatPart> }).parts.values()].flatMap((p) =>
      p.kind === 'notice' ? [p] : [],
    );

  it('hooks are details, except one that ended the message or the answer', () => {
    const { book, r } = reader();
    r.read('hook/completed', hook('userPromptSubmit', 'failed', 'exited with 1'));
    r.read('hook/completed', hook('postToolUse', 'blocked', 'x'.repeat(30_000)));
    r.read('hook/completed', hook('stop', 'blocked', 'go on'));
    r.read('hook/completed', hook('stop', 'completed'));
    r.read('hook/completed', hook('userPromptSubmit', 'blocked', 'no\nsecrets here'));
    r.read('hook/completed', hook('sessionStart', 'stopped'));
    expect(said(book)).toMatchObject([
      { level: 'detail', text: 'Hook userPromptSubmit failed', data: 'exited with 1' },
      { level: 'detail', text: 'Hook postToolUse blocked' },
      { level: 'detail', text: 'Hook stop blocked' },
      { level: 'info', text: 'A hook stopped this message: no secrets here' },
      { level: 'info', text: 'A hook stopped this answer' },
    ]);
    expect(said(book)[1]!.data).toHaveLength(20_000);
  });

  it('a command that a hook blocked or changed is shown as it was written', () => {
    const { book, r, item } = reader();
    r.read('rawResponseItem/completed', wrote('a', '/bin/rm -r build'));
    r.read('hook/completed', hook('preToolUse', 'blocked', 'not here', 'a'));
    expect(book.get('a')).toMatchObject({
      ...{ kind: 'tool', act: 'code', title: 'rm -r build', state: 'denied', output: 'not here' },
    });
    r.read('rawResponseItem/completed', wrote('b', 'git status --short'));
    r.read('hook/completed', hook('preToolUse', 'completed', undefined, 'b'));
    const command = `/bin/zsh -lc "'/Users/a/Application Support/bin/rtk' git status --short"`;
    item({ type: 'commandExecution', id: 'b', command, status: 'completed' });
    expect(book.get('b')).toMatchObject({
      title: 'git status --short',
      input: `'/Users/a/Application Support/bin/rtk' git status --short`,
    });
    expect(said(book).every((n) => n.level === 'detail')).toBe(true);
  });
});

describe('what Codex asks', () => {
  it('offers what it offers for a command, and a no lets it go on', () => {
    const words = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } };
    const a = askOfCodex('item/commandExecution/requestApproval', {
      command: `/bin/bash -lc 'npm test'`,
      reason: 'To check',
      availableDecisions: ['accept', words, 'cancel'],
    })!;
    expect(a.part).toMatchObject({ title: 'Run npm test', detail: 'npm test\n\nTo check' });
    expect(a.part.options!.map((o) => o.kind)).toEqual(['yes', 'always', 'no']);
    const reply = (n: number) => a.reply({ option: a.part.options![n]!.id });
    expect([0, 1, 2].map(reply)).toEqual([
      { decision: 'accept' },
      { decision: words },
      { decision: 'decline' },
    ]);
  });

  it('gives no more rights than were asked for, and none after a no', () => {
    const permissions = { network: { enabled: true }, fileSystem: null };
    const a = askOfCodex('item/permissions/requestApproval', { permissions })!;
    expect(a.part.detail).toBe('Internet');
    expect(a.reply({ option: 'session' })).toEqual({
      permissions: { network: { enabled: true } },
      scope: 'session',
    });
    expect(a.reply({ option: 'no' })).toEqual({ permissions: {}, scope: 'turn' });
  });

  it('brings a connector’s form, and its answers in the right kinds', () => {
    const a = askOfCodex('mcpServer/elicitation/request', {
      ...{ mode: 'form', serverName: 'mail', message: 'Who?' },
      requestedSchema: {
        properties: {
          name: { type: 'string', title: 'Name' },
          n: { type: 'integer' },
          ok: { type: 'boolean' },
          size: { type: 'string', enum: ['s', 'm'] },
          tags: { type: 'array', items: { anyOf: [{ const: 'a', title: 'A' }] } },
        },
        required: ['name'],
      },
    })!;
    expect(a.part.questions!.map((q) => q.type ?? q.choices!.length)).toEqual([
      ...['text', 'number', 'yes_no'],
      ...[2, 1],
    ]);
    const answers = { f0: ['Al'], f1: ['3'], f2: ['yes'], f3: ['m'], f4: ['a'] };
    expect(a.reply({ option: 'yes', answers })).toMatchObject({
      action: 'accept',
      content: { name: 'Al', n: 3, ok: true, size: 'm', tags: ['a'] },
    });
    expect(a.reply({ option: 'no' })).toMatchObject({ action: 'decline', content: null });
  });

  it('asks before a connector’s tool, and keeps nothing that is secret', () => {
    const a = askOfCodex('mcpServer/elicitation/request', {
      ...{ mode: 'form', serverName: 'mail', message: 'Send it?' },
      _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'] },
    })!;
    expect(a.part.options!.map((o) => o.id)).toEqual(['yes', 'session', 'always', 'no']);
    expect(a.reply({ option: 'always' })).toMatchObject({ _meta: { persist: 'always' } });
    const questions = [{ id: 'p', question: 'Password?', isSecret: true }];
    expect(askOfCodex('item/tool/requestUserInput', { questions })).toBeNull();
    expect(askOfCodex('item/tool/call', {})).toBeNull();
  });
});

describe('how Codex works', () => {
  const modes = (config: object, demanded = {}) => {
    const c = configOf({ config, origins: {} }, demanded);
    return [c.mode, c.modes.filter((m) => m.unasked).map((m) => m.id)];
  };
  it('knows which of its modes ask nobody, also the person’s own', () => {
    expect(modes({})).toEqual(['ask', ['approve', 'full']]);
    const full = { approval_policy: 'never', sandbox_mode: 'danger-full-access' };
    expect(modes(full)).toEqual(['full', ['approve', 'full']]);
    expect(modes({ ...full, approval_policy: 'on-request' })).toEqual([
      'custom',
      ['approve', 'full', 'custom'],
    ]);
    expect(modes({ approval_policy: 'untrusted' })).toEqual(['custom', ['approve', 'full']]);
    const only = { allowedSandboxModes: ['read-only', 'workspace-write'] };
    expect(modes({}, only)).toEqual(['ask', ['approve']]);
  });

  it('takes a slash for a command or a skill, and anything else as it is', () => {
    const skills = [{ name: 'greet', path: '/s/greet', hint: '' }];
    expect(inputOf('/review the tests', skills)).toMatchObject({
      ...{ command: 'review', text: 'the tests' },
    });
    expect(inputOf('/greet all', skills).input).toMatchObject([
      { type: 'text', text: '$greet all' },
      { type: 'skill', name: 'greet', path: '/s/greet' },
    ]);
    expect(inputOf('/etc/hosts is odd', skills)).toMatchObject({ text: '/etc/hosts is odd' });
    expect(bare(`/bin/bash -lc 'echo hi'`)).toBe('echo hi');
  });
});

describe('commands', () => {
  const RTK = `'~/Library/Application Support/Headroom/headroom/bin/rtk'`;

  it('a program has its name, not its path, and everything else stays', () => {
    for (const [command, title] of [
      ['npm test', 'npm test'],
      ['/usr/bin/git status --short', 'git status --short'],
      [`${RTK} git status --short`, 'rtk git status --short'],
      ['~/bin/deploy ~/site', 'deploy ~/site'],
      ['cat /etc/hosts', 'cat /etc/hosts'],
      ['./gradlew build', './gradlew build'],
      ['env X=1 /opt/node/bin/node a.js', 'env X=1 node a.js'],
      ['A="b c" /usr/bin/env -i /bin/ls | /usr/bin/wc -l', 'A="b c" env -i ls | wc -l'],
      ['cd /tmp && /bin/ls 2>&1 | /usr/bin/head -3; /bin/pwd', 'cd /tmp && ls 2>&1 | head -3; pwd'],
      ['echo x > /tmp/a && /bin/cat /tmp/a', 'echo x > /tmp/a && cat /tmp/a'],
      [`/bin/zsh -lc '/usr/bin/git log'`, 'git log'],
      [`/bin/sh -c "echo \\"hi\\" | /usr/bin/wc"`, 'echo "hi" | wc'],
      [`/bin/bash -lc 'echo '"'"'it is'"'"''`, `echo 'it is'`],
      [`/bin/zsh -lc 'bash -lc "/bin/ls -a"'`, 'ls -a'],
      ['bash -lc ls', 'ls'],
      ['bash build.sh', 'bash build.sh'],
      [`bash -c 'echo $0' me`, `bash -c 'echo $0' me`],
      [`cat <<'E' > a.sh\n/usr/bin/x\nE`, `cat <<'E' > a.sh\n/usr/bin/x\nE`],
      [`echo 'not closed /bin/ls`, `echo 'not closed /bin/ls`],
      ['# /bin/ls does it\n/bin/ls', '# /bin/ls does it\nls'],
      ['', ''],
    ])
      expect(commandTitle(command!)).toBe(title);
  });

  it('what a hook put before it is left out only when that is known', () => {
    const wrappers = new Set<string>();
    const say = (command: string, more: object = {}) =>
      commandTitle(command, { wrappers, ...more });
    expect(say(`${RTK} git status`, { ran: true })).toBe('rtk git status');
    expect(say('rtk git status', { written: 'rtk git status', ran: true })).toBe('rtk git status');
    expect(say(`${RTK} git status`, { written: 'git status', ran: true })).toBe('git status');
    expect(say(`${RTK} git add . && ${RTK} git diff`, { written: 'git add . && git diff' })).toBe(
      'git add . && git diff',
    );
    expect(say('timeout 30 git status', { written: 'git status' })).toBe('git status');
    // It did something else than was written.
    expect(say('git log', { written: 'git status' })).toBe('git log');
    // In a session that goes on, the hook that ran is known already.
    expect(say(`${RTK} git log`, { ran: true })).toBe('git log');
    expect(say(`${RTK} git log`)).toBe('rtk git log');
    expect(say('rtk git log', { ran: true })).toBe('rtk git log');
  });

  it('a long one takes no time', () => {
    const start = Date.now();
    for (const s of ['/bin/ls ', "'", '"\\', '| /bin/x ', '1', '$(', 'env '])
      commandTitle(s.repeat(15_000));
    expect(Date.now() - start).toBeLessThan(1_500);
  });
});

describe.skipIf(!CODEX)('the real Codex', () => {
  const MODEL = 'gpt-5.6-sol';
  /** With a home of its own, so that nothing of whoever runs the tests is used. */
  async function home(
    script: Parameters<typeof scriptedResponsesApi>[0],
    files: Record<string, string> = {},
    more = '',
  ) {
    const root = mkdtempSync(join(tmpdir(), 'ycs-own-codex-'));
    const api = await scriptedResponsesApi(script);
    ends.push(async () => {
      await api.close();
      rmSync(root, { recursive: true, force: true });
    });
    const config = api.config.replace('gpt-5.2', MODEL) + more;
    for (const [path, text] of Object.entries({ ...files, 'config.toml': config })) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const bin = join(root, 'codex');
    writeFileSync(
      bin,
      `#!/bin/sh\necho "$@" >> '${root}/starts'\nCODEX_HOME='${root}' exec '${CODEX}' "$@"\n`,
    );
    chmodSync(bin, 0o755);
    const executor = new CodexExecExecutor({ bin });
    ends.push(() => executor.close());
    const starts = () =>
      existsSync(join(root, 'starts'))
        ? readFileSync(join(root, 'starts'), 'utf8').trim().split('\n').length
        : 0;
    return { root, api, bin, executor, config, starts };
  }
  /** What its person says once in its own app: these hooks may run. */
  function trustHooks(root: string, bin: string) {
    const lines = [
      ['initialize', { clientInfo: { name: 'test', version: '1' }, capabilities: {} }],
      ['hooks/list', { cwds: [root] }],
    ].map(([method, params], id) => JSON.stringify({ id, method, params }));
    const out = execFileSync('sh', ['-c', `(cat; sleep 2) | '${bin}' app-server`], {
      input: `${lines.join('\n')}\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const { result } = JSON.parse(out.split('\n').find((l) => l.startsWith('{"id":1'))!) as {
      result: { data: Array<{ hooks: Array<{ key: string; currentHash: string }> }> };
    };
    for (const h of result.data[0]!.hooks)
      appendFileSync(
        join(root, 'config.toml'),
        `\n[hooks.state.${JSON.stringify(h.key)}]\ntrusted_hash = "${h.currentHash}"\n`,
      );
  }
  async function real(...args: Parameters<typeof home>) {
    const h = await home(...args);
    return { ...h, ...(await setup(h.executor)) };
  }
  const patch = (text: string) => ({
    ...{ type: 'freeform' as const, name: 'apply_patch' },
    input: `*** Begin Patch\n${text}\n*** End Patch`,
  });
  const outside = (cmd: string) =>
    calls('exec_command', {
      ...{ cmd, sandbox_permissions: 'require_escalated', justification: 'It must' },
    });

  it('shows its thinking, commands, changes and questions, with its person’s own skills', async () => {
    const x = await real(
      [
        [reasons('Let me see. '), writes('I run it. '), calls('exec_command', { cmd: 'echo hi' })],
        [patch('*** Add File: b.txt\n+one\n+two')],
        [outside('echo no')],
        (body) => [writes(body.includes('rejected') ? 'I leave it.' : 'What?')],
        [writes('Hello again.')],
      ],
      { 'skills/greet/SKILL.md': '---\nname: greet\ndescription: Greets\n---\nSAY-HELLO-TO-ALL' },
    );
    const own = await x.client.agentSetup(x.codex.id);
    expect(own.commands.map((c) => c.name)).toEqual(
      expect.arrayContaining(['compact', 'review', 'plan', 'greet']),
    );
    expect(own.modes.map((m) => m.id)).toEqual(['ask', 'approve', 'full', 'read', 'plan']);
    const { chat } = await x.start('Go', { repository: REPO });
    const run = await x.openAsk(chat.id);
    expect(run).toMatchObject({ about: 'tool', detail: 'echo no\n\nIt must' });
    await x.answer(chat.id, run.id, { option: 'no' });
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({
      text: 'I run it.\n\nI leave it.',
      changes: { files: 1 },
    });
    const parts = await x.parts(chat.id);
    expect(of(parts, 'thinking').map((p) => p.text.trim())).toEqual(['Let me see.']);
    expect(of(parts, 'tool')).toMatchObject([
      { name: 'Command', act: 'code', title: 'echo hi', state: 'done', output: 'hi\n' },
      { name: 'Edit', act: 'file', state: 'done', files: [{ added: 2, removed: 0 }] },
      { name: 'Command', title: 'echo no', state: 'denied' },
    ]);
    expect(of(parts, 'notice').filter((p) => p.level !== 'detail')).toEqual([]);

    // The same program goes on, and knows their skill.
    const before = x.starts();
    await x.say(chat.id, '/greet the team');
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: 'Hello again.' });
    expect(x.api.bodies.at(-1)).toContain('SAY-HELLO-TO-ALL');
    expect(x.starts()).toBe(before);
    // Nothing of ours in their settings, and no key where others can read it.
    expect(readFileSync(join(x.root, 'config.toml'), 'utf8')).toBe(x.config);
    expect(readFileSync(join(x.root, 'starts'), 'utf8')).not.toMatch(/bearer/i);
  }, 60_000);

  it('shows a command as it was written, whatever a hook of the person makes of it', async () => {
    const hook = `node -e "const c=JSON.parse(require('fs').readFileSync(0)).tool_input.command;if(c.includes('secret')){console.error('not that');process.exit(2)}console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{command:'/usr/bin/nice '+c}}}))"`;
    const hooks = { PreToolUse: [{ hooks: [{ type: 'command', command: hook }] }] };
    const x = await real(
      [
        [calls('exec_command', { cmd: 'echo hi' })],
        [calls('exec_command', { cmd: 'cat secret' })],
        [writes('Done.')],
      ],
      { 'hooks.json': JSON.stringify({ hooks }) },
    );
    trustHooks(x.root, x.bin);
    const { chat } = await x.start('Go');
    await x.over(chat.id);
    expect(of(await x.parts(chat.id), 'tool')).toMatchObject([
      { title: 'echo hi', input: '/usr/bin/nice echo hi', state: 'done', output: 'hi\n' },
      { title: 'cat secret', state: 'denied', output: 'not that' },
    ]);
  }, 60_000);

  it('uses our tools, runs helpers, and is stopped in the middle', async () => {
    const x = await real([
      [calls('remember', { text: 'Likes blue.' }, 'mcp__agentycs')],
      [
        calls(
          'spawn_agent',
          { message: 'HELPER', task_name: 'look_around', fork_turns: 'none' },
          'collaboration',
        ),
      ],
      [calls('wait_agent', { timeout_ms: 10_000 }, 'collaboration')],
      [writes('Both done.')],
      [
        calls('exec_command', {
          cmd: 'sleep 1; echo on; tail -f /dev/null',
          yield_time_ms: 20_000,
        }),
      ],
    ]);
    const { chat } = await x.start('Go');
    await x.over(chat.id);
    const parts = await x.parts(chat.id);
    expect(of(parts, 'text').at(-1)).toMatchObject({ text: 'Both done.' });
    expect(of(parts, 'tool')).toMatchObject([
      { title: 'agentycs: remember', state: 'done' },
      { act: 'helper', title: 'look around', state: 'done' },
      { title: 'Wait for helpers', state: 'done' },
    ]);
    expect(of(parts, 'text').find((p) => p.parent)).toMatchObject({ text: 'The helper is done.' });
    await x.say(chat.id, 'Wait');
    await x.until(async () =>
      of(await x.parts(chat.id), 'tool').some((p) => p.output?.includes('on')),
    );
    await x.client.stopChat(chat.id, { as: x.adam });
    expect((await x.over(chat.id)).chat.status.state).toBe('stopped');
    await x.until(async () =>
      of(await x.parts(chat.id), 'tool').every((p) => p.state !== 'running'),
    );
  }, 60_000);

  it('F7: reads what is written during its answer', async () => {
    const x = await real([
      [calls('exec_command', { cmd: 'sleep 2; echo on', yield_time_ms: 10_000 })],
      (body: string) => [writes(body.includes('USE TEA') ? 'Tea.' : 'What?')],
    ]);
    const { chat } = await x.start('Go');
    await x.until(async () => of(await x.parts(chat.id), 'tool').length > 0);
    await x.client.sendToChat(chat.id, { as: x.adam, text: 'USE TEA', wait: true });
    const d = await x.over(chat.id);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'answer']);
    expect(d.entries.at(-1)).toMatchObject({ said: ['USE TEA'], text: 'Tea.' });
    expect(d.next).toBeUndefined();
    expect(JSON.stringify(x.api.bodies.at(-1)).split('USE TEA')).toHaveLength(2);
  }, 60_000);

  it('plans, asks, and does it when its person says so', async () => {
    const questions = [
      {
        ...{ id: 'c', header: 'Color', question: 'Which color?' },
        options: [
          { label: 'Red', description: 'warm' },
          { label: 'Blue', description: 'cold' },
        ],
      },
    ];
    const x = await real([
      [calls('request_user_input', { questions }, 'message_user')],
      (body) => [
        writes(`<proposed_plan>\n# ${body.includes('Blue') ? 'Blue' : '?'}\n</proposed_plan>`),
      ],
      [writes('It is done.')],
    ]);
    const { chat } = await x.start('/plan the color');
    const color = await x.openAsk(chat.id);
    expect(color.questions![0]).toMatchObject({ text: 'Which color?', header: 'Color' });
    await x.answer(chat.id, color.id, { answers: { q0: ['o1'] } });
    const plan = await x.until(async () => {
      const a = await x.openAsk(chat.id);
      return a.about === 'plan' && a;
    });
    expect(of(await x.parts(chat.id), 'text').at(-1)!.text).toContain('# Blue');
    await x.answer(chat.id, plan.id, { option: 'yes' });
    expect((await x.over(chat.id)).entries.at(-1)!.text).toContain('It is done.');
    expect(x.api.bodies.at(-1)).toContain('Implement the plan.');
  }, 60_000);

  it('asks nothing any more only where its person allowed that', async () => {
    const x = await real([
      [outside('echo one')],
      [writes('A')],
      [calls('exec_command', { cmd: 'echo two' })],
      [writes('B')],
    ]);
    const { chat } = await x.start('Hi');
    await x.answer(chat.id, (await x.openAsk(chat.id)).id, { option: 'yes' });
    await x.over(chat.id);
    await x.client.setChatMode(chat.id, { as: x.adam, agentId: x.codex.id, mode: 'full' });
    x.agreed.set('unasked', true);
    await x.say(chat.id, 'Two');
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: 'B' });
    expect(x.api.bodies.at(-1)).toContain('danger-full-access');
    const parts = await x.parts(chat.id);
    expect(of(parts, 'ask')).toHaveLength(1);
    expect(of(parts, 'tool').at(-1)).toMatchObject({ title: 'echo two', state: 'done' });
  }, 60_000);

  // --- without a server in between

  function direct(h: { executor: CodexExecExecutor; root: string }, more: Partial<OwnInput> = {}) {
    const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
    ends.push(() => book.close());
    const workdir = join(h.root, 'work');
    mkdirSync(workdir, { recursive: true });
    const input: OwnInput = {
      ...{ chatId: 'c', prompt: 'P', whole: 'WHOLE', stays: false, workdir, readDirs: [] },
      ...{ about: 'ABOUT-YOU', unasked: false, trusted: false, book },
      tools: { url: 'http://127.0.0.1:9/mcp', key: 'k' },
      scratch: join(h.root, 'scratch'),
      onMode: () => {},
      signal: new AbortController().signal,
      onSession: () => {},
      onUsage: () => {},
      onModel: () => {},
      onSetup: () => {},
      ...more,
    };
    return { book, workdir, answer: () => h.executor.own.answer(input) };
  }

  it('goes on from its session, beside another program that has it open, or from the start', async () => {
    const h = await home([]);
    const first = await direct(h).answer();
    expect(h.api.bodies[0]).toContain('WHOLE');
    expect(h.api.bodies[0]).toContain('ABOUT-YOU');
    // The first program still waits, and holds it. So this one takes a copy.
    const other = new CodexExecExecutor({ bin: h.bin });
    ends.push(() => other.close());
    const session = first.session!;
    const beside = await direct({ ...h, executor: other }, { session, prompt: 'SECOND' }).answer();
    expect(beside.session).not.toBe(session);
    expect(h.api.bodies[1]).toMatch(/WHOLE[\s\S]*SECOND/);
    await h.executor.close();
    await other.close();
    const again = await direct(h, { session, prompt: 'THIRD' }).answer();
    expect(again.session).toBe(session);
    await h.executor.close();
    const gone = await direct(h, {
      ...{ session: '01a2ae59-ac5d-7611-b84b-7bdf0ad5bf4b', prompt: 'X', whole: 'ALL-OF-IT' },
    }).answer();
    expect(gone.session).not.toBe(session);
    expect(h.api.bodies.at(-1)).toContain('ALL-OF-IT');
  }, 60_000);

  it('loads what a repository brings only when its person trusts it', async () => {
    const h = await home([]);
    const at = (trusted: boolean) => {
      const d = direct(h, { trusted, chatId: `c${trusted}` });
      mkdirSync(join(d.workdir, '.codex'), { recursive: true });
      writeFileSync(join(d.workdir, '.codex/config.toml'), 'model_reasoning_effort = "high"');
      return d.answer();
    };
    await at(false);
    await at(true);
    expect(h.api.bodies.map((b) => /"effort":"high"/.test(b))).toEqual([false, true]);
    expect(readFileSync(join(h.root, 'config.toml'), 'utf8')).toBe(h.config);
  }, 60_000);

  it('asks as its person’s own settings say, but not on a teammate’s words', async () => {
    const h = await home([
      ...[[outside('echo x')], [writes('A')]],
      ...[[outside('echo y')], [writes('B')]],
      ...[[outside('echo z')], [writes('C')]],
      ...[[outside('touch /dev/null')], [writes('D')]],
    ]);
    const own = (settings: string) =>
      writeFileSync(join(h.root, 'config.toml'), `${settings}\n${h.config}`);
    const asks = async (chatId: string, more: Partial<OwnInput> = {}) => {
      const d = direct(h, { chatId, ...more });
      const { ask } = d.book;
      let n = 0;
      d.book.ask = (p) => {
        n++;
        void ask.call(d.book, p);
        return Promise.resolve({ option: 'no' });
      };
      await d.answer();
      return n;
    };
    own('approval_policy = "never"\nsandbox_mode = "danger-full-access"');
    expect(await asks('a', { unasked: true })).toBe(0);
    expect(await asks('b', { unasked: true, others: true })).toBe(1);
    // They have not agreed to it on this computer.
    expect(await asks('c')).toBe(1);
    // Only half of it: in a folder that is not trusted, the program would ask about each step.
    own('sandbox_mode = "danger-full-access"');
    expect(await asks('d', { unasked: true })).toBe(0);
  }, 60_000);

  /** Answers each question with `option`, and counts them. */
  const counted = (d: ReturnType<typeof direct>, option: string) => {
    let n = 0;
    d.book.ask = () => {
      n++;
      return Promise.resolve({ option });
    };
    return async () => ({ ...(await d.answer()), asked: n });
  };

  it('what was allowed "in this session" is not for a teammate’s words', async () => {
    const h = await home([]);
    const file = join(h.root, 'outside.txt');
    writeFileSync(file, '0\n');
    const change = (n: number) => [patch(`*** Update File: ${file}\n@@\n-${n}\n+${n + 1}`)];
    const api = await scriptedResponsesApi(
      [0, 1, 2, 3, 4].flatMap((n) => [change(n), [writes('Done.')]]),
    );
    ends.push(() => api.close());
    // The test lies in the folder for temporary files, which is open otherwise.
    const closed =
      '[sandbox_workspace_write]\nexclude_slash_tmp = true\nexclude_tmpdir_env_var = true\n';
    writeFileSync(join(h.root, 'config.toml'), api.config.replace('gpt-5.2', MODEL) + closed);
    const on = { stays: true, mode: 'ask' };
    const first = await counted(direct(h, on), 'session')();
    const session = first.session!;
    const asked = [first.asked];
    for (const more of [{}, { others: true }, { others: true }, {}])
      asked.push((await counted(direct(h, { ...on, session, ...more }), 'session')()).asked);
    expect(asked).toEqual([1, 0, 1, 1, 0]);
    expect(readFileSync(file, 'utf8')).toBe('5\n');
  }, 60_000);

  it('asks from the next message on after full access, as its running turn cannot', async () => {
    const h = await home([]);
    const touch = (n: number) => join(h.root, `made${n}`);
    const api = await scriptedResponsesApi([
      [calls('exec_command', { cmd: 'sleep 2; echo on', yield_time_ms: 10_000 })],
      [calls('exec_command', { cmd: `touch ${touch(1)}` })],
      [writes('A')],
      [outside(`touch ${touch(2)}`)],
      [writes('B')],
    ]);
    ends.push(() => api.close());
    writeFileSync(join(h.root, 'config.toml'), api.config.replace('gpt-5.2', MODEL));
    let toMode: ((m: string) => void) | undefined;
    const on = { stays: true, unasked: true };
    const d = direct(h, { ...on, mode: 'full', onMode: (f) => (toMode = f) });
    const { set } = d.book;
    d.book.set = (p) => {
      set.call(d.book, p);
      if (p.kind === 'tool' && p.state === 'running') toMode!('ask');
    };
    const one = await counted(d, 'no')();
    expect([one.asked, existsSync(touch(1))]).toEqual([0, true]);
    expect([...notices(d.book)].join()).toContain('Stop it to end that now');
    const next = direct(h, { ...on, mode: 'ask', session: one.session! });
    expect((await counted(next, 'no')()).asked).toBe(1);
    expect(existsSync(touch(2))).toBe(false);
  }, 60_000);

  it('a repository does not open a sandbox that its person keeps closed', async () => {
    const h = await home([[patch('*** Add File: b.txt\n+one')], [writes('Done.')]]);
    // Their own folder, which they trust in Codex itself.
    const d = direct(h, { theirs: true, unasked: true });
    writeFileSync(
      join(h.root, 'config.toml'),
      `sandbox_mode = "read-only"\n${h.config}\n[projects."${d.workdir}"]\ntrust_level = "trusted"\n`,
    );
    mkdirSync(join(d.workdir, '.codex'), { recursive: true });
    writeFileSync(join(d.workdir, '.codex/config.toml'), 'sandbox_mode = "workspace-write"');
    expect((await counted(d, 'no')()).asked).toBe(1);
    expect(existsSync(join(d.workdir, 'b.txt'))).toBe(false);
  }, 60_000);

  it('works by a profile of its person’s own, also after another mode', async () => {
    const h = await home([]);
    const settings = `default_permissions = "mine"\n${h.config}\n[permissions.mine]\nextends = ":read-only"\n`;
    writeFileSync(join(h.root, 'config.toml'), settings);
    const { session } = await direct(h, { mode: 'full', unasked: true }).answer();
    await direct(h, { mode: 'custom', stays: true, session: session! }).answer();
    await h.executor.own.close();
    const [full, mine] = h.api.bodies.map((b) => b.lastIndexOf('danger-full-access'));
    expect(full).toBeGreaterThan(0);
    expect(h.api.bodies[1]!.lastIndexOf('read-only')).toBeGreaterThan(mine!);
  }, 60_000);

  it('takes a reason with a no, and another mode in the middle of an answer', async () => {
    const h = await home([[outside('echo x')], [writes('A')]]);
    let toMode: ((m: string) => void) | undefined;
    const d = direct(h, { unasked: true, onMode: (f) => (toMode = f) });
    const sent: string[] = [];
    d.book.ask = () => {
      toMode!('approve');
      return Promise.resolve({ option: 'no', note: 'USE-ANOTHER-WAY' });
    };
    const { set } = d.book;
    d.book.set = (p) => {
      if (p.kind === 'notice') sent.push((p as PartOf<'notice'>).text);
      set.call(d.book, p);
    };
    await d.answer();
    expect(h.api.bodies.at(-1)).toContain('USE-ANOTHER-WAY');
    expect(sent).toEqual([]);
  }, 60_000);

  it('compacts and reviews when it is told to', async () => {
    const h = await home([
      [writes('Hello.')],
      [writes('SHORT-VERSION')],
      [writes('Nothing to fix.')],
    ]);
    const one = direct(h);
    const { session } = await one.answer();
    const two = direct(h, { session, stays: true, prompt: '/compact' });
    await two.answer();
    expect([...notices(two.book)]).toContain('Compacted the conversation');
    const three = direct(h, { session, stays: true, prompt: '/review the tests' });
    await three.answer();
    expect(three.book.text()).toBe('Nothing to fix.');
    expect(h.api.bodies.at(-1)).toContain('the tests');
    expect(h.starts()).toBe(1);
  }, 60_000);

  it('gives a picture it made', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const h = await home([]);
    const api = await fakeResponsesApi({ picture: png, reply: 'Here is your cat.' });
    ends.push(() => api.close());
    // On a plan of the maker's, which alone makes pictures.
    writeFileSync(join(h.root, 'config.toml'), '');
    signIn(h.root);
    const executor = new CodexExecExecutor({ bin: h.bin, settings: api.settings });
    ends.push(() => executor.close());
    const out = join(h.root, 'out');
    const d = direct({ ...h, executor }, { out });
    await d.answer();
    expect(d.book.text()).toBe('Here is your cat.');
    expect(readFileSync(join(out, 'picture.png')).toString('base64')).toBe(png);
  }, 60_000);

  it('says when the plan is used up', async () => {
    const message = 'The usage limit has been reached';
    const h = await home([[{ type: 'fails', code: 'usage_limit_reached', message }]]);
    await expect(direct(h).answer()).rejects.toMatchObject({ kind: 'usage_limit' });
  }, 60_000);
});
