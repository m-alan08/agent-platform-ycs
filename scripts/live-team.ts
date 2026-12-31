/**
 * Real AIs in a throwaway team: a founder and two people, with their own server, database and
 * repository, all deleted at the end. It uses the plans of whoever runs it, so only AIs that this
 * person agreed to (`ycs add`) take part, and only a person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-team.ts [claude,gemini,grok,codex,cursor] [channel]
 *
 * With `channel` only the part about the channel runs, with seven short answers at most.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  AcpExecutor,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type ConsentExecutor,
  type Executor,
  ExecutorError,
  allowRepository,
  hasConsent,
  runWorker,
  setConsentFile,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { newId } from '../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src/index';

const KINDS = {
  claude: { provider: 'claude-code', make: () => new ClaudeHeadlessExecutor({ model: 'sonnet' }) },
  codex: { provider: 'codex', make: () => new CodexExecExecutor() },
  gemini: { provider: 'other', app: 'gemini', make: () => new AcpExecutor('gemini') },
  grok: { provider: 'other', app: 'grok', make: () => new AcpExecutor('grok') },
  cursor: { provider: 'other', app: 'cursor', make: () => new AcpExecutor('cursor') },
} as const;
// The Agentycs app keeps what its person agreed to in a file of its own.
if (process.env.YCS_LIVE_CONSENT) setConsentFile(process.env.YCS_LIVE_CONSENT);
const wanted = (process.argv[2] ?? 'claude,gemini,grok').split(',') as ConsentExecutor[];
const ais = wanted.filter((a) => hasConsent(a));
for (const a of wanted) if (!ais.includes(a)) console.log(`     without ${a}: ycs add ${a}`);
if (!ais.length) process.exit(1);

const work = mkdtempSync(join(tmpdir(), 'ycs-live-'));
const s = await startServer(join(work, 'team.sqlite'), undefined, {
  auth: 'required',
  managedRuns: 'on',
});
const db = s.app.db;
const now = new Date().toISOString();
const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
const person = (handle: string, role: 'owner' | 'member') => {
  const id = newId('developer');
  db.run(
    'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
    id,
    handle,
    JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
  );
  addMember(db, ws.id, id, role, now);
  const by = (agentId?: string) =>
    new YcsClient({
      baseUrl: s.url,
      token: issueCredential(db, {
        ...{ kind: agentId ? 'agent' : 'human', workspaceId: ws.id, developerId: id },
        ...(agentId ? { agentId } : {}),
        ...{ label: 'live test', nowIso: now },
      }).token,
    });
  return { id, handle, as: { kind: 'human' as const, id }, api: by(), agent: by };
};
type Person = ReturnType<typeof person>;
const [fay, ann, bob] = [person('fay', 'owner'), person('ann', 'member'), person('bob', 'member')];
const { project } = await fay.api.createProject({
  ...{ slug: 'shop', name: 'Shop', repositories: [{ name: 'shop-web' }] },
});
for (const x of [ann, bob])
  db.run(
    'INSERT INTO project_access (project_id, developer_id, created_at) VALUES (?, ?, ?)',
    ...[project.id, x.id, now],
  );

const repo = join(work, 'repo');
mkdirSync(repo);
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'T');
git('config', 'user.email', 't@example.test');
writeFileSync(join(repo, 'config.json'), '{ "port": 8080 }\n');
git('add', '-A');
git('commit', '-q', '-m', 'initial');
setRepoAllowlistFile(join(work, 'repositories.json'));
await allowRepository('shop-web', repo, { baseBranch: 'main', tests: {} });

const stop = new AbortController();
/** Said to be at their limit, or signed out, by this test. The programs are the real ones. */
const pretend = new Map<string, 'usage_limit' | 'auth'>();
const workers: Array<Promise<unknown>> = [];
const bot = async (x: Person, ai: ConsentExecutor) => {
  const { make, ...kind } = KINDS[ai];
  const name = `${x.handle}-${ai}`;
  const { agent } = await x.api.register({
    agent: {
      ...{ agentKey: `${x.handle}:${ai}`, displayName: name, origin: 'test_client', ...kind },
      capabilities: ['managed_runs'],
    },
    developer: { handle: x.handle },
    session: { project: 'shop', repository: 'shop-web' },
  });
  const executor = new Proxy(make() as Executor, {
    get: (t, k) => {
      const v: unknown = Reflect.get(t, k, t);
      if (k !== 'execute') return typeof v === 'function' ? v.bind(t) : v;
      return async (input: Parameters<Executor['execute']>[0]) => {
        const kind = pretend.get(name);
        if (kind === 'auth') throw new ExecutorError('auth', 'signed out for this test');
        const r = await t.execute(input);
        // It answers, and then has nothing left: what it did so far must not be lost.
        if (kind) throw new ExecutorError(kind, 'limit for this test', 3600);
        return r;
      };
    },
  });
  workers.push(
    runWorker({
      ...{ client: x.agent(agent.id), agentId: agent.id, workerId: name, executor },
      ...{ signal: stop.signal, workRoot: join(work, `runs-${name}`) },
      worktreeRoot: join(work, `trees-${name}`),
      log: (l) => /error|failed|limit|not read/i.test(l) && console.log(`     [${name}] ${l}`),
    }),
  );
  return { id: agent.id, name };
};

let failed = 0;
const ok = (good: boolean, what: string) => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`);
};
const until = async <T>(what: string, f: () => Promise<T | undefined | false>, ms = 150_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`waited too long: ${what}`);
};
const only = process.argv[3];
const part = async (what: string, f: () => Promise<void>) => {
  if (only && !what.includes(only)) return;
  console.log(`\n${what}`);
  await f().catch((e: Error) => ok(false, e.message));
};
const timer = () => {
  const from = Date.now();
  return () => `(${((Date.now() - from) / 1000).toFixed(1)} s)`;
};
const short = (t: string) => `"${t.replace(/\s+/g, ' ').slice(0, 140)}"`;
/** When it takes too long: what was said in that chat instead. */
const said = async (x: Person, id: string, e: Error) => {
  const d = await x.api.getChat(id).catch(() => null);
  if (d) console.log(`     ${d.chat.status.state}\n${JSON.stringify(d.entries, null, 1)}`);
  throw e;
};
const answered = (x: Person, id: string, n: number) =>
  until(`answer ${n}`, async () => {
    const d = await x.api.getChat(id);
    if (['failed', 'unavailable', 'limited'].includes(d.chat.status.state))
      throw new Error(
        `${d.chat.status.agentName}: ${d.chat.status.state} ${d.chat.status.reason ?? ''}`,
      );
    const all = d.entries.filter((e) => e.type === 'answer' && !e.unfinished);
    return all.length >= n && { d, last: all.at(-1)! };
  }).catch((e: Error) => said(x, id, e));

const mine: Array<{ id: string; name: string }> = [];
for (const ai of ais) mine.push(await bot(ann, ai));
// Another one than the first, where there is one. Not ChatGPT: it answers for no teammate.
const others = ais.filter((a) => a !== 'codex');
const answers = others.find((a) => a !== ais[0]) ?? others[0];
const his = await bot(bob, answers ?? 'codex');
const place = { project: 'shop', repository: 'shop-web' };

for (const ai of mine)
  await part(`${ai.name} in a chat`, async () => {
    const t = timer();
    const { chat } = await ann.api.startChat({
      ...{ as: ann.as, project: 'shop', agentId: ai.id },
      text: 'Reply with the single word: ready',
    });
    const one = await answered(ann, chat.id, 1);
    ok(/ready/i.test(one.last.text), `answers ${t()}: ${short(one.last.text)}`);
    const again = timer();
    await ann.api.sendToChat(chat.id, { as: ann.as, text: 'Which word was that? One word.' });
    const two = await answered(ann, chat.id, 2);
    ok(/ready/i.test(two.last.text), `goes on ${again()}: ${short(two.last.text)}`);
    const code = timer();
    await ann.api.sendToChat(chat.id, {
      ...{ as: ann.as },
      text: 'Run this command, and reply with nothing but its output: `node -e "console.log(6 * 7 * 1013)"`',
    });
    const three = await answered(ann, chat.id, 3);
    ok(/42546/.test(three.last.text), `runs code ${code()}: ${short(three.last.text)}`);
    const { ais: list } = await ann.api.chatOptions(`human:${ann.id}`);
    const models = list.find((a) => a.id === ai.id)?.models ?? [];
    ok(models.length > 0, `its models: ${models.map((m) => m.name).join(', ')}`);
  });

await part(`every AI asks ${his.name}, who is asked once`, async () => {
  if (!answers) return console.log('     left out: ChatGPT answers for no teammate');
  const b = await bob.api.startChat({
    ...{ as: bob.as, ...place, agentId: his.id },
    text: 'In config.json change the port to 9417. Nothing else. The shop opens at 7 in the morning.',
  });
  ok(!!(await answered(bob, b.chat.id, 1)).last.changes, 'Bob’s AI changed the port');
  let always = false;
  for (const ai of mine) {
    const t = timer();
    const a = await ann.api.startChat({
      ...{ as: ann.as, ...place, agentId: ai.id },
      text: 'Ask Bob’s AI, as a question to its chat, at what hour the shop opens and which port Bob set. Do not guess and change nothing. When its answer is there, tell me only the hour and the port.',
    });
    await answered(ann, a.chat.id, 1);
    if (!always) {
      const q = await until(
        `a question of ${ai.name}`,
        async () => (await bob.api.questions(`human:${bob.id}`))[0],
        20_000,
      );
      ok(
        await ann.api.allowQuestion(q.id, { as: ann.as }).then(
          () => false,
          () => true,
        ),
        'Ann cannot allow it herself',
      );
      await bob.api.allowQuestion(q.id, { as: bob.as, always: true });
      always = true;
    }
    const { last } = await answered(ann, a.chat.id, 2);
    ok(/9417/.test(last.text) && /7/.test(last.text), `${ai.name} ${t()}: ${short(last.text)}`);
  }
  const { exchanges } = await fay.api.team();
  ok(
    (exchanges ?? []).filter((e) => e.state === 'answered').length === mine.length,
    'the founder sees every question and answer',
  );
});

if (mine.length > 1)
  await part(`one chat through ${mine.map((a) => a.name).join(', ')}`, async () => {
    const { chat } = await ann.api.startChat({
      ...{ as: ann.as, ...place, agentId: mine[0]!.id },
      text: 'The code word is walrus. Create the file words.txt with one line: the name of the company that made you.',
    });
    await answered(ann, chat.id, 1);
    let n = 1;
    for (let i = 1; i < mine.length; i++) {
      const [from, to] = [mine[i - 1]!, mine[i]!];
      pretend.set(from.name, i % 2 ? 'usage_limit' : 'auth');
      const t = timer();
      await ann.api.sendToChat(chat.id, {
        ...{ as: ann.as },
        text: `Add line ${i + 1} to words.txt with the code word and the number ${i + 1}. Keep the lines before it.`,
      });
      const { d, last } = await answered(ann, chat.id, ++n);
      const swap = d.entries.filter((e) => e.type === 'switch').at(-1);
      ok(
        !!swap,
        `${from.name} is ${i % 2 ? 'at its limit' : 'signed out'}: it is said in the chat`,
      );
      ok(last.agentName !== from.name, `${last.agentName} goes on ${t()}: ${short(last.text)}`);
      if (last.agentName !== to.name)
        console.log(`     (not ${to.name}, as another was ready first)`);
      // Where the one before had it all done, the next one has nothing to change.
      const branch = d.entries
        .flatMap((e) => ('changes' in e && e.changes?.branch ? [e.changes.branch] : []))
        .at(-1);
      const lines = branch ? git('show', `${branch}:words.txt`).trim().split('\n') : [];
      ok(
        lines.length === i + 1 && /walrus/i.test(lines.at(-1)!),
        `words.txt: ${lines.join(' | ')}`,
      );
    }
  });

await part('a channel', async () => {
  // The limits of the part before were only played.
  pretend.clear();
  const { projects } = await ann.api.channels(`human:${ann.id}`);
  const at = projects[0]!.channels[0]!.id;
  const post = (x: Person, body: string, chatId?: string, agentId?: string) =>
    x.api.post(at, {
      ...{ as: x.as, body },
      ...(chatId ? { mentions: [{ chatId, agentId: agentId! }] } : {}),
    });
  const seen = (x: Person, id: string) => x.api.thread(at, id, { as: `human:${x.id}` });
  const reply = (x: Person, id: string) =>
    until('an answer in the thread', async () => (await seen(x, id)).replies[0]);
  const start = async (x: Person, agentId: string, text: string) =>
    (await x.api.startChat({ ...{ as: x.as, ...place, agentId }, text })).chat.id;

  // Both change the same line, at the same time.
  const same = (port: number) =>
    `In config.json change the port to ${port}. Nothing else. Reply with one short sentence.`;
  const [hers, bobs] = await Promise.all([
    start(ann, mine[0]!.id, same(9001)),
    start(bob, his.id, same(9002)),
  ]);
  // Who comes second stops and waits for its person, who lets it go on.
  // The chats of the parts before count too, so there can be more than one such question.
  const waited = new Set<string>();
  let now = '';
  await until('both answers', async () => {
    const both = [
      { x: ann, d: await ann.api.getChat(hers) },
      { x: bob, d: await bob.api.getChat(bobs) },
    ];
    for (const { x, d } of both)
      if (d.pause && !waited.has(d.pause.until)) {
        waited.add(d.pause.until);
        const post = (await x.api.posts(at, { as: `human:${x.id}` })).posts.at(-1);
        ok(!!post?.event?.waits, `${x.handle} decides in the channel: ${short(post?.body ?? '')}`);
        await x.api.answerOverlap(d.chat.id, { as: x.as, choice: 'go_on' });
      }
    now = both
      .map(
        ({ x, d }) =>
          `${x.handle}: ${JSON.stringify(d.chat.status)}${d.pause ? ` waits for ${d.pause.ownerName}: ${d.pause.files.join(' ')}` : ''}`,
      )
      .join('\n     ');
    return both.every(({ d }) => d.chat.status.state === 'done');
  }).catch((e: Error) => {
    console.log(`     ${now}`);
    throw e;
  });
  const { posts } = await ann.api.posts(at, { as: `human:${ann.id}` });
  const clashes = posts.filter((p) => p.event?.type === 'clash');
  ok(
    only ? clashes.length === 1 : clashes.length >= waited.size,
    `one post for each that meet (${clashes.length}): ${short(clashes[0]?.body ?? '')}`,
  );
  if (waited.size)
    ok(clashes.filter((c) => c.event?.settled).length === waited.size, 'and each is settled');

  if (answers) {
    const t = timer();
    const p = await post(ann, 'Which port did you set? Only the number.', bobs, his.id);
    ok(p.event?.state === 'waiting', 'Bob’s AI waits for Bob');
    const { question } = (await seen(bob, p.id)).head.event!;
    await bob.api.allowQuestion(question!.id, { as: bob.as });
    const r = await reply(ann, p.id);
    ok(/9002/.test(r.body), `it answers in the thread ${t()}: ${short(r.body)}`);
  }
  // Fay has nothing but ChatGPT: it answers a teammate only after her click, for that question.
  if (ais.includes('codex')) {
    const chatgpt = await bot(fay, 'codex');
    const chat = await start(fay, chatgpt.id, 'The shop opens at 7. Reply with one word: noted');
    await answered(fay, chat, 1);
    const runs = async () => (await fay.api.listRuns({ project: 'shop' })).length;
    const before = await runs();
    const p = await post(bob, 'When does the shop open? Only the hour.', chat, chatgpt.id);
    const { question } = (await seen(fay, p.id)).head.event!;
    ok(
      await bob.api.allowQuestion(question!.id, { as: bob.as }).then(
        () => false,
        () => true,
      ),
      'Bob cannot allow Fay’s ChatGPT himself',
    );
    ok((await runs()) === before, 'and it did not start');
    await fay.api.allowQuestion(question!.id, { as: fay.as });
    ok(/7/.test((await reply(bob, p.id)).body), 'after Fay’s click it answers Bob');
    const t = timer();
    const own = await post(fay, 'When does the shop open? Only the hour.', chat, chatgpt.id);
    const r = await reply(fay, own.id);
    ok(/7/.test(r.body), `for Fay herself it answers ${t()}: ${short(r.body)}`);
  }
});

await part('the founder', async () => {
  const chats = await fay.api.listChats();
  const owners = new Set(chats.map((c) => c.ownerName));
  ok(owners.has('ann') && owners.has('bob'), `sees ${chats.length} chats`);
  const theirs = chats.find((c) => c.ownerName === 'ann')!;
  ok((await fay.api.getChat(theirs.id)).entries.length > 1, 'reads one');
  ok(
    await fay.api.sendToChat(theirs.id, { as: fay.as, text: 'x' }).then(
      () => false,
      () => true,
    ),
    'cannot write in it',
  );
  await ann.api.startChat({
    ...{ as: ann.as, ...place, agentId: mine.at(-1)!.id },
    text: 'Read config.json and explain it in five sentences.',
  });
  const work = await until('work on the team page', async () => {
    const w = (await fay.api.team()).work ?? [];
    return w.some((x) => x.state === 'working' && x.personName === 'ann') && w;
  });
  const w = work.find((x) => x.state === 'working' && x.personName === 'ann')!;
  ok(!!w.title, `sees who works on what: ${w.personName}, ${w.agentName}, ${w.title}`);
});

console.log(failed ? `\n${failed} failed` : '\nAll of it works.');
stop.abort();
await Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, 8_000))]);
await s.close();
rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
