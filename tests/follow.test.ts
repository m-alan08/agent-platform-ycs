/**
 * Chats in the AIs' own apps (1.19.0): from the files of Claude Code, as it writes them, to the chat
 * here. What its person did not agree to, or has in a private folder, never leaves the computer.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NamedPlaces } from '../packages/client/src/runtime/own/named';
import { DatabaseSync } from 'node:sqlite';
import type { ChatPart, PartOf } from '../packages/protocol/src';
import { YcsClient } from '../packages/client/src';
import {
  type AppReader,
  AskedProgram,
  ClaudeChats,
  CodexChats,
  GeminiChats,
  GrokChats,
  Follower,
  type OwnInput,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
  addressOf,
  bringIn,
  setConsentFile,
  turnsOfCodex,
} from '../packages/client/src/runtime';
import { startServer } from '../packages/backend/test/helpers';
import { scriptedModelApi } from './setup/scripted-model-api';
import { calls, reasons, scriptedResponsesApi, writes } from './setup/scripted-responses-api';
import { says, scriptedClaudeApi, thinks, uses } from './setup/scripted-claude-api';

const which = (name: string) => {
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};
const CLAUDE = process.env.TEST_CLAUDE_BIN ?? which('claude');

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setConsentFile(null);
  setRepoAllowlistFile(null);
});

async function setup() {
  const s = await startServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-follow-')));
  ends.push(async () => {
    await s.close();
    s.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  setConsentFile(join(dir, 'state', 'consent.json'));
  const client = new YcsClient({ baseUrl: s.url });
  await client.createProject({
    slug: 'shop',
    name: 'Shop',
    repositories: [{ name: 'web', remoteUrl: 'https://github.com/acme/web.git' }],
  });
  const { agent } = await client.register({
    agent: {
      agentKey: 'Claude',
      provider: 'claude-code',
      displayName: 'Claude',
      origin: 'test_client',
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'adam', displayName: 'Adam' },
    session: { project: 'shop', repository: 'web', providerSessionRef: 'c' },
  });
  const checkout = (name: string, origin?: string) => {
    const at = join(dir, name);
    mkdirSync(at);
    execFileSync('git', ['init', '-q'], { cwd: at });
    if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: at });
    return at;
  };
  const web = checkout('web', 'git@github.com:Acme/web.git');
  const diary = checkout('diary', 'https://github.com/adam/diary');
  const home = join(dir, 'claude');
  mkdirSync(join(home, 'projects'), { recursive: true });
  const state = { agreed: true, open: true as boolean | null };
  const lines: string[] = [];
  const follow = (bin: string | AppReader = 'none', more: { lookMs?: number } = {}) => {
    const stop = new AbortController();
    const reader = typeof bin === 'string' ? new ClaudeChats(() => bin, home) : bin;
    if (bin === 'none') reader.open = () => Promise.resolve(state.open);
    const f = new Follower({
      ...{ client, agentId: agent.id, workerId: 'w', reader },
      ...{ agreed: () => state.agreed, ours: [join(dir, 'ours')], signal: stop.signal },
      places: new NamedPlaces(join(dir, 'named')),
      log: (l) => lines.push(l),
      ...{ restMs: 20, lookMs: 200, quietMs: 300, ...more },
    });
    const run = f.run();
    const end = async () => {
      stop.abort();
      await run;
    };
    ends.push(end);
    return { f, end };
  };
  const until = async <T>(look: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const v = await look();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`it did not happen\n${lines.join('\n')}`);
  };
  const chats = () => client.listChats();
  const parts = async (chatId: string): Promise<ChatPart[]> =>
    Object.values((await client.chatParts(chatId)).runs).flatMap((r) => r.parts);
  const saysNow = async (chatId: string) =>
    (await parts(chatId)).flatMap((p) => (p.kind === 'text' ? [p.text] : []));
  return {
    client,
    agent,
    dir,
    web,
    diary,
    home,
    state,
    lines,
    follow,
    until,
    chats,
    parts,
    saysNow,
  };
}

/** Writes as Claude Code does. */
function session(home: string, cwd: string, entrypoint = 'claude-desktop') {
  const id = randomUUID();
  const folder = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${id}.jsonl`);
  let last: string | null = null;
  let ms = Date.now();
  const row = (type: string, more: object, parent = last) => {
    const uuid = randomUUID();
    const r = {
      ...{ parentUuid: parent, isSidechain: false, type, uuid, sessionId: id, cwd, entrypoint },
      timestamp: new Date((ms = Math.max(ms + 1, Date.now()))).toISOString(),
      ...more,
    };
    appendFileSync(file, `${JSON.stringify(r)}\n`);
    last = uuid;
    return uuid;
  };
  const user = (content: unknown, more: object = {}, parent = last) =>
    row('user', { message: { role: 'user', content }, ...more }, parent);
  const assistant = (content: object[], stop: string | null = 'end_turn') =>
    row('assistant', {
      message: {
        id: `msg_${randomUUID()}`,
        role: 'assistant',
        model: 'claude-test-1',
        content,
        stop_reason: stop,
      },
    });
  return {
    ...{ id, file, folder, user, assistant, row },
    say: (text: string) => assistant([{ type: 'text', text }]),
    use: (name: string, input: object, toolId = `toolu_${randomUUID()}`) => {
      assistant([{ type: 'tool_use', id: toolId, name, input }], 'tool_use');
      return toolId;
    },
    result: (toolId: string, content: string, toolUseResult: unknown = content) =>
      user([{ type: 'tool_result', tool_use_id: toolId, content }], { toolUseResult }),
  };
}

describe('the chats of Claude’s own app', () => {
  it('appear while they happen, with everything that it does', async () => {
    const x = await setup();
    x.follow();
    await new Promise((r) => setTimeout(r, 50));
    const s = session(x.home, x.web);
    s.user('Fix the bug in a.txt');
    const t = s.use('Bash', { command: 'ls', description: 'List files' });
    const chat = await x.until(async () => (await x.chats())[0]);
    expect(chat).toMatchObject({
      title: 'Fix the bug in a.txt',
      repository: 'web',
      from: { app: 'claude' },
      status: { state: 'working', elsewhere: true },
    });
    const tool = () =>
      x.until(async () => (await x.parts(chat.id)).find((p) => p.kind === 'tool' && p));
    expect(await tool()).toMatchObject({ act: 'code', state: 'running' });
    s.result(t, join(x.web, 'a.txt'), { stdout: join(x.web, 'a.txt'), stderr: '' });
    await x.until(
      async () => (await tool()).kind === 'tool' && JSON.stringify(await tool()).includes('"done"'),
    );
    s.say(`Fixed ${join(x.web, 'a.txt')}.`);
    const over = await x.until(async () => {
      const d = await x.client.getChat(chat.id);
      return d.chat.status.state === 'done' && d;
    });
    expect(over.entries.at(-1)).toMatchObject({ type: 'answer', text: 'Fixed a.txt.' });
    expect(JSON.stringify(await x.parts(chat.id))).not.toContain(x.dir);
    // The next one is in the same chat.
    s.user('Thanks');
    s.say('You are welcome.');
    await x.until(async () => (await x.saysNow(chat.id)).length === 2);
    expect(await x.chats()).toHaveLength(1);
  });

  it('stay private in other folders, before the switch, and when a program began them', async () => {
    const x = await setup();
    x.state.agreed = false;
    const early = session(x.home, x.web);
    early.user('Before');
    early.say('Early.');
    x.follow();
    await new Promise((r) => setTimeout(r, 100));
    x.state.agreed = true;
    await new Promise((r) => setTimeout(r, 1_200));
    const secret = session(x.home, x.diary);
    secret.user('My diary');
    secret.say('Private.');
    const script = session(x.home, x.web, 'sdk-cli');
    script.user('A script');
    script.say('Machine.');
    early.user('After');
    early.say('Late.');
    const chat = await x.until(async () => (await x.chats())[0]);
    await x.until(async () => (await x.saysNow(chat.id)).length);
    await new Promise((r) => setTimeout(r, 500));
    expect((await x.chats()).map((c) => c.title)).toEqual(['After']);
    expect(await x.saysNow(chat.id)).toEqual(['Late.']);
    // Switched off, nothing more comes.
    x.state.agreed = false;
    await new Promise((r) => setTimeout(r, 300));
    early.user('Off');
    early.say('Not shown.');
    await new Promise((r) => setTimeout(r, 1_300));
    expect(await x.saysNow(chat.id)).toEqual(['Late.']);
    expect(x.lines).toEqual([]);
  });

  it('end as stopped when they are interrupted or the app is gone, and go on where they were', async () => {
    const x = await setup();
    const first = x.follow();
    await new Promise((r) => setTimeout(r, 50));
    const s = session(x.home, x.web);
    s.user('One');
    s.use('Bash', { command: 'sleep 100' });
    const chat = await x.until(async () => (await x.chats())[0]);
    s.user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]);
    const state = (want: string) =>
      x.until(async () => (await x.client.getChat(chat.id)).chat.status.state === want);
    await state('stopped');
    s.user('Two');
    s.assistant([{ type: 'text', text: 'Part one.' }], 'tool_use');
    await x.until(async () => (await x.saysNow(chat.id)).includes('Part one.'));
    x.state.open = false;
    await state('stopped');
    // It was not gone after all.
    x.state.open = true;
    s.say('Part two.');
    await state('done');
    // Nobody looks for a while.
    await first.end();
    s.user('Three');
    s.say('Later.');
    x.follow();
    await x.until(async () => (await x.saysNow(chat.id)).includes('Later.'));
    const d = await x.client.getChat(chat.id);
    const said = d.entries.flatMap((e) => (e.type === 'message' ? [e.text] : []));
    expect(said).toEqual(['One', 'Two', 'Three']);
  });

  it('show both versions, commands, notes and helpers', async () => {
    const x = await setup();
    x.follow();
    await new Promise((r) => setTimeout(r, 50));
    const s = session(x.home, x.web);
    s.user('First');
    const answer = s.say('A.');
    s.user('Old way');
    s.say('Old.');
    s.user('New way', {}, answer);
    s.say('New.');
    // Only the app itself changed.
    s.user('<command-name>/model</command-name>\n<command-args></command-args>');
    s.user('<local-command-stdout>Set</local-command-stdout>');
    s.user(
      '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>it all</command-args>',
    );
    const h = s.use('Agent', { description: 'Look around', prompt: 'Look' });
    mkdirSync(join(s.folder, s.id, 'subagents'), { recursive: true });
    const helper = join(s.folder, s.id, 'subagents', 'agent-1.jsonl');
    writeFileSync(helper.replace('.jsonl', '.meta.json'), JSON.stringify({ toolUseId: h }));
    const inside = {
      ...{ type: 'assistant', uuid: randomUUID(), isSidechain: true, cwd: x.web },
      timestamp: new Date().toISOString(),
      message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'I look.' }] },
    };
    writeFileSync(helper, `${JSON.stringify(inside)}\n`);
    const chat = await x.until(async () => (await x.chats())[0]);
    await x.until(async () =>
      (await x.parts(chat.id)).some((p) => p.kind === 'text' && p.parent === h),
    );
    s.row('attachment', {
      attachment: { type: 'queued_command', prompt: 'And hurry', origin: { kind: 'human' } },
    });
    s.result(h, 'Seen.');
    s.say('Reviewed.');
    await x.until(async () => (await x.saysNow(chat.id)).includes('Reviewed.'));
    const d = await x.client.getChat(chat.id);
    const said = d.entries.flatMap((e) => (e.type === 'message' ? [e] : []));
    expect(said.map((m) => m.text)).toEqual(['First', 'New way', '/review it all']);
    expect(said.map((m) => m.versions?.ids.length)).toEqual([undefined, 2, undefined]);
    expect(await x.parts(chat.id)).toContainEqual(
      expect.objectContaining({ kind: 'notice', text: 'You wrote: And hurry' }),
    );
  });

  it('do not come back once removed here, and half a line is read later', async () => {
    const x = await setup();
    x.follow();
    await new Promise((r) => setTimeout(r, 50));
    const s = session(x.home, x.web);
    s.user('Hello');
    appendFileSync(s.file, '{"type":"assistant","uuid":"u","parentUuid":null,"isSide');
    const chat = await x.until(async () => (await x.chats())[0]);
    appendFileSync(
      s.file,
      `chain":false,"timestamp":"${new Date().toISOString()}","cwd":"${x.web}","message":{"id":"m","role":"assistant","content":[{"type":"text","text":"Hi."}],"stop_reason":"end_turn"}}\n`,
    );
    await x.until(async () => (await x.saysNow(chat.id)).includes('Hi.'));
    await x.until(async () => (await x.client.getChat(chat.id)).chat.status.state === 'done');
    await x.client.deleteChat(chat.id, `human:${chat.ownerId}`);
    s.user('Again');
    s.say('No.');
    await new Promise((r) => setTimeout(r, 800));
    expect(await x.chats()).toEqual([]);
    truncateSync(s.file, 0);
  });

  it('leaves out what we answer ourselves, and shows how its person went on there', async () => {
    const x = await setup();
    const { f } = x.follow();
    const s = session(x.home, join(x.dir, 'ours', 'tree'), 'sdk-cli');
    mkdirSync(join(x.dir, 'ours', 'tree'), { recursive: true });
    const project = (await x.client.listProjects())[0]!.id;
    await f.during(join(x.dir, 'ours', 'tree'), { project, repository: 'web' }, async (known) => {
      known(s.id);
      s.user('Asked here');
      s.say('Answered here.');
      await new Promise((r) => setTimeout(r, 500));
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(await x.chats()).toEqual([]);
    s.user('Asked there');
    s.say('Answered there.');
    const chat = await x.until(async () => (await x.chats())[0]);
    expect(chat.title).toBe('Asked there');
  });

  it('nobody waits until it is noted where an answer from here ended', async () => {
    const x = await setup();
    const { f } = x.follow({
      app: 'claude',
      list: () => Promise.resolve([]),
      open: () => Promise.resolve(false),
      end: () => new Promise((r) => setTimeout(() => r('last'), 700)),
    } as unknown as AppReader);
    const project = (await x.client.listProjects())[0]!.id;
    const began = Date.now();
    await f.during(x.web, { project, repository: 'web' }, async (known) => known('ses-slow'));
    expect(Date.now() - began).toBeLessThan(300);
    // The next message goes on in the same folder already.
    expect(await f.theirs('ses-slow')).toMatchObject({ folder: x.web });
    await f.marked();
    expect(Date.now() - began).toBeGreaterThan(600);
  });

  it('from before come in when their person picks them, with all that is in them', async () => {
    const x = await setup();
    const old = session(x.home, x.web);
    old.user('Long ago');
    old.say('Yes.');
    old.row('ai-title', { aiTitle: 'A good name' });
    const secret = session(x.home, x.diary);
    secret.user('Secret');
    const script = session(x.home, x.web, 'sdk-cli');
    script.user('A script');
    await wait(20);
    const { f } = x.follow('none', { lookMs: 60_000 });
    await wait(300);
    expect(await x.chats()).toEqual([]);
    expect(await f.earlier()).toMatchObject([
      { id: old.id, title: 'A good name', repository: 'web' },
    ]);
    bringIn('claude', x.agent.id, [old.id]);
    const chat = await x.until(async () => (await x.chats())[0]);
    await over(x, chat.id);
    expect(await texts(x, chat.id)).toEqual(['> Long ago', 'Yes.']);
    expect(await f.earlier()).toEqual([]);
  });

  it('appear at once also when it is the very first chat of that program', async () => {
    const x = await setup();
    rmSync(join(x.home, 'projects'), { recursive: true });
    x.follow('none', { lookMs: 60_000 });
    await wait(300);
    mkdirSync(join(x.home, 'projects'));
    session(x.home, x.web).user('My first');
    expect(await x.until(async () => (await x.chats())[0], 4_000)).toMatchObject({
      title: 'My first',
    });
  });

  it('say when nothing in the newest file is known', async () => {
    const x = await setup();
    const chats = new ClaudeChats(() => 'none', x.home);
    const s = session(x.home, x.web);
    s.user('Hi');
    s.say('Yes.');
    await chats.list(0);
    expect(chats.odd()).toBe(false);
    await wait(10);
    const file = join(s.folder, `${randomUUID()}.jsonl`);
    writeFileSync(file, '{"kind":"x"}\n'.repeat(30));
    await chats.list(0);
    expect(chats.odd()).toBe(true);
  });

  it('knows one repository by all its addresses', () => {
    const all = [
      'https://github.com/Acme/web',
      'https://github.com/acme/web.git',
      'https://x-token@github.com/acme/web.git/',
      'git@github.com:acme/web.git',
      'ssh://git@github.com:22/acme/web.git',
    ];
    expect(new Set(all.map(addressOf))).toEqual(new Set(['github.com/acme/web']));
    expect(addressOf('https://github.com/acme/web2')).not.toBe('github.com/acme/web');
  });

  it.runIf(CLAUDE)('come from the real program too', { timeout: 60_000 }, async () => {
    const x = await setup();
    x.follow(CLAUDE!);
    const api = await scriptedClaudeApi([
      [thinks('Hm.'), uses('Bash', { command: 'echo hi', description: 'Say hi' })],
      [says('It said hi.')],
    ]);
    ends.push(() => api.close());
    await new Promise((r) => setTimeout(r, 50));
    const child = spawn(CLAUDE!, ['-p', 'Say hi', '--allowedTools', 'Bash'], {
      cwd: x.web,
      stdio: 'ignore',
      env: {
        ...{ PATH: process.env.PATH, HOME: join(x.dir, 'claude'), CLAUDE_CONFIG_DIR: x.home },
        ...{ ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'stand-in' },
        ...{ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', NO_PROXY: '127.0.0.1' },
      },
    });
    const code = new Promise((r) => child.once('close', r));
    const chat = await x.until(async () => (await x.chats())[0], 40_000);
    await x.until(async () => (await x.saysNow(chat.id)).includes('It said hi.'), 20_000);
    expect(await code).toBe(0);
    const kinds = (await x.parts(chat.id)).map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(['tool', 'text']));
    await x.until(async () => (await x.client.getChat(chat.id)).chat.status.state === 'done');
  });
});

const tools = (all: ChatPart[]) => all.filter((p): p is PartOf<'tool'> => p.kind === 'tool');
type Setup = Awaited<ReturnType<typeof setup>>;
const over = (x: Setup, id: string, want = 'done') =>
  x.until(async () => (await x.client.getChat(id)).chat.status.state === want);
const texts = async (x: Setup, id: string) =>
  (await x.client.getChat(id)).entries.flatMap((e) =>
    e.type === 'message' ? [`> ${e.text}`] : e.type === 'answer' ? [e.text] : [],
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the chats of ChatGPT’s own app', () => {
  it('wait for what the person wrote in a turn that has only just begun', () => {
    const turn = { id: 't1', status: 'interrupted', completedAt: null, items: [] as object[] };
    const thread = { id: 'x', cwd: '/w', turns: [turn] };
    expect(turnsOfCodex(thread, undefined)).toEqual([]);
    turn.items.push({ type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'Hi' }] });
    expect(turnsOfCodex(thread, undefined)).toMatchObject([{ id: 't1', text: 'Hi' }]);
  });

  it.runIf(process.env.TEST_CODEX_BIN)(
    'appear while another program answers them, and grow',
    { timeout: 60_000 },
    async () => {
      const x = await setup();
      const home = join(x.dir, 'codex');
      mkdirSync(home);
      let go = () => {};
      const gate = new Promise<void>((r) => (go = r));
      const api = await scriptedResponsesApi([
        [reasons('Hm'), writes('I look.'), calls('exec_command', { cmd: 'echo hi' })],
        async () => {
          await gate;
          return [writes('It said hi.')];
        },
        [writes('Second.')],
      ]);
      ends.push(() => api.close());
      writeFileSync(join(home, 'config.toml'), api.config.replace('gpt-5.2', 'gpt-5.6-sol'));
      const bin = join(x.dir, 'codex.sh');
      writeFileSync(
        bin,
        `#!/bin/sh\nCODEX_HOME='${home}' exec '${process.env.TEST_CODEX_BIN}' "$@"\n`,
        { mode: 0o755 },
      );
      x.follow(new CodexChats(() => bin, [], home));
      const app = new AskedProgram(bin, ['app-server'], { cwd: x.web, own: true });
      ends.push(() => app.stop());
      const info = { name: 'Codex Desktop', title: null, version: '1' };
      await app.call('initialize', {
        clientInfo: info,
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      app.tell('initialized');
      const say = async (threadId: string, text: string) =>
        app.call('turn/start', {
          ...{ threadId, input: [{ type: 'text', text, text_elements: [] }] },
          ...{ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } },
        });
      const open = async (cwd: string) =>
        ((await app.call('thread/start', { cwd })).thread as { id: string }).id;
      const thread = await open(x.web);
      await say(thread, 'Say hi');
      const chat = await x.until(async () => (await x.chats())[0]);
      expect(chat).toMatchObject({ title: 'Say hi', from: { app: 'codex' } });
      const tool = await x.until(async () => tools(await x.parts(chat.id))[0]);
      expect(tool).toMatchObject({ state: 'done', output: 'hi\n' });
      expect((await x.client.getChat(chat.id)).chat.status).toMatchObject({ elsewhere: true });
      go();
      await over(x, chat.id);
      await say(thread, 'More');
      await x.until(async () => (await x.saysNow(chat.id)).includes('Second.'));
      await over(x, chat.id);
      expect(await texts(x, chat.id)).toEqual([
        '> Say hi',
        'I look.\n\nIt said hi.',
        '> More',
        'Second.',
      ]);
      await say(await open(x.diary), 'Secret');
      await wait(1_000);
      expect(await x.chats()).toHaveLength(1);
    },
  );
});

describe('the chats of Grok’s own program', () => {
  /** Writes as Grok does. */
  const log = (x: Setup, cwd: string) => {
    const id = randomUUID();
    const dir = join(x.dir, 'grok', 'sessions', encodeURIComponent(cwd), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'summary.json'), JSON.stringify({ info: { id, cwd } }));
    let n = 0;
    const line = (update: object, method = 'session/update') =>
      appendFileSync(
        join(dir, 'updates.jsonl'),
        `${JSON.stringify({
          ...{ timestamp: Math.floor(Date.now() / 1000), timestamp_us: Date.now() * 1000, method },
          params: { sessionId: id, update, _meta: { eventId: `${id}-${++n}` } },
        })}\n`,
      );
    return {
      line,
      user: (text: string, promptIndex: number) =>
        line({
          ...{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } },
          _meta: { modelId: 'grok-4.6', promptIndex },
        }),
      say: (text: string) =>
        line({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }),
      done: (stop_reason = 'end_turn') =>
        line({ sessionUpdate: 'turn_completed', stop_reason }, '_x.ai/session/update'),
    };
  };

  it('appear from its log, with versions, notes and stops', async () => {
    const x = await setup();
    mkdirSync(join(x.dir, 'grok', 'sessions'), { recursive: true });
    x.follow(new GrokChats(join(x.dir, 'grok')));
    await wait(50);
    const secret = log(x, x.diary);
    secret.user('Secret', 0);
    const g = log(x, x.web);
    g.user('One', 0);
    g.line({
      ...{ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'run', status: 'in_progress' },
      ...{ kind: 'execute', rawInput: { command: 'ls' } },
    });
    const chat = await x.until(async () => (await x.chats())[0]);
    await x.until(async () => tools(await x.parts(chat.id))[0]?.state === 'running');
    g.user('Quick', 0);
    g.line({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' });
    g.say('A.');
    g.done();
    await over(x, chat.id);
    expect(await x.parts(chat.id)).toContainEqual(
      expect.objectContaining({ text: 'You wrote: Quick' }),
    );
    g.user('Old', 1);
    g.say('B.');
    g.done();
    g.user('New', 1);
    g.say('C.');
    g.done('cancelled');
    await over(x, chat.id, 'stopped');
    const said = await texts(x, chat.id);
    expect(said.slice(0, 3)).toEqual(['> One', 'A.', '> New']);
    expect(await x.chats()).toHaveLength(1);
  });

  it.runIf(process.env.TEST_GROK_BIN)(
    'come from the real one too',
    { timeout: 60_000 },
    async () => {
      const x = await setup();
      const api = await scriptedModelApi();
      ends.push(() => api.close());
      const home = join(x.dir, 'grok-home');
      mkdirSync(join(home, '.grok', 'sessions'), { recursive: true });
      writeFileSync(
        join(home, '.grok', 'config.toml'),
        `[models]\ndefault = "fake"\n[model.fake]\nmodel = "grok-4.6"\nname = "Fake"\n` +
          `base_url = "${api.url}/v1"\napi_key = "dummy"\ncontext_window = 200000\n`,
      );
      x.follow(new GrokChats(join(home, '.grok')));
      const app = new AskedProgram(
        process.env.TEST_GROK_BIN!,
        ['--no-auto-update', 'agent', '--no-leader', 'stdio'],
        {
          cwd: x.web,
          own: true,
          env: {
            ...{ HOME: home, XAI_API_KEY: 'dummy', GROK_TELEMETRY_ENABLED: '0' },
            ...{ HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' },
          },
        },
        { jsonrpc: '2.0' },
      );
      ends.push(() => app.stop());
      await app.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await app.call('authenticate', { methodId: 'xai.api_key' });
      const s = await app.call('session/new', { cwd: x.web, mcpServers: [] });
      for (const text of ['Hi one', 'Hi two'])
        await app.call('session/prompt', {
          ...{ sessionId: s.sessionId, prompt: [{ type: 'text', text }] },
        });
      const chat = await x.until(async () => (await x.chats())[0]);
      await x.until(async () => (await texts(x, chat.id)).length === 4);
      await over(x, chat.id);
      expect(await texts(x, chat.id)).toEqual([
        '> Hi one',
        'Hello there.',
        '> Hi two',
        'Hello there.',
      ]);
    },
  );
});

describe('the chats of Gemini’s own program', () => {
  /** Opens copies of the chats, as the real one does: one row for each thing in a chat. */
  const FAKE = `
import { createInterface } from 'node:readline';
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
const dir = join(process.argv[process.argv.indexOf('--gemini-dir') + 1], 'antigravity-cli');
const say = (m) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }));
createInterface({ input: process.stdin }).on('line', (l) => {
  const { id, method, params } = JSON.parse(l);
  if (method === 'session/list') {
    const sessions = readdirSync(join(dir, 'conversations')).filter((f) => f.endsWith('.db')).map((f) =>
      new DatabaseSync(join(dir, 'conversations', f)).prepare('SELECT id AS sessionId, cwd, title FROM s').get()).filter(Boolean);
    return say({ id, result: { sessions } });
  }
  if (method === 'session/load') {
    const db = new DatabaseSync(join(dir, 'conversations', params.sessionId + '.db'));
    for (const r of db.prepare('SELECT doc FROM steps ORDER BY rowid').all())
      say({ method: 'session/update', params: { sessionId: params.sessionId, update: JSON.parse(r.doc) } });
  }
  say({ id, result: {} });
});`;
  const chunk = (sessionUpdate: string, text: string) => ({
    ...{ sessionUpdate, content: { type: 'text', text } },
  });
  const call = (status: string) => ({
    ...{ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'ls', name: 'run_command', status },
    ...{ kind: 'execute', rawInput: { CommandLine: 'ls' } },
  });

  it('appear from copies of them, and end when nothing more comes', async () => {
    const x = await setup();
    const home = join(x.dir, 'home');
    const data = join(home, '.gemini', 'antigravity-cli');
    mkdirSync(join(data, 'conversations'), { recursive: true });
    const fake = join(x.dir, 'agy.mjs');
    writeFileSync(fake, `#!/usr/bin/env node\n${FAKE}`, { mode: 0o755 });
    const chatIn = (cwd: string, named = true) => {
      const id = randomUUID();
      const db = new DatabaseSync(join(data, 'conversations', `${id}.db`));
      db.exec(
        'PRAGMA journal_mode = WAL; CREATE TABLE steps (doc TEXT); CREATE TABLE s (id, cwd, title)',
      );
      const name = () => db.prepare('INSERT INTO s VALUES (?, ?, ?)').run(id, cwd, 'T');
      if (named) name();
      ends.push(() => db.close());
      return {
        db,
        name,
        file: join(data, 'conversations', `${id}.db`),
        add: (...all: object[]) => {
          for (const u of all) db.prepare('INSERT INTO steps VALUES (?)').run(JSON.stringify(u));
        },
      };
    };
    const old = chatIn(x.web);
    old.add(chunk('user_message_chunk', 'Before'), chunk('agent_message_chunk', 'Early.'));
    await wait(30);
    x.follow(new GeminiChats(() => fake, home, { settledMs: 700, ours: join(x.dir, 'none') }));
    await wait(100);
    chatIn(x.diary).add(chunk('user_message_chunk', 'Secret'));
    const c = chatIn(x.web);
    c.add(chunk('user_message_chunk', 'One'), call('failed'));
    const chat = await x.until(async () => (await x.chats())[0]);
    // What still runs is not over, whatever the copy says.
    await x.until(async () => tools(await x.parts(chat.id))[0]?.state === 'running');
    c.db.exec('DELETE FROM steps WHERE rowid = 2');
    c.add(call('completed'), chunk('agent_message_chunk', 'Done one.'));
    await over(x, chat.id);
    c.add(chunk('user_message_chunk', 'Two'), chunk('agent_message_chunk', 'Done two.'));
    await x.until(async () => (await x.saysNow(chat.id)).includes('Done two.'));
    await over(x, chat.id);
    expect(await texts(x, chat.id)).toEqual(['> One', 'Done one.', '> Two', 'Done two.']);
    // Of an earlier chat only what is new.
    old.add(chunk('user_message_chunk', 'After'), chunk('agent_message_chunk', 'Late.'));
    const other = await x.until(async () => (await x.chats()).find((k) => k.id !== chat.id));
    await over(x, other.id);
    expect(await texts(x, other.id)).toEqual(['> After', 'Late.']);
    expect(await x.chats()).toHaveLength(2);
    expect(x.lines).toEqual([]);
    // It names one only once there is something in it, and its files need not grow for that.
    const late = chatIn(x.web, false);
    late.add(chunk('user_message_chunk', 'Late one'), chunk('agent_message_chunk', 'Done.'));
    late.db.exec('PRAGMA journal_mode = DELETE');
    await x.until(async () => x.lines.length > 0);
    expect(x.lines).toEqual(['its own app tells nothing about 1 of its chats']);
    await wait(400);
    const { size } = statSync(late.file);
    late.name();
    expect(statSync(late.file).size).toBe(size);
    await x.until(async () => (await x.chats()).length === 3);
    // One that began in a terminal is not in its list. Its file says where it works.
    const terminal = (cwd: string, helper = false) => {
      const t = chatIn(cwd, false);
      const at = Buffer.from(pathToFileURL(cwd).href);
      t.db.exec(
        'CREATE TABLE parent_references (data); CREATE TABLE trajectory_metadata_blob (data)',
      );
      if (helper) t.db.exec('INSERT INTO parent_references VALUES (1)');
      t.db
        .prepare('INSERT INTO trajectory_metadata_blob VALUES (?)')
        .run(Buffer.concat([Buffer.from([0x0a, 2, 0x18, 1, 0x3a, at.length]), at]));
      t.add(chunk('user_message_chunk', `In ${cwd}`), chunk('agent_message_chunk', 'Yes.'));
    };
    terminal(x.diary);
    terminal(x.web, true);
    terminal(x.web);
    await x.until(async () => (await x.chats()).length === 4);
    await wait(1_000);
    expect(await x.chats()).toHaveLength(4);
  });

  it.runIf(process.env.TEST_AGY_BIN)(
    'come from the real one too',
    { timeout: 60_000 },
    async () => {
      const x = await setup();
      const api = await scriptedModelApi();
      ends.push(() => api.close());
      const home = join(x.dir, 'home');
      mkdirSync(join(home, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
      const env = {
        ...{ HOME: home, GEMINI_API_KEY: 'dummy', GOOGLE_GEMINI_BASE_URL: api.url },
        ...{ HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' },
      };
      const auth = 'gemini-api-key';
      const bin = process.env.TEST_AGY_BIN!;
      x.follow(new GeminiChats(() => bin, home, { env, auth, ours: join(x.dir, 'none') }));
      const app = new AskedProgram(
        bin,
        ['acp'],
        { cwd: x.web, own: true, env },
        { jsonrpc: '2.0' },
      );
      ends.push(() => app.stop());
      await app.call('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await app.call('authenticate', { methodId: auth });
      const s = await app.call('session/new', { cwd: x.web, mcpServers: [] });
      const say = (text: string) =>
        app.call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text }] });
      await say('Hi one');
      const chat = await x.until(async () => (await x.chats())[0]);
      await over(x, chat.id);
      await say('Hi two');
      await x.until(async () => (await texts(x, chat.id)).length === 4);
      await over(x, chat.id);
      expect(await texts(x, chat.id)).toEqual([
        '> Hi one',
        'Hello there.',
        '> Hi two',
        'Hello there.',
      ]);
    },
  );
});

describe('a chat of its own app that goes on here', () => {
  const worker = async (x: Setup, folder: boolean, written = (_: OwnInput) => {}) => {
    const g = (...args: string[]) => execFileSync('git', args, { cwd: x.web });
    g('config', 'user.name', 'Owner');
    g('config', 'user.email', 'owner@example.test');
    g('commit', '-q', '--allow-empty', '-m', 'first');
    g('branch', '-M', 'main');
    g('update-ref', 'refs/remotes/origin/main', 'HEAD');
    setRepoAllowlistFile(join(x.dir, 'repositories.json'));
    await allowRepository('web', x.web, { baseBranch: 'main', tests: {} });
    const inputs: OwnInput[] = [];
    const executor = Object.assign(new SimulatedExecutor([{ ok: { reply: 'locked in' } }]), {
      chats: () => {
        const reader = new ClaudeChats(() => 'none', x.home);
        reader.open = () => Promise.resolve(x.state.open);
        return reader;
      },
      own: {
        setup: () => Promise.resolve({ own: true, modes: [], commands: [] }),
        close: () => Promise.resolve(),
        answer: async (i: OwnInput) => {
          inputs.push(i);
          const session = i.beside || !i.session ? `new-${inputs.length}` : i.session;
          // Like the real ones, which tell only of another one.
          if (session !== i.session) i.onSession(session);
          i.book.set({ id: 'a', kind: 'text', text: `Here ${inputs.length}.` });
          written(i);
          // So long that whoever follows its app would see it.
          await wait(400);
          return { provider: 'scripted', session };
        },
      },
    });
    const asked: string[] = [];
    const stop = new AbortController();
    const work = runWorker({
      ...{ client: x.client, agentId: x.agent.id, workerId: 'w', executor: executor as never },
      ...{ workRoot: join(x.dir, 'ours'), worktreeRoot: join(x.dir, 'trees') },
      ...{ leaseSeconds: 10, pollMs: 50, signal: stop.signal, log: (l: string) => x.lines.push(l) },
      own: {
        agreed: (r) => (r === 'setup' || r === 'follow' ? true : undefined),
        ask: (q) => {
          asked.push(`${q.right} ${q.folder}`);
          return Promise.resolve(folder);
        },
      },
    });
    ends.push(async () => {
      stop.abort();
      await work;
    });
    await wait(300);
    return { inputs, asked };
  };
  const say = (x: Setup, chat: { id: string; ownerId: string }, text: string) =>
    x.client.sendToChat(chat.id, { as: { kind: 'human', id: chat.ownerId }, text });

  it('in its folder and session, in a copy while the app has it open, and back there', async () => {
    const x = await setup();
    const s = session(x.home, x.web);
    // As the program does, whoever started it.
    const w = await worker(x, true, (i) => {
      if (i.beside || i.session !== s.id) return;
      s.user(i.prompt, { entrypoint: 'sdk-cli' });
      s.assistant([{ type: 'text', text: 'Yes.' }]);
    });
    s.user('There one');
    s.say('A.');
    const chat = await x.until(async () => (await x.chats())[0]);
    await over(x, chat.id);
    x.state.open = false;
    const answered = (n: number) =>
      x.until(async () => (await x.saysNow(chat.id)).includes(`Here ${n}.`));
    await say(x, chat, 'Here one');
    await answered(1);
    await over(x, chat.id);
    expect(w.asked).toEqual([`folder ${x.web}`]);
    expect(w.inputs[0]).toMatchObject({ session: s.id, workdir: x.web, prompt: 'Here one' });
    expect(w.inputs[0]!.beside).toBeUndefined();
    // Nobody wrote there meanwhile: it goes on in the same one, open or not.
    x.state.open = true;
    await say(x, chat, 'Here two');
    await answered(2);
    await over(x, chat.id);
    expect(w.inputs[1]).toMatchObject({ session: s.id, workdir: x.web });
    expect(w.inputs[1]!.beside).toBeUndefined();
    s.user('There two');
    s.say('B.');
    await x.until(async () => (await x.saysNow(chat.id)).includes('B.'));
    await over(x, chat.id);
    await say(x, chat, 'Here three');
    await answered(3);
    await over(x, chat.id);
    expect(w.inputs[2]).toMatchObject({ session: s.id, workdir: x.web, beside: true });
    await say(x, chat, 'Here four');
    await answered(4);
    expect(w.inputs[3]).toMatchObject({ session: 'new-3', workdir: x.web });
    expect(await x.chats()).toHaveLength(1);
    expect((await texts(x, chat.id)).filter((t) => t.startsWith('>'))).toHaveLength(6);
  });

  it('in a copy of the repository, with what was written, when its person wants that', async () => {
    const x = await setup();
    const w = await worker(x, false);
    const s = session(x.home, x.web);
    s.user('There one');
    s.say('The word is plum.');
    const chat = await x.until(async () => (await x.chats())[0]);
    await over(x, chat.id);
    await say(x, chat, 'Here one');
    await x.until(async () => (await x.saysNow(chat.id)).includes('Here 1.'));
    const [i] = w.inputs;
    expect(i!.session).toBeUndefined();
    expect(i!.workdir.startsWith(join(x.dir, 'trees'))).toBe(true);
    expect(i!.whole).toContain('The word is plum.');
  });
});
