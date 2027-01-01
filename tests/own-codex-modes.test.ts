/** What Codex is told about asking, in each mode, and what of its questions reaches the person. */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AskAnswer, ChatPart } from '../packages/protocol/src';
import {
  CodexExecExecutor,
  type OwnInput,
  PartBook,
  askOfCodex,
  configOf,
} from '../packages/client/src/runtime';

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

type Json = Record<string, unknown>;
const USER = { name: { type: 'user', file: '/h/config.toml' } };
const PROJECT = { name: { type: 'project', dotCodexFolder: '/r/.codex' } };
const from = (config: Json, where: object = USER) =>
  Object.fromEntries(Object.keys(config).map((k) => [k, where]));
const FULL = { approval_policy: 'never', sandbox_mode: 'danger-full-access' };

interface State {
  agent?: string;
  config?: Json;
  origins?: Json;
  requirements?: Json;
  asks?: Array<{ method: string; params: Json; item?: Json }>;
}
function codex(state: State) {
  const root = mkdtempSync(join(tmpdir(), 'ycs-codex-modes-'));
  const bin = join(root, 'codex');
  const fake = join(import.meta.dirname, 'setup/fake-codex-app.mjs');
  writeFileSync(bin, `#!/bin/sh\nFAKE_CODEX='${root}' exec '${process.execPath}' '${fake}'\n`);
  chmodSync(bin, 0o755);
  const set = (s: State) =>
    writeFileSync(
      join(root, 'state.json'),
      JSON.stringify({ origins: from(s.config ?? {}), ...s }),
    );
  set(state);
  const program = () => {
    const executor = new CodexExecExecutor({ bin });
    ends.push(() => executor.close());
    return executor;
  };
  let executor = program();
  ends.unshift(() => rmSync(root, { recursive: true, force: true }));
  const told = () =>
    readFileSync(join(root, 'told.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method?: string; params: Json; answer?: Json });
  const asked: ChatPart[] = [];
  const notices: string[] = [];
  return {
    set,
    asked,
    notices,
    told,
    params: (method: string) => told().flatMap((m) => (m.method === method ? [m.params] : [])),
    answers: () => told().flatMap((m) => (m.answer ? [m.answer] : [])),
    /** As after ten quiet minutes. */
    restart: async () => {
      await executor.own.close();
      executor = program();
    },
    say: (more: Partial<OwnInput> = {}, answer: (n: number) => AskAnswer = () => ({})) => {
      const book = new PartBook({ send: () => Promise.resolve({ took: true }) });
      ends.push(() => book.close());
      book.ask = (p) => {
        asked.push(p as ChatPart);
        return Promise.resolve(answer(asked.length));
      };
      const set = book.set.bind(book);
      book.set = (p) => {
        if (p.kind === 'notice') notices.push((p as { text: string }).text);
        set(p);
      };
      const workdir = join(root, 'work');
      mkdirSync(workdir, { recursive: true });
      return executor.own.answer({
        ...{ chatId: 'c', prompt: 'P', whole: 'W', stays: true, workdir, readDirs: [], about: '' },
        ...{ unasked: false, trusted: false, book, scratch: join(root, 'scratch') },
        tools: { url: 'http://127.0.0.1:9/mcp', key: 'k' },
        signal: new AbortController().signal,
        ...{ onMode: () => {}, onSession: () => {}, onUsage: () => {} },
        ...{ onModel: () => {}, onSetup: () => {} },
        ...more,
      });
    },
  };
}

const ASK = { approvalPolicy: 'on-request', approvalsReviewer: 'user' };
const write = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
};
const MODES: Array<[mode: string, start: object, turn: object]> = [
  ['ask', { ...ASK, sandbox: 'workspace-write' }, { ...ASK, sandboxPolicy: write }],
  [
    'approve',
    { ...ASK, approvalsReviewer: 'auto_review', sandbox: 'workspace-write' },
    { ...ASK, approvalsReviewer: 'auto_review', sandboxPolicy: write },
  ],
  [
    'full',
    { ...ASK, approvalPolicy: 'never', sandbox: 'danger-full-access' },
    { ...ASK, approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } },
  ],
  [
    'read',
    { ...ASK, sandbox: 'read-only' },
    { ...ASK, sandboxPolicy: { type: 'readOnly', networkAccess: false } },
  ],
];

describe('the mode that the person chose', () => {
  it.each(MODES)(
    '%s is told at the start, when it goes on, and with each message',
    async (mode, start, turn) => {
      const x = codex({});
      await x.say({ mode, unasked: true });
      await x.say({ mode, unasked: true, session: 'T' });
      await x.restart();
      await x.say({ mode, unasked: true, session: 'T' });
      expect(x.params('thread/start')).toMatchObject([start]);
      expect(x.params('thread/resume')).toMatchObject([start]);
      expect(x.params('turn/start')).toMatchObject([turn, turn, turn]);
    },
  );

  it('goes back to their own settings after full access', async () => {
    const config = { approval_policy: 'never', sandbox_mode: 'read-only' };
    const x = codex({ config });
    await x.say({ mode: 'full', unasked: true });
    await x.say({ mode: 'custom', unasked: true, session: 'T' });
    expect(x.params('turn/start').at(-1)).toMatchObject({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'readOnly' },
    });
    const y = codex({
      config: { default_permissions: 'mine', permissions: { mine: { extends: ':workspace' } } },
    });
    await y.say({ mode: 'full', unasked: true });
    await y.say({ mode: 'custom', session: 'T', unasked: true });
    const last = y.params('turn/start').at(-1)!;
    expect(last).toMatchObject({ approvalPolicy: 'on-request', permissions: 'mine' });
    expect(last).not.toHaveProperty('sandboxPolicy');
  });

  it('holds for a review, in a thread that had another', async () => {
    const x = codex({});
    await x.say({ mode: 'full', unasked: true });
    await x.say({ mode: 'read', session: 'T', prompt: '/review' });
    const all = x.told().map((m) => m.method);
    expect(all.indexOf('thread/settings/update')).toBeLessThan(all.indexOf('review/start'));
    expect(x.params('thread/settings/update')).toMatchObject([
      { threadId: 'T', approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } },
    ]);
  });

  it('says so when a change in the middle waits for the next message', async () => {
    const command = { command: 'ls', availableDecisions: ['accept', 'cancel'] };
    const asks = [{ method: 'item/commandExecution/requestApproval', params: command }];
    const change = async (before: string, after: string) => {
      const x = codex({ asks });
      let to: ((m: string) => void) | undefined;
      await x.say({ mode: before, unasked: true, onMode: (f) => (to = f) }, () => {
        to!(after);
        return { option: 'yes' };
      });
      return x.notices;
    };
    const waits = ['This counts from your next message on.'];
    expect(await change('full', 'ask')).toEqual(waits);
    expect(await change('read', 'ask')).toEqual(waits);
    expect(await change('ask', 'full')).toEqual(waits);
    expect(await change('ask', 'approve')).toEqual([]);
  });
});

describe('without a mode, it is as their own Codex', () => {
  const first = async (state: State, more: Partial<OwnInput> = {}) => {
    const x = codex(state);
    await x.say({ unasked: true, ...more });
    const { approvalPolicy, approvalsReviewer, sandbox, permissions } =
      x.params('thread/start')[0]!;
    return [approvalPolicy, approvalsReviewer, sandbox ?? permissions];
  };

  it('its own reviewer looks first, from the version on that does so', async () => {
    const reviewed = ['on-request', 'auto_review', 'workspace-write'];
    const asked = ['on-request', 'user', 'workspace-write'];
    expect(await first({})).toEqual(reviewed);
    expect(await first({ agent: 'agentycs/0.179.0 (x)' })).toEqual(asked);
    expect(await first({ config: { approvals_reviewer: 'user' } })).toEqual(asked);
    expect(await first({ config: { model_provider: 'local' } })).toEqual(asked);
    expect(await first({ config: { openai_base_url: 'https://proxy.test/v1' } })).toEqual(asked);
    expect(
      await first({
        config: { features: { guardian_approval: false } },
        origins: { 'features.guardian_approval': USER },
      }),
    ).toEqual(asked);
    expect(await first({ config: { sandbox_mode: 'read-only' } })).toEqual([
      ...['on-request', 'user', 'read-only'],
    ]);
  });

  it('a folder that is not trusted does not make it ask at each step', async () => {
    const config = { sandbox_mode: 'danger-full-access' };
    expect(await first({ config })).toEqual(['on-request', 'user', 'danger-full-access']);
  });

  it('full access of their own settings counts once they agreed, except for these', async () => {
    const config = FULL;
    const full = ['never', 'user', 'danger-full-access'];
    const asked = ['on-request', 'user', 'workspace-write'];
    expect(await first({ config })).toEqual(full);
    // With a teammate's words in it, also where such modes were allowed.
    expect(await first({ config }, { others: true })).toEqual(asked);
    expect(await first({}, { others: true })).toEqual(asked);
    // They were not asked yet here, or said no.
    expect(await first({ config }, { unasked: false })).toEqual(asked);
    expect(await first({}, { unasked: false })).toEqual(asked);
    // The repository wants it, not they.
    expect(await first({ config, origins: from(config, PROJECT) })).toEqual(asked);
    // Chosen on a page, which alone is not enough.
    expect(await first({}, { mode: 'full', unasked: false })).toEqual(asked);
  });

  it('each mode that asks nobody has to be allowed, and a repository does not choose one', () => {
    const modes = (config: Json, origins: Json = from(config)) => {
      const c = configOf({ config, origins }, {}, 'agentycs/0.180.0 (x)');
      return [c.mode, c.modes.filter((m) => m.unasked).map((m) => m.id)];
    };
    expect(modes({})).toEqual(['approve', ['approve', 'full']]);
    expect(modes(FULL)).toEqual(['full', ['approve', 'full']]);
    expect(modes(FULL, from(FULL, PROJECT))).toEqual(['ask', ['approve', 'full']]);
    expect(modes({ approvals_reviewer: 'user' })).toEqual(['ask', ['approve', 'full']]);
    // What a repository says of its sandbox is no reason to ask more.
    const sandbox = { sandbox_mode: 'workspace-write' };
    expect(modes(sandbox, from(sandbox, PROJECT))).toEqual(['approve', ['approve', 'full']]);
    const reviewer = { approvals_reviewer: 'auto_review' };
    expect(modes(reviewer, from(reviewer, PROJECT))).toEqual(['ask', ['approve', 'full']]);
  });
});

describe('what it asks', () => {
  const NET = {
    method: 'item/commandExecution/requestApproval',
    params: {
      networkApprovalContext: { host: 'example.com', protocol: 'https' },
      command: 'curl https://example.com',
      availableDecisions: ['accept', 'acceptForSession', 'cancel'],
    },
  };
  const file = (path: string) => ({
    method: 'item/fileChange/requestApproval',
    params: { itemId: path },
    item: { type: 'fileChange', id: path, changes: [{ path, kind: { type: 'add' }, diff: 'a' }] },
  });
  const tool = (tool_name: string) => ({
    method: 'mcpServer/elicitation/request',
    params: {
      ...{ mode: 'form', serverName: 'mail', message: 'Send?', requestedSchema: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'], tool_name },
    },
  });

  it('"in this session" holds for the chat, also once the program had to start again', async () => {
    const x = codex({ asks: [NET, file('/o/a'), tool('send')] });
    const always = () => ({ option: 'session' });
    await x.say({}, always);
    expect(x.asked).toHaveLength(3);
    // Another set of tools ends the program that waited, and the worker stays.
    const again = { session: 'T', tools: { url: 'http://127.0.0.1:9/mcp', key: 'other' } };
    await x.say(again, always);
    expect(x.asked).toHaveLength(3);
    expect(x.answers().slice(3)).toMatchObject([
      { decision: 'acceptForSession' },
      { decision: 'acceptForSession' },
      { action: 'accept', _meta: { persist: 'session' } },
    ]);
    // Not for what a teammate's AI wrote, nor for another chat.
    await x.say({ ...again, others: true }, always);
    expect(x.asked).toHaveLength(6);
    await x.say({ chatId: 'd' }, always);
    expect(x.asked).toHaveLength(9);
  });

  it('"in this session" covers nothing else, and "once" nothing at all', async () => {
    const x = codex({ asks: [file('/o/a'), file('/o/b'), tool('send'), tool('read')] });
    await x.say({}, (n) => ({ option: n % 2 ? 'session' : 'yes' }));
    expect(x.asked).toHaveLength(4);
    await x.say({ session: 'T' }, () => ({ option: 'no' }));
    expect(x.asked).toHaveLength(6);
  });

  it('a person has to say yes each time where their company wants that', async () => {
    const params = { kind: 'humanCommand', command: 'deploy', approvalId: 'a' };
    const method = 'item/commandExecution/requestApproval';
    const x = codex({ asks: [{ method, params }] });
    await x.say({}, () => ({ option: 'yes' }));
    await x.say({ session: 'T' }, () => ({ option: 'yes' }));
    expect(x.params('initialize')[0]).toMatchObject({
      capabilities: { requiredHumanApproval: true },
    });
    expect(x.asked).toHaveLength(2);
    expect(askOfCodex(method, params)!.part.options!.map((o) => o.id)).toEqual(['yes', 'no']);
  });
});
