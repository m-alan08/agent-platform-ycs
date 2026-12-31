/**
 * The mirror with real AIs, both ways: what is done in an AI's own program shows here, and goes on
 * here in the same session; what is done here is what that program did. In a throwaway repository, with
 * a server and a database of its own, all deleted at the end. It uses the plans of whoever runs it, so
 * only AIs that this person agreed to take part, and only a person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-mirror.ts [claude,codex,gemini,grok]
 *
 * Their other chats are not opened: only this repository is connected.
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  ACP_KINDS,
  AcpExecutor,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type ConsentExecutor,
  type Executor,
  codexBin,
  allowRepository,
  consentFile,
  findAcp,
  hasConsent,
  runWorker,
  setConsentFile,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import type { AskedProgram } from '../packages/client/src/runtime/follow/ask';
import { GeminiChats } from '../packages/client/src/runtime/follow/gemini';
import type { ChatPart } from '../packages/protocol/src/index';

const KINDS: Record<
  'claude' | 'codex' | 'gemini' | 'grok',
  {
    provider: 'claude-code' | 'codex' | 'other';
    make: () => Executor;
    there: (say: string) => string[];
  }
> = {
  claude: {
    provider: 'claude-code',
    make: () => new ClaudeHeadlessExecutor(),
    there: (say) => ['claude', '-p', say],
  },
  codex: {
    provider: 'codex',
    make: () => new CodexExecExecutor(),
    there: (say) => [codexBin(), 'exec', say],
  },
  gemini: {
    provider: 'other',
    make: () => new AcpExecutor('gemini'),
    there: (say) => [findAcp(ACP_KINDS.gemini) ?? 'agy', '-p', say],
  },
  grok: {
    provider: 'other',
    make: () => new AcpExecutor('grok'),
    there: (say) => [findAcp(ACP_KINDS.grok) ?? 'grok', '-p', say],
  },
};
const wanted = (process.argv[2] ?? 'claude,gemini,grok').split(',') as Array<keyof typeof KINDS>;
// The Agentycs app keeps what its person agreed to in a file of its own.
if (process.env.YCS_LIVE_CONSENT) setConsentFile(process.env.YCS_LIVE_CONSENT);
const ais = wanted.filter((a) => hasConsent(a as ConsentExecutor));
for (const a of wanted) if (!ais.includes(a)) console.log(`     without ${a}: ycs add ${a}`);
if (!ais.length) process.exit(1);

const work = realpathSync(mkdtempSync(join(tmpdir(), 'ycs-mirror-')));
// What is noted about their chats is noted here, and goes with it.
mkdirSync(join(work, 'state'));
copyFileSync(consentFile(), join(work, 'state', 'consent.json'));
setConsentFile(join(work, 'state', 'consent.json'));
const s = await startServer(join(work, 'mirror.sqlite'));
const client = new YcsClient({ baseUrl: s.url });
const repo = join(work, 'repo');
mkdirSync(repo);
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'T');
git('config', 'user.email', 't@example.test');
git('remote', 'add', 'origin', 'https://github.com/example/live-mirror.git');
writeFileSync(join(repo, 'note.txt'), 'The number is 7421.\n');
git('add', '-A');
git('commit', '-q', '-m', 'initial');
setRepoAllowlistFile(join(work, 'repositories.json'));
await allowRepository('live-mirror', repo, { baseBranch: 'main', tests: {} });
await client.createProject({
  ...{ slug: 'lab', name: 'Lab' },
  repositories: [{ name: 'live-mirror', remoteUrl: 'https://github.com/example/live-mirror.git' }],
});

const started = Date.now();
let failed = 0;
const ok = (good: boolean, what: string) => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`);
};
const until = async <T>(what: string, f: () => Promise<T | undefined | false>, ms = 120_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`waited too long: ${what}`);
};
const short = (t: string) => `"${t.replace(/\s+/g, ' ').trim().slice(0, 120)}"`;
const line = (p: ChatPart) =>
  p.kind === 'text' || p.kind === 'thinking'
    ? `${p.kind} ${short(p.text)}`
    : p.kind === 'tool'
      ? `tool ${p.name} ${short(p.title)} ${p.state}`
      : p.kind === 'ask'
        ? `ask ${short(p.title)} ${p.state}`
        : p.kind;
const stop = new AbortController();
const seen: unknown[] = [];
const workers: Array<Promise<unknown>> = [];

/** What Google's program says about copies of the chats that changed since this check began. */
async function geminiSays(since: number, say: (what: string) => void): Promise<void> {
  type Inside = {
    asked: <T>(files: string[], f: (p: AskedProgram, said: unknown[]) => Promise<T>) => Promise<T>;
    asides: Map<string, string>;
    chats: Map<string, { folder: string }>;
  };
  const reader = new GeminiChats(
    () => findAcp(ACP_KINDS.gemini),
    homedir(),
  ) as unknown as GeminiChats & Inside;
  await reader.list(since);
  for (const id of reader.asides.keys()) {
    const k = reader.chats.get(id);
    say(
      `a chat: ${k ? `named, ${k.folder === repo ? 'in this folder' : 'elsewhere'}` : 'not named'}`,
    );
    await reader
      .asked([join('conversations', `${id}.db`)], async (p, said) => {
        const { sessions = [] } = (await p.call('session/list')) as { sessions?: unknown[] };
        await p.call('session/load', { sessionId: id, cwd: repo, mcpServers: [] });
        say(`  by itself it lists ${sessions.length} and says ${said.length} things`);
      })
      .catch((e: Error) => say(`  ${short(e.message)}`));
  }
}

async function mirror(ai: keyof typeof KINDS): Promise<void> {
  const { provider, make, there } = KINDS[ai];
  const { agent } = await client.register({
    agent: {
      ...{ agentKey: ai, provider, displayName: ai, origin: 'test_client' },
      ...(provider === 'other' ? { app: ai as 'gemini' | 'grok' } : {}),
      capabilities: ['managed_runs'],
    },
    developer: { handle: 'ann', displayName: 'Ann' },
    session: { project: 'lab', repository: 'live-mirror' },
  });
  const me = { kind: 'human' as const, id: agent.developerId };
  const lines: string[] = [];
  const say = (what: string) => console.log(`     [${ai}] ${what}`);
  const worker = runWorker({
    ...{ client, agentId: agent.id, workerId: ai, executor: make(), signal: stop.signal },
    ...{ workRoot: join(work, `runs-${ai}`), worktreeRoot: join(work, `trees-${ai}`) },
    log: (l) => lines.push(l),
    own: {
      agreed: (r) => ['setup', 'follow', 'folder'].includes(r),
      ask: () => Promise.resolve(false),
    },
  });
  workers.push(worker);
  try {
    const setup = await until(
      `the setup of ${ai}`,
      async () => {
        const x = await client.agentSetup(agent.id);
        return (x.modes.length > 0 || x.commands.length > 0) && x;
      },
      40_000,
    );
    ok(
      setup.own,
      `${ai}: ${setup.commands.length} commands, modes ${setup.modes.map((m) => m.name).join(', ')}`,
    );
    const parts = async (id: string) =>
      Object.values((await client.chatParts(id)).runs).flatMap((r) => r.parts);
    const over = (id: string, n: number) =>
      until(`answer ${n} of ${ai}`, async () => {
        const d = await client.getChat(id);
        for (const p of await parts(id))
          if (p.kind === 'ask' && p.state === 'open') {
            say(line(p));
            const yes = p.options?.find((o) => o.kind === 'yes');
            const run = Object.entries((await client.chatParts(id)).runs).find(([, r]) =>
              r.parts.some((x) => x.id === p.id),
            )![0];
            if (yes)
              await client
                .answerAsk(id, p.id, { as: me, runId: run, option: yes.id })
                .catch(() => null);
          }
        if (['failed', 'limited', 'unavailable'].includes(d.chat.status.state))
          throw new Error(`${ai} is ${d.chat.status.state}: ${d.chat.status.reason ?? ''}`);
        const all = d.entries.filter((e) => e.type === 'answer');
        return d.chat.status.state === 'done' && all.length >= n && { d, last: all.at(-1)! };
      });

    // Begun here.
    const t = Date.now();
    const { chat: mine } = await client.startChat({
      ...{ as: me, project: 'lab', agentId: agent.id },
      text: 'Write the single word ready into ready.txt, then reply with that word.',
    });
    const { last } = await over(mine.id, 1);
    ok(
      /ready/i.test(last.text),
      `begins here (${((Date.now() - t) / 1000).toFixed(1)} s): ${short(last.text)}`,
    );
    seen.push(mine);
    for (const p of await parts(mine.id)) say(line(p));

    // There, and it shows here.
    const [bin, ...args] = there(
      'Remember the code word walrus. Read note.txt and tell me its number in one short sentence.',
    );
    const began = Date.now();
    let printed: { text: string; at: number } | undefined;
    const program = new Promise<string>((done, no) => {
      const p = execFile(bin!, args, { cwd: repo, timeout: 110_000 }, (e, out, err) => {
        printed = { text: out, at: Date.now() };
        if (e) no(new Error(`${ai} by itself: ${short(err || e.message)}`));
        else done(out);
      });
      p.stdin?.end();
    });
    program.catch(() => {});
    const chat = await until(
      `the chat of ${ai}`,
      async () => {
        if (printed && Date.now() - printed.at > 45_000) await program;
        return (await client.listChats()).find((c) => c.from?.app && c.status.agentId === agent.id);
      },
      150_000,
    );
    seen.push(chat);
    say(`its chat is here after ${((Date.now() - began) / 1000).toFixed(1)} s`);
    const text = await program;
    const one = await over(chat.id, 1);
    ok(
      /7421/.test(text) && one.last.text.trim() === text.replaceAll(`${repo}/`, '').trim(),
      `what it said there stands here: ${short(one.last.text)}`,
    );
    for (const p of await parts(chat.id)) say(line(p));

    // Here, and it goes on with the same session.
    await client.sendToChat(chat.id, {
      as: me,
      text: 'Which code word was it? Reply with that word only.',
    });
    const again = await over(chat.id, 2);
    ok(
      /walrus/i.test(again.last.text),
      `goes on here with what was said: ${short(again.last.text)}`,
    );
    await client.sendToChat(chat.id, { as: me, text: 'Write only that word into word.txt.' });
    const two = await over(chat.id, 3);
    let word = '';
    try {
      word = readFileSync(join(repo, 'word.txt'), 'utf8');
    } catch {
      // It did not write it.
    }
    ok(/walrus/i.test(word), `works in the same folder: ${short(two.last.text)}`);
    const all = await parts(chat.id);
    for (const p of all.slice(-6)) say(line(p));
    ok(
      all.some((p) => p.kind === 'tool' && p.files?.some((f) => f.path.includes('word.txt'))),
      'with its change',
    );
    ok(!!two.d.session, `can be opened there: ${two.d.session?.app}`);
    rmSync(join(repo, 'word.txt'), { force: true });

    ok((await client.listChats()).length === seen.length, 'no other chat came along');
  } catch (e) {
    ok(false, (e as Error).message);
    for (const l of lines.slice(-8)) say(l);
    if (ai === 'gemini') await geminiSays(started, say).catch((x: Error) => say(x.message));
    for (const c of await client.listChats()) {
      if (c.status.agentId !== agent.id) continue;
      say(`${short(c.title)} is ${c.status.state} ${c.status.asks ? 'and asks' : ''}`);
      for (const [, r] of Object.entries((await client.chatParts(c.id)).runs).slice(-1))
        for (const x of r.parts.slice(-6)) say(`  ${line(x)}`);
    }
  }
}
for (const ai of ais) {
  console.log(`\n${ai}`);
  await mirror(ai);
}

console.log(failed ? `\n${failed} failed` : '\nAll of it works.');
stop.abort();
await Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, 8_000))]);
await s.close();
rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
