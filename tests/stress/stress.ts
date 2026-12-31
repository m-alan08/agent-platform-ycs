/**
 * Three organizations at work at once, against a throwaway server of its own: people sign in and out,
 * chat with their AIs, write in channels and look at each other's, with everything live. Meanwhile
 * computers die, somebody sends nonsense, and at the end the server is killed in the middle of it.
 * Then everything that was accepted has to be there, once. The AIs and GitHub are stand-ins: no model
 * is called, nothing leaves this computer, and no file of the person who runs it is touched.
 * Usage: pnpm stress. YCS_STRESS_SECONDS (45) of load, by YCS_STRESS_PEOPLE (30).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { YcsApiError, YcsClient } from '../../packages/client/src/index';
import { SimulatedExecutor, allowRepository, runWorker } from '../../packages/client/src/runtime';
import { setUserFolderForTests } from '../../packages/client/src/user-folder';
import { startFakeGithub } from '../../packages/backend/test/fake-github';
import { type AgentQuestion, MAX_POSTS_PER_HOUR } from '../../packages/protocol/src/index';
import {
  type Reader,
  DASHBOARD,
  Live,
  ServerProcess,
  NOBODY,
  Visitor,
  check,
  clock,
  each,
  mark,
  marksIn,
  mayRead,
  pick,
  range,
  reads,
  refused,
  report,
  took,
  until,
  wait,
} from './world';

const number = (name: string, usual: number, least: number) => {
  const n = Number(process.env[name] || usual);
  if (!Number.isInteger(n) || n < least) throw new Error(`${name} must be at least ${least}`);
  return n;
};
const SECONDS = number('YCS_STRESS_SECONDS', 45, 20);
const PEOPLE = number('YCS_STRESS_PEOPLE', 30, 9);
const ORGS = 3;
/** The service must not be noticed. */
const LIMIT_MS = 500;
/** Between two things that one person does, on average. */
const THINK_MS = 3_000;
const LEASE_SECONDS = 10;
/** Of what one person may post in an hour, for the time after the server was killed. */
const SPARE_POSTS = 3;
const MB = 1024 * 1024;

const began = Date.now();
const say = (what: string) =>
  console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${what}`);
const lag = monitorEventLoopDelay({ resolution: 10 });

const dir = mkdtempSync(join(tmpdir(), 'ycs-stress-'));
setUserFolderForTests(join(dir, 'user'));
const dbPath = join(dir, 'stress.sqlite');
const gh = await startFakeGithub();
const server = new ServerProcess({
  ...{ dbPath, dataMode: 'live', allowedOrigins: [DASHBOARD], managedRuns: 'on', trustProxy: true },
  ...{ port: 0, ...gh.options(DASHBOARD) },
});

// --- people

interface Chat {
  id: string;
  title: string;
  pinned: boolean;
  gone: boolean;
  /** The marks of what was accepted here, in order. */
  said: string[];
  stopped: Set<string>;
  /** Nobody changes or deletes it by chance. */
  apart: boolean;
  file?: string;
}
type Person = Awaited<ReturnType<typeof person>>;
const people: Person[] = [];
const addresses = new Map<string, string>();
/** Everybody has their own. */
const address = (who: string) => {
  const n = addresses.size + 1;
  if (!addresses.has(who)) addresses.set(who, `10.${n >> 16}.${(n >> 8) & 255}.${n & 255}`);
  return addresses.get(who)!;
};
const withKey = (who: Reader, key: string, from: string) =>
  new YcsClient({
    baseUrl: `${server.origin}/v1`,
    token: key,
    fetch: reads(who, () => ({ 'X-Forwarded-For': address(from) })),
  });
/** As the dashboard does it: a cookie, no key. */
const withCookie = (who: Reader, browser: Visitor) =>
  new YcsClient({ baseUrl: `${server.origin}/v1`, fetch: reads(who, browser.headers) });

async function person(reader: Reader, api: YcsClient, browser?: Visitor) {
  const { id, handle } = (await api.me()).developer!;
  return {
    ...reader,
    ...{ id, handle, api, browser },
    as: { kind: 'human' as const, id },
    me: `human:${id}`,
    way: async () =>
      browser
        ? { query: '', headers: browser.headers() }
        : { query: `?ticket=${(await api.streamTicket()).ticket}`, headers: {} },
    chats: [] as Chat[],
    posts: 0,
    /** Whose AIs they have asked in the channel. */
    asked: new Set<number>(),
    /** What their AI has not begun yet. */
    waiting: new Set<string>(),
  };
}

const login = (n: number) => `person${n}`;
const orgs = range(ORGS).map((org) => ({
  org,
  project: '',
  workspace: '',
  channel: '',
  repo: gh.repo(`org${org}/shop${org}`, { [login(org)]: 'admin' }),
}));
const colleagues = (p: Reader) => people.filter((x) => x.org === p.org && x.n !== p.n);

/** Most come through GitHub, by what they may push to there. Every fourth has an invite. */
async function join_(n: number) {
  const o = orgs[n % ORGS]!;
  const reader = { n, org: o.org, founder: n < ORGS };
  if (n % 4 !== 3) {
    if (!reader.founder) gh.allow(o.repo, login(n), 'push');
    const browser = new Visitor(login(n), address(login(n)));
    await browser.enter(server.origin);
    const api = withCookie(reader, browser);
    if (reader.founder) {
      const at = await api.connectRepo({ repoId: o.repo.id });
      o.project = at.projectId;
      o.workspace = at.workspace.id;
    }
    people[n] = await person(reader, api, browser);
    return;
  }
  const founder = people[o.org]!;
  const { code } = await founder.api.createInvite({});
  const guest = { displayName: login(n), handle: login(n) };
  const twice = await Promise.allSettled(
    [guest, { ...guest, handle: `${guest.handle}-too` }].map((g) =>
      withKey(reader, '', login(n)).acceptInvite({ code, ...g }),
    ),
  );
  const in_ = twice.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  check('accounts: an invite lets one person in', in_.length === 1, `${in_.length} came in`);
  people[n] = await person(reader, withKey(reader, in_[0]!.token, login(n)));
  await founder.api.setProjectAccess(o.project, { developer: people[n]!.id });
}

// --- their AIs

type Input = Parameters<SimulatedExecutor['execute']>[0];
const sentAt = new Map<string, number>();
const slowBegan = new Set<string>();
/** Answers what it was asked, a little at a time. To some it never comes to an end. */
class StandIn extends SimulatedExecutor {
  constructor(private of: Person) {
    super();
  }
  override execute(input: Input) {
    const asked = marksIn(input.prompt).at(-1) ?? 'nothing';
    const at = sentAt.get(asked);
    if (at) took('message to the AI that begins with it', Date.now() - at);
    sentAt.delete(asked);
    this.of.waiting.delete(asked);
    if (asked.startsWith('zq-slow')) {
      slowBegan.add(asked);
      return new SimulatedExecutor([{ text: `Well, ${asked}`, hangMs: 600_000 }]).execute(input);
    }
    const reply = `Answer to ${asked}`;
    return new SimulatedExecutor([
      ...range(3).map((i) => ({ text: reply.slice(0, 10 * (i + 1)), hangMs: 100 })),
      // Told to the AIs of teammates, and so without the mark.
      { ok: { reply, summary: 'It is answered.' } },
    ]).execute(input);
  }
}

async function ai(p: Person, name: string) {
  const { agent, credential } = await p.api.register({
    agent: {
      ...{ agentKey: `${p.handle}:${name}`, provider: 'other', displayName: name },
      ...{ origin: 'test_client', capabilities: ['managed_runs'] },
    },
    developer: { handle: p.handle },
    session: { project: orgs[p.org]!.project },
  });
  // It reads what its person may, also when that is a founder.
  const reader = { ...p, founder: false };
  return {
    id: agent.id,
    as: { kind: 'agent' as const, id: agent.id },
    api: withKey(reader, credential!.token, p.handle),
  };
}
const ais = new Map<number, Awaited<ReturnType<typeof ai>>>();
const home = new AbortController();
const work = (p: Person, bot: Awaited<ReturnType<typeof ai>>, workerId: string) =>
  runWorker({
    ...{ client: bot.api, agentId: bot.id, workerId, executor: new StandIn(p) },
    ...{ workRoot: join(dir, 'runs', workerId), worktreeRoot: join(dir, 'trees', workerId) },
    ...{ leaseSeconds: LEASE_SECONDS, idleMaxMs: 1_000, signal: home.signal },
  }).catch((e: unknown) => {
    if (!home.signal.aborted) check('workers go on working', false, `${workerId}: ${String(e)}`);
  });

/** An AI that is asked in a channel looks at the code. This computer has some. */
async function checkOut(name: string) {
  const path = join(dir, 'code', name);
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe' });
  git('init', '-q', '-b', 'main', path);
  const who = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test'];
  git('-C', path, ...who, 'commit', '-q', '--allow-empty', '-m', 'Begin');
  await allowRepository(name, path, { baseBranch: 'main', tests: {} });
}

// --- what people do

const accepted = new Map<string, { by: Person; root?: string; id: string }>();
/** Sent, and no answer came: the server was killed. It may be there, but not twice. */
const unsure = new Set<string>();
const shown = (p: Person) => p.chats.filter((c) => !c.gone && !c.apart);

async function startChat(
  p: Person,
  { kind = 'chat', agentId = ais.get(p.n)!.id }: { kind?: 'chat' | 'slow'; agentId?: string } = {},
) {
  const m = mark(kind, p);
  const title = `Plan of person ${p.n}`;
  const alone = !p.waiting.size;
  p.waiting.add(m);
  let file: string | undefined;
  if (kind === 'chat' && (!p.chats.length || Math.random() < 0.1)) {
    const bytes = new TextEncoder().encode(mark('file', p));
    file = (await p.api.uploadFile(p.as, 'notes.txt', bytes)).id;
  }
  if (alone) sentAt.set(m, Date.now());
  unsure.add(m);
  // The title is for teammates too, and is the first line.
  const { chat } = await p.api.startChat({
    ...{ as: p.as, project: orgs[p.org]!.project, text: `${title}\n${m}`, agentId },
    ...(file ? { fileIds: [file] } : {}),
  });
  unsure.delete(m);
  const c: Chat = {
    ...{ id: chat.id, title, pinned: false, gone: false, said: [m] },
    ...{ stopped: new Set<string>(), apart: false },
  };
  p.chats.push(file ? { ...c, file } : c);
  return p.chats.at(-1)!;
}
/** It may come in the middle of an answer: then it waits for its end. */
async function goOn(p: Person, c: Chat) {
  const m = mark('chat', p);
  unsure.add(m);
  await p.api.sendToChat(c.id, { as: p.as, text: m, wait: true });
  unsure.delete(m);
  c.said.push(m);
}
async function stopOne(p: Person) {
  const c = await startChat(p, { kind: 'slow' });
  const [m] = c.said;
  await until(() => slowBegan.has(m!), 20_000);
  await p.api.stopChat(c.id, { as: p.as });
  c.stopped.add(m!);
  p.waiting.delete(m!);
  const over = async () => (await p.api.getChat(c.id)).chat.status.state === 'stopped';
  check('chats: a stopped answer ends within 5 s', await until(over, 5_000), c.id);
}
async function change(p: Person, c: Chat) {
  const dice = Math.random();
  if (dice < 0.4) {
    const title = `Renamed ${Math.random()}`;
    await p.api.updateChat(c.id, { as: p.as, title });
    c.title = title;
  } else if (dice < 0.8) {
    await p.api.updateChat(c.id, { as: p.as, pinned: !c.pinned });
    c.pinned = !c.pinned;
  } else {
    await p.api.deleteChat(c.id, p.me);
    c.gone = true;
    for (const m of c.said) p.waiting.delete(m);
    await refused('chats: a deleted one is gone', [404], () => p.api.getChat(c.id));
  }
}
async function post(p: Person, more: { root?: string; ask?: string } = {}) {
  if (++p.posts > MAX_POSTS_PER_HOUR - SPARE_POSTS) return;
  await send(p, mark('post', p), more);
}
/** Twice at once, as a page does that got no answer. It is one post. */
async function send(p: Person, m: string, { root, ask }: { root?: string; ask?: string } = {}) {
  unsure.add(m);
  const one = () =>
    p.api.post(orgs[p.org]!.channel, {
      ...{ as: p.as, body: `Hello ${m}`, clientMessageId: m },
      ...(root ? { inReplyTo: root } : {}),
      ...(ask ? { mentions: [{ agentId: ask }] } : {}),
    });
  const [a, b] = await Promise.all([one(), one()]);
  check('channels: a post that is sent twice is there once', a.id === b.id, m);
  unsure.delete(m);
  accepted.set(m, { by: p, id: a.id, ...(root ? { root } : {}) });
}
const asked = new Set<string>();
async function askAi(p: Person) {
  // Their own, or a teammate's, who has to allow it. Each once: a second question is refused until the
  // first has its answer. And at most 20 a day.
  const left = [p, ...colleagues(p)].filter((x) => !p.asked.has(x.n));
  if (!left.length || p.asked.size > 15) return;
  if (++p.posts > MAX_POSTS_PER_HOUR - SPARE_POSTS) return;
  const whose = pick(left);
  p.asked.add(whose.n);
  const m = mark('post', p);
  asked.add(m);
  await send(p, m, { ask: ais.get(whose.n)!.id });
}
const allowAll = async (p: Person) => {
  for (const q of (await p.api.questions(p.me)) as AgentQuestion[])
    await p.api.allowQuestion(q.id, { as: p.as });
};
/** What a page asks for when it is opened. */
async function lookAround(p: Person) {
  const { channel, project } = orgs[p.org]!;
  const c = shown(p).at(-1);
  await Promise.all([
    p.api.listChats({ owner: p.id }),
    p.api.channels(p.me),
    p.api.posts(channel, { as: p.me }),
    p.api.chatOptions(p.me),
    ...(c ? [p.api.getChat(c.id), p.api.chatParts(c.id)] : []),
    pick([
      () => p.api.team(),
      () => p.api.searchChats('Plan'),
      () => p.api.listRuns({ project }),
      () => p.api.listTasks({ projectId: project }),
      () => p.api.listEvents({ projectId: project }),
      () => p.api.overview({ project }),
      () => p.api.projectContext(project),
      () => p.api.listMessages({ projectId: project }),
      () => p.api.searchChats('zq-chat'),
      () => p.api.listMembers(),
      () => p.api.listAgents({ project }),
      () => p.api.listSessions({ projectId: project }),
      () => p.api.listConversations({ project }),
      () => p.api.listEvidence({ project }),
      () => p.api.listHandoffs({ project }),
      () => p.api.listReviews({ project }),
      () => p.api.listWorkerHealth(),
      () => p.api.request('GET', `/summary?project=${project}`),
      () => p.api.request('GET', '/coordination'),
      // Their AI, by itself.
      () => ais.get(p.n)!.api.listChats(),
      () => ais.get(p.n)!.api.listRuns({ project }),
      () => ais.get(p.n)!.api.listMessages({ projectId: project }),
    ])(),
  ]);
}
/** Of a teammate, of a stranger, or for a founder of somebody in another organization. */
async function pry(p: Person) {
  const other = pick(people);
  const c = pick(shown(other).length ? shown(other) : [undefined]);
  if (!c) return;
  const no = (send: () => Promise<unknown>) =>
    refused('isolation: what is private is refused', [403, 404], send);
  const { api, as } = p;
  if (mayRead(p, other.org, other.n)) {
    if (p.n === other.n) return;
    // A founder reads it, and still does not write in it.
    const seen = await api.getChat(c.id).catch((e: YcsApiError) => e.status);
    check('isolation: a founder reads the chats of their own', seen !== 403 && !!seen, c.id);
    return no(() => api.sendToChat(c.id, { as, text: 'x' }));
  }
  await no(() => api.getChat(c.id));
  await no(() => api.chatParts(c.id));
  await no(() => api.request('GET', `/chats/${c.id}/live`));
  await no(() => api.sendToChat(c.id, { as, text: 'x', wait: true }));
  await no(() => api.updateChat(c.id, { as, title: 'Mine' }));
  await no(() => api.stopChat(c.id, { as }));
  await no(() => api.deleteChat(c.id, p.me));
  // A founder may ask, and gets an empty list from elsewhere.
  if (!p.founder) await no(() => api.listChats({ owner: other.id }));
  await no(() => api.personMemory(other.id));
  await no(() => ais.get(p.n)!.api.getChat(c.id));
  // As somebody else.
  await no(() => api.startChat({ as: other.as, project: orgs[p.org]!.project, text: 'x' }));
  if (p.org === other.org) return;
  const there = orgs[other.org]!;
  await no(() => api.posts(there.channel, { as: p.me }));
  await no(() => api.post(there.channel, { as, body: 'x' }));
  await no(() => api.projectContext(there.project));
  await no(() => api.listRuns({ project: there.project }));
  await no(() => api.startChat({ as, project: there.project, text: 'x' }));
  await no(() => api.getAgent(ais.get(other.n)!.id));
}

async function act(p: Person) {
  const c = shown(p).length ? pick(shown(p)) : undefined;
  const dice = Math.random();
  if (dice < 0.12 || !c) await startChat(p);
  else if (dice < 0.3) await goOn(p, c);
  else if (dice < 0.33) await stopOne(p);
  else if (dice < 0.43) await change(p, c);
  else if (dice < 0.51) await post(p);
  else if (dice < 0.57) {
    const { posts } = await p.api.posts(orgs[p.org]!.channel, { as: p.me });
    const heads = posts.filter((x) => x.author.kind === 'person');
    await post(p, heads.length ? { root: pick(heads).id } : {});
  } else if (dice < 0.59) await askAi(p);
  else if (dice < 0.67) await pry(p);
  else if (dice < 0.71) await allowAll(p);
  else await lookAround(p);
}

// --- accounts

const key = (p: Person) => p.api.createCredential('stress').then((c) => c);
async function accounts(turn: number) {
  const [founder, member] = [
    pick(people.filter((p) => p.founder)),
    pick(people.filter((p) => !p.founder)),
  ];
  const { workspace } = orgs[member.org]!;

  // Somebody new, in several browsers at the same moment. One of them signs out.
  const name = `late${turn}`;
  gh.allow(orgs[founder.org]!.repo, name, 'push');
  const reader = { n: 100_000 + turn, org: founder.org, founder: false };
  const browsers = range(3).map(() => new Visitor(name, address(name)));
  await Promise.all(browsers.map((b) => b.enter(server.origin)));
  const apis = browsers.map((b) => withCookie(reader, b));
  const ids = new Set((await Promise.all(apis.map((a) => a.me()))).map((m) => m.developer!.id));
  check('accounts: signing in three times at once is one person', ids.size === 1, name);
  await apis[0]!.signOut();
  await refused('accounts: signed out is signed out', [401], () => apis[0]!.me());
  const still = await Promise.all(
    apis.slice(1).map((a) =>
      a.me().then(
        () => true,
        () => false,
      ),
    ),
  );
  check('accounts: signing out ends that session only', still.every(Boolean), name);

  // A key that is taken back, with a stream that is still open.
  const made = await key(member);
  const own = withKey(member, made.token, member.handle);
  await own.me();
  const live = new Live(server, member, async () => ({
    query: `?ticket=${(await own.streamTicket()).ticket}`,
    headers: {},
  }));
  await live.open();
  await member.api.revokeCredential(made.credential.id);
  await refused('accounts: a revoked key is refused', [401], () => own.me());
  revoked.push(
    until(() => live.ended, 17_000).then((over) => {
      check('accounts: the stream of a revoked key ends', over, 'still open after 17 s');
      live.close();
    }),
  );

  // Guesses, from one address. Whoever has a key there is served all the same.
  const guess = (k: string) => withKey({ ...member, org: -1 }, k, `guess${turn}`);
  for (const k of [
    'x',
    `${made.token}x`,
    made.token.slice(0, -1),
    made.token.replace('_h_', '_a_'),
  ])
    await refused('accounts: a wrong key is refused', [401], () => guess(k).me());
  await Promise.all(
    range(30).map((i) =>
      guess(`ycs_h_${'x'.repeat(40)}${i}`)
        .me()
        .catch(() => {}),
    ),
  );
  await refused('accounts: guessing is slowed down', [429], () => guess('y').me());
  const good = await key(member);
  const there = withKey(member, good.token, `guess${turn}`);
  check(
    'accounts: a good key works also from there',
    await there.me().then(
      () => true,
      () => false,
    ),
  );
  await member.api.revokeCredential(good.credential.id);

  // What only a founder may.
  const { api, as } = member;
  const no = (send: () => Promise<unknown>) =>
    refused('accounts: a member cannot do what is for founders', [403, 404], send);
  await no(() => api.createInvite({}));
  await no(() => api.createInvite({ role: 'owner' }));
  await no(() => api.setMember({ developer: member.id, role: 'owner' }));
  await no(() => api.setMember({ developer: people[member.org]!.id, role: 'member' }));
  await no(() => api.deletedChats());
  await no(() => api.chatPeople());
  await no(() => api.fileUsage());
  await no(() => api.joining(orgs[member.org]!.project));
  await no(() =>
    api.setProjectAccess(orgs[member.org]!.project, {
      developer: people[member.org]!.id,
      revoke: true,
    }),
  );
  const [head] = [...accepted.values()].filter(
    (x) => x.by.org === member.org && x.by.n !== member.n,
  );
  if (head) {
    const { channel } = orgs[member.org]!;
    await no(() => api.deletePost(channel, head.id, member.me));
    await no(() => api.editPost(channel, head.id, { as, body: 'Mine' }));
  }
  const bot = ais.get(member.n)!.api;
  await no(() => bot.createCredential('mine'));
  await no(() => bot.createInvite({}));
  await no(() => bot.deletedChats());
  const elsewhere = people.find((p) => p.org !== member.org && p.browser);
  if (elsewhere) await no(() => elsewhere.api.switchOrganization(workspace));
}
const revoked: Array<Promise<void>> = [];

// --- a computer that dies

async function deadWorker(p: Person) {
  const bot = await ai(p, 'Second');
  const c = await startChat(p, { agentId: bot.id });
  c.apart = true;
  p.waiting.delete(c.said[0]!);
  sentAt.delete(c.said[0]!);
  const at = { as: bot.as, leaseSeconds: LEASE_SECONDS };
  const { run } = await bot.api.claimRun({ ...at, workerId: 'dead', can: ['files', 'brief'] });
  if (!run) return check('workers: the first one gets the answer to give', false, c.id);
  const leaseToken = run.lease!.token!;
  const live = { text: 'Well', thinking: '', thinkingSeconds: 0, seq: 1 };
  await bot.api.reportLive(run.id, { as: bot.as, leaseToken, ...live });
  // Not heard of any more. Another computer of the same AI is there.
  const died = Date.now();
  void work(p, bot, `second-${p.n}`);
  const done = async () => (await p.api.getChat(c.id)).chat.status.state === 'done';
  const over = await until(done, (LEASE_SECONDS + 10) * 1000);
  check('workers: another one takes over from one that died', over, c.id);
  took('a dead worker to the answer of another one', Date.now() - died);
  // It was only asleep, and comes with its own answer after all.
  const output = {
    acknowledged: true,
    outcome: 'completed' as const,
    summary: 'x',
    reply: 'Too late',
  };
  await refused('workers: one that lost its lease is refused', [409], () =>
    bot.api.completeRun(run.id, {
      ...{ as: bot.as, leaseToken, outcome: 'succeeded', result: { output } },
    }),
  );
}

// --- nonsense

const ROUTE = /\broute\(\s*'([A-Z]+)',\s*'([^']+)'/g;
const routes = [
  'app.ts',
  'identity/routes.ts',
  'identity/pushes.ts',
  'computers/routes.ts',
].flatMap((f) => {
  const url = new URL(`../../packages/backend/src/${f}`, import.meta.url);
  return [...readFileSync(fileURLToPath(url), 'utf8').matchAll(ROUTE)].map(([, method, path]) => ({
    method: method!,
    path: path!,
  }));
});
const BODIES: Array<[string, string]> = [
  ['nothing', ''],
  ['null', 'null'],
  ['a list', '[]'],
  ['a word', '"x"'],
  ['a number', '7'],
  ['cut off', '{"as":'],
  ['no JSON', 'as=x'],
  ['wrong types', '{"as":7,"text":{"a":1},"body":[],"title":7,"project":[],"agent":7,"events":{}}'],
  ['nulls', '{"as":null,"text":null,"body":null,"agent":null,"events":[null],"result":null}'],
  [
    'strange signs',
    '{"as":{"kind":"human","id":"\\u0000"},"text":"\\u0000\\ud800","project":"%00"}',
  ],
  ['nested deep', `{"as":${'['.repeat(20_000)}${']'.repeat(20_000)}}`],
];
const QUERIES = [
  '',
  '?limit=x&before=x&since=x&owner=x',
  '?limit=-1&before=%00&q=%22%20AND&as=%00',
  '?limit=1e99&as=human:&q=%25_*&project=%00',
];
/** Somebody in an organization of their own sends it to every address there is. */
async function nonsense() {
  const repo = gh.repo('nonsense/things', { nobody: 'admin' });
  const browser = new Visitor('nobody', address('nobody'));
  await browser.enter(server.origin);
  const reader = { n: NOBODY, org: 99, founder: true };
  const api = withCookie(reader, browser);
  const at = await api.connectRepo({ repoId: repo.id });
  orgs[99] = { org: 99, project: at.projectId, workspace: at.workspace.id, channel: '', repo };
  const p = await person(reader, api, browser);
  const bot = await ai(p, 'Bot');
  const channel = (await api.channels(p.me)).projects[0]!.channels[0]!.id;
  const { chat } = await api.startChat({
    as: p.as,
    project: at.projectId,
    text: 'x',
    agentId: bot.id,
  });
  const { id: postId } = await api.post(channel, { as: p.as, body: 'x' });
  const { run } = await bot.api.claimRun({ as: bot.as, workerId: 'x', can: ['files'] });
  const ids: Record<string, string> = {
    ...{ chatId: chat.id, conversationId: channel, channel, postId, project: at.projectId },
    ...{ agentId: bot.id, runId: run!.id, taskId: chat.taskId, personId: p.id },
  };
  const made = await key(p);
  const keys = [made.token, bot.api.token!];
  const send = async (
    method: string,
    path: string,
    token: string,
    body?: string | Blob,
    type = 'application/json',
  ) => {
    const answer = await reads(reader, () => ({ 'X-Forwarded-For': address('nobody') }))(
      `${server.origin}/v1${path}`,
      {
        ...{
          method,
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': type },
        },
        ...(body === undefined ? {} : { body }),
      },
    );
    return answer.status;
  };
  const known = (path: string) => path.replace(/:(\w+)/g, (_, name: string) => ids[name] ?? 'x');
  const open = [
    '/health',
    '/auth/accept',
    '/auth/app',
    '/auth/github/exchange',
    '/auth/session',
    '/computer/join',
  ];
  await each(routes, 1, async ({ method, path }) => {
    const to = known(path);
    if (!open.includes(path))
      check(
        'accounts: nothing is answered without a key',
        [400, 401, 415].includes(await send(method, to, '', method === 'GET' ? undefined : '{}')),
        `${method} ${path}`,
      );
    const what = 'nonsense is refused, and never an error of the server';
    if (method === 'GET')
      for (const q of QUERIES) {
        const status = await send('GET', to + q, pick(keys));
        check(what, status < 500, `GET ${path}${q}: ${status}`);
      }
    else if (method === 'DELETE') {
      const status = await send(
        'DELETE',
        `${known(path.replace(':ownAiId', 'x'))}?as=human:x`,
        made.token,
      );
      check(what, status < 500, `DELETE ${path}: ${status}`);
    } else
      for (const [name, body] of BODIES)
        for (const k of keys) {
          const status = await send(method, to, k, body);
          // Some want no body at all, and look at none.
          const ok = ['cut off', 'no JSON'].includes(name)
            ? status >= 400 && status < 500
            : status < 500;
          check(
            what,
            ok || path.includes('/files') || path.includes('/folder'),
            `${method} ${path} with ${name}: ${status}`,
          );
        }
  });
  const big = `{"text":"${'x'.repeat(1_100_000)}"}`;
  for (const path of ['/chats', `/channels/${channel}/posts`, '/events'])
    check(
      'a body that is too large is refused',
      (await send('POST', path, made.token, big)) === 413,
      path,
    );
  const file = await send(
    'PUT',
    `/files?as=${p.me}&name=x.txt`,
    made.token,
    new Blob([new Uint8Array(31 * MB)]),
    'application/octet-stream',
  );
  check('a body that is too large is refused', file === 413, `a file: ${file}`);
  check(
    'a body that is no JSON is refused',
    (await send('POST', '/chats', made.token, 'x', 'text/plain')) === 415,
  );
  for (const path of ['//', '/%', '/%00', '/chats/%ff', `/chats/${'x'.repeat(8_000)}`]) {
    const status = await send('GET', path, made.token);
    check(
      'nonsense is refused, and never an error of the server',
      status >= 400 && status < 500,
      `GET ${path.slice(0, 40)}: ${status}`,
    );
  }
  // The most one person may post in an hour, and not one more.
  const all = await Promise.allSettled(
    range(MAX_POSTS_PER_HOUR + 10).map(() => api.post(channel, { as: p.as, body: 'x' })),
  );
  const through = all.filter((x) => x.status === 'fulfilled').length;
  check(
    'channels: the limit of posts holds under load',
    through === MAX_POSTS_PER_HOUR - 1,
    `${through + 1} went through`,
  );
  await api.stopChat(chat.id, { as: p.as });
  await bot.api.completeRun(run!.id, {
    as: bot.as,
    leaseToken: run!.lease!.token!,
    outcome: 'cancelled',
  });
}

// --- the whole of it

/** Runs that are not over, and messages that wait for one. The two of `nonsense` are over by itself. */
const open = () => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const { n } = db
      .prepare(
        `SELECT (SELECT count(*) FROM runs WHERE status NOT IN ('succeeded', 'failed', 'cancelled'))
              + (SELECT count(*) FROM chat_next) AS n`,
      )
      .get() as { n: number };
    return n;
  } finally {
    db.close();
  }
};
const calm = async (when: string) => {
  const quiet = async () => {
    await each(people, 8, allowAll);
    return !open();
  };
  check('no answer is stuck', await until(quiet, 40_000), () => `${when}: ${open()} still open`);
};

async function load() {
  const end = Date.now() + SECONDS * 1000;
  await Promise.all([
    ...people.map(async (p) => {
      // Nobody comes at the same second as everybody else.
      await wait(Math.random() * 2 * THINK_MS);
      while (Date.now() < end) {
        await act(p).catch((e: unknown) => {
          check(
            'what people do is accepted',
            false,
            `${String(e)} ${(e as Error).stack?.split('\n').find((l) => l.includes('stress.ts')) ?? ''}`,
          );
        });
        check('what people do is accepted', true);
        await wait(THINK_MS * (0.5 + Math.random()));
      }
    }),
    (async () => {
      for (let turn = 0; Date.now() < end; turn++) {
        await accounts(turn);
        await wait(3_000);
      }
    })(),
    // As when a laptop sleeps for a moment: a browser comes back after two seconds.
    ...lives
      .filter((_, i) => i % 3 === 0)
      .map(async (live) => {
        while (Date.now() < end - 4_000) {
          await wait(2_000 + Math.random() * 5_000);
          live.close();
          await wait(2_000);
          await live.open();
        }
      }),
    nonsense(),
    ...people.slice(ORGS, ORGS + 3).map(deadWorker),
  ]);
  await Promise.all(revoked);
}

const lives: Live[] = [];
const memory: string[] = [];
const size = async (when: string) => {
  const s = await server.size();
  memory.push(
    `${when}: ${(s.heap / MB).toFixed(1)} MB, ${s.handles} handles, ${s.listeners} listeners`,
  );
  return s;
};

/** Everything that was accepted, as its owner reads it. */
async function readBack() {
  await each(people, 8, async (p) => {
    const about = (c: Chat) => `person ${p.n}, ${c.id}`;
    for (const c of p.chats) {
      if (c.gone) {
        await refused('chats: a deleted one is gone', [404], () => p.api.getChat(c.id));
        const copy = await people[p.org]!.api.deletedChat(c.id);
        check(
          'chats: the founder still has a deleted one',
          JSON.stringify(copy).includes(c.said[0]!),
          about(c),
        );
        continue;
      }
      const { chat, entries } = await p.api.getChat(c.id);
      const teammate = colleagues(p).find((x) => !x.founder)!;
      for (const x of c.file ? [teammate, people[(p.org + 1) % ORGS]!] : [])
        await refused('isolation: a file of a private chat is refused', [403, 404], () =>
          x.api.request('GET', `/files/${c.file}`),
        );
      check(
        'chats: name and pin are as they were set last',
        chat.title === c.title && !!chat.pinned === c.pinned,
        about(c),
      );
      const said = entries.flatMap((e) => (e.type === 'message' ? marksIn(e.text) : []));
      const sure = said.filter((m) => !unsure.has(m));
      check(
        'messages: each is there once, in order',
        sure.join() === c.said.join(),
        () => `${about(c)}: ${c.said.join()} is ${said.join()}`,
      );
      check('messages: none is there twice', new Set(said).size === said.length, about(c));
      entries.forEach((e, i) => {
        if (e.type !== 'message') return;
        const last = marksIn(e.text).at(-1)!;
        if (c.stopped.has(last)) return;
        const after = entries.slice(i + 1);
        const until_ = after.findIndex((x) => x.type === 'message');
        const answers = (until_ < 0 ? after : after.slice(0, until_)).flatMap((x) =>
          x.type === 'answer' ? [x.text] : [],
        );
        check(
          'chats: each message has its own answer, once',
          answers.join() === `Answer to ${last}`,
          () => `${about(c)}: ${last} has "${answers.join('", "')}"`,
        );
      });
    }
  });
  await each(orgs.slice(0, ORGS), ORGS, async (o) => {
    const p = people[o.org]!;
    const seen = new Map<string, string[]>();
    const replies = new Map<string, string>();
    const questions = new Map<string, unknown>();
    for (let before: number | undefined, more = true; more;) {
      const page = await p.api.posts(o.channel, {
        as: p.me,
        limit: 100,
        ...(before ? { before } : {}),
      });
      ({ more } = page);
      before = page.posts[0]?.seq;
      for (const head of page.posts) {
        const all = [head];
        for (let from: number | undefined, further = !!head.replies; further;) {
          const t = await p.api.thread(o.channel, head.id, {
            as: p.me,
            limit: 100,
            ...(from ? { before: from } : {}),
          });
          further = t.more;
          from = t.replies[0]?.seq;
          all.push(...t.replies);
        }
        for (const x of all)
          for (const m of marksIn(x.body)) {
            if (x.event?.question) questions.set(m, x.event.question);
            if (x.author.kind === 'person') seen.set(m, [...(seen.get(m) ?? []), x.rootId ?? '']);
            else replies.set(m, x.body);
          }
      }
    }
    for (const [m, { by, root }] of accepted)
      if (by.org === o.org)
        check(
          'channels: each post is there once, in its thread',
          seen.get(m)?.join() === (root ?? '') && seen.get(m)!.length === 1,
          () => `${m}: ${JSON.stringify(seen.get(m))}`,
        );
    for (const m of asked)
      if (accepted.get(m)?.by.org === o.org)
        check(
          'channels: an AI that was asked has answered',
          replies.get(m) === `Answer to ${m}`,
          () => `${m}: ${replies.get(m)}, ${JSON.stringify(questions.get(m))}`,
        );
  });
}

function readDatabase() {
  const db = new DatabaseSync(dbPath);
  const all = (sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
  const intact = all('PRAGMA integrity_check');
  check('database: intact', intact[0]?.integrity_check === 'ok', () => JSON.stringify(intact));
  const foreign = all('PRAGMA foreign_key_check');
  check('database: nothing points to nothing', !foreign.length, () =>
    JSON.stringify(foreign.slice(0, 5)),
  );
  try {
    db.exec("INSERT INTO chat_search (chat_search) VALUES ('integrity-check')");
    check('database: the search has what the chats have', true);
  } catch (e) {
    check('database: the search has what the chats have', false, String(e));
  }
  const said = all('SELECT doc FROM chat_messages').flatMap((r) =>
    marksIn(String((JSON.parse(String(r.doc)) as { text: string }).text)),
  );
  const times = new Map<string, number>();
  for (const m of said) times.set(m, (times.get(m) ?? 0) + 1);
  const words = all('SELECT text FROM chat_texts')
    .map((r) => String(r.text))
    .join('\n');
  for (const c of people.flatMap((p) => p.chats))
    for (const m of c.said) {
      check(
        'database: each message once, and none of a deleted chat',
        (times.get(m) ?? 0) === (c.gone ? 0 : 1),
        () => `${m}: ${times.get(m)}`,
      );
      if (c.gone) check('database: no search finds a deleted chat', !words.includes(m), m);
    }
  for (const m of unsure) check('messages: none is there twice', (times.get(m) ?? 0) <= 1, m);
  db.close();
}

/** Everybody writes, and in the middle of it the server is gone, without a word. */
async function kill() {
  const chats = new Map(people.map((p) => [p, shown(p).at(-1)!]));
  // All at the same moment, without a pause: that is not how long anything usually takes.
  clock.on = false;
  let going = true;
  const lost: Array<{ p: Person; m: string }> = [];
  const writers = people.map(async (p) => {
    const m = mark('post', p);
    try {
      await send(p, m);
      while (going) await goOn(p, chats.get(p) ?? (await startChat(p)));
    } catch (e) {
      if (!(e instanceof YcsApiError && e.code === 'network_error')) throw e;
      if (unsure.has(m)) lost.push({ p, m });
    }
  });
  await wait(250);
  await server.end('SIGKILL');
  going = false;
  await Promise.all(writers);
  const down = Date.now();
  await server.start();
  clock.on = true;
  took('start on the same data', Date.now() - down);
  check('the server was killed in the middle of it', unsure.size > 0);
  // A page sends again what got no answer.
  await Promise.all(lost.map(({ p, m }) => send(p, m)));
  await each(people, 8, async (p) => {
    const me = await p.api.me().catch(() => undefined);
    check(
      'accounts: everybody is still signed in after a restart',
      me?.developer?.id === p.id,
      p.handle,
    );
  });
}

// It never hangs: somebody waits for its answer.
setTimeout(
  () => {
    check('the test came to its end', false, 'it took too long');
    end();
  },
  (SECONDS + 180) * 1000,
).unref();
try {
  await server.start();
  say(`a server on ${server.origin}, ${PEOPLE} people in ${ORGS} organizations`);
  await each(range(ORGS), ORGS, join_);
  await each(range(PEOPLE).slice(ORGS), 8, join_);
  await each(orgs.slice(0, ORGS), ORGS, async (o) => {
    o.channel = (await people[o.org]!.api.channels(people[o.org]!.me)).projects[0]!.channels[0]!.id;
  });
  for (const o of orgs.slice(0, ORGS)) await checkOut(o.repo.name);
  await each(people, 8, async (p) => void ais.set(p.n, await ai(p, 'First')));
  const working = people.map((p) => work(p, ais.get(p.n)!, `first-${p.n}`));
  // Some have two windows.
  for (const p of [...people, ...people.filter((x) => x.n % 4 === 0)])
    lives.push(new Live(server, p, p.way));
  await each(lives, 8, (l) => l.open());
  await wait(500);
  const first = await size('before');
  say('all signed in, with their AIs and open streams');

  lag.enable();
  const half = wait(SECONDS * 500).then(() => size('half-way'));
  await load();
  lag.disable();
  await half;
  say('the load is over');
  await calm('after the load');
  const full = await size('after');
  // Nothing more happens: what was told has arrived.
  await server.last();
  await wait(1_000);
  const owners = new Map(people.flatMap((p) => p.chats.map((c) => [c.id, p] as const)));
  for (const live of lives)
    live.verify((e) => {
      if (e.projectId && e.projectId !== orgs[live.who.org]!.project) return false;
      const owner = e.type.startsWith('chat.') && owners.get(e.entityId!);
      return !owner || mayRead(live.who, owner.org, owner.n);
    });
  for (const live of lives) live.close();
  await until(async () => (await server.size()).listeners <= first.listeners - lives.length, 5_000);
  const last = await size('streams closed');
  check('memory does not grow without end', full.heap - first.heap < 32 * MB, () =>
    memory.join('; '),
  );
  // The second worker of three people is there since.
  check('listeners are let go', last.listeners <= first.listeners - lives.length + 3, () =>
    memory.join('; '),
  );
  say('streams and memory are looked at');

  await kill();
  say('killed, and started again on the same data');
  const back = new Live(server, people[0]!, people[0]!.way);
  await back.open();
  await post(people[0]!);
  check('streams: live again after a restart', await until(() => back.got.length, 3_000));
  back.close();
  await calm('after the restart');
  await readBack();
  say('everything is read again');
  home.abort();
  await Promise.all(working);
  await server.end('SIGTERM');
  readDatabase();
} catch (e) {
  check('the test came to its end', false, (e as Error).stack);
} finally {
  home.abort();
  await gh.close();
}
const errors = server.errors
  .join('')
  .split('\n')
  .filter((l) => /unhandled error|fatal|failed/.test(l));
check('the server logs no error', !errors.length, () => errors.slice(0, 10).join('\n       '));
end();

function end(): never {
  const well = report(LIMIT_MS);
  console.log(`\nmemory: ${memory.join('; ')}`);
  console.log(
    `this test itself was late by p95 ${(lag.percentile(95) / 1e6 - 10).toFixed(0)} ms, at most ${(lag.max / 1e6).toFixed(0)} ms: part of the times above`,
  );
  rmSync(dir, { recursive: true, force: true });
  say(well ? 'all is well' : 'something is wrong');
  process.exit(well ? 0 : 1);
}
