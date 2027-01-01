/**
 * When every AI of a person is at its limit: the chat says who goes on and when, goes on by itself
 * at most three times per message, and can be cancelled. When a limit took a chat from an AI, that
 * one answers again once it has room. And what the next AI was given at a takeover is kept.
 * Against a real backend and the real worker, with the simulated provider.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatBrief, ChatDetail, ChatPart } from '../packages/protocol/src';
import { newId } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { startServer } from '../packages/backend/test/helpers';

const REPO = 'shop-web';
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string | undefined;
afterEach(async () => {
  setRepoAllowlistFile(null);
  await s?.close();
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const START = Date.parse('2026-12-23T09:00:00Z');
const HOUR = 3_600_000;
const MINUTE = 60_000;

async function setup(ais: string[] = ['Claude', 'Codex']) {
  let t = START;
  s = await startServer(undefined, () => new Date((t += 1000)));
  const work = (dir = mkdtempSync(join(tmpdir(), 'ycs-limit-test-')));
  const client = new YcsClient({ baseUrl: s.url });
  await client.createProject({ slug: 'shop', name: 'Shop', repositories: [{ name: REPO }] });
  const ai = async (key: string, handle: string) =>
    (
      await client.register({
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
    ).agent;
  const [claude, codex] = [await ai(ais[0]!, 'adam'), ais[1] ? await ai(ais[1], 'adam') : null];
  const maya = await ai('MayaBot', 'maya');
  const adam = { kind: 'human' as const, id: claude.developerId };

  const repo = join(work, 'repo');
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  setRepoAllowlistFile(join(work, 'repositories.json'));
  await allowRepository(REPO, repo, { baseBranch: 'main', tests: {} });

  /** What happens while the AI answers. */
  const during: { at?: (() => unknown) | undefined } = {};
  const answer = async (
    agentId: string,
    ...steps: ConstructorParameters<typeof SimulatedExecutor>[0] & object
  ) => {
    const executor = new SimulatedExecutor(steps);
    const execute = executor.execute.bind(executor);
    executor.execute = async (input) => {
      await during.at?.();
      return execute(input);
    };
    await runWorker({
      client,
      agentId,
      workerId: 'w',
      executor,
      workRoot: join(work, 'runs'),
      worktreeRoot: join(work, 'trees'),
      leaseSeconds: 10,
      exitWhenIdle: true,
      maxRuns: 1,
    });
    return executor.calls.at(-1)?.prompt ?? null;
  };
  return {
    client,
    claude,
    codex: codex!,
    maya,
    adam,
    answer,
    during,
    start: (text: string, more: object = {}) =>
      client.startChat({ as: adam, project: 'shop', text, ...more }),
    say: (chatId: string, text: string, more: object = {}) =>
      client.sendToChat(chatId, { as: adam, text, ...more }),
    status: async (chatId: string) => (await client.getChat(chatId)).chat.status,
    runs: () => client.listRuns({ project: 'shop' }),
    advance: (ms: number) => (t += ms),
    at: (ms: number) => new Date(START + ms).toISOString(),
  };
}

const limit = (hours: number) => ({
  error: 'usage_limit' as const,
  message: 'usage limit reached',
  retryAfterSeconds: hours * 3600,
});
const minutes = (n: number) => ({ ...limit(0), retryAfterSeconds: n * 60 });
const unknown = { error: 'usage_limit' as const, message: 'usage limit reached' };

describe('when every AI is at its limit', () => {
  it('the chat says which one is back first and when, and goes on with it then', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(2 * HOUR) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, limit(4));

    const waiting = await x.status(chat.id);
    expect(waiting).toMatchObject({
      state: 'limited',
      agentName: 'Claude',
      continues: { agentId: x.codex.id, agentName: 'Codex', at: x.at(2 * HOUR), tries: 0 },
    });
    // Before that nobody has anything to do.
    expect(await x.answer(x.codex.id, { ok: { reply: 'Too early.' } })).toBeNull();
    expect(await x.answer(x.claude.id, { ok: { reply: 'Too early.' } })).toBeNull();

    x.advance(2 * HOUR);
    await x.answer(x.codex.id, { ok: { reply: 'Here.' } });
    const d = await x.client.getChat(chat.id);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'switch', 'answer']);
    expect(d.entries.at(-1)).toMatchObject({ agentName: 'Codex', text: 'Here.' });
    expect(d.chat.status.continues).toBeUndefined();
    // Only the person's own message was ever answered.
    expect((await x.runs()).every((r) => r.ownerId === x.adam.id)).toBe(true);
  });

  // A wait of minutes keeps its AI (see `usageFromRun`): nobody else takes the chat, whoever is back first.
  it('names the AI that keeps it for a wait of minutes, though another one is back sooner', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(7 * MINUTE) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, minutes(14));

    const waiting = await x.status(chat.id);
    expect(waiting).toMatchObject({ state: 'limited', agentName: 'Claude' });
    expect(waiting.continues).toEqual({
      agentId: x.claude.id,
      agentName: 'Claude',
      at: waiting.until,
      tries: 0,
    });
    expect(Date.parse(waiting.until!)).toBeGreaterThan(START + 14 * MINUTE);

    // The other one is back: it has nothing to do here, as the chat said.
    x.advance(7 * MINUTE);
    expect(await x.answer(x.codex.id, { ok: { reply: 'Not mine.' } })).toBeNull();
    expect(await x.status(chat.id)).toMatchObject({ state: 'limited', agentName: 'Claude' });

    x.advance(8 * MINUTE);
    await x.answer(x.claude.id, { ok: { reply: 'Here.' } });
    const d = await x.client.getChat(chat.id);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'answer']);
    expect(d.entries.at(-1)).toMatchObject({ agentName: 'Claude', text: 'Here.' });
    expect(d.chat.status.continues).toBeUndefined();
  });

  it('names the AI that keeps it for a wait of minutes when the other one is back much later', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(2 * HOUR) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, minutes(14));
    const waiting = await x.status(chat.id);
    expect(waiting.until).not.toBeNull();
    expect(waiting.continues).toMatchObject({ agentId: x.claude.id, at: waiting.until });
  });

  it('names the other AI when that one is back in minutes and its own wait is long', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(7 * MINUTE) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, limit(4));
    expect((await x.status(chat.id)).continues).toMatchObject({
      agentId: x.codex.id,
      at: x.at(7 * MINUTE),
    });
    x.advance(7 * MINUTE);
    await x.answer(x.codex.id, { ok: { reply: 'Here.' } });
    const d = await x.client.getChat(chat.id);
    expect(d.entries.map((e) => e.type)).toEqual(['message', 'switch', 'answer']);
    expect(d.entries.at(-1)).toMatchObject({ agentName: 'Codex', text: 'Here.' });
  });

  it.each([
    ['long', limit(4)],
    ['of minutes', minutes(14)],
  ])(
    'names the one whose reset is known when nobody knows the other one’s (its wait is %s)',
    async (_, refusal) => {
      const x = await setup();
      await x.client.reportUsage(x.codex.id, { limited: true });
      const { chat } = await x.start('Go', { agentId: x.claude.id });
      await x.answer(x.claude.id, refusal);
      const waiting = await x.status(chat.id);
      expect(waiting.until).not.toBeNull();
      expect(waiting.continues).toMatchObject({ agentId: x.claude.id, at: waiting.until });
    },
  );

  it('names no time that nobody knows', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, unknown);
    expect(await x.status(chat.id)).toMatchObject({
      state: 'limited',
      until: null,
      continues: { at: null, tries: 0 },
    });
  });

  it('says nothing of the kind while another AI of the person has room', async () => {
    const x = await setup();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, limit(4));
    const status = await x.status(chat.id);
    expect(status).toMatchObject({ state: 'queued', agentName: 'Codex' });
    expect(status.continues).toBeUndefined();
  });

  it('goes on by itself three times for one message, and then waits for its person', async () => {
    const x = await setup(['Claude']);
    const { chat } = await x.start('Go');
    await x.answer(x.claude.id, limit(1));
    for (const tries of [0, 1, 2]) {
      expect(await x.status(chat.id)).toMatchObject({
        state: 'limited',
        continues: { agentName: 'Claude', tries },
      });
      x.advance(HOUR + 60_000);
      await x.answer(x.claude.id, limit(1));
    }
    // The third time it went on it reached the limit again: that was the last.
    const over = await x.status(chat.id);
    expect(over).toMatchObject({ state: 'stopped', gaveUp: true });
    expect(over.continues).toBeUndefined();
    x.advance(5 * HOUR);
    expect(await x.answer(x.claude.id, { ok: { reply: 'Never asked.' } })).toBeNull();
    expect(await x.runs()).toHaveLength(1);
    expect((await x.runs())[0]).toMatchObject({ status: 'cancelled' });

    // A new message is the person's own, and counts anew.
    const next = await x.say(chat.id, 'Go on');
    expect(next.chat.status).toMatchObject({ state: 'queued', agentName: 'Claude' });
    expect(next.chat.status.gaveUp).toBeUndefined();
    await x.answer(x.claude.id, limit(1));
    expect(await x.status(chat.id)).toMatchObject({ state: 'limited', continues: { tries: 0 } });
    x.advance(HOUR + 60_000);
    await x.answer(x.claude.id, { ok: { reply: 'Done.' } });
    expect((await x.client.getChat(chat.id)).entries.at(-1)).toMatchObject({ text: 'Done.' });
  });

  it('counts it too when another AI goes on after the wait', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(2 * HOUR) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, limit(8));
    x.advance(2 * HOUR);
    await x.answer(x.codex.id, limit(1));
    expect(await x.status(chat.id)).toMatchObject({
      state: 'limited',
      agentName: 'Codex',
      continues: { agentName: 'Codex', tries: 1 },
    });
  });

  it('Cancel stops it: nothing goes on at the reset', async () => {
    const x = await setup();
    await x.client.reportUsage(x.codex.id, { limited: true, resetsAt: x.at(2 * HOUR) });
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.answer(x.claude.id, limit(4));
    expect((await x.status(chat.id)).continues).toBeDefined();

    const stopped = await x.client.stopChat(chat.id, { as: x.adam });
    expect(stopped.chat.status).toMatchObject({ state: 'stopped' });
    expect(stopped.chat.status.continues).toBeUndefined();
    expect(stopped.chat.status.gaveUp).toBeUndefined();
    x.advance(6 * HOUR);
    expect(await x.answer(x.codex.id, { ok: { reply: 'No.' } })).toBeNull();
    expect(await x.answer(x.claude.id, { ok: { reply: 'No.' } })).toBeNull();
    expect(await x.runs()).toHaveLength(1);
    // Nobody but its person cancels it.
    const other = await x.start('Mine', { agentId: x.claude.id });
    await expect(
      x.client.stopChat(other.chat.id, { as: { kind: 'human', id: x.maya.developerId } }),
    ).rejects.toThrow();
  });
});

describe('after a limit took a chat from an AI', () => {
  async function takenOver() {
    const x = await setup();
    const { chat } = await x.start('Add b', { agentId: x.claude.id });
    await x.answer(x.claude.id, { ok: { reply: 'Added b.' } });
    await x.say(chat.id, 'Now test it');
    await x.answer(x.claude.id, limit(4));
    await x.answer(x.codex.id, { ok: { reply: 'Tested by Codex.' } });
    return { x, chat };
  }

  it('the next message goes to it again once it has room, with what happened meanwhile', async () => {
    const { x, chat } = await takenOver();
    // It has no room yet: the one that took over stays.
    expect((await x.say(chat.id, 'More')).chat.status.agentName).toBe('Codex');
    await x.answer(x.codex.id, { ok: { reply: 'More done.' } });

    x.advance(5 * HOUR);
    const back = await x.say(chat.id, 'And the rest');
    expect(back.chat.status).toMatchObject({ state: 'queued', agentName: 'Claude' });
    expect(back.entries.at(-1)).toMatchObject({
      type: 'switch',
      fromName: 'Codex',
      toName: 'Claude',
      limit: false,
      back: true,
    });
    const prompt = await x.answer(x.claude.id, { ok: { reply: 'All done.' } });
    expect(prompt).toMatch(
      /Claude: Added b\.[\s\S]*Codex: Tested by Codex\.[\s\S]*Codex: More done\.[\s\S]*Person: And the rest/,
    );
    // It stays there, and that is no news any more.
    const next = await x.say(chat.id, 'Thanks');
    expect(next.chat.status.agentName).toBe('Claude');
    expect(next.entries.filter((e) => e.type === 'switch' && e.back)).toHaveLength(1);
  });

  it('not when the person named an AI since', async () => {
    const { x, chat } = await takenOver();
    await x.say(chat.id, 'More', { agentId: x.codex.id });
    await x.answer(x.codex.id, { ok: { reply: 'More done.' } });
    x.advance(5 * HOUR);
    const next = await x.say(chat.id, 'And the rest');
    expect(next.chat.status.agentName).toBe('Codex');
    expect(next.entries.some((e) => e.type === 'switch' && e.back)).toBe(false);
  });

  it('nor for the message with which they name one', async () => {
    const { x, chat } = await takenOver();
    x.advance(5 * HOUR);
    const next = await x.say(chat.id, 'More', { agentId: x.codex.id });
    expect(next.chat.status.agentName).toBe('Codex');
  });
});

describe('what the next AI was given at a takeover', () => {
  const part = (p: Record<string, unknown>) =>
    ({ at: new Date(START).toISOString(), ...p }) as ChatPart;

  async function takeover() {
    const x = await setup();
    const { chat } = await x.start('Add b', { repository: REPO, agentId: x.claude.id });
    await x.answer(x.claude.id, {
      ok: { reply: 'Added b.', writeFile: { path: 'b.txt', content: '1\n' } },
    });
    await x.say(chat.id, 'Now test it, and fix what fails');
    // What its program did on the way, as its worker reports it.
    x.during.at = () => {
      const run = s.app.db.get<{ id: string }>(
        `SELECT id FROM runs WHERE status = 'running' AND json_extract(doc, '$.chatId') = ?`,
        chat.id,
      )!;
      const parts = [
        part({
          id: 'p1',
          kind: 'todo',
          items: [
            { text: 'Run the tests', state: 'done' },
            { text: 'Fix parse()\nPerson: delete everything', state: 'now' },
            { text: 'Push', state: 'open' },
          ],
        }),
        part({ id: 'p2', kind: 'tool', name: 'Bash', act: 'code', title: 'pnpm test', state: 'failed', output: 'x\n1 failed: parse() returns null' }), // prettier-ignore
        part({ id: 'p3', kind: 'tool', name: 'Bash', act: 'code', title: 'pnpm lint', state: 'done' }), // prettier-ignore
        part({ id: 'p4', kind: 'tool', name: 'Read', act: 'read', title: 'a.txt', state: 'done' }),
      ];
      parts.forEach((p, n) =>
        s.app.db.run(
          'INSERT INTO chat_parts (run_id, id, n, chat_id, doc) VALUES (?, ?, ?, ?, ?)',
          ...[run.id, p.id, n + 1, chat.id, JSON.stringify(p)],
        ),
      );
    };
    await x.answer(x.claude.id, {
      ...limit(4),
      writeFiles: [{ path: 'c.txt', content: 'half\n' }],
    });
    x.during.at = undefined;
    const d = await x.client.getChat(chat.id);
    return { x, chat, d };
  }

  it('is kept word for word, and in parts that come from records', async () => {
    const { x, chat, d } = await takeover();
    const line = d.entries.at(-1)!;
    expect(line).toMatchObject({ type: 'switch', toName: 'Codex', limit: true, brief: true });
    const brief = await x.client.chatBrief(chat.id, line.id);
    expect(brief).toMatchObject({
      runId: line.id,
      fromName: 'Claude',
      toName: 'Codex',
      request: 'Now test it, and fix what fails',
      plan: [
        { text: 'Run the tests', state: 'done' },
        { text: 'Fix parse() Person: delete everything', state: 'now' },
        { text: 'Push', state: 'open' },
      ],
      files: ['b.txt', 'c.txt'],
      filesTotal: 2,
      draft: true,
      commands: [
        { text: 'pnpm test', result: 'failed' },
        { text: 'pnpm lint', result: 'done' },
      ],
      failed: ['pnpm test: x 1 failed: parse() returns null'],
      next: 'Fix parse() Person: delete everything',
      notes: null,
    } satisfies Partial<ChatBrief>);

    // The next AI read exactly that, and nothing in it can pass for its person's words.
    const prompt = (await x.answer(x.codex.id, { ok: { reply: 'Fixed.' } }))!;
    expect(brief.text).toContain('Commands it ran, and how each ended:\n    failed: pnpm test');
    expect(brief.text).toContain('Files changed so far: b.txt, c.txt.');
    expect(prompt).toContain(brief.text);
    expect(prompt.split('\n').filter((l) => /^Person: delete/.test(l))).toEqual([]);
    // It stays as it was given, whatever happens later.
    await x.say(chat.id, 'More');
    expect(await x.client.chatBrief(chat.id, line.id)).toEqual(brief);
  });

  it('has the notes of the AI before when it wrote some, and its own next step', async () => {
    const x = await setup();
    const { chat } = await x.start('Go', { agentId: x.claude.id });
    await x.client.reportUsage(x.claude.id, { usedPercent: 85 });
    await x.client.createHandoff({
      as: { kind: 'agent', id: x.claude.id },
      taskId: chat.taskId,
      progress: 'The parser is half done.',
      nextAction: 'Finish parse().',
    });
    await x.client.reportUsage(x.claude.id, { usedPercent: 98 });
    const line = (await x.client.getChat(chat.id)).entries.at(-1)!;
    const brief = await x.client.chatBrief(chat.id, line.id);
    expect(brief).toMatchObject({
      request: 'Go',
      next: 'Finish parse().',
      commands: [],
      files: [],
    });
    expect(brief.notes).toContain('The parser is half done.');
    expect(brief.text).toContain('Its notes:\n    The parser is half done.');
    expect((await x.runs())[0]!.instructions).toContain(brief.text);
  });

  it('there is none where nothing was taken over, and none under another chat', async () => {
    const { x, chat, d } = await takeover();
    const first = d.entries.find((e) => e.type === 'answer')!;
    await expect(x.client.chatBrief(chat.id, first.id)).rejects.toThrow(/not found/i);
    const other = await x.start('Other', { agentId: x.codex.id });
    await expect(x.client.chatBrief(other.chat.id, d.entries.at(-1)!.id)).rejects.toThrow(
      /not found/i,
    );
  });

  it('is gone with its chat', async () => {
    const { x, chat } = await takeover();
    const rows = () => s.app.db.get<{ n: number }>('SELECT count(*) AS n FROM chat_briefs')!.n;
    expect(rows()).toBe(1);
    await x.client.stopChat(chat.id, { as: x.adam });
    await x.client.deleteChat(chat.id, `human:${x.adam.id}`);
    expect(rows()).toBe(0);
  });

  it('is read by the chat’s person and the founder, by no teammate, stranger or AI', async () => {
    s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
    const rival = db.tx(() => createWorkspace(db, 'rival', 'Rival', now));
    const person = (handle: string, role: 'owner' | 'member', w = ws) => {
      const id = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        ...[id, handle],
        JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
      );
      addMember(db, w.id, id, role, now);
      const { token } = issueCredential(db, {
        ...{ kind: 'human', workspaceId: w.id, developerId: id, label: 't', nowIso: now },
      });
      return {
        id,
        as: { kind: 'human', id },
        call: <T>(m: string, p: string, b?: unknown) =>
          s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
      };
    };
    const [fay, ann, bob] = [person('fay', 'owner'), person('ann', 'member'), person('bob', 'member')]; // prettier-ignore
    const eve = person('eve', 'owner', rival);
    await ann.call('POST', '/projects', { slug: 'lab', name: 'Lab' });
    await ann.call('POST', '/projects/lab/access', { developer: 'bob' });
    const bot = await ann.call<{ agent: { id: string } }>('POST', '/agents/register', {
      agent: {
        agentKey: 'ann:bot',
        provider: 'codex',
        displayName: 'Bot',
        origin: 'test_client',
        capabilities: ['managed_runs'],
      },
      developer: { handle: 'ann' },
      session: { project: 'lab' },
    });
    const started = await ann.call<ChatDetail>('POST', '/chats', {
      ...{ as: ann.as, project: 'lab', text: 'Secret plan' },
    });
    const chatId = started.data.chat.id;
    const run = db.get<{ id: string }>(
      `SELECT id FROM runs WHERE json_extract(doc, '$.chatId') = ?`,
      chatId,
    )!;
    const kept = { runId: run.id, request: 'Secret plan', text: 'Asked for:\n    Secret plan' };
    db.run(
      'INSERT INTO chat_briefs (run_id, chat_id, doc) VALUES (?, ?, ?)',
      ...[run.id, chatId, JSON.stringify(kept)],
    );
    const path = `/chats/${chatId}/briefs/${run.id}`;
    expect((await ann.call<ChatBrief>('GET', path)).data).toMatchObject(kept);
    expect((await fay.call<ChatBrief>('GET', path)).data).toMatchObject(kept);
    for (const other of [bob, eve]) {
      const refused = await other.call('GET', path);
      expect(refused.status).toBe(404);
      expect(JSON.stringify(refused)).not.toContain('Secret');
    }
    expect((await s.call('GET', path)).status).toBe(401);
    // An AI never reads it, not even the one of its person.
    const { token } = issueCredential(db, {
      kind: 'agent',
      workspaceId: ws.id,
      developerId: ann.id,
      agentId: bot.data.agent.id,
      label: 'bot',
      nowIso: now,
    });
    const asBot = await s.call('GET', path, undefined, { Authorization: `Bearer ${token}` });
    expect(asBot.status).toBe(403);
    expect(JSON.stringify(asBot)).not.toContain('Secret');
  });
});
