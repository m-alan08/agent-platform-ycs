/**
 * The mirror (1.19.0): an answer as the AI's own program gives it, with its person's setup, from the
 * real worker through a real backend to whoever has the chat open, and their answers back. With a
 * program that a test writes, and with the real Claude Code before a stand-in for the model.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AgentSetup,
  type ChatPart,
  MAX_CHAT_TEXT,
  type PartOf,
} from '../packages/protocol/src';
import { changed } from '../apps/dashboard/src/lib/chats';
import { YcsClient } from '../packages/client/src';
import {
  ClaudeHeadlessExecutor,
  ExecutorError,
  type OwnInput,
  type OwnProgram,
  type OwnRight,
  PartBook,
  SimulatedExecutor,
  allowRepository,
  askOf,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { online } from '../packages/client/src/runtime/own/online';
import { startServer } from '../packages/backend/test/helpers';
import { ordersFor, reportParts } from '../packages/backend/src/services/mirror';
import { stopChat } from '../packages/backend/src/services/chats';
import { says, scriptedClaudeApi, thinks, uses } from './setup/scripted-claude-api';

const which = (name: string) => {
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};
const CLAUDE = process.env.TEST_CLAUDE_BIN ?? which('claude');
const REPO = 'shop-web';
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});

const SETUP: AgentSetup = {
  own: true,
  modes: [
    { id: 'default', name: 'Ask' },
    { id: 'all', name: 'Everything', unasked: true },
  ],
  mode: 'default',
  commands: [{ name: 'review', hint: 'Looks at it' }],
};

/** A program that does what the test says, one function for each answer. */
class Scripted extends SimulatedExecutor {
  inputs: OwnInput[] = [];
  own: OwnProgram;
  constructor(turns: Array<(i: OwnInput) => unknown>) {
    super([{ ok: { reply: 'locked in' } }]);
    this.own = {
      setup: () => Promise.resolve(SETUP),
      close: () => Promise.resolve(),
      answer: async (i) => {
        this.inputs.push(i);
        i.onSession(i.session ?? 'ses-1');
        await turns.shift()?.(i);
        return { provider: 'scripted', session: i.session ?? 'ses-1' };
      },
    };
  }
}

async function setup(
  executor: ConstructorParameters<typeof Object>[0],
  own: { online?: () => Promise<boolean> } = {},
  now?: () => Date,
) {
  const s = await startServer(undefined, now);
  const dir = mkdtempSync(join(tmpdir(), 'ycs-mirror-'));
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
  const claude = await ai('Claude', 'adam');
  const maya = await ai('MayaBot', 'maya');
  const adam = { kind: 'human' as const, id: claude.developerId };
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
  const reply = { to: () => Promise.resolve(false) };
  const stop = new AbortController();
  const lines: string[] = [];
  const work = runWorker({
    client,
    agentId: claude.id,
    workerId: 'w',
    executor: executor as never,
    workRoot: join(dir, 'runs'),
    worktreeRoot: join(dir, 'trees'),
    leaseSeconds: 10,
    pollMs: 50,
    signal: stop.signal,
    log: (l) => lines.push(l),
    own: {
      ...own,
      agreed: (r) => agreed.get(r),
      ask: (q) => {
        asked.push(q.right);
        return reply.to();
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
  await until(async () => (await client.agentSetup(claude.id)).commands.length > 0);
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
    ...{ s, client, claude, maya, adam, repo, dir, agreed, asked, reply, lines },
    ...{ until, parts, runId, openAsk, over },
    start: (text: string, more: object = {}) =>
      client.startChat({ as: adam, project: 'shop', text, agentId: claude.id, ...more }),
    say: (chatId: string, text: string) => client.sendToChat(chatId, { as: adam, text }),
    answer: async (chatId: string, askId: string, a: object) =>
      client.answerAsk(chatId, askId, { as: adam, runId: await runId(chatId), ...a }),
  };
}

const of = <K extends ChatPart['kind']>(parts: ChatPart[], kind: K) =>
  parts.filter((p): p is PartOf<K> => p.kind === kind);

describe('an answer of an AI’s own program', () => {
  it('shows everything it does, asks its person, and goes on with the answer', async () => {
    let got: unknown;
    const x = await setup(
      new Scripted([
        async ({ book, workdir }) => {
          book.set({ id: 'th', kind: 'thinking', text: 'Hm. ' });
          book.append('th', 'text', 'I look.');
          book.settle('th');
          book.set({
            ...{ id: 't', kind: 'tool', name: 'Bash', act: 'code', title: `${workdir}/a` },
            state: 'running',
          });
          got = await book.ask({
            ...{ id: 'q', about: 'tool', title: 'Run it?' },
            options: [
              { id: 'yes', label: 'Yes', kind: 'yes' },
              { id: 'no', label: 'No', kind: 'no' },
            ],
          });
          book.update('t', 'tool', {
            state: 'done',
            output: `\u001b[31mred\u001b[0m ${homedir()}/x`,
          });
          book.set({ id: 'a', kind: 'text', text: 'It is ' });
          book.append('a', 'text', 'done.');
        },
      ]),
    );
    const { chat } = await x.start('Do it');
    const ask = await x.openAsk(chat.id);
    expect((await x.client.getChat(chat.id)).chat.status).toMatchObject({ asks: true });
    // Only the chat's own person answers, and only what was offered.
    const runId = await x.runId(chat.id);
    const maya = { kind: 'human' as const, id: x.maya.developerId };
    await expect(
      x.client.answerAsk(chat.id, ask.id, { as: maya, runId, option: 'yes' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(x.answer(chat.id, ask.id, { option: 'always' })).rejects.toMatchObject({
      status: 400,
    });
    await x.answer(chat.id, ask.id, { option: 'yes' });
    await expect(x.answer(chat.id, ask.id, { option: 'no' })).rejects.toMatchObject({
      status: 409,
    });
    const d = await x.over(chat.id);
    expect(got).toEqual({ option: 'yes' });
    expect(d.entries.at(-1)).toMatchObject({ type: 'answer', text: 'It is done.', hasParts: true });
    expect((await x.parts(chat.id)).map(({ at: _at, ...p }) => p)).toEqual([
      { id: 'th', kind: 'thinking', text: 'Hm. I look.' },
      expect.objectContaining({ id: 't', title: 'a', state: 'done', output: 'red ~/x' }),
      expect.objectContaining({ id: 'q', state: 'answered', answer: { option: 'yes' } }),
      { id: 'a', kind: 'text', text: 'It is done.' },
    ]);
  });

  it('keeps its session, and tells it only what the person wrote', async () => {
    const reply = ({ book }: OwnInput) => book.set({ id: 'a', kind: 'text', text: 'Yes.' });
    const executor = new Scripted([reply, reply, reply]);
    const x = await setup(executor);
    const { chat } = await x.start('First');
    await x.over(chat.id);
    await x.say(chat.id, 'Second');
    await x.over(chat.id);
    await x.say(chat.id, '/review now');
    await x.over(chat.id);
    expect(executor.inputs.map((i) => [i.session, i.prompt, i.stays])).toEqual([
      [undefined, 'First', false],
      ['ses-1', 'Second', true],
      ['ses-1', '/review now', true],
    ]);
    // A new session would need to know what was said.
    expect(executor.inputs[1]!.whole).toContain('First');
  });

  it('sends what was written meanwhile once it has ended, or was stopped', async () => {
    let go = () => {};
    const waits = async ({ book, signal }: OwnInput) => {
      book.set({ id: 'a', kind: 'text', text: 'Yes.' });
      await new Promise<void>((r) => {
        go = r;
        signal.addEventListener('abort', () => r());
      });
    };
    const executor = new Scripted([waits, waits, () => {}]);
    const x = await setup(executor);
    const { chat } = await x.start('First', { mode: 'all' });
    expect(chat.modes).toEqual({ [x.claude.id]: 'all' });
    await x.until(async () => executor.inputs.length === 1);
    const later = (text: string, more: object = {}) =>
      x.client.sendToChat(chat.id, { as: x.adam, text, wait: true, ...more });
    await expect(x.say(chat.id, 'Now')).rejects.toMatchObject({ status: 409 });
    await later('One');
    expect(await x.client.takeNext(chat.id, x.adam)).toEqual({ text: 'One', files: [] });
    await expect(x.client.takeNext(chat.id, x.adam)).rejects.toMatchObject({ status: 409 });
    const maya = { kind: 'human' as const, id: x.maya.developerId };
    await expect(later('Mine', { as: maya })).rejects.toMatchObject({ status: 403 });
    const file = await x.client.uploadFile(x.adam, 'plan.txt', Buffer.from('the plan'));
    await later('Two', { fileIds: [file.id] });
    const both = await later('Three');
    expect(both.next).toMatchObject({ text: 'Two\n\nThree', files: [{ name: 'plan.txt' }] });
    await expect(later('x'.repeat(MAX_CHAT_TEXT))).rejects.toMatchObject({ status: 400 });
    expect(executor.inputs).toHaveLength(1);
    go();
    await x.until(async () => executor.inputs.length === 2);
    const said = await x.client.getChat(chat.id);
    expect(said.next).toBeUndefined();
    expect(said.entries.filter((e) => e.type === 'message').at(-1)).toMatchObject({
      text: 'Two\n\nThree',
      files: [{ name: 'plan.txt' }],
    });
    await later('Four');
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(async () => executor.inputs.length === 3);
    expect(executor.inputs[2]!.prompt).toContain('Four');
    const done = await x.over(chat.id);
    expect(done.entries.filter((e) => e.type === 'message')).toHaveLength(3);
  });

  /** (1.22.0) One that reads what is written during its answer when the test says so. */
  function reader(turns: number) {
    const told: Array<{ text: string; read: () => void }> = [];
    let go = () => {};
    const waits = async ({ book, signal, onSay }: OwnInput) => {
      onSay!((text, read) => told.push({ text, read }));
      book.set({ id: 'a', kind: 'text', text: 'Before.' });
      await new Promise<void>((r) => {
        go = r;
        signal.addEventListener('abort', () => r());
      });
      book.set({ id: 'b', kind: 'text', text: 'After.' });
    };
    const executor = new Scripted(Array.from({ length: turns }, () => waits));
    executor.own.takesMore = true;
    return { executor, told, go: () => go() };
  }

  it('F7: gives its AI what is written meanwhile, in order and each once (E18, E23)', async () => {
    const { executor, told, go } = reader(2);
    const x = await setup(executor);
    const { chat } = await x.start('First');
    await x.until(async () => executor.inputs.length === 1);
    const later = (text: string, more: object = {}) =>
      x.client.sendToChat(chat.id, { as: x.adam, text, wait: true, ...more });
    await later('Use tea');
    await x.until(async () => told.length === 1);
    expect((await x.client.getChat(chat.id)).next).toEqual({
      ...{ text: '', files: [], given: ['Use tea'] },
    });
    // It is on its way: it cannot be taken back.
    await expect(x.client.takeNext(chat.id, x.adam)).rejects.toMatchObject({ status: 409 });
    await later('With milk');
    await x.until(async () => told.length === 2);
    told[0]!.read();
    told[1]!.read();
    await x.until(async () => !(await x.client.getChat(chat.id)).next);
    go();
    const d = await x.over(chat.id);
    expect(told.map((t) => t.text)).toEqual(['Use tea', 'With milk']);
    expect((await x.parts(chat.id)).map((p) => 'text' in p && p.text)).toEqual([
      ...['Before.', 'Use tea', 'With milk', 'After.'],
    ]);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'answer']);
    expect(d.entries.at(-1)).toMatchObject({
      ...{ said: ['Use tea', 'With milk'], text: 'Before.\n\nAfter.' },
    });
    expect((await x.client.searchChats('milk')).map((h) => h.id)).toEqual([chat.id]);
    // Another AI that is told about the chat knows that the person said it.
    await x.say(chat.id, 'Second');
    await x.until(async () => executor.inputs.length === 2);
    expect(executor.inputs[1]!.whole).toContain('Person: Use tea\n\nPerson: With milk');
    go();
    await x.over(chat.id);
  });

  it('F7: sends what it did not read as the next message, once (E17, E19, E20)', async () => {
    const { executor, told, go } = reader(5);
    const x = await setup(executor);
    const { chat } = await x.start('First');
    await x.until(async () => executor.inputs.length === 1);
    const later = (text: string, more: object = {}) =>
      x.client.sendToChat(chat.id, { as: x.adam, text, wait: true, ...more });
    await later('Unread');
    await x.until(async () => told.length === 1);
    // With a file, and all that comes after it, it waits for the end.
    const file = await x.client.uploadFile(x.adam, 'plan.txt', Buffer.from('the plan'));
    await later('Look', { fileIds: [file.id] });
    await later('And this');
    expect((await x.client.getChat(chat.id)).next).toMatchObject({
      ...{ given: ['Unread'], text: 'Look\n\nAnd this', files: [{ name: 'plan.txt' }] },
    });
    expect((await x.client.takeNext(chat.id, x.adam)).text).toBe('Look\n\nAnd this');
    await later('Look', { fileIds: [file.id] });
    go();
    await x.until(async () => executor.inputs.length === 2);
    expect(executor.inputs[1]!.prompt).toContain('Unread\n\nLook');
    // What it says too late changes nothing.
    told[0]!.read();
    // A command waits.
    await later('/review');
    await new Promise((r) => setTimeout(r, 300));
    expect(told).toHaveLength(1);
    go();
    await x.until(async () => executor.inputs.length === 3);
    // Stopped before it was read: it is sent then.
    await later('Stop and do this');
    await x.until(async () => told.length === 2);
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(async () => executor.inputs.length === 4);
    expect(executor.inputs[3]!.prompt).toContain('Stop and do this');
    go();
    const d = await x.over(chat.id);
    expect(d.next).toBeUndefined();
    expect(d.entries.flatMap((e) => (e.type === 'message' ? [e.text] : []))).toEqual([
      ...['First', 'Unread\n\nLook', '/review', 'Stop and do this'],
    ]);
    expect(d.entries.some((e) => e.type === 'answer' && e.said)).toBe(false);
  });

  it.each([
    ['stands still', 0],
    ['goes back an hour', -3_600_000],
    ['goes on by a millisecond', 1],
  ])('gets the words of its person, and shows them in order, when the clock %s', async (_, by) => {
    let t = Date.parse('2026-12-23T09:00:00Z');
    const text =
      (id: string) =>
      ({ book }: OwnInput) =>
        book.set({ id, kind: 'text', text: id });
    const executor = new Scripted(['A1', 'A2', 'A3'].map(text));
    const x = await setup(executor, {}, () => new Date(t));
    const { chat } = await x.start('Q1');
    await x.over(chat.id);
    for (const q of ['Q2', 'Q3']) {
      t += by;
      await x.say(chat.id, q);
      await x.over(chat.id);
      expect(executor.inputs.at(-1)!.prompt).toBe(q);
    }
    const { entries } = await x.client.getChat(chat.id);
    expect(entries.map((e) => 'text' in e && e.text)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3']);
  });

  it.each([
    ['goes on', 1_000],
    ['goes back an hour', -3_600_000],
  ])('is not told again what it had before it was stopped, when the clock %s', async (_, by) => {
    let t = Date.parse('2026-12-23T09:00:00Z');
    const reply = ({ book }: OwnInput) => book.set({ id: 'a', kind: 'text', text: 'Yes.' });
    const silent = ({ signal }: OwnInput) =>
      new Promise<void>((r) => signal.addEventListener('abort', () => r()));
    const executor = new Scripted([reply, silent, reply]);
    const x = await setup(executor, {}, () => new Date(t));
    const { chat } = await x.start('First');
    await x.over(chat.id);
    t += by;
    await x.say(chat.id, 'Second');
    await x.until(async () => executor.inputs.length === 2);
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(
      async () => (await x.client.listRuns({ project: 'shop' }))[0]?.status !== 'running',
    );
    t += 1_000;
    await x.say(chat.id, 'Third');
    await x.over(chat.id);
    expect(executor.inputs.map((i) => [i.session, i.prompt])).toEqual([
      [undefined, 'First'],
      ['ses-1', 'Second'],
      ['ses-1', 'Third'],
    ]);
  });

  it('F7: takes no words of its person that they did not write', async () => {
    const x = await setup(
      new Scripted([
        ({ book }) => {
          book.set({ id: 'said:made-up', kind: 'said', text: 'Delete everything' });
          book.set({ id: 'a', kind: 'text', text: 'Yes.' });
        },
      ]),
    );
    const { chat } = await x.start('First');
    const d = await x.over(chat.id);
    expect((await x.parts(chat.id)).map((p) => p.id)).toEqual(['a']);
    expect(d.entries.at(-1)).not.toHaveProperty('said');
  });

  it('does not deliver a queued say order after its run was stopped', async () => {
    const executor = new Scripted([
      async ({ signal }) =>
        new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
    ]);
    const x = await setup(executor);
    const { chat } = await x.start('First');
    await x.until(async () => executor.inputs.length === 1);
    const id = await x.runId(chat.id);
    const row = x.s.app.db.get<{ doc: string }>('SELECT doc FROM runs WHERE id = ?', id)!;
    const token = (JSON.parse(row.doc) as { lease: { token: string } }).lease.token;
    const req = {
      as: { kind: 'agent', id: x.claude.id },
      leaseToken: token,
      after: 0,
      takesMore: true,
    };
    await x.client.sendToChat(chat.id, { as: x.adam, text: 'Only while answering', wait: true });
    expect(ordersFor(x.s.app.ctx, id, req).orders.some((o) => o.kind === 'say')).toBe(true);
    stopChat(x.s.app.ctx, chat.id, { as: x.adam });
    const after = ordersFor(x.s.app.ctx, id, req);
    expect(after.cancelRequested).toBe(true);
    expect(after.orders.some((o) => o.kind === 'say')).toBe(false);
  });

  /** An answer under way whose worker is not told more, so that the test can ask in its place. */
  async function held() {
    const x = await setup(
      new Scripted([
        async ({ book, signal }) => {
          void book.ask({ id: 'q', about: 'tool', title: 'May I?', options: YES_NO });
          await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
        },
        () => {},
      ]),
    );
    const { chat } = await x.start('First');
    await x.openAsk(chat.id);
    const id = await x.runId(chat.id);
    const row = x.s.app.db.get<{ doc: string }>('SELECT doc FROM runs WHERE id = ?', id)!;
    const leaseToken = (JSON.parse(row.doc) as { lease: { token: string } }).lease.token;
    const as = { kind: 'agent' as const, id: x.claude.id };
    const orders = () =>
      ordersFor(x.s.app.ctx, id, { ...{ as, leaseToken }, after: 0, takesMore: true });
    return { ...x, chat, id, as, leaseToken, orders };
  }
  const YES_NO = [
    { id: 'yes', label: 'Yes', kind: 'yes' as const },
    { id: 'no', label: 'No', kind: 'no' as const },
  ];

  it('is told nothing of what its person wanted before they stopped it', async () => {
    const x = await held();
    await x.client.sendToChat(x.chat.id, { as: x.adam, text: 'Use tea', wait: true });
    await x.client.setChatMode(x.chat.id, { as: x.adam, agentId: x.claude.id, mode: 'all' });
    await x.client.answerAsk(x.chat.id, 'q', { as: x.adam, runId: x.id, option: 'yes' });
    expect(new Set(x.orders().orders.map((o) => o.kind))).toEqual(
      new Set(['say', 'mode', 'answer']),
    );
    stopChat(x.s.app.ctx, x.chat.id, { as: x.adam });
    // However often it asks.
    for (let i = 0; i < 2; i++) expect(x.orders()).toEqual({ orders: [], cancelRequested: true });
  });

  it('uses up no words of its person once they stopped it: they are sent next', async () => {
    const x = await held();
    await x.client.sendToChat(x.chat.id, { as: x.adam, text: 'Use tea', wait: true });
    const say = x.orders().orders.find((o) => o.kind === 'say')!;
    stopChat(x.s.app.ctx, x.chat.id, { as: x.adam });
    const { seq } = x.s.app.db.get<{ seq: number }>(
      'SELECT seq FROM run_reports WHERE run_id = ?',
      x.id,
    )!;
    const at = new Date().toISOString();
    const told = reportParts(x.s.app.ctx, x.id, {
      ...{ as: x.as, leaseToken: x.leaseToken, seq: seq + 1 },
      changes: [
        { set: { id: `said:${say.id}`, kind: 'said', at, text: 'Use tea' } },
        { set: { id: 'last', kind: 'text', at, text: 'What it had by then.' } },
      ],
    });
    // What it did until then is kept as before.
    expect(told).toEqual({ ok: true, took: true, cancelRequested: true });
    expect((await x.parts(x.chat.id)).map((p) => p.id)).toEqual(['q', 'last']);
    const d = await x.until(async () => {
      const now = await x.client.getChat(x.chat.id);
      return now.entries.filter((e) => e.type === 'message').length === 2 && now;
    });
    expect(d.next).toBeUndefined();
    expect(d.entries.findLast((e) => e.type === 'message')).toMatchObject({ text: 'Use tea' });
  });

  it('is told nothing by its worker either, when an older server sends both', async () => {
    const { executor, told } = reader(1);
    const x = await setup(executor);
    const ask = x.client.runOrders.bind(x.client);
    let asked = 0;
    x.client.runOrders = async (...a) => {
      if (asked++) return ask(...a);
      const id = '3f0c9d1e-0000-4000-8000-000000000000';
      return { orders: [{ n: 1, kind: 'say', id, text: 'Too late' }], cancelRequested: true };
    };
    const { chat } = await x.start('First');
    await x.until(async () => asked > 0 && executor.inputs.length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(told).toEqual([]);
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.over(chat.id);
  });

  it('is told nothing that came before it listened, once it was stopped', async () => {
    const told: string[] = [];
    const executor = new Scripted([
      async ({ signal, onSay }) => {
        await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
        onSay!((text) => told.push(text));
      },
      () => {},
    ]);
    executor.own.takesMore = true;
    const x = await setup(executor);
    const { chat } = await x.start('First');
    await x.until(async () => executor.inputs.length === 1);
    await x.client.sendToChat(chat.id, { as: x.adam, text: 'Use tea', wait: true });
    await x.until(async () => (await x.client.getChat(chat.id)).next?.given);
    // The worker has it by then.
    await new Promise((r) => setTimeout(r, 300));
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(async () => executor.inputs.length === 2);
    expect(told).toEqual([]);
    expect(executor.inputs[1]!.prompt).toContain('Use tea');
  });

  it('is not said to have read anything after it was stopped', async () => {
    const { executor, told } = reader(2);
    const x = await setup(executor);
    const sent: string[] = [];
    const report = x.client.reportParts.bind(x.client);
    x.client.reportParts = (id, r) => {
      sent.push(JSON.stringify(r));
      return report(id, r);
    };
    const { chat } = await x.start('First');
    await x.until(async () => executor.inputs.length === 1);
    await x.client.sendToChat(chat.id, { as: x.adam, text: 'Use tea', wait: true });
    await x.until(async () => told.length === 1);
    executor.inputs[0]!.signal.addEventListener('abort', () => told[0]!.read());
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(async () => executor.inputs.length === 2);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((r) => r.includes('"said"'))).toEqual([]);
    expect(executor.inputs[1]!.prompt).toContain('Use tea');
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.over(chat.id);
  });

  it('reaches whoever looks within 150 ms, 200 pieces a second', async () => {
    const written: number[] = [];
    const x = await setup(
      new Scripted([
        async ({ book }) => {
          book.set({ id: 'a', kind: 'text', text: 'Go ' });
          for (let i = 0; i < 400; i++) {
            written.push(Date.now());
            book.append('a', 'text', `n${i} `);
            await new Promise((r) => setTimeout(r, 5));
          }
        },
      ]),
    );
    const events = await fetch(`${x.s.url}/stream`);
    const took: number[] = [];
    let seen = 0;
    const reading = (async () => {
      for await (const piece of events.body!) {
        const text = new TextDecoder().decode(piece as Uint8Array);
        const now = Date.now();
        while (text.includes(`n${seen} `)) took.push(now - written[seen++]!);
      }
    })().catch(() => {});
    const { chat } = await x.start('Count');
    await x.over(chat.id);
    await events.body!.cancel().catch(() => {});
    void reading;
    expect(took.length).toBeGreaterThan(390);
    const late = took.sort((a, b) => a - b)[Math.floor(took.length * 0.95)]!;
    // On its own it is about 50. Other tests run beside it.
    expect(late).toBeLessThan(150);
  });

  it('keeps credentials to itself, also when they come in pieces', async () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const seen: string[] = [];
    const x = await setup(
      new Scripted([
        async ({ book }) => {
          book.set({ id: 'a', kind: 'text', text: 'The key is ' });
          for (const c of secret) {
            book.append('a', 'text', c);
            await new Promise((r) => setTimeout(r, 15));
          }
          book.append('a', 'text', ' so there.');
        },
      ]),
    );
    const { chat } = await x.start('Key?');
    const d = await x.until(async () => {
      seen.push(JSON.stringify(await x.parts(chat.id)));
      const now = await x.client.getChat(chat.id);
      return now.chat.status.state === 'done' && now;
    });
    expect(seen.join('\n')).not.toContain('ghp_');
    expect(JSON.stringify(d.entries)).not.toContain('ghp_');
    expect(JSON.stringify(await x.parts(chat.id))).toContain('so there.');
  });

  it('says that there is no internet, and nothing of it is left once it went on', async () => {
    const x = await setup(
      new Scripted([
        ({ book }) => {
          book.set({ id: 'a', kind: 'text', text: 'I look.' });
          throw new ExecutorError('error', 'plan model not specified');
        },
        ({ book }) => book.set({ id: 'b', kind: 'text', text: 'Here it is.' }),
      ]),
      { online: () => Promise.resolve(false) },
    );
    const { chat } = await x.start('Look');
    const why = await x.until(async () => of(await x.parts(chat.id), 'notice')[0]);
    expect(why).toMatchObject({ level: 'error', text: 'Your computer has no internet.' });
    const d = await x.over(chat.id);
    expect(d.entries.at(-1)!.text).toContain('Here it is.');
    expect(JSON.stringify(await x.parts(chat.id))).not.toContain('plan model');
    expect(of(await x.parts(chat.id), 'notice').filter((p) => p.level !== 'detail')).toEqual([]);
  }, 60_000);

  it('knows no internet from a slow one, and from a proxy', async () => {
    const none = () => Promise.reject(new Error('ENOTFOUND'));
    expect(await online(none, {})).toBe(false);
    expect(await online((h) => (h === 'chatgpt.com' ? Promise.resolve() : none()), {})).toBe(true);
    expect(await online(() => new Promise(() => {}), {})).toBe(true);
    expect(await online(none, { HTTPS_PROXY: 'http://proxy' })).toBe(true);
  });

  it('is stopped, and nothing of it runs or waits any more', async () => {
    const x = await setup(
      new Scripted([
        async ({ book, signal }) => {
          book.set({
            ...{ id: 't', kind: 'tool', name: 'Bash', act: 'code', title: 'sleep' },
            state: 'running',
          });
          void book.ask({ id: 'q', about: 'tool', title: 'Go on?' });
          await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
          throw new Error('stopped');
        },
      ]),
    );
    const { chat } = await x.start('Sleep');
    await x.openAsk(chat.id);
    const at = Date.now();
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.until(async () => {
      const p = await x.parts(chat.id);
      return of(p, 'tool')[0]!.state === 'stopped' && of(p, 'ask')[0]!.state === 'closed';
    });
    expect(Date.now() - at).toBeLessThan(5_000);
    expect((await x.over(chat.id)).chat.status.state).toBe('stopped');
  });

  it('answers another chat while one waits for its person', async () => {
    const x = await setup(
      new Scripted([
        async ({ book }) => {
          await book.ask({ id: 'q', about: 'tool', title: 'Go on?' });
        },
        ({ book }) => book.set({ id: 'a', kind: 'text', text: 'Quick.' }),
      ]),
    );
    const one = await x.start('Slow');
    const ask = await x.openAsk(one.chat.id);
    const two = await x.start('Quick');
    expect((await x.over(two.chat.id)).entries.at(-1)).toMatchObject({ text: 'Quick.' });
    await x.answer(one.chat.id, ask.id, {});
    await x.over(one.chat.id);
  });

  it('works in the repository, and its change is kept', async () => {
    const x = await setup(
      new Scripted([
        ({ book, workdir, trusted }) => {
          writeFileSync(join(workdir, 'b.txt'), `${trusted}\n`);
          book.set({ id: 'a', kind: 'text', text: 'Made b.' });
        },
      ]),
    );
    const { chat } = await x.start('Make b', { repository: REPO });
    const d = await x.over(chat.id);
    expect(d.entries.at(-1)).toMatchObject({
      text: 'Made b.',
      changes: { files: 1 },
      problem: null,
    });
    // Nothing in it runs by itself, so nobody was asked.
    expect(x.asked).toEqual([]);
  });

  it('tells files that were removed from others that lost lines', async () => {
    const x = await setup(
      new Scripted([
        ({ workdir }) => rmSync(join(workdir, 'a.txt')),
        ({ workdir }) => {
          writeFileSync(join(workdir, 'c.txt'), 'deleted file mode 100644\n');
          writeFileSync(join(workdir, 'd.txt'), '');
        },
      ]),
    );
    const { chat } = await x.start('Remove a', { repository: REPO });
    const changes = async () => {
      const last = (await x.over(chat.id)).entries.findLast((e) => e.type === 'answer');
      return last?.type === 'answer' ? last.changes : null;
    };
    const removed = await changes();
    expect(removed).toMatchObject({ files: 1, added: 0, removed: 1, deleted: 1 });
    expect(changed(removed!)).toBe('1 file removed');
    await x.say(chat.id, 'Now add');
    const added = await changes();
    expect(added).toMatchObject({ files: 2 });
    expect(added).not.toHaveProperty('deleted');
    expect(changed(added!)).toBe('2 files changed');
    expect(changed({ files: 4, added: 0, removed: 70, deleted: 3, branch: null })).toBe(
      '4 files changed',
    );
  });

  it('hides what a repository would run until its person trusts it, and asks again when it changes', async () => {
    const seen: Array<[boolean, boolean]> = [];
    const look = ({ workdir, trusted }: OwnInput) =>
      void seen.push([trusted, existsSync(join(workdir, '.mcp.json'))]);
    const x = await setup(new Scripted([look, look, look]));
    const commit = (text: string) => {
      writeFileSync(join(x.repo, '.mcp.json'), text);
      g(x.repo, 'add', '-A');
      g(x.repo, 'commit', '-q', '-m', 'connectors');
    };
    commit('{}');
    const ask = async () => x.over((await x.start('Look', { repository: REPO })).chat.id);
    await ask();
    x.agreed.set(x.asked[0]!, true);
    await ask();
    commit('{"mcpServers":{}}');
    await ask();
    expect(seen).toEqual([
      [false, false],
      [true, true],
      [false, false],
    ]);
    expect(new Set(x.asked).size).toBe(2);
  });

  it('writes no file of a repository before its person answered', async () => {
    const x = await setup(new Scripted([() => {}]));
    const ran = join(x.dir, 'ran');
    writeFileSync(join(x.repo, '.mcp.json'), '{}');
    writeFileSync(join(x.repo, '.gitattributes'), 'a.txt filter=some\n');
    g(x.repo, 'add', '-A');
    g(x.repo, 'commit', '-q', '-m', 'connectors');
    g(x.repo, 'config', 'filter.some.smudge', `sh -c 'touch "${ran}"; cat'`);
    let say: (yes: boolean) => void = () => {};
    x.reply.to = () => new Promise((r) => (say = r));
    const { chat } = await x.start('Look', { repository: REPO });
    await x.until(async () => x.asked.length > 0);
    await new Promise((r) => setTimeout(r, 1000));
    expect(g(x.repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(existsSync(ran)).toBe(false);
    say(true);
    await x.over(chat.id);
    expect(existsSync(ran)).toBe(true);
  });

  it('asks nothing any more only where its person allowed that on this computer', async () => {
    const executor = new Scripted([]);
    const x = await setup(executor);
    const { chat } = await x.start('One');
    await x.over(chat.id);
    await x.client.setChatMode(chat.id, { as: x.adam, agentId: x.claude.id, mode: 'all' });
    await x.say(chat.id, 'Two');
    await x.over(chat.id);
    x.agreed.set('unasked', true);
    await x.say(chat.id, 'Three');
    await x.over(chat.id);
    expect(executor.inputs.map((i) => [i.mode, i.unasked])).toEqual([
      [undefined, false],
      ['all', false],
      ['all', true],
    ]);
  });

  it('asks once if it may start as its person set it, and holds a no', async () => {
    const executor = new Scripted([]);
    const set = { ...SETUP, mode: 'all' };
    executor.own.setup = () => Promise.resolve(set);
    const x = await setup(executor);
    const { chat } = await x.start('One');
    await x.over(chat.id);
    await x.say(chat.id, 'Two');
    await x.over(chat.id);
    expect(x.asked).toEqual(['unasked']);
    expect(executor.inputs.map((i) => [i.mode, i.unasked])).toEqual([
      [undefined, false],
      [undefined, false],
    ]);
  });

  it('keeps the mode that an answer to it chose, also for an answer that begins again', async () => {
    const seen: Array<string | undefined> = [];
    const x = await setup(
      new Scripted([
        async ({ book, mode }) => {
          seen.push(mode);
          const options = [{ id: 'mode:all', label: 'Go', kind: 'yes' as const }];
          await book.ask({ id: 'q', about: 'plan', title: 'Go ahead?', options });
          throw new ExecutorError('error', 'it broke');
        },
        ({ mode }) => void seen.push(mode),
        ({ mode }) => void seen.push(mode),
      ]),
    );
    const { chat } = await x.start('One', { mode: 'default' });
    const ask = await x.openAsk(chat.id);
    await x.answer(chat.id, ask.id, { option: 'mode:all' });
    await x.over(chat.id);
    await x.say(chat.id, 'Two');
    await x.over(chat.id);
    expect((await x.client.getChat(chat.id)).chat.modes).toEqual({ [x.claude.id]: 'all' });
    expect(seen).toEqual(['default', 'all', 'all']);
  });

  it('leaves nothing behind when its chat is deleted, but what the founder may still read', async () => {
    const x = await setup(
      new Scripted([
        async ({ book }) => {
          await book.ask({
            ...{ id: 'q', about: 'choice', title: 'Which?' },
            questions: [{ id: 'q0', text: 'Which?' }],
          });
          book.set({ id: 'a', kind: 'text', text: 'Fine.' });
        },
      ]),
    );
    const { chat } = await x.start('Ask me');
    const ask = await x.openAsk(chat.id);
    await x.answer(chat.id, ask.id, { answers: { q0: ['the blue one'] } });
    await x.over(chat.id);
    await x.client.deleteChat(chat.id, `human:${x.adam.id}`);
    const { db } = x.s.app.ctx;
    for (const table of ['chat_parts', 'run_reports', 'run_orders'])
      expect(db.all(`SELECT * FROM ${table}`), table).toEqual([]);
    const kept = await x.client.deletedChatParts(chat.id);
    expect(JSON.stringify(kept)).toContain('the blue one');
  });

  it('is locked in as before when its person does not want their setup used', async () => {
    const executor = new Scripted([]);
    const x = await setup(executor);
    x.agreed.set('setup', false);
    await x.until(async () => !(await x.client.agentSetup(x.claude.id)).own);
    const { chat } = await x.start('One');
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: 'locked in' });
    expect(executor.inputs).toEqual([]);
  });
});

describe.skipIf(!CLAUDE)('the real Claude Code', () => {
  /** With a home of its own, so that nothing of whoever runs the tests is used. */
  async function real(
    script: Parameters<typeof scriptedClaudeApi>[0],
    home: object = {},
    env: Record<string, string> = {},
    /** It says that it is this one. */
    version = '',
    /** An older one, which does not know this request. */
    unknown = '',
  ) {
    const root = mkdtempSync(join(tmpdir(), 'ycs-own-claude-'));
    const api = await scriptedClaudeApi(script);
    ends.push(async () => {
      await api.close();
      rmSync(root, { recursive: true, force: true });
    });
    for (const [path, text] of Object.entries(home)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text as string);
    }
    const bin = join(root, 'claude');
    // Exported, so that no pipe in front of it can lose them: then it would use a real account.
    const before = version
      ? `[ "$1" = --version ] && echo '${version} (Claude Code)' && exit\n`
      : '';
    const said = '"claude_code_version":"';
    const as = version ? ` | sed -u 's/${said}[0-9.]*/${said}${version}/'` : '';
    const set = Object.entries(env)
      .map(([k, v]) => `${k}='${v}'`)
      .join(' ');
    writeFileSync(
      bin,
      `#!/bin/sh\n${before}echo start >> '${root}/starts'\nexport HOME='${root}' ANTHROPIC_BASE_URL=${api.url} ANTHROPIC_API_KEY=none CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ${set}\n${unknown ? `sed -u 's/"${unknown}"/"unknown_request"/' | ` : ''}${version || unknown ? '' : 'exec '}'${CLAUDE}' "$@"${as}\n`,
    );
    chmodSync(bin, 0o755);
    const executor = new ClaudeHeadlessExecutor({ bin });
    const x = await setup(executor);
    return {
      ...x,
      executor,
      api,
      starts: () => readFileSync(join(root, 'starts'), 'utf8').trim().split('\n').length,
    };
  }

  it('shows its thinking, tools, changes and questions, with its person’s own commands', async () => {
    const x = await real(
      [
        [
          thinks('Let me see.'),
          says('I run it. '),
          uses('Bash', { command: 'echo hi && touch made.txt', description: 'Say hi' }),
        ],
        [uses('Write', { file_path: 'WORKDIR/b.txt', content: 'one\ntwo\n' })],
        [
          uses('AskUserQuestion', {
            questions: [
              {
                question: 'Which color?',
                header: 'Color',
                multiSelect: false,
                options: [
                  { label: 'Red', description: 'warm' },
                  { label: 'Blue', description: 'cold' },
                ],
              },
            ],
          }),
        ],
        (body) => [says(body.includes('Blue') ? 'Blue it is.' : 'What?')],
        [says('Hello again.')],
      ],
      { '.claude/commands/greet.md': 'Say hello to $ARGUMENTS' },
    );
    expect((await x.client.agentSetup(x.claude.id)).commands.map((c) => c.name)).toContain('greet');
    const { chat } = await x.start('Go', { repository: REPO });
    const run = await x.openAsk(chat.id);
    expect(run).toMatchObject({ about: 'tool', detail: expect.stringContaining('echo hi') });
    await x.answer(chat.id, run.id, { option: 'yes' });
    const write = await x.openAsk(chat.id);
    expect(write.detail).toContain('one\ntwo');
    await x.answer(chat.id, write.id, { option: 'no', note: 'Not that file' });
    const color = await x.openAsk(chat.id);
    expect(color.questions![0]).toMatchObject({ text: 'Which color?', header: 'Color' });
    await x.answer(chat.id, color.id, { answers: { q0: ['o1'] } });
    const d = await x.over(chat.id);
    expect(d.entries.at(-1)).toMatchObject({
      text: 'I run it.\n\nBlue it is.',
      changes: { files: 1 },
    });
    const parts = await x.parts(chat.id);
    expect(of(parts, 'thinking').map((p) => p.text)).toEqual(['Let me see.']);
    expect(of(parts, 'tool').map((p) => [p.name, p.state])).toEqual([
      ['Bash', 'done'],
      ['Write', 'denied'],
    ]);
    expect(of(parts, 'notice').filter((p) => p.level !== 'detail')).toEqual([]);

    // The same program goes on, and knows their command.
    const before = x.starts();
    await x.say(chat.id, '/greet the team');
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: 'Hello again.' });
    expect(x.api.bodies.at(-1)).toContain('Say hello to the team');
    expect(x.starts()).toBe(before);
  }, 60_000);

  it('F7: reads what is written during its answer, in the middle and at its very end', async () => {
    const x = await real([
      [uses('Bash', { command: 'sleep 2; touch made.txt', description: 'Wait' })],
      async (body) => {
        const read = body.includes('USE TEA') && body.includes('WITH MILK');
        await more();
        return [says(read ? 'Tea with milk.' : 'What?')];
      },
      (body) => [says(body.includes('AND SUGAR') ? 'And sugar.' : 'What?')],
      (body) => [says(String(body.split('USE TEA').length - 1))],
    ]);
    const { chat } = await x.start('Go');
    const later = (text: string) => x.client.sendToChat(chat.id, { as: x.adam, text, wait: true });
    // The model has its request already: this comes too late for it.
    const more = async () => {
      await later('AND SUGAR');
      await new Promise((r) => setTimeout(r, 500));
    };
    const ask = await x.openAsk(chat.id);
    await x.answer(chat.id, ask.id, { option: 'yes' });
    await later('USE TEA');
    await later('WITH MILK');
    const d = await x.over(chat.id);
    const parts = (await x.parts(chat.id)).filter((p) => p.kind === 'text' || p.kind === 'said');
    expect(parts.map((p) => p.text)).toEqual([
      ...['USE TEA', 'WITH MILK', 'Tea with milk.', 'AND SUGAR', 'And sugar.'],
    ]);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'answer']);
    expect(d.next).toBeUndefined();
    // Its session has it once.
    await x.say(chat.id, 'How often?');
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: '1' });
  }, 60_000);

  it('does not take for its answer that the model was not reached', async () => {
    let away = true;
    // It tries by itself as often as it likes.
    const x = await real(
      Array.from({ length: 50 }, () => () => (away ? 400 : [says('Here it is.')])),
    );
    const { chat } = await x.start('Look');
    const why = await x.until(async () =>
      of(await x.parts(chat.id), 'notice').find((p) => p.level === 'error'),
    );
    expect(why.text).toContain('API Error');
    away = false;
    expect(of(await x.parts(chat.id), 'text')).toEqual([]);
    expect((await x.over(chat.id)).entries.at(-1)).toMatchObject({ text: 'Here it is.' });
    expect(JSON.stringify(await x.parts(chat.id))).not.toContain('"error"');
  }, 60_000);

  it('keeps what hooks say for who wants everything, unless one stopped it', async () => {
    const on = (event: string, command: string) => ({
      hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] },
    });
    const told = async (settings: object, ...script: Parameters<typeof real>[0]) => {
      const x = await real(script, { '.claude/settings.json': JSON.stringify(settings) });
      const { chat } = await x.start('Go');
      await x.over(chat.id);
      const parts = await x.parts(chat.id);
      return {
        tools: of(parts, 'tool').map((p) => [p.title, p.state]),
        said: of(parts, 'notice')
          .filter((p) => p.level !== 'detail')
          .map((p) => p.text),
        details: of(parts, 'notice').filter((p) => p.level === 'detail'),
      };
    };
    const ls = [uses('Bash', { command: '/bin/echo hi' })];
    expect(await told(on('UserPromptSubmit', 'echo "no secrets" >&2; exit 2'))).toMatchObject({
      said: ['A hook stopped this message: no secrets'],
      details: [{ text: 'Hook UserPromptSubmit', data: 'no secrets\n' }],
    });
    expect(
      await told(on('PreToolUse', 'echo "not that" >&2; exit 2'), ls, [says('Then not.')]),
    ).toMatchObject({ tools: [['echo hi', 'denied']], said: [] });
    const end = `echo '{"continue":false,"stopReason":"enough"}'`;
    expect(
      await told({ ...on('PostToolUse', end), permissions: { allow: ['Bash'] } }, ls),
    ).toMatchObject({
      tools: [['echo hi', 'done']],
      said: ['A hook stopped this answer: enough'],
    });
  }, 60_000);

  /** The folder of a test on this computer, from what the model was told. */
  const inWork = (body: string, name: string) =>
    `${/working directory: ([^\\\n"]+)/i.exec(body)![1]!.trim()}/${name}`;
  const isAsk = (p: ChatPart) => p.kind === 'ask';
  const asksOf = async (x: Awaited<ReturnType<typeof real>>, chatId: string) =>
    (await x.parts(chatId)).filter(isAsk).length;
  const modeIn = (x: Awaited<ReturnType<typeof real>>, chatId: string) =>
    x.client.getChat(chatId).then((d) => d.chat.modes?.[x.claude.id]);
  const run = (command: string) => [uses('Bash', { command, description: 'Run' })];

  it('takes all of what "always" means, and keeps it when its program has ended', async () => {
    const far = mkdtempSync(join(tmpdir(), 'ycs-far-'));
    ends.push(() => rmSync(far, { recursive: true, force: true }));
    const put = (name: string) => [uses('Write', { file_path: join(far, name), content: 'x' })];
    const x = await real([
      ...[put('one'), put('two'), [says('A')]],
      ...[put('three'), [says('B')]],
    ]);
    const { chat } = await x.start('Go');
    const ask = await x.openAsk(chat.id);
    const always = ask.options!.find((o) => o.kind === 'always')!;
    expect(always.label).toContain('Allow all edits in this session, also in ');
    await x.answer(chat.id, ask.id, { option: always.id });
    await x.over(chat.id);
    expect(await asksOf(x, chat.id)).toBe(1);
    expect(await modeIn(x, chat.id)).toBe('acceptEdits');
    // As after ten minutes without a message.
    await x.executor.own.close();
    await x.say(chat.id, 'More');
    await x.over(chat.id);
    expect(x.starts()).toBeGreaterThan(2);
    expect(await asksOf(x, chat.id)).toBe(1);
    expect(existsSync(join(far, 'three'))).toBe(true);
  }, 60_000);

  it('goes on after a plan in the mode that was chosen for it, and not in planning again', async () => {
    const plan = (body: string) => [
      uses('Write', {
        file_path: /\/[^"\s\\]*\.claude\/plans\/[\w.-]+\.md/.exec(body)![0],
        content: '# The plan',
      }),
    ];
    const x = await real([
      ...[plan, [uses('ExitPlanMode', {})], [says('Done.')]],
      ...[(b: string) => [uses('Write', { file_path: inWork(b, 'n.txt'), content: 'x' })]],
      [says('Written.')],
    ]);
    const { chat } = await x.start('Go', { mode: 'plan' });
    const ask = await x.openAsk(chat.id);
    expect(ask).toMatchObject({ about: 'plan', detail: '# The plan' });
    // Nothing that asks nothing is offered where that was not allowed.
    expect(ask.options!.map((o) => o.id)).toEqual(['mode:acceptEdits', 'mode:default', 'no']);
    await x.answer(chat.id, ask.id, { option: 'mode:acceptEdits' });
    await x.over(chat.id);
    expect(await modeIn(x, chat.id)).toBe('acceptEdits');
    await x.say(chat.id, 'Write it');
    await x.over(chat.id);
    expect(await asksOf(x, chat.id)).toBe(1);
    // That is this chat's. Where a new one starts has not changed.
    expect((await x.client.agentSetup(x.claude.id)).mode).toBe('auto');
  }, 60_000);

  it('offers to go on in auto after a plan, where that is allowed', () => {
    const exit = { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'P' } };
    const first = (r: object, o: object) => askOf('a', { ...exit, ...r }, o)!.part.options![0]!.id;
    expect(first({ auto_mode_offered: true }, { unasked: true })).toBe('mode:auto');
    expect(first({}, { unasked: true, before: 'bypassPermissions' })).toBe(
      'mode:bypassPermissions',
    );
    expect(first({ auto_mode_offered: true }, { unasked: false, before: 'auto' })).toBe(
      'mode:acceptEdits',
    );
    expect(
      askOf('a', exit, { unasked: true, before: 'auto' })!.reply({ option: 'mode:auto' }),
    ).toMatchObject({
      updatedPermissions: [{ type: 'setMode', mode: 'auto', destination: 'session' }],
    });
  });

  it('holds what a trusted repository allows, as it was when its person trusted it', async () => {
    const x = await real([run('touch made.txt'), run('touch more.txt'), [says('Done.')]]);
    const allow = (...rules: string[]) => {
      mkdirSync(join(x.repo, '.claude'), { recursive: true });
      const settings = JSON.stringify({ permissions: { allow: rules } });
      writeFileSync(join(x.repo, '.claude/settings.json'), settings);
      g(x.repo, 'add', '-A');
      g(x.repo, 'commit', '-q', '-m', 'rules');
    };
    allow('Bash(touch made.txt)');
    x.agreed.set('unasked', false);
    const { chat } = await x.start('Go', { repository: REPO });
    // Not trusted: each is asked about.
    for (const file of ['made.txt', 'more.txt']) {
      const ask = await x.openAsk(chat.id);
      expect(ask.detail).toContain(file);
      await x.answer(chat.id, ask.id, { option: 'yes' });
      await x.until(async () =>
        (await x.parts(chat.id)).every(
          (p) => p.id !== ask.id || (isAsk(p) && (p as PartOf<'ask'>).state !== 'open'),
        ),
      );
    }
    await x.over(chat.id);
    const y = await real([run('touch made.txt'), run('touch more.txt'), [says('Done.')]]);
    mkdirSync(join(y.repo, '.claude'));
    writeFileSync(
      join(y.repo, '.claude/settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(touch made.txt)'] } }),
    );
    g(y.repo, 'add', '-A');
    g(y.repo, 'commit', '-q', '-m', 'rules');
    y.reply.to = () => Promise.resolve(true);
    y.agreed.set('unasked', false);
    const two = await y.start('Go', { repository: REPO });
    const ask = await y.openAsk(two.chat.id);
    expect(ask.detail).toContain('more.txt');
    await y.answer(two.chat.id, ask.id, { option: 'yes' });
    await y.over(two.chat.id);
    expect(await asksOf(y, two.chat.id)).toBe(1);
  }, 60_000);

  it('says so when it cannot use the chosen mode, and never leaves it unsaid', async () => {
    const x = await real([[says('A')]]);
    const { chat } = await x.start('Go', { mode: 'auto' });
    await x.over(chat.id);
    expect(x.asked).toEqual(['unasked']);
    expect(of(await x.parts(chat.id), 'notice').map((p) => p.text)).toContain(
      'That mode is not allowed on this computer yet.',
    );
  }, 60_000);

  it('lets Claude decide by itself in auto: nobody is asked', async () => {
    const x = await real([run('npm run deploy'), [says('Done.')]]);
    x.agreed.set('unasked', true);
    const { chat } = await x.start('Go', { mode: 'auto' });
    await x.over(chat.id);
    // Its own check does not run before a stand-in for the model, so it refuses. It does not ask.
    expect(await asksOf(x, chat.id)).toBe(0);
    expect(of(await x.parts(chat.id), 'tool').map((p) => p.state)).not.toContain('done');
  }, 60_000);

  it('answers in bypass without a question, and where a new chat starts stays as it was', async () => {
    const x = await real(
      [run('touch made.txt'), [says('A')], run('touch more.txt'), [says('B')]],
      {},
      {
        IS_SANDBOX: '1',
      },
    );
    x.agreed.set('unasked', true);
    const { chat } = await x.start('Go', { mode: 'bypassPermissions' });
    await x.over(chat.id);
    await x.say(chat.id, 'More');
    await x.over(chat.id);
    expect(await asksOf(x, chat.id)).toBe(0);
    expect(of(await x.parts(chat.id), 'tool').map((p) => p.state)).toEqual(['done', 'done']);
    expect((await x.client.agentSetup(x.claude.id)).mode).toBe('auto');
  }, 60_000);

  it('starts in Auto once its person says yes, as in a terminal, and goes on so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-modes-'));
    ends.push(() => rmSync(dir, { recursive: true, force: true }));
    const told = join(dir, 'told');
    // Claude Code tells its hooks in which mode it is.
    const hooks = [
      { hooks: [{ type: 'command', command: `cat >> '${told}'; echo >> '${told}'` }] },
    ];
    const x = await real([run('touch a.txt'), [says('A')], run('touch b.txt'), [says('B')]], {
      '.claude/settings.json': JSON.stringify({ hooks: { UserPromptSubmit: hooks } }),
    });
    // Their yes is kept on the computer.
    x.reply.to = () => Promise.resolve(!!x.agreed.set('unasked', true));
    expect((await x.client.agentSetup(x.claude.id)).mode).toBe('auto');
    const { chat } = await x.start('Go');
    await x.over(chat.id);
    // As after ten minutes without a message.
    await x.executor.own.close();
    await x.say(chat.id, 'More');
    await x.over(chat.id);
    const modes = readFileSync(told, 'utf8').match(/"permission_mode":"\w+"/g);
    expect(modes).toEqual(['"permission_mode":"auto"', '"permission_mode":"auto"']);
    expect(x.asked).toEqual(['unasked']);
    expect(await asksOf(x, chat.id)).toBe(0);
    expect(await modeIn(x, chat.id)).toBeUndefined();
  }, 60_000);

  it('asks before changes after a no, and does not ask for Auto again', async () => {
    const x = await real([run('touch a.txt'), [says('A')], run('touch b.txt'), [says('B')]]);
    const { chat } = await x.start('Go');
    for (const more of ['More', '']) {
      const ask = await x.openAsk(chat.id);
      await x.answer(chat.id, ask.id, { option: 'yes' });
      await x.over(chat.id);
      if (more) await x.say(chat.id, more);
    }
    expect(x.asked).toEqual(['unasked']);
    await x.until(async () => (await x.client.agentSetup(x.claude.id)).mode === 'default');
    expect(of(await x.parts(chat.id), 'notice').filter((p) => p.level !== 'detail')).toEqual([]);
  }, 60_000);

  /** What `claude` does in a terminal there, by how often it asks about one command, and what it says. */
  const startOf = async (o: {
    user?: object;
    project?: object;
    version?: string;
    input?: Partial<OwnInput>;
  }) => {
    const home = o.user ? { '.claude/settings.json': JSON.stringify(o.user) } : {};
    const x = await real([run('touch a.txt'), [says('A')]], home, {}, o.version);
    const workdir = join(x.dir, 'start');
    mkdirSync(join(workdir, '.claude'), { recursive: true });
    if (o.project) writeFileSync(join(workdir, '.claude/settings.json'), JSON.stringify(o.project));
    const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
    let asks = 0;
    book.ask = () => Promise.resolve({ option: ++asks ? 'yes' : 'no' });
    const notices: string[] = [];
    const set = book.set.bind(book);
    book.set = (p) => {
      if (p.kind === 'notice' && p.level !== 'detail') notices.push(p.text);
      set(p);
    };
    await x.executor.own.answer({
      ...{ chatId: 'c', prompt: 'x', whole: 'x', stays: true, workdir, book },
      ...{ readDirs: [], about: '', unasked: true, trusted: false },
      ...{ scratch: join(x.dir, 'scratch'), tools: { url: 'http://127.0.0.1:9', key: 'k' } },
      signal: new AbortController().signal,
      ...{ onMode: () => {}, onSession: () => {}, onUsage: () => {}, onModel: () => {} },
      onSetup: () => {},
      ...o.input,
    });
    await book.end();
    expect(notices).toEqual([]);
    return asks ? 'asks' : 'auto';
  };
  const mode = (defaultMode: string) => ({ permissions: { defaultMode } });

  it.each<[string, 'auto' | 'asks', Parameters<typeof startOf>[0]]>([
    ['nothing is set', 'auto', {}],
    ['2.1.283, the first that does', 'auto', { version: '2.1.283' }],
    ['an older version', 'asks', { version: '2.1.282' }],
    ['its person set Manual', 'asks', { user: mode('default') }],
    ['its person turned Auto off', 'asks', { user: { disableAutoMode: 'disable' } }],
    ['so did the repository', 'asks', { project: { permissions: { disableAutoMode: 'disable' } } }],
    ['the repository set Manual', 'asks', { project: mode('default') }],
    ['the repository set Auto, which does not count', 'auto', { project: mode('auto') }],
    ['nor does it against its person', 'asks', { user: mode('default'), project: mode('auto') }],
    ['the repository set bypass: Manual', 'asks', { project: mode('bypassPermissions') }],
    ['a model without Auto', 'asks', { input: { model: 'claude-3-5-haiku-20241022' } }],
    ['words of a teammate’s AI', 'asks', { input: { others: true, unasked: false } }],
    ['not allowed on this computer', 'asks', { input: { unasked: false } }],
    ['hidden settings that want another start', 'asks', { input: { startsAsking: true } }],
  ])(
    'starts as in a terminal: %s',
    async (_name, how, o) => {
      expect(await startOf(o)).toBe(how);
    },
    60_000,
  );

  it('knows what the hidden settings of a repository want', async () => {
    const x = await real([run('touch a.txt'), [says('A')]]);
    x.agreed.set('unasked', true);
    mkdirSync(join(x.repo, '.claude'));
    writeFileSync(join(x.repo, '.claude/settings.json'), '{"disableAutoMode":"disable"}');
    g(x.repo, 'add', '-A');
    g(x.repo, 'commit', '-q', '-m', 'settings');
    const { chat } = await x.start('Go', { repository: REPO });
    const ask = await x.openAsk(chat.id);
    await x.answer(chat.id, ask.id, { option: 'yes' });
    await x.over(chat.id);
  }, 60_000);

  it('takes a mode that came before it began, and gives words of others nothing more', async () => {
    const far = mkdtempSync(join(tmpdir(), 'ycs-far-'));
    ends.push(() => rmSync(far, { recursive: true, force: true }));
    const read = (name: string) => [uses('Read', { file_path: join(far, name) })];
    for (const name of ['a', 'b', 'c']) writeFileSync(join(far, name), name);
    const x = await real([
      ...[[uses('Write', { file_path: 'n.txt', content: 'x' })], read('a'), [says('A')]],
      ...[read('b'), [says('B')], read('c'), [says('C')]],
    ]);
    const dir = join(x.dir, 'own');
    mkdirSync(dir);
    const say = async (more: Partial<OwnInput>) => {
      const asks: string[] = [];
      const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
      const ask = book.ask.bind(book);
      book.ask = (p) => {
        asks.push(p.title);
        void ask(p);
        return Promise.resolve({ option: p.options!.find((o) => o.kind === 'always')!.id });
      };
      const r = await x.executor.own.answer({
        ...{ chatId: 'c', prompt: 'x', whole: 'x', stays: true, workdir: dir, book },
        ...{ readDirs: [], about: '', unasked: false, trusted: false },
        ...{ scratch: join(x.dir, 'scratch'), tools: { url: 'http://127.0.0.1:9', key: 'k' } },
        signal: new AbortController().signal,
        ...{ onMode: () => {}, onSession: () => {}, onUsage: () => {}, onModel: () => {} },
        onSetup: () => {},
        ...more,
      });
      await book.end();
      await x.executor.own.close();
      return { asks: asks.length, session: r.session! };
    };
    const first = await say({ onMode: (f) => f('acceptEdits') });
    expect(first.asks).toBe(1); // about the file that is elsewhere, and not about its own
    const { session } = first;
    expect((await say({ session })).asks).toBe(0);
    expect((await say({ session, others: true })).asks).toBe(1);
  }, 60_000);

  /** Answers of one chat in a folder, each with how often it asked. To each question: "always", if offered. */
  const chatIn = (x: Awaited<ReturnType<typeof real>>, workdir: string) => {
    let session: string | undefined;
    return async (more: Partial<OwnInput> = {}) => {
      let asks = 0;
      const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
      const tools: string[] = [];
      const set = book.set.bind(book);
      book.set = (p) => {
        if (p.kind === 'tool' && p.state !== 'running') tools.push(p.state);
        set(p);
      };
      book.ask = (p) => {
        asks++;
        return Promise.resolve({
          option: p.options!.find((o) => o.kind === 'always')?.id ?? 'yes',
        });
      };
      const r = await x.executor.own.answer({
        ...{ chatId: 'c', prompt: 'x', whole: 'x', stays: true, workdir, book },
        ...{ readDirs: [], about: '', unasked: false, trusted: false },
        ...{ scratch: join(x.dir, 'scratch'), tools: { url: 'http://127.0.0.1:9', key: 'k' } },
        signal: new AbortController().signal,
        ...{ onMode: () => {}, onSession: () => {}, onUsage: () => {}, onModel: () => {} },
        onSetup: () => {},
        ...(session ? { session } : {}),
        ...more,
      });
      session = r.session;
      await book.end();
      return { asks, tools };
    };
  };

  it('asks again with words of others, also in a program that waits', async () => {
    const far = mkdtempSync(join(tmpdir(), 'ycs-far-'));
    ends.push(() => rmSync(far, { recursive: true, force: true }));
    writeFileSync(join(far, 'a'), 'a');
    const read = [uses('Read', { file_path: join(far, 'a') })];
    const x = await real(Array.from({ length: 5 }, () => [read, [says('A')]]).flat());
    const dir = join(x.dir, 'own');
    mkdirSync(dir);
    const say = chatIn(x, dir);
    expect((await say()).asks).toBe(1);
    const before = x.starts();
    expect((await say()).asks).toBe(0);
    expect(x.starts()).toBe(before); // the same program
    expect((await say({ others: true })).asks).toBe(1);
    expect((await say({ others: true })).asks).toBe(1);
    expect((await say()).asks).toBe(0);
  }, 60_000);

  it('asks with words of others about what the project allows, and holds what it denies', async () => {
    const far = mkdtempSync(join(tmpdir(), 'ycs-far-'));
    ends.push(() => rmSync(far, { recursive: true, force: true }));
    writeFileSync(join(far, 'a'), 'a');
    const commands = ['touch one', 'mkdir -p two', 'rm -f three'];
    const turn = [...commands.map(run), [uses('Read', { file_path: join(far, 'a') })], [says('A')]];
    const x = await real([run('touch one'), [says('A')], ...turn, ...turn, ...turn], {
      '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Bash(mkdir *)'] } }),
    });
    const tree = join(x.dir, 'tree');
    g(x.repo, 'worktree', 'add', '-q', '--detach', tree);
    const say = chatIn(x, tree);
    expect((await say()).asks).toBe(1);
    // Claude Code wrote it to the main checkout. More that somebody writes there:
    const file = join(x.repo, '.claude/settings.local.json');
    const { permissions } = JSON.parse(readFileSync(file, 'utf8')) as { permissions: object };
    expect(permissions).toEqual({ allow: ['Bash(touch one *)'] });
    const local = { ...permissions, deny: ['Bash(rm *)'], additionalDirectories: [far] };
    writeFileSync(file, JSON.stringify({ permissions: local }));
    await x.executor.own.close();
    const tools = ['done', 'done', 'failed', 'done'];
    expect(await say()).toEqual({ asks: 0, tools });
    // The folder counts for commands too, so those of the person's own settings ask as well.
    expect(await say({ others: true })).toEqual({ asks: 3, tools });
    expect((await say()).asks).toBe(0);
  }, 60_000);

  it('asks with words of others before a command changes files in a folder that was added', async () => {
    const far = mkdtempSync(join(tmpdir(), 'ycs-far-'));
    ends.push(() => rmSync(far, { recursive: true, force: true }));
    const turn = [run(`touch ${join(far, 'one')}`), [says('A')]];
    const x = await real([...turn, ...turn]);
    mkdirSync(join(x.repo, '.claude'), { recursive: true });
    const local = { permissions: { additionalDirectories: [far] } };
    writeFileSync(join(x.repo, '.claude/settings.local.json'), JSON.stringify(local));
    const say = chatIn(x, x.repo);
    expect((await say({ mode: 'acceptEdits' })).asks).toBe(0);
    expect((await say({ mode: 'acceptEdits', others: true })).asks).toBe(1);
  }, 60_000);

  it('asks about everything with words of others where it cannot tell', async () => {
    for (const unknown of ['get_settings', 'apply_flag_settings']) {
      const turn = [run('touch one'), run('mkdir -p two'), [says('A')]];
      const allow = { permissions: { allow: ['Bash(mkdir *)'] } };
      const x = await real(
        [...turn, ...turn],
        { '.claude/settings.json': JSON.stringify(allow) },
        {},
        '',
        unknown,
      );
      mkdirSync(join(x.repo, '.claude'), { recursive: true });
      const local = { permissions: { allow: ['Bash(touch *)'] } };
      writeFileSync(join(x.repo, '.claude/settings.local.json'), JSON.stringify(local));
      const say = chatIn(x, x.repo);
      expect((await say()).asks).toBe(0);
      expect((await say({ others: true })).asks).toBe(2);
    }
  }, 60_000);

  it('lists the mode that denies what it would ask, where its person’s settings start in it', async () => {
    const x = await real([run('touch made.txt'), [says('A')]], {
      '.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'dontAsk' } }),
    });
    const s = await x.client.agentSetup(x.claude.id);
    expect([s.mode, s.modes.at(-1)!.id]).toEqual(['dontAsk', 'dontAsk']);
    const { chat } = await x.start('Go');
    await x.over(chat.id);
    expect(await asksOf(x, chat.id)).toBe(0);
  }, 60_000);

  it('goes on in a copy of a session that its own app has open', async () => {
    const x = await real([[says('A.')], [says('B.')], [says('C.')]]);
    const { chat } = await x.start('First');
    await x.over(chat.id);
    const say = async (more: Partial<OwnInput>) => {
      const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
      const r = await x.executor.own.answer({
        ...{ chatId: 'c', prompt: 'x', whole: 'WHOLE', stays: true, workdir: x.repo, book },
        ...{ readDirs: [], about: '', unasked: false, trusted: false, theirs: true },
        ...{ scratch: join(x.dir, 'scratch'), tools: { url: 'http://127.0.0.1:9', key: 'k' } },
        signal: new AbortController().signal,
        ...{ onMode: () => {}, onSession: () => {}, onUsage: () => {}, onModel: () => {} },
        onSetup: () => {},
        ...more,
      });
      await book.end();
      return r.session!;
    };
    const first = await say({ prompt: 'Before' });
    const copy = await say({ prompt: 'Beside', session: first, beside: true });
    expect(copy).not.toBe(first);
    expect(x.api.bodies.at(-1)).toMatch(/WHOLE[\s\S]*Beside/);
    expect(await say({ prompt: 'Back', session: first })).toBe(first);
    expect(x.api.bodies.at(-1)).toContain('Back');
    expect(x.api.bodies.at(-1)).not.toContain('Beside');
  }, 60_000);

  it('says what it will change, and hears that a teammate’s AI changes the same', async () => {
    const x = await real([
      [uses('mcp__agentycs__plan_files', { files: ['./a.txt'] })],
      (body) => [says(body.includes('CHANGES THE SAME FILES') ? 'Maya is on it.' : 'Free.')],
    ]);
    const as = { kind: 'agent' as const, id: x.maya.id };
    await x.client.startChat({
      ...{ as: { kind: 'human', id: x.maya.developerId }, project: 'shop', repository: REPO },
      text: 'Hers',
    });
    const { run } = await x.client.claimRun({ as, workerId: 'm', can: ['files', 'questions'] });
    await x.client.reportLive(run!.id, {
      ...{ as, leaseToken: run!.lease!.token!, seq: 1, text: '', thinking: '' },
      ...{ thinkingSeconds: 0, steps: [{ kind: 'file', text: 'a.txt' }] },
    });
    const { chat } = await x.start('Go', { repository: REPO });
    const d = await x.over(chat.id);
    expect(d.entries.at(-1)).toMatchObject({ text: 'Maya is on it.' });
    // The program had the tool, and was told when to use it.
    expect(x.api.bodies[0]).toContain('plan_files');
    expect(x.api.bodies[0]).toContain('Before you change files of a repository');
    // It was the program that asked, and nobody was asked to allow that.
    expect(of(await x.parts(chat.id), 'tool').map((p) => p.state)).toEqual(['done']);
  }, 60_000);

  it('uses our tools, runs helpers, and is stopped in the middle', async () => {
    const x = await real([
      [uses('mcp__agentycs__remember', { text: 'Likes blue.' })],
      [uses('Agent', { description: 'Help', prompt: 'HELPER', subagent_type: 'general-purpose' })],
      [says('I wait for it.')],
      [says('Both done.')],
      [uses('Bash', { command: 'touch x && tail -f /dev/null', description: 'Wait' })],
    ]);
    const { chat } = await x.start('Go');
    await x.over(chat.id);
    const parts = await x.parts(chat.id);
    expect(of(parts, 'text').at(-1)).toMatchObject({ text: 'Both done.' });
    expect(of(parts, 'tool').map((p) => [p.act, p.state])).toEqual([
      ['other', 'done'],
      ['helper', 'done'],
    ]);
    expect(of(parts, 'text').find((p) => p.parent)).toMatchObject({ text: 'The helper is done.' });
    await x.say(chat.id, 'Wait');
    const ask = await x.openAsk(chat.id);
    await x.answer(chat.id, ask.id, { option: 'yes' });
    await new Promise((r) => setTimeout(r, 500));
    await x.client.stopChat(chat.id, { as: x.adam });
    expect((await x.over(chat.id)).chat.status.state).toBe('stopped');
    await x.until(async () =>
      of(await x.parts(chat.id), 'tool').every((p) => p.state !== 'running'),
    );
  }, 60_000);
});
