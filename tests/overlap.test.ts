/**
 * Two people whose AIs work on the same (1.20.0): both hear of it while they work, before either has a
 * pull request. A real backend, one real worker for each person and a disposable git repository. The
 * AIs are stand-ins that do what the test says; no model is called.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type ChatDetail, newId, soundsAlike } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { YcsClient } from '../packages/client/src';
import {
  type OwnInput,
  type OwnProgram,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { savePullRequest } from '../packages/backend/src/services/pushes';
import { startServer } from '../packages/backend/test/helpers';

const REPO = 'shop-web';
const OTHER = 'shop-api';
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});

/** An AI in the middle of an answer: it changes what the test says, and ends when the test says so. */
interface Turn {
  prompt: string;
  changes: (...files: string[]) => void;
  /** With its own program: one of our tools, as the program calls it. */
  tool: (name: string, args?: object) => Promise<string>;
  ends: () => void;
}

const write = (dir: string, file: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), `${Math.random()}\n`);
};

/** The AI of one person, with what it was asked in the order in which it began. */
class Ai extends SimulatedExecutor {
  turns: Turn[] = [];
  own?: OwnProgram;
  constructor(own: boolean) {
    super([{ ok: { reply: 'Done.' } }]);
    if (own)
      this.own = {
        setup: () =>
          Promise.resolve({ own: true, modes: [], commands: [{ name: 'review', hint: '' }] }),
        close: () => Promise.resolve(),
        answer: (i) => this.answerOwn(i),
      };
  }
  private async turn(prompt: string, t: Omit<Turn, 'prompt' | 'ends'>, signal: AbortSignal) {
    await new Promise<void>((done) => {
      signal.addEventListener('abort', () => done());
      this.turns.push({ prompt, ...t, ends: done });
    });
  }
  override execute: SimulatedExecutor['execute'] = async (input) => {
    const steps: Array<{ kind: 'file'; text: string }> = [];
    const changes = (...files: string[]) => {
      for (const text of files) {
        write(input.workdir, text);
        steps.push({ kind: 'file', text });
      }
      input.onLive?.(() => ({ text: '', thinking: '', thinkingSeconds: 0, steps: [...steps] }));
    };
    const tool = () => Promise.reject(new Error('it has none'));
    await this.turn(input.prompt, { changes, tool }, input.signal);
    return SimulatedExecutor.prototype.execute.call(new SimulatedExecutor(), input);
  };
  private async answerOwn(i: OwnInput) {
    i.onSession(i.session ?? `ses-${i.chatId}`);
    let n = 0;
    const changes = (...files: string[]) => {
      for (const path of files) {
        write(i.workdir, path);
        i.book.set({
          id: `edit-${(n += 1)}`,
          kind: 'tool',
          name: 'Edit',
          act: 'file',
          title: join(i.workdir, path),
          state: 'done',
        });
      }
    };
    const tool = async (name: string, args = {}) => {
      const res = await fetch(i.tools.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${i.tools.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const { result } = (await res.json()) as { result: { content: Array<{ text: string }> } };
      return result.content.map((c) => c.text).join('\n');
    };
    await this.turn(i.session ? i.prompt : i.whole, { changes, tool }, i.signal);
    i.book.set({ id: 'said', kind: 'text', text: 'Done.' });
    return { provider: 'scripted', session: i.session ?? `ses-${i.chatId}` };
  }
}

async function until<T>(look: () => Promise<T | undefined | false> | T | undefined | false) {
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    const v = await look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('it did not happen');
}

/** Adam and Maya, each with an AI on their own worker. */
async function team({ own = false, repositories = [REPO, OTHER], signIn = false } = {}) {
  const s = await startServer(
    undefined,
    undefined,
    signIn ? { auth: 'required', managedRuns: 'on' } : {},
  );
  const dir = mkdtempSync(join(tmpdir(), 'ycs-overlap-'));
  ends.push(async () => {
    await s.close();
    s.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = s.app.db;
  const now = new Date().toISOString();
  const ws = signIn ? db.tx(() => createWorkspace(db, 'acme', 'Acme', now)) : null;
  /** On a shared server each person, and each AI, has a key of their own. */
  const keyOf = (handle: string) => {
    if (!ws) return {};
    const id = newId('developer');
    const doc = { schemaVersion: 1, id, handle, displayName: handle, createdAt: now };
    const add = 'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)';
    db.run(add, id, handle, JSON.stringify(doc));
    addMember(db, ws.id, id, 'owner', now);
    const of = { kind: 'human' as const, workspaceId: ws.id, developerId: id };
    return { token: issueCredential(db, { ...of, label: 't', nowIso: now }).token };
  };
  const clients = new Map(
    ['adam', 'maya'].map((h) => [h, new YcsClient({ baseUrl: s.url, ...keyOf(h) })]),
  );
  const client = clients.get('adam')!;
  await client.createProject({
    slug: 'shop',
    name: 'Shop',
    repositories: repositories.map((name) => ({ name })),
  });
  setRepoAllowlistFile(join(dir, 'repositories.json'));
  for (const name of repositories) {
    const repo = join(dir, name);
    mkdirSync(repo);
    g(repo, 'init', '-q', '-b', 'main');
    g(repo, 'config', 'user.name', 'Test Owner');
    g(repo, 'config', 'user.email', 'owner@example.test');
    write(repo, 'README.md');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'initial');
    await allowRepository(name, repo, { baseBranch: 'main', tests: {} });
  }
  const register = (key: string, handle: string, capabilities = ['managed_runs']) =>
    clients.get(handle)!.register({
      agent: {
        ...{ agentKey: key, provider: 'other', displayName: key },
        ...{ origin: 'test_client', capabilities },
      },
      developer: { handle, displayName: handle },
      session: { project: 'shop', repository: REPO, providerSessionRef: key },
    });
  const person = async (handle: string) => {
    const ai = new Ai(own);
    const client = clients.get(handle)!;
    const { agent, credential } = await register(`${handle}-ai`, handle);
    const token = credential?.token;
    const worker = new YcsClient({ baseUrl: s.url, ...(token ? { token } : {}) });
    const as = { kind: 'human' as const, id: agent.developerId };
    const stop = new AbortController();
    const work = runWorker({
      ...{ client: worker, agentId: agent.id, workerId: handle, executor: ai as never },
      workRoot: join(dir, `${handle}-runs`),
      worktreeRoot: join(dir, `${handle}-trees`),
      ...{ leaseSeconds: 10, pollMs: 30, signal: stop.signal },
      ...(own ? { own: { agreed: () => true, ask: () => Promise.resolve(false) } } : {}),
    });
    ends.push(async () => {
      stop.abort();
      await work;
    });
    if (own) await until(async () => (await client.agentSetup(agent.id)).commands.length > 0);
    let begun = 0;
    const look = (chat: string) => client.getChat(chat);
    return {
      ...{ agent, as, ai },
      ask: async (text: string, repository = REPO) =>
        (await client.startChat({ as, project: 'shop', repository, text, agentId: agent.id })).chat
          .id,
      say: (chat: string, text: string) => client.sendToChat(chat, { as, text }),
      /** The next answer that this AI begins. */
      begins: () => until(() => ai.turns[begun]).then((t) => (begun++, t)),
      /** What this person sees in their chat about teammates' work. */
      sees: async (chat: string) =>
        ((await look(chat)).overlaps ?? []).map((o) => ({ who: o.ownerName, files: o.files })),
      over: (chat: string) =>
        until(async () => {
          const d = await look(chat);
          return d.chat.status.state === 'done' && d;
        }),
      unread: async (chat: string) =>
        !!(await client.listChats()).find((c) => c.id === chat)!.unread,
    };
  };
  return { s, client, register, adam: await person('adam'), maya: await person('maya') };
}

const SAME_FILES = /CHANGES THE SAME FILES AS THIS CHAT: (.*)/;
const MAYBE = 'MAY BE DOING THE SAME WORK AS THIS CHAT.';
const answers = (d: ChatDetail) => d.entries.filter((e) => e.type === 'answer').length;

describe('two people whose AIs change the same file', () => {
  it.each([
    ['on one computer', false],
    ['on a shared server where each signs in', true],
  ])('one after the other, %s: both see it while both still work', async (_, signIn) => {
    const { adam, maya } = await team({ signIn });
    const his = await adam.ask('Add a discount code to the cart total');
    const first = await adam.begins();
    first.changes('src/cart.ts', 'src/total.ts', 'src/codes.ts');
    await new Promise((r) => setTimeout(r, 1_000)); // as the worker reports, once a second at most
    const hers = await maya.ask('Round the cart total to cents');
    const second = await maya.begins();
    // Every file of his, not only the newest, and that the two sound alike.
    expect(second.prompt).toContain('Files: src/cart.ts, src/codes.ts, src/total.ts');
    expect(second.prompt).toContain(MAYBE);
    second.changes('src/cart.ts');
    const both = [{ files: ['src/cart.ts'] }];
    await until(async () => (await adam.sees(his))[0]?.files.length);
    expect(await adam.sees(his)).toMatchObject([{ who: 'maya', ...both[0] }]);
    expect(await maya.sees(hers)).toMatchObject([{ who: 'adam', ...both[0] }]);
    // He is not looking at it: the list says that there is something new.
    expect(await adam.unread(his)).toBe(true);
    // Neither has answered yet, let alone opened a pull request.
    expect(adam.ai.turns.length + maya.ai.turns.length).toBe(2);

    first.ends();
    await adam.over(his);
    await adam.say(his, 'Go on');
    const again = await adam.begins();
    expect(SAME_FILES.exec(again.prompt)?.[1]).toBe('src/cart.ts');
    expect(again.prompt).toContain('do not do it a second time');
    for (const t of [second, again]) t.ends();
    await maya.over(hers);
    // It stays while both have changes that are not merged.
    expect(await maya.sees(hers)).toMatchObject(both);
  });

  it('at the same moment: each AI is told of the other, and both people see the file', async () => {
    const { client, adam, maya } = await team();
    const [his, hers] = await Promise.all([
      adam.ask('Add a discount code to the cart total'),
      maya.ask('Round the cart total to cents'),
    ]);
    const [a, m] = await Promise.all([adam.begins(), maya.begins()]);
    // Whoever began first may have begun before the other was asked. The person sees it all the same.
    expect([a, m].some((t) => t.prompt.includes(MAYBE))).toBe(true);
    await until(async () => (await adam.sees(his)).length && (await maya.sees(hers)).length);
    a.changes('src/cart.ts');
    m.changes('src/cart.ts');
    await until(async () => (await adam.sees(his))[0]?.files.length);
    expect(await adam.sees(his)).toEqual([{ who: 'maya', files: ['src/cart.ts'] }]);
    expect(await maya.sees(hers)).toEqual([{ who: 'adam', files: ['src/cart.ts'] }]);
    a.ends();
    m.ends();
    expect(answers(await adam.over(his)) + answers(await maya.over(hers))).toBe(2);
    // Nothing was started for anybody by this.
    expect(await client.listRuns({ project: 'shop' })).toHaveLength(2);
  });

  it('an answer that waited is told what others began meanwhile', async () => {
    const { client, adam, maya } = await team();
    await adam.ask('Write the opening hours');
    const busy = await adam.begins();
    const his = await adam.ask('Add a discount code to the cart total');
    const asked = (await client.listRuns({ project: 'shop' })).find((r) => r.chatId === his)!;
    const second = async () => {
      await maya.ask('Round the cart total to cents');
      return maya.begins();
    };
    (await second()).changes('src/cart.ts');
    await new Promise((r) => setTimeout(r, 1_000));
    busy.ends();
    const later = await adam.begins();
    expect(asked.instructions).not.toContain('Round the cart total');
    expect(later.prompt).toContain('maya: Round the cart total to cents (working');
    expect(later.prompt).toContain('Files: src/cart.ts');
    expect(later.prompt).toContain(MAYBE);
    expect(later.prompt).toContain('Person: Add a discount code to the cart total');
  });
});

describe('two people whose AIs do the same in different files', () => {
  it('both hear that it may be the same, and that it is no file', async () => {
    const { adam, maya } = await team();
    const his = await adam.ask('Build a password reset page');
    (await adam.begins()).changes('web/reset.tsx');
    const hers = await maya.ask('Add password reset by email');
    const second = await maya.begins();
    second.changes('api/reset.ts');
    expect(second.prompt).toContain(MAYBE);
    expect(await maya.sees(hers)).toEqual([{ who: 'adam', files: [] }]);
    expect(await adam.sees(his)).toEqual([{ who: 'maya', files: [] }]);
    expect(await adam.unread(his)).toBe(true);
  });

  it.each([
    ['Build a password reset page', 'Add password reset by email', true],
    ['Add a discount code to the cart total', 'Round the cart total to cents', true],
    ['Fix the header on the login page', 'Fix the footer on the pricing page', false],
    ['Please change the code of this button', 'Please change the code of that page', false],
    ['Write tests for the parser', 'Write tests for the mailer', false],
    ['Go on', 'Go on', false],
  ])('%s / %s: %s', (a, b, alike) => {
    expect(soundsAlike(a, b)).toBe(alike);
    expect(soundsAlike(b, a)).toBe(alike);
  });
});

describe('nobody is bothered', () => {
  it('by work on other things', async () => {
    const { s, adam, maya } = await team();
    const his = await adam.ask('Add a discount code to the cart total');
    const first = await adam.begins();
    first.changes('src/cart.ts');
    const hers = await maya.ask('Translate the imprint into French');
    const second = await maya.begins();
    second.changes('docs/imprint.md');
    expect(second.prompt).not.toMatch(SAME_FILES);
    expect(second.prompt).not.toContain('SAME WORK');
    expect(second.prompt).not.toContain('do not do it a second time');
    first.ends();
    second.ends();
    await Promise.all([adam.over(his), maya.over(hers)]);
    expect([await adam.sees(his), await maya.sees(hers)]).toEqual([[], []]);
    expect([await adam.unread(his), await maya.unread(hers)]).toEqual([false, false]);
    expect(s.app.db.all('SELECT 1 FROM messages')).toEqual([]);
  });

  it('by the same path in another repository', async () => {
    const { client, adam, maya } = await team();
    const his = await adam.ask('Opening hours');
    const hers = await maya.ask('Shipping costs', OTHER);
    const turns = [await adam.begins(), await maya.begins()];
    for (const t of turns) t.changes('README.md');
    await until(async () => (await client.listClaims('shop')).length === 2);
    expect([await adam.sees(his), await maya.sees(hers)]).toEqual([[], []]);
    expect(
      (await client.coordination({ project: 'shop' })).filter((x) => /scope/.test(x.kind)),
    ).toEqual([]);
  });

  it('by what was tried and not kept, or is merged', async () => {
    const { s, client, adam, maya } = await team();
    const his = await adam.ask('Opening hours');
    const hers = await maya.ask('Shipping costs');
    const [a, m] = [await adam.begins(), await maya.begins()];
    a.changes('src/cart.ts');
    m.changes('src/cart.ts');
    await until(async () => (await adam.sees(his)).length);
    a.ends();
    await adam.over(his);
    expect(await maya.sees(hers)).toMatchObject([{ files: ['src/cart.ts'] }]);
    savePullRequest(
      s.app.ctx,
      his,
      'any',
      { number: 1, url: 'https://github.com/a/b/pull/1', state: 'merged' },
      'c'.repeat(40),
    );
    expect([await adam.sees(his), await maya.sees(hers)]).toEqual([[], []]);
    // What he does after that counts again, and only that.
    await adam.say(his, 'Now the prices');
    (await adam.begins()).changes('src/prices.ts');
    await until(async () => (await client.listClaims('shop')).some((c) => c.chatId === his));
    expect((await client.listClaims('shop')).find((c) => c.chatId === his)!.paths).toEqual([
      'src/prices.ts',
    ]);
  });

  it('twice, however many files it becomes; and not at all once the other chat is deleted', async () => {
    const { s, client, adam, maya } = await team();
    const his = await adam.ask('Opening hours');
    const hers = await maya.ask('Shipping costs');
    const [a, m] = [await adam.begins(), await maya.begins()];
    a.changes('a.ts', 'b.ts');
    m.changes('a.ts');
    await until(async () => adam.unread(his));
    await client.seenChat(his, { as: adam.as });
    m.changes('b.ts');
    await until(async () => (await adam.sees(his))[0]?.files.length === 2);
    expect(await adam.unread(his)).toBe(false);
    m.ends();
    await maya.over(hers);
    await client.deleteChat(hers, `human:${maya.as.id}`);
    expect(await adam.sees(his)).toEqual([]);
    expect(s.app.db.all('SELECT 1 FROM messages')).toEqual([]);
  });
});

describe('an AI’s own program', () => {
  it('asks before its first change, and both are told before anything is written', async () => {
    const { adam, maya } = await team({ own: true });
    const his = await adam.ask('Opening hours');
    const first = await adam.begins();
    expect(await first.tool('plan_files', { files: ['src/cart.ts', 'src/hours.ts'] })).toBe(
      'Nobody else is changing these files. Go on.',
    );
    const hers = await maya.ask('Shipping costs');
    const second = await maya.begins();
    expect(await second.tool('plan_files', { files: ['src/cart.ts'] })).toMatch(
      /^- adam, chat cht_\w+: CHANGES THE SAME FILES AS THIS CHAT: src\/cart\.ts\n/,
    );
    expect(await adam.sees(his)).toEqual([{ who: 'maya', files: ['src/cart.ts'] }]);
    expect(await maya.sees(hers)).toEqual([{ who: 'adam', files: ['src/cart.ts'] }]);
    // The first one looks again and finds what was not there when it began.
    expect(first.prompt).not.toContain('maya');
    expect(await first.tool('nearby_chats')).toMatch(/maya: Shipping costs \(working[^]*src\/cart/);
    first.ends();
    second.ends();
    await adam.over(his);
    // Only planned, never changed: it is no longer in anybody's way.
    await until(async () => !(await maya.sees(hers)).length);
  });

  it('is told with its person’s next message, also in a session that goes on', async () => {
    const { adam, maya } = await team({ own: true });
    const his = await adam.ask('Opening hours');
    const first = await adam.begins();
    first.changes('src/cart.ts');
    first.ends();
    await adam.over(his);
    await maya.ask('Shipping costs');
    (await maya.begins()).changes('src/cart.ts');
    await until(async () => (await adam.sees(his)).length);
    await adam.say(his, 'And on Sundays?');
    const next = await adam.begins();
    expect(next.prompt).toMatch(
      /<others>[^]*maya, chat cht_\w+: CHANGES THE SAME FILES[^]*cart\.ts/,
    );
    expect(next.prompt.endsWith('And on Sundays?')).toBe(true);
  });
});

describe('an AI connected with its own app', () => {
  it.each([
    ['are told of each other through its claim', [REPO], ['src/cart.ts']],
    // Nobody knows which one a claim is about.
    ['see nothing in a project with more repositories', [REPO, OTHER], undefined],
  ])('and a chat %s', async (_, repositories, files) => {
    const { client, register, adam } = await team({ repositories });
    const { agent } = await register('maya-app', 'maya', []);
    const as = { kind: 'agent' as const, id: agent.id };
    const task = await client.createTask({
      ...{ project: 'shop', as: { kind: 'human', id: agent.developerId } },
      ...{ title: 'Shipping costs', assignee: as },
    });
    const his = await adam.ask('Opening hours');
    const turn = await adam.begins();
    turn.changes('src/cart.ts');
    await until(async () => (await client.listClaims('shop')).length);
    const { overlaps, notified } = await client.claimTask(task.id, {
      ...{ as, intent: 'Costs', paths: ['src/'] },
    });
    expect(overlaps).toMatchObject([{ overlapPaths: ['src/cart.ts'] }]);
    expect(notified).toEqual([{ kind: 'agent', id: adam.agent.id }]);
    expect(await adam.sees(his)).toEqual(files ? [{ who: 'maya', files }] : []);
  });
});
