/**
 * Channels with a crowd: many people, projects and chats at once, against the real server. The AIs are
 * stand-ins that say what a test wants, and so is GitHub; the repositories and the workers are real.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentQuestion, ChannelPost, PostMention } from '../packages/protocol/src';
import { YcsApiError } from '../packages/client/src';
import {
  type SimStep,
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { createApp } from '../packages/backend/src/app';
import { savePullRequest } from '../packages/backend/src/services/pushes';
import { type ChannelWorld, channelWorld } from './channel-world';
import { until } from './fixtures/two-people';

/** Another one: YCS_CROWD_SEED=7. A failure names the one it was found with. */
const SEED = Number(process.env.YCS_CROWD_SEED ?? 20261228);

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
  setRepoAllowlistFile(null);
});
async function world(): Promise<ChannelWorld> {
  const w = await channelWorld();
  ends.push(() => w.close());
  return w;
}
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-crowd-'));
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Input = Parameters<SimulatedExecutor['execute']>[0];
/** An AI that decides what it does when it sees what it was given. */
class StandIn extends SimulatedExecutor {
  constructor(private think: (i: Input) => SimStep | Promise<SimStep>) {
    super();
  }
  override execute: SimulatedExecutor['execute'] = async (input) => {
    const one = new SimulatedExecutor([await this.think(input)]);
    return SimulatedExecutor.prototype.execute.call(one, input);
  };
}

type Random = () => number;
/** The same numbers for the same words. Each actor has their own, whoever is quicker. */
function random(...words: Array<string | number>): Random {
  let a = SEED;
  for (const c of words.join('/')) a = Math.imul(a ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const pick = <T>(r: Random, all: readonly T[]): T => all[Math.floor(r() * all.length)]!;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server may be away for a moment. All that is sent here can be sent again. */
let away = 0;
async function sure<T>(send: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++)
    try {
      return await send();
    } catch (e) {
      if (!(e instanceof YcsApiError && e.code === 'network_error') || n > 200) throw e;
      away += 1;
      await wait(20);
    }
}
/** Undefined when it is refused with one of these. */
async function unless<T>(refused: number[], send: () => Promise<T>): Promise<T | undefined> {
  try {
    return await sure(send);
  } catch (e) {
    if (e instanceof YcsApiError && refused.includes(e.status)) return undefined;
    throw e;
  }
}

describe('three people on the same lines at once', () => {
  it('are one post for each pair, each settled by who waited, and all finish (E10, E11, E28)', async () => {
    const w = await world();
    const dir = folder();
    const repo = join(dir, 'shop-web');
    const FILE = 'long.ts';
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    mkdirSync(repo);
    writeFileSync(
      join(repo, FILE),
      range(40)
        .map((n) => `line ${n + 1}\n`)
        .join(''),
    );
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test Owner');
    git('config', 'user.email', 'owner@example.test');
    git('add', '-A');
    git('commit', '-q', '-m', 'initial');
    setRepoAllowlistFile(join(dir, 'repositories.json'));
    await allowRepository('shop-web', repo, { baseBranch: 'main', tests: {} });

    const fay = w.person('fay', { name: 'Fay', role: 'owner' });
    const repositories = [{ name: 'shop-web' }];
    const { project } = await fay.api.createProject({ slug: 'shop', name: 'Shop', repositories });
    let finish = () => {};
    const finished = new Promise<void>((r) => (finish = r));
    const stop = new AbortController();
    ends.push(() => (finish(), stop.abort()));
    // Who changes fewer lines waits for who changes more. Each decides something else.
    const three = await Promise.all(
      (['go_on', 'split', 'leave'] as const).map(async (choice, i) => {
        const p = w.person(`p${i}`, { name: `Person ${i}` });
        w.share(project.id, p);
        const b = await w.bot(p, 'shop');
        const executor = new StandIn(async ({ workdir, signal }) => {
          const all = readFileSync(join(workdir, FILE), 'utf8').split('\n');
          range(i + 1).forEach((n) => (all[9 + n] = `${p.handle} ${n}`));
          writeFileSync(join(workdir, FILE), all.join('\n'));
          await Promise.race([finished, new Promise((r) => signal.addEventListener('abort', r))]);
          return { ok: { reply: 'Done.' } };
        });
        const work = runWorker({
          ...{ client: b.api, agentId: b.agent.id, workerId: p.handle, executor },
          ...{ workRoot: join(dir, `${i}-runs`), worktreeRoot: join(dir, `${i}-trees`) },
          ...{ leaseSeconds: 10, pollMs: 30, lookMs: 100, signal: stop.signal },
        });
        ends.push(() => (stop.abort(), work));
        return { p, b, choice, chat: '' };
      }),
    );
    await Promise.all(
      three.map(async (x, i) => {
        const text = ['Opening hours', 'Shipping costs', 'Soup of the day'][i]!;
        const { chat } = await x.p.api.startChat({
          ...{ as: x.p.as, project: 'shop', repository: 'shop-web', text, agentId: x.b.agent.id },
        });
        x.chat = chat.id;
      }),
    );
    const { id } = await w.auto(fay, project.id);
    const clashes = async () =>
      (await fay.api.posts(id, { as: fay.me })).posts.filter((p) => p.event?.type === 'clash');
    const decided = new Map<string, number>();
    const settled = await until(async () => {
      for (const { p, chat, choice } of three)
        if ((await p.api.getChat(chat)).pause) {
          await p.api.answerOverlap(chat, { as: p.as, choice });
          decided.set(p.id, (decided.get(p.id) ?? 0) + 1);
        }
      const all = await clashes();
      return all.length >= 3 && all.every((c) => c.event!.state === 'settled') && all;
    });
    finish();
    await until(async () => {
      const all = await Promise.all(three.map(({ p, chat }) => p.api.getChat(chat)));
      return all.every((d) => d.chat.status.state === 'done');
    });

    const after = await clashes();
    expect(after.map((c) => c.id)).toEqual(settled.map((c) => c.id));
    const pairs = after.map((c) =>
      c
        .event!.about.map((a) => a.chat!.id)
        .sort()
        .join(),
    );
    const [a, b, c] = three.map((x) => x.chat) as [string, string, string];
    expect(pairs.sort()).toEqual(
      [
        [a, b],
        [a, c],
        [b, c],
      ]
        .map((x) => x.sort().join())
        .sort(),
    );
    for (const { event } of after) {
      // Settled by one of the two, as that one chose and not as the third.
      const by = three.find((_, i) => `Person ${i}` === event!.settled!.by);
      expect(event!.about.map((x) => x.chat!.id)).toContain(by?.chat);
      expect(event!.settled!.choice).toBe(by!.choice);
    }
    expect(decided.size).toBeGreaterThanOrEqual(2);
    for (const { p } of three) expect((await w.auto(p, project.id)).forYou).toBe(0);
    const open = `SELECT * FROM chat_pauses WHERE state IN ('wanted', 'open')`;
    expect(w.db.all(open)).toEqual([]);
  }, 40_000);
});

// --- a crowd

const PROJECTS = ['shop', 'api', 'rocket'] as const;
type Slug = (typeof PROJECTS)[number];
/** Stands in every text of a project, so that a text that is where it should not be is found. */
const mark = (slug: Slug) => `in-${slug}-only`;
const LIMIT_SECONDS = 7_200;

async function crowd() {
  const w = await world();
  const rival = w.org('rival');
  const name = (n: number) => `Person${String(n).padStart(2, '0')}x`;
  const places: Array<{ slugs: Slug[]; owner?: boolean }> = [
    { slugs: ['shop', 'api'], owner: true },
    ...range(3).map(() => ({ slugs: ['shop'] as Slug[] })),
    ...range(3).map(() => ({ slugs: ['api'] as Slug[] })),
    ...range(3).map(() => ({ slugs: ['shop', 'api'] as Slug[] })),
    { slugs: ['rocket'], owner: true },
    { slugs: ['rocket'] },
  ];
  const people = places.map(({ slugs, owner }, n) => ({
    ...{ n, name: name(n), slugs, owner: !!owner },
    ...w.person(`p${n}`, {
      ...{ name: name(n), role: owner ? 'owner' : 'member' },
      ...(slugs[0] === 'rocket' ? { workspaceId: rival } : {}),
    }),
  }));
  const ids = {} as Record<Slug, string>;
  for (const [slug, by] of [
    ['shop', 0],
    ['api', 0],
    ['rocket', 10],
  ] as const) {
    const repositories = [{ name: `${slug}-web` }];
    const p = await people[by]!.api.createProject({ slug, name: slug, repositories });
    ids[slug] = p.project.id;
    w.share(ids[slug], ...people.filter((x) => x.slugs.includes(slug) && !x.owner));
  }
  /** Somebody in one organization. The last person of `acme` is in both. */
  const seats = people.map((p) => ({
    ...p,
    place: `p${p.n}`,
    workspace: p.slugs[0] === 'rocket' ? rival : w.main,
  }));
  const both = people[9]!;
  seats.push({
    ...both,
    ...{ place: 'p9-rival', workspace: rival, slugs: ['rocket'], api: both.joins(rival, 'member') },
  });
  w.share(ids.rocket, both);

  const providers = ['claude-code', 'codex', 'other'] as const;
  const bots = await Promise.all(
    range(50).map(async (n) => {
      const seat = seats[n % seats.length]!;
      const slug = seat.slugs[Math.floor(n / seats.length) % seat.slugs.length]!;
      // Two people have nothing but ChatGPT.
      const provider = [1, 4].includes(seat.n)
        ? 'codex'
        : providers[Math.floor(n / seats.length) % 3]!;
      const { agent } = await seat.api.register({
        agent: {
          ...{ agentKey: `${seat.place}:${n}`, provider, displayName: `AI of ${seat.name}` },
          ...{ origin: 'test_client', capabilities: ['managed_runs'] },
        },
        developer: { handle: seat.handle },
        session: { project: slug },
      });
      return { n, seat, slug, provider, id: agent.id, api: seat.agent(agent.id, seat.workspace) };
    }),
  );
  return { w, seats, bots, ids, rival };
}
type Crowd = Awaited<ReturnType<typeof crowd>>;
type Seat = Crowd['seats'][number];
type Bot = Crowd['bots'][number];

/** All that somebody can open: every channel, every first post, every thread. */
async function everything(seat: Seat) {
  const as = seat.me;
  const list = await seat.api.channels(as);
  const channels = await Promise.all(
    list.projects
      .flatMap((p) => p.channels)
      .map(async (c) => {
        const heads: ChannelPost[] = [];
        for (let before: number | undefined, more = true; more; before = heads[0]?.seq) {
          const page = await seat.api.posts(c.id, {
            as,
            limit: 100,
            ...(before ? { before } : {}),
          });
          heads.unshift(...page.posts);
          more = page.more;
        }
        const threads = new Map<string, ChannelPost[]>();
        await Promise.all(
          heads
            .filter((h) => h.replies)
            .map(async (h) => {
              const all: ChannelPost[] = [];
              for (let before: number | undefined, more = true; more; before = all[0]?.seq) {
                const q = { as, limit: 100, ...(before ? { before } : {}) };
                const t = await seat.api.thread(c.id, h.id, q);
                all.unshift(...t.replies);
                more = t.more;
              }
              threads.set(h.id, all);
            }),
        );
        return { ...c, heads, threads, all: [...heads, ...[...threads.values()].flat()] };
      }),
  );
  return { list, channels };
}

describe('twelve people in two organizations with fifty AIs', () => {
  it('see only what is theirs, and nothing runs that nobody asked for, also over a restart', async () => {
    const { w, seats, bots, ids } = await crowd();
    const why = `seed ${SEED}`;
    const slugs = new Map(PROJECTS.map((s) => [ids[s], s]));
    const inside = (slug: Slug) => seats.filter((s) => s.slugs.includes(slug));
    const channel = {} as Record<Slug, string>;
    for (const s of PROJECTS) channel[s] = (await w.auto(inside(s)[0]!, ids[s])).id;

    // --- what the test knows by itself, to hold the server against
    const said = new Map<string, number>(); // messages that a person sent into their own chat
    const allowed = new Set<string>();
    const clicked = new Set<string>(); // allowed for that one question, not always
    const always = new Set<string>(); // kind, organization, who allows, whom
    const sent = new Map<string, { id: string; slug: Slug; gone?: boolean }>();
    const read = new Map<string, number>();
    const seen = new Map<string, Set<string>>(seats.map((s) => [s.place, new Set()]));
    const began: Array<{ run: string; bot: Bot; question?: string }> = [];
    const limited = new Set<string>();
    const chats: Array<{ id: string; bot: Bot }> = [];
    const of = (slug: Slug) => chats.filter((c) => c.bot.slug === slug);

    // --- the AIs
    const dice = new Map(bots.map((b) => [b.id, random('ai', b.n)]));
    const think =
      (bot: Bot) =>
      ({ run }: Input): SimStep => {
        const r = dice.get(bot.id)!;
        began.push({ run: run.id, bot, ...(run.question ? { question: run.question.id } : {}) });
        // The first two of somebody reach their limit once. Others of theirs go on.
        if (bot.n < 2 * seats.length && bot.n % 3 === 0 && !limited.has(bot.id) && r() < 0.5) {
          limited.add(bot.id);
          return { error: 'usage_limit', message: 'limit', retryAfterSeconds: LIMIT_SECONDS };
        }
        const text = `${run.id} ${mark(bot.slug)}`;
        const to = r() < 0.1 ? { id: 'cht_nowhere' } : pick(r, of(bot.slug));
        return {
          ok: {
            reply: `Answer ${text} @${pick(r, inside(bot.slug)).name} @everyone`,
            ...(run.question || r() < 0.6
              ? { questions: [{ chatId: to.id, text: `Ask ${text}` }] }
              : {}),
            ...(run.question || r() < 0.3
              ? { teamMessages: [{ chatId: to.id, text: `Tell ${text}` }] }
              : {}),
          },
        };
      };
    const work = folder();
    /** Its worker does all that there is for it. */
    const works = async (bot: Bot) => {
      const stats = await runWorker({
        ...{ client: bot.api, agentId: bot.id, workerId: 'w', executor: new StandIn(think(bot)) },
        ...{ workRoot: join(work, `${bot.n}-runs`), worktreeRoot: join(work, `${bot.n}-trees`) },
        ...{ leaseSeconds: 10, exitWhenIdle: true },
      });
      return stats.claimed;
    };

    // --- the people
    let count = 0;
    const post = async (
      seat: Seat,
      slug: Slug,
      text: string,
      more: { mentions?: PostMention[]; inReplyTo?: string } = {},
      again = false,
    ) => {
      const clientMessageId = `crowd-${1_000 + (count += 1)}`;
      const body = `${text} ${clientMessageId} ${mark(slug)}`;
      const send = () =>
        sure(() => seat.api.post(channel[slug], { as: seat.as, body, clientMessageId, ...more }));
      const all = await Promise.all(range(again ? 3 : 1).map(send));
      expect(new Set(all.map((p) => p.id)).size, why).toBe(1);
      sent.set(clientMessageId, { id: all[0]!.id, slug });
      return { ...all[0]!, clientMessageId };
    };
    const tell = async (chat: { id: string; bot: Bot }) => {
      said.set(chat.id, (said.get(chat.id) ?? 0) + 1);
      const text = `Go on ${mark(chat.bot.slug)}`;
      await unless([409], () =>
        chat.bot.seat.api.sendToChat(chat.id, { as: chat.bot.seat.as, text }),
      );
    };
    const decide = async (seat: Seat, r: Random) => {
      const { api, as, me, workspace } = seat;
      for (const q of await sure(() => api.questions(me))) {
        const choice = pick(r, [...q.can!, 'take', 'allow', 'later'] as const);
        if (choice === 'later') continue;
        // 409: that AI may not always be allowed, or none of them can. 404: its words were changed.
        if (choice === 'dismiss') await unless([404], () => api.dismissQuestion(q.id, { as }));
        else if (choice === 'take') await unless([404, 409], () => api.takeQuestion(q.id, { as }));
        else {
          const kind = [q.post ? 'person' : 'ai', workspace, seat.id, q.fromOwner.id].join();
          const done = await unless([404, 409], () =>
            api.allowQuestion(q.id, { as, always: choice === 'always' }),
          );
          if (done) allowed.add(q.id);
          if (done && choice === 'allow') clicked.add(q.id);
          if (done && choice === 'always') always.add(kind);
        }
      }
    };
    const look = async (seat: Seat, slug: Slug) => {
      const { api, as, me } = seat;
      const { posts } = await sure(() => api.posts(channel[slug], { as: me, limit: 30 }));
      const last = posts.at(-1);
      if (!last) return;
      const mine = seen.get(seat.place)!;
      const now: string[] = [];
      for (const p of posts.filter((x) => x.forYou)) {
        const t = await unless([404], () =>
          api.thread(channel[slug], p.id, { as: me, limit: 100 }),
        );
        if (t) now.push(...[t.head, ...t.replies].map((x) => x.id));
      }
      await sure(() =>
        api.channelMine(channel[slug], { as, read: last.seq, seen: now.slice(-200) }),
      );
      for (const id of now.slice(-200)) mine.add(id);
      read.set(`${seat.place} ${slug}`, Math.max(read.get(`${seat.place} ${slug}`) ?? 0, last.seq));
    };
    const step = async (seat: Seat, r: Random) => {
      const { api, as, me } = seat;
      const slug = pick(r, seat.slugs);
      const person = (): PostMention => ({ personId: pick(r, inside(slug)).id });
      const dice = r();
      if (dice < 0.15) await post(seat, slug, 'Hello', {}, r() < 0.5);
      else if (dice < 0.25) await post(seat, slug, 'Look', { mentions: [person(), person()] });
      else if (dice < 0.4) {
        const { posts } = await sure(() => api.posts(channel[slug], { as: me, limit: 10 }));
        const heads = posts.filter((p) => !p.deleted && !p.body.startsWith('Short'));
        if (!heads.length) return;
        const more = {
          inReplyTo: pick(r, heads).id,
          ...(r() < 0.3 ? { mentions: [person()] } : {}),
        };
        await post(seat, slug, 'Reply', more, r() < 0.3);
      } else if (dice < 0.6) {
        const to = pick(r, of(slug));
        const p = await post(
          seat,
          slug,
          'Which?',
          { mentions: [{ chatId: to.id, agentId: to.bot.id }] },
          r() < 0.3,
        );
        // Other words are another question. Nothing more is asked than that.
        if (r() < 0.2)
          await sure(() =>
            api.editPost(p.channelId, p.id, {
              as,
              body: `Changed ${p.clientMessageId} ${mark(slug)}`,
            }),
          );
      } else if (dice < 0.65) {
        const p = await post(seat, slug, 'Look', { mentions: [person()] });
        await sure(() =>
          api.editPost(p.channelId, p.id, {
            as,
            body: `Nobody ${p.clientMessageId} ${mark(slug)}`,
          }),
        );
      } else if (dice < 0.7) {
        const p = await post(seat, slug, 'Short');
        // Sent again after the answer was lost: it is gone already.
        await unless([404], () => api.deletePost(p.channelId, p.id, me));
        sent.get(p.clientMessageId)!.gone = true;
      } else if (dice < 0.8) await look(seat, slug);
      else if (dice < 0.85) {
        const own = of(slug).filter((c) => c.bot.seat === seat);
        if (own.length) await tell(pick(r, own));
      } else if (dice < 0.9) {
        // Somebody else's question, and somebody else's project.
        const { posts } = await sure(() => api.posts(channel[slug], { as: me, limit: 30 }));
        const theirs = posts.find((p) => p.event?.state === 'waiting' && !p.event.waits);
        const elsewhere = pick(
          r,
          PROJECTS.filter((s) => !seat.slugs.includes(s)),
        );
        const tries: Array<() => Promise<unknown>> = [
          () => api.posts(channel[elsewhere], { as: me }),
          () => api.post(channel[elsewhere], { as, body: 'x' }),
        ];
        if (theirs) tries.push(() => api.allowQuestion(theirs.event!.question!.id, { as }));
        for (const t of tries)
          await expect(sure(t), why).rejects.toMatchObject({
            status: expect.toBeOneOf([403, 404]),
          });
      } else await decide(seat, r);
    };

    /** Everybody at once, while all computers work. */
    const round = async (n: number, meanwhile: () => Promise<unknown> = async () => {}) => {
      let going = true;
      const computers = bots.map(async (b) => {
        while (going) {
          await works(b);
          await wait(50);
        }
      });
      await Promise.all([
        ...seats.map(async (seat) => {
          const r = random('person', seat.place, n);
          for (const _ of range(8)) await step(seat, r);
        }),
        meanwhile(),
      ]);
      going = false;
      await Promise.all(computers);
    };

    await Promise.all(
      bots.map(async (bot) => {
        const text = `Chat ${bot.n} ${mark(bot.slug)}`;
        const { api, as } = bot.seat;
        const { chat } = await api.startChat({ as, project: bot.slug, text, agentId: bot.id });
        said.set(chat.id, 1);
        chats.push({ id: chat.id, bot });
      }),
    );
    chats.sort((a, b) => a.bot.n - b.bot.n);

    // --- reviews and pull requests beside it. GitHub is a stand-in.
    const pairs = PROJECTS.flatMap((slug) => {
      const [a, ...more] = bots.filter((b) => b.slug === slug);
      return more
        .filter((b) => b.seat.id !== a!.seat.id)
        .slice(0, 4)
        .map((b) => [b, a!] as const);
    });
    const reviews = () =>
      Promise.all(
        pairs.map(async ([by, reviewer], i) => {
          const review = await by.api.createReview({
            ...{ project: by.slug, as: { kind: 'agent', id: by.id }, requirements: 'Hidden' },
            reviewer: { kind: 'agent', id: reviewer.id },
          });
          if (i % 2)
            await reviewer.api.submitReviewResult(review.id, {
              ...{ as: { kind: 'agent', id: reviewer.id }, verdict: 'approve', summary: 'Hidden' },
            });
        }),
      );
    const pulls = (state: 'open' | 'merged', app = w.s.app) =>
      Promise.all(
        chats.slice(0, 12).map(async ({ id, bot }) => {
          const url = `https://github.com/a/${bot.slug}/pull/${bot.n + 1}`;
          for (const _ of [1, 2])
            savePullRequest(app.ctx, id, 'any', { number: bot.n + 1, url, state }, 'c'.repeat(40));
        }),
      );
    await round(0, () => Promise.all([reviews(), pulls('open')]));

    // --- the server stops and starts again on the same database, while everybody goes on
    let app = w.s.app;
    const restart = async () => {
      const { port } = app.server.address() as AddressInfo;
      await app.close();
      await wait(60);
      app = createApp({
        ...{ dbPath: w.s.dbPath, dataMode: 'live', allowedOrigins: [] },
        ...{ auth: 'required', managedRuns: 'on', now: () => new Date(w.now()) },
      });
      await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', r));
    };
    w.s.close = () => app.close();
    await round(1, async () => {
      for (const _ of range(3)) {
        await wait(250);
        await restart();
      }
    });
    expect(away, `${why}: nobody noticed the restarts`).toBeGreaterThan(0);
    await round(2, () => pulls('merged', app));

    // --- somebody asks without end
    const keen = seats[7]!;
    const others = chats.filter(
      (c) => keen.slugs.includes(c.bot.slug) && c.bot.seat.id !== keen.id,
    );
    await Promise.all(
      others.map(({ id, bot }) =>
        post(keen, bot.slug, 'And you?', { mentions: [{ chatId: id, agentId: bot.id }] }),
      ),
    );

    // --- the limits are over. What is allowed is answered; what waits may go on waiting.
    const calm = async () => {
      for (let quiet = 0; quiet < 2;)
        quiet = (await Promise.all(bots.map(works))).some(Boolean) ? 0 : quiet + 1;
    };
    await calm();
    w.advance((LIMIT_SECONDS + 60) * 1_000);
    await calm();

    // Most have read all there is. The one who writes last has nothing new by that.
    for (const slug of PROJECTS) {
      await Promise.all(
        inside(slug)
          .slice(0, -1)
          .map((s) => look(s, slug)),
      );
      await post(inside(slug)[0]!, slug, 'Good night');
      await look(inside(slug)[1]!, slug);
    }

    const { db } = app;
    const views = new Map(
      await Promise.all(seats.map(async (s) => [s.place, await everything(s)] as const)),
    );

    // --- what somebody sees, and does not
    for (const seat of seats) {
      const { list, channels } = views.get(seat.place)!;
      const about = `${why}, ${seat.place}`;
      expect(list.projects.map((p) => p.id).sort(), about).toEqual(
        seat.slugs.map((s) => ids[s]).sort(),
      );
      const text = JSON.stringify([
        list,
        channels.map((c) => c.all),
        await seat.api.questions(seat.me),
        await seat.api.listChats(),
      ]);
      const known = seats.filter(
        (s) =>
          s.workspace === seat.workspace &&
          (s.owner || s.slugs.some((x) => seat.slugs.includes(x))),
      );
      const hidden = [
        ...PROJECTS.filter((s) => !seat.slugs.includes(s)).flatMap((s) => [
          mark(s),
          ids[s],
          channel[s],
        ]),
        ...seats.filter((s) => !known.some((k) => k.id === s.id)).flatMap((s) => [s.name, s.id]),
      ];
      expect(
        hidden.filter((x) => text.includes(x)),
        about,
      ).toEqual([]);

      for (const c of channels) {
        const slug = slugs.get(c.projectId)!;
        // The same posts in the same order for everybody.
        const order = (v: typeof c) =>
          v.all.map((p) => [p.seq, p.id]).sort((a, b) => +a[0]! - +b[0]!);
        const first = views.get(inside(slug)[0]!.place)!.channels.find((x) => x.id === c.id)!;
        expect(order(c), about).toEqual(order(first));
        for (const some of [c.heads, ...c.threads.values()])
          expect(
            some.every((p, i) => !i || p.seq > some[i - 1]!.seq),
            about,
          ).toBe(true);
        // What is new, worked out from the posts alone.
        const mine = (p: ChannelPost) => p.author.kind === 'person' && p.author.id === seat.id;
        const loud = c.all.filter((p) => {
          if (p.deleted || mine(p) || seen.get(seat.place)!.has(p.id)) return false;
          const root = c.heads.find((h) => h.id === p.rootId);
          const before = root
            ? [root, ...c.threads.get(root.id)!].filter((x) => x.seq < p.seq)
            : [];
          const called = p.mentions?.some(
            (m) => 'personId' in m.mention && m.mention.personId === seat.id,
          );
          return called || before.some((x) => mine(x) && !x.deleted);
        });
        const waits = c.all.filter((p) => p.event?.waits);
        expect(c.forYou, `${about}: for you`).toBe(loud.length + waits.length);
        const upTo = read.get(`${seat.place} ${slug}`) ?? 0;
        const unread = c.heads.some(
          (p) => p.author.kind === 'person' && !p.deleted && !mine(p) && p.seq > upTo,
        );
        const next = [...loud, ...waits].sort((a, b) => a.seq - b.seq)[0]?.id;
        expect(c.next, `${about}: next for you`).toBe(next);
        expect(c.unread, `${about}: unread`).toBe(unread);
      }
    }

    // --- every post once, in one order
    const rows = db.all<{ seq: number; id: string; c: string; at: string }>(
      'SELECT seq, id, conversation_id AS c, created_at AS at FROM channel_posts ORDER BY rowid',
    );
    for (const c of Object.values(channel)) {
      const its = rows.filter((x) => x.c === c);
      expect(its.length, why).toBeGreaterThan(20);
      expect(
        its.every((x, i) => !i || (x.seq > its[i - 1]!.seq && x.at >= its[i - 1]!.at)),
        why,
      ).toBe(true);
    }
    const shown = PROJECTS.flatMap(
      (s) => views.get(inside(s)[0]!.place)!.channels.find((c) => c.id === channel[s])!.all,
    );
    for (const [key, { id, gone }] of sent) {
      const its = shown.filter(
        (p) => p.author.kind === 'person' && p.body.split(' ').includes(key),
      );
      expect(
        its.map((p) => p.id),
        `${why}, ${key}`,
      ).toEqual(gone ? [] : [id]);
    }
    expect(shown.filter((p) => p.author.kind === 'person').length, why).toBe(
      [...sent.values()].filter((x) => !x.gone).length,
    );
    const told = shown.filter((p) => p.event && p.event.type !== 'question');
    expect(told.filter((p) => p.event!.type === 'review').length, why).toBe(pairs.length);
    const merged = told.filter((p) => p.event!.type === 'pull_request');
    expect(
      merged.map((p) => p.event!.state),
      why,
    ).toEqual(range(12).map(() => 'merged'));
    expect(
      told.some((p) => p.event!.type === 'handoff'),
      why,
    ).toBe(true);

    // --- the questions
    interface Q {
      id: string;
      state: AgentQuestion['state'];
      project: string;
      workspace: string;
      asker: string;
      owner: string | null;
      post: string | null;
      chat: string | null;
      run: string | null;
      answer: string | null;
      reason: string | null;
    }
    const questions = db.all<Q & Record<string, string | null>>(
      `SELECT q.id, q.state, q.project_id AS project, p.workspace_id AS workspace, q.from_owner_id AS asker,
         q.to_owner_id AS owner, q.post_id AS post, q.from_chat_id AS chat, json_extract(q.doc, '$.runId') AS run,
         json_extract(q.doc, '$.answer') AS answer, json_extract(q.doc, '$.reason') AS reason
       FROM agent_questions q JOIN projects p ON p.id = q.project_id`,
    );
    const states = new Set(questions.map((q) => q.state));
    for (const s of ['answered', 'dismissed', 'waiting', 'not_sent'] as const)
      expect(states, why).toContain(s);
    expect(states, why).not.toContain('allowed');
    for (const q of questions.filter((x) => x.state === 'waiting')) {
      const seat = seats.find((s) => s.id === q.owner && s.workspace === q.workspace)!;
      const its = (await seat.api.questions(seat.me)).find((x) => x.id === q.id);
      expect(its?.can?.length, `${why}: nobody can decide ${JSON.stringify(q)}`).toBeGreaterThan(0);
    }
    const asked = (s: Seat) =>
      questions.filter(
        (q) =>
          q.asker === s.id &&
          q.workspace === s.workspace &&
          q.owner !== s.id &&
          q.state !== 'not_sent',
      ).length;
    for (const s of seats) expect(asked(s), `${why}, ${s.place}`).toBeLessThanOrEqual(20);
    expect(asked(keen), why).toBe(20);
    expect(
      questions.some((q) => q.reason?.startsWith('At most 20')),
      why,
    ).toBe(true);
    // Every answer stands once, in the thread of what was asked.
    for (const q of questions.filter((x) => x.state === 'answered' && x.asker !== x.owner)) {
      const its = shown.filter((p) => p.author.kind === 'ai' && p.body === q.answer);
      const head = shown.find((p) => p.event?.question?.id === q.id);
      expect(
        its.map((p) => p.rootId),
        `${why}, ${q.id}`,
      ).toEqual([head!.rootId ?? head!.id]);
    }

    // --- what ran, and for whom
    const runs = db.all<{
      id: string;
      key: string | null;
      agent: string;
      chat: string | null;
      question: string | null;
    }>(
      `SELECT id, idempotency_key AS key, agent_id AS agent, json_extract(doc, '$.chatId') AS chat,
         json_extract(doc, '$.question.id') AS question FROM runs`,
    );
    const answering = new Set(runs.filter((r) => r.question).map((r) => r.id));
    const asking = new Map<string, number>();
    for (const r of runs) {
      const bot = bots.find((b) => b.id === r.agent)!;
      const about = `${why}: ${JSON.stringify(r)}`;
      if (r.question) {
        const q = questions.find((x) => x.id === r.question)!;
        expect(q.owner, about).toBe(bot.seat.id);
        if (q.asker === q.owner) continue;
        if (bot.provider === 'codex') expect(clicked.has(q.id), about).toBe(true);
        const kind = [q.post ? 'person' : 'ai', q.workspace, q.owner, q.asker].join();
        expect(allowed.has(q.id) || always.has(kind), about).toBe(true);
        continue;
      }
      const chat = chats.find((c) => c.id === r.chat)!;
      expect(chat?.bot.seat.id, about).toBe(bot.seat.id);
      const [from, id] = r.key!.split(':');
      if (from === 'answer') {
        const q = questions.find((x) => x.id === id);
        expect([q?.chat, q?.state], about).toEqual([r.chat, 'answered']);
      } else if (!['handoff', 'instead', 'moved'].includes(from!))
        asking.set(chat.id, (asking.get(chat.id) ?? 0) + 1);
    }
    for (const [chat, n] of asking)
      expect(n, `${why}, ${chat}`).toBeLessThanOrEqual(said.get(chat)!);
    // The answers of AIs, with their @names, questions and messages, led to nothing.
    expect(
      questions.filter((q) => q.run && answering.has(q.run)),
      why,
    ).toEqual([]);
    expect(
      shown.filter((p) => p.author.kind === 'ai' && p.mentions),
      why,
    ).toEqual([]);
    for (const b of began.filter((x) => x.question && x.bot.provider === 'codex')) {
      const q = questions.find((x) => x.id === b.question)!;
      expect(q.asker === q.owner || clicked.has(q.id), `${why}: ChatGPT began ${b.run}`).toBe(true);
    }
    expect(
      db.all(`SELECT id FROM agent_questions WHERE json_extract(doc, '$.taken')`).length,
      why,
    ).toBeGreaterThan(0);
  }, 60_000);
});

describe('fifty people in one channel', () => {
  it('post at once, each post once however often it is sent, and all read the same quickly (E34, N3)', async () => {
    const w = await world();
    const fay = w.person('fay', { name: 'Fay', role: 'owner' });
    const people = range(50).map((n) => w.person(`p${n}`, { name: `Person ${n}` }));
    const shop = await w.project(fay, 'shop', ...people);
    const { id } = await w.auto(fay, shop.id);
    await Promise.all(people.map((p) => w.bot(p, 'shop')));
    const say = (p: (typeof people)[number], key: string, more: object = {}) =>
      p.api.post(id, { as: p.as, body: key, clientMessageId: key, ...more });

    const crowd = await Promise.all(
      people.flatMap((p, n) => range(12).map((i) => say(p, `once-${n}-${i % 4}`))),
    );
    expect(new Set(crowd.map((p) => p.id)).size).toBe(200);
    const orders = await Promise.all(
      people.map(async (p) => {
        const one = await p.api.posts(id, { as: p.me, limit: 100 });
        const two = await p.api.posts(id, { as: p.me, limit: 100, before: one.posts[0]!.seq });
        expect(two.more).toBe(false);
        return [...two.posts, ...one.posts].map((x) => [x.seq, x.body] as const);
      }),
    );
    const [first] = orders;
    expect(first!.map(([, body]) => body).sort()).toEqual(
      people.flatMap((_, n) => range(4).map((i) => `once-${n}-${i}`)).sort(),
    );
    expect(first!.every(([seq], i) => !i || seq > first![i - 1]![0])).toBe(true);
    for (const o of orders) expect(o).toEqual(first);

    // Up to 2,000, half of them in threads.
    const heads = crowd.slice(0, 5);
    await Promise.all(
      people.map(async (p, n) => {
        for (const i of range(36))
          await say(p, `more-${n}-${i}`, i % 2 ? { inReplyTo: pick(random(n, i), heads).id } : {});
      }),
    );
    expect(w.db.get('SELECT count(*) AS n FROM channel_posts')).toEqual({ n: 2_000 });
    const median = async (call: (p: (typeof people)[number]) => Promise<unknown>) => {
      const took: number[] = [];
      for (const p of people.slice(0, 15)) {
        const begun = performance.now();
        await call(p);
        took.push(performance.now() - begun);
      }
      return took.sort((a, b) => a - b)[7]!;
    };
    expect(await median((p) => p.api.channels(p.me)), 'channels, ms').toBeLessThan(150);
    expect(await median((p) => p.api.posts(id, { as: p.me })), 'posts, ms').toBeLessThan(150);
    const thread = heads[0]!.id;
    expect(await median((p) => p.api.thread(id, thread, { as: p.me })), 'thread, ms').toBeLessThan(
      150,
    );
  }, 60_000);
});

describe('an answer that names a chat of a project its AI cannot see', () => {
  it('arrives all the same, once, and that address is ignored', async () => {
    const w = await world();
    const fay = w.person('fay', { name: 'Fay', role: 'owner' });
    const sam = w.person('sam', { name: 'Sam' });
    const shop = await w.project(fay, 'shop', sam);
    await w.project(fay, 'api');
    const [hers, his] = [await w.bot(fay, 'api'), await w.bot(sam, 'shop')];
    const secret = await w.chat(fay, hers, 'api', 'Secret');
    const chat = await w.chat(sam, his, 'shop', 'Menu');
    const questions = [{ chatId: secret.id, text: 'Which soup?' }];
    const begun = [];
    for (const _ of range(4)) {
      begun.push(await w.answer(his, { ok: { reply: 'Tomato.', questions } }));
      w.advance(60_000); // longer than its worker may be silent
    }
    const run = w.db.get(`SELECT status FROM runs WHERE project_id = ?`, shop.id);
    const now = (await sam.api.getChat(chat.id)).chat.status.state;
    expect([run!.status, now, begun.filter(Boolean).length]).toEqual(['succeeded', 'done', 1]);
  });
});
