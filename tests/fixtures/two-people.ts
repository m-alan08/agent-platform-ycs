/**
 * Two people, Adam and Maya, whose AIs work in the same repository: a real backend, one real worker for
 * each and a disposable git repository. The AIs are stand-ins that do what a test says; no model is
 * called.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';
import { newId } from '../../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src';
import { YcsClient } from '../../packages/client/src';
import {
  type OwnInput,
  type OwnProgram,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { startServer } from '../../packages/backend/test/helpers';

export const REPO = 'shop-web';
export const OTHER = 'shop-api';
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});

/** An AI in the middle of an answer: it changes what the test says, and ends when the test says so. */
export interface Turn {
  prompt: string;
  changes: (...files: string[]) => void;
  /** Puts these lines in place of as many of the file, from line `at` on. Tells nobody, like a command. */
  puts: (file: string, at: number, ...lines: string[]) => void;
  reads: (file: string) => string;
  /** With its own program: one of our tools, as the program calls it. */
  tool: (name: string, args?: object) => Promise<string>;
  /** With its own program: all that it was given. */
  own?: OwnInput;
  ends: () => void;
}

/** `src/long.ts` is there from the start, with a line for each number. */
export const LINES = 40;
const hands = (dir: string) => ({
  puts: (file: string, at: number, ...lines: string[]) => {
    const all = readFileSync(join(dir, file), 'utf8').split('\n');
    all.splice(at - 1, lines.length, ...lines);
    writeFileSync(join(dir, file), all.join('\n'));
  },
  reads: (file: string) => readFileSync(join(dir, file), 'utf8'),
});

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
    await this.turn(input.prompt, { changes, tool, ...hands(input.workdir) }, input.signal);
    return SimulatedExecutor.prototype.execute.call(new SimulatedExecutor(), input);
  };
  private async answerOwn(i: OwnInput) {
    // The real ones do not say it again when they go on in it.
    if (!i.session) i.onSession(`ses-${i.chatId}`);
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
    await this.turn(
      i.session ? i.prompt : i.whole,
      { changes, tool, ...hands(i.workdir), own: i },
      i.signal,
    );
    i.signal.throwIfAborted();
    i.book.set({ id: 'said', kind: 'text', text: 'Done.' });
    return { provider: 'scripted', session: i.session ?? `ses-${i.chatId}` };
  }
}

export async function until<T>(look: () => Promise<T | undefined | false> | T | undefined | false) {
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    const v = await look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('it did not happen');
}

/** A server that is far away: half of the time goes by on the way there. */
export const far =
  (ms: number): typeof fetch =>
  async (...args) => {
    const way = () => new Promise((r) => setTimeout(r, ms / 2));
    await way();
    const res = await fetch(...args);
    await way();
    return res;
  };

/** Adam and Maya, each with an AI on their own worker. */
export async function team({
  own = false,
  repositories = [REPO, OTHER],
  signIn = false,
  lookMs = 60_000,
  now: clock = undefined as (() => Date) | undefined,
  /** How long a request of a worker takes on the way there and back. */
  farMs = 0,
  /** What a worker's requests go through instead. */
  fetch: through = undefined as typeof fetch | undefined,
} = {}) {
  const s = await startServer(
    undefined,
    clock,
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
    mkdirSync(join(repo, 'src'));
    const long = Array.from({ length: LINES }, (_, n) => `line ${n + 1}\n`).join('');
    writeFileSync(join(repo, 'src/long.ts'), long);
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'initial');
    await allowRepository(name, repo, { baseBranch: 'main', tests: {} });
  }
  const logged: string[] = [];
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
    const worker = new YcsClient({
      ...{ baseUrl: s.url, ...(token ? { token } : {}) },
      ...(through ? { fetch: through } : farMs ? { fetch: far(farMs) } : {}),
    });
    const as = { kind: 'human' as const, id: agent.developerId };
    const stop = new AbortController();
    const work = runWorker({
      ...{ client: worker, agentId: agent.id, workerId: handle, executor: ai as never },
      workRoot: join(dir, `${handle}-runs`),
      worktreeRoot: join(dir, `${handle}-trees`),
      ...{
        leaseSeconds: 10,
        pollMs: 30,
        signal: stop.signal,
        lookMs,
        log: (l: string) => void logged.push(l),
      },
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
      ...{ agent, as, ai, client },
      look,
      ask: async (text: string, repository: string | null = REPO) =>
        (
          await client.startChat({
            as,
            project: 'shop',
            ...(repository ? { repository } : {}),
            text,
            agentId: agent.id,
          })
        ).chat.id,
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
  return { logged, s, client, register, adam: await person('adam'), maya: await person('maya') };
}
