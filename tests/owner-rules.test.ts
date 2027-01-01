/**
 * The owner's rules of a project, and the week of each repository: the real server and workers.
 * Which makers' AIs are used is tried with simulated AIs; paths that wait for the owner and the
 * week's lines with real git against a stand-in for GitHub.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YcsClient } from '../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { type FakeGithub, signIn, startFakeGithub } from '../packages/backend/test/fake-github';
import { startServer } from '../packages/backend/test/helpers';
import { type ChannelWorld, channelWorld } from './channel-world';

type Step = NonNullable<ConstructorParameters<typeof SimulatedExecutor>[0]>[number];
const DAY = 24 * 3_600_000;

describe('which makers’ AIs a project uses', () => {
  let w: ChannelWorld | undefined;
  afterEach(async () => {
    await w?.close();
    w = undefined;
  });

  async function world() {
    w = await channelWorld();
    const fay = w.person('fay', { role: 'owner' });
    const max = w.person('max');
    const shop = await w.project(fay, 'shop', max);
    const claude = await w.bot(max, 'shop');
    const chatgpt = await w.bot(max, 'shop', { provider: 'codex', key: 'gpt', name: 'ChatGPT' });
    const { agent } = await max.api.register({
      agent: {
        ...{ agentKey: 'max:grok', provider: 'other', app: 'grok', displayName: 'Grok' },
        ...{ origin: 'test_client', capabilities: ['managed_runs'] },
      },
      developer: { handle: max.handle },
      session: { project: 'shop' },
    });
    const grok = { agent, as: { kind: 'agent' as const, id: agent.id }, api: max.agent(agent.id) };
    // Each one's computer is on.
    for (const b of [claude, chatgpt, grok]) await w.answer(b);
    return { w, fay, max, shop, claude, chatgpt, grok };
  }

  it('are set by the owner only, and read by whoever is in the project', async () => {
    const { w, fay, max } = await world();
    const rules = { blockedMakers: ['grok' as const], ownerPaths: ['billing/'] };
    await expect(max.api.setProjectRules('shop', { as: max.as, ...rules })).rejects.toMatchObject({
      status: 403,
    });
    expect(await max.api.projectRules('shop')).toEqual({ blockedMakers: [], ownerPaths: [] });
    const set = await fay.api.setProjectRules('shop', { as: fay.as, ...rules });
    expect(set).toMatchObject({ ...rules, setBy: { id: fay.id, name: 'fay' } });
    expect(await max.api.projectRules('shop')).toMatchObject(rules);
    // Somebody of another organization: to them there is no such project.
    const other = w.org('other');
    const eve = w.person('eve', { role: 'owner', workspaceId: other });
    await expect(eve.api.projectRules('shop')).rejects.toMatchObject({ status: 404 });
    await expect(eve.api.setProjectRules('shop', { as: eve.as, ...rules })).rejects.toMatchObject({
      status: 404,
    });
    // As somebody else, or as an AI: refused.
    await expect(max.api.setProjectRules('shop', { as: fay.as, ...rules })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('refuse a chat with an AI that is left out, and do not offer it', async () => {
    const { w, fay, max, shop, grok, claude, chatgpt } = await world();
    const here = async (id: string) =>
      (await max.api.chatOptions(max.me)).ais.find((a) => a.id === id)!.projectIds;
    expect(await here(grok.agent.id)).toContain(shop.id);
    await fay.api.setProjectRules('shop', { as: fay.as, blockedMakers: ['grok'] });
    expect(await here(grok.agent.id)).not.toContain(shop.id);
    expect(await here(claude.agent.id)).toContain(shop.id);
    const start = (agentId?: string) =>
      max.api.startChat({
        as: max.as,
        project: 'shop',
        text: 'Hello',
        ...(agentId && { agentId }),
      });
    await expect(start(grok.agent.id)).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('The owner does not allow Grok in this repository'),
    });
    // Left to the server, another one answers. In a chat that is there, Grok is refused as well.
    const { chat } = await start();
    expect(chat.status.agentId).not.toBe(grok.agent.id);
    for (const b of [claude, chatgpt]) await w.answer(b, { ok: { reply: 'Hello.' } });
    await expect(
      max.api.sendToChat(chat.id, { as: max.as, text: 'And now?', agentId: grok.agent.id }),
    ).rejects.toMatchObject({ status: 403 });
    // Allowed again, it answers.
    await fay.api.setProjectRules('shop', { as: fay.as, blockedMakers: [] });
    expect((await start(grok.agent.id)).chat.status.agentId).toBe(grok.agent.id);
  });

  it('say so when the rules leave a person no AI at all', async () => {
    const { fay, max } = await world();
    await fay.api.setProjectRules('shop', {
      as: fay.as,
      blockedMakers: ['grok', 'claude', 'chatgpt'],
    });
    await expect(
      max.api.startChat({ as: max.as, project: 'shop', text: 'Hello' }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/The owner does not allow .+ in this repository/),
    });
  });

  it('the week is the owner’s: not a member’s, and nothing of it for another organization', async () => {
    const { w, fay, max, shop } = await world();
    expect((await fay.api.teamWeek()).repositories.map((r) => r.projectId)).toEqual([shop.id]);
    await expect(max.api.teamWeek()).rejects.toMatchObject({ status: 403 });
    await expect(max.api.ownerLooks()).rejects.toMatchObject({ status: 403 });
    const eve = w.person('eve', { role: 'owner', workspaceId: w.org('other') });
    expect((await eve.api.teamWeek()).repositories).toEqual([]);
    expect(await eve.api.ownerLooks()).toEqual([]);
    // One of max's AIs is no owner either.
    const { claude } = { claude: await w.bot(max, 'shop', { key: 'second' }) };
    await expect(claude.api.teamWeek()).rejects.toMatchObject({ status: 403 });
  });

  it('are skipped when another AI takes over at a limit', async () => {
    const { w, fay, max, claude, chatgpt, grok } = await world();
    const limit = { error: 'usage_limit' as const, retryAfterSeconds: 7200 };
    const now = async (id: string) => (await max.api.getChat(id)).chat.status;
    // Without a rule Grok may be the one that goes on.
    await fay.api.setProjectRules('shop', { as: fay.as, blockedMakers: ['chatgpt'] });
    const one = await w.chat(max, claude, 'shop', 'First');
    await w.answer(claude, limit);
    expect((await now(one.id)).agentId).toBe(grok.agent.id);
    await w.answer(grok, { ok: { reply: 'Done.' } });

    // Claude has room again; now Grok is left out, and only ChatGPT goes on.
    w.advance(3 * 3_600_000);
    await fay.api.setProjectRules('shop', { as: fay.as, blockedMakers: ['grok'] });
    const two = await w.chat(max, claude, 'shop', 'Second');
    await w.answer(claude, limit);
    expect((await now(two.id)).agentId).toBe(chatgpt.agent.id);
    await w.answer(chatgpt, { ok: { reply: 'Done.' } });

    // Both others left out: it waits for Claude rather than going to either.
    w.advance(3 * 3_600_000);
    await fay.api.setProjectRules('shop', { as: fay.as, blockedMakers: ['grok', 'chatgpt'] });
    const three = await w.chat(max, claude, 'shop', 'Third');
    await w.answer(claude, limit);
    expect(await now(three.id)).toMatchObject({ state: 'limited', agentId: claude.agent.id });
    // A worker of one that is left out finds nothing to take.
    expect(await w.answer(grok)).toBeUndefined();
    expect(await w.answer(chatgpt)).toBeUndefined();
    expect((await now(three.id)).agentId).toBe(claude.agent.id);
  });
});

describe('with a repository on GitHub', () => {
  let gh: FakeGithub;
  let s: Awaited<ReturnType<typeof startServer>>;
  let dir: string;
  let clock = 0;

  afterEach(async () => {
    setRepoAllowlistFile(null);
    await s.close();
    await gh.close();
    s.cleanup();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const g = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (path: string, content: string): Step => ({
    ok: { reply: 'Done.', writeFile: { path, content } },
  });

  /** Adam owns the organization; Maya can push and is a member. Each has one AI on a computer. */
  async function world() {
    clock = 0;
    for (const m of ['warn', 'error', 'log'] as const) vi.spyOn(console, m).mockReturnValue();
    dir = mkdtempSync(join(tmpdir(), 'ycs-owner-'));
    gh = await startFakeGithub();
    s = await startServer(undefined, () => new Date(Date.now() + clock), {
      ...gh.options(),
      managedRuns: 'on',
    });
    const repo = gh.repo('acme/shop', { adam: 'admin', maya: 'push' });
    gh.serve(repo, join(dir, 'github.git'));
    const seed = join(dir, 'seed');
    execFileSync('git', ['init', '-q', '-b', 'main', seed]);
    const who = (cwd: string) => {
      g(cwd, 'config', 'user.name', 'Test Owner');
      g(cwd, 'config', 'user.email', 'owner@example.test');
    };
    who(seed);
    writeFileSync(join(seed, 'a.txt'), 'one\n');
    g(seed, 'add', '-A');
    g(seed, 'commit', '-q', '-m', 'initial');
    g(seed, 'push', '-q', repo.dir!, 'main');

    const base = s.url.replace(/\/v1$/, '');
    const first = await signIn(base, 'adam');
    const setup = new YcsClient({ baseUrl: s.url, token: first.setupToken! });
    const { token } = await setup.connectRepo({ repoId: repo.id });
    const project = (await new YcsClient({ baseUrl: s.url, token: token! }).listProjects())[0]!;

    const person = async (token: string) => {
      const api = new YcsClient({ baseUrl: s.url, token });
      const developer = (await api.me()).developer!;
      const as = { kind: 'human' as const, id: developer.id };
      const name = developer.handle;
      const clone = join(dir, name);
      execFileSync('git', ['clone', '-q', repo.dir!, clone], { stdio: 'ignore' });
      who(clone);
      g(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop.git');
      const r = await api.register({
        agent: {
          ...{ agentKey: `${name}-ai`, provider: 'claude-code', displayName: 'Claude' },
          ...{ origin: 'test_client', capabilities: ['managed_runs'] },
        },
        developer: { handle: developer.handle, displayName: developer.displayName },
        session: { project: project.id, repository: 'shop', providerSessionRef: name },
      } as Parameters<typeof api.register>[0]);
      const work = async (...steps: Step[]) => {
        const list = join(dir, `${name}.json`);
        setRepoAllowlistFile(list);
        if (!existsSync(list))
          await allowRepository('shop', clone, { baseBranch: 'main', tests: {} });
        const executor = new SimulatedExecutor(steps);
        await runWorker({
          client: new YcsClient({ baseUrl: s.url, token: r.credential?.token ?? token }),
          ...{ agentId: r.agent.id, workerId: name, executor },
          ...{ workRoot: join(dir, `${name}-runs`), worktreeRoot: join(dir, `${name}-trees`) },
          ...{ leaseSeconds: 60, exitWhenIdle: true, log: () => {} },
        });
        return executor;
      };
      /** A chat of theirs whose AI changed this file, with the changes on GitHub. */
      const changes = async (text: string, path: string) => {
        const { chat } = await api.startChat({
          ...{ as, project: project.id, text, repository: 'shop', agentId: r.agent.id },
        });
        await work(write(path, `${text}\n`));
        return chat;
      };
      const botToken = r.credential?.token ?? token;
      return { api, as, id: developer.id, ai: r.agent.id, work, changes, botToken };
    };
    const adam = await person(token!);
    const maya = await person((await signIn(base, 'maya')).token!);
    return { repo, project: project.id, adam, maya };
  }

  it('a change on a path of the owner waits for their yes before a pull request', async () => {
    const { repo, project, adam, maya } = await world();
    await adam.api.setProjectRules(project, { as: adam.as, ownerPaths: ['billing/', 'LICENSE'] });

    // Elsewhere in the repository nothing waits.
    const free = await maya.changes('Add b', 'b.txt');
    expect((await maya.api.getChat(free.id)).ownerLook).toBeUndefined();
    expect(await adam.api.ownerLooks()).toEqual([]);
    await maya.api.openPullRequest(free.id, { as: maya.as });
    expect(repo.pulls).toHaveLength(1);

    const chat = await maya.changes('Change the price', 'src/billing/price.txt');
    const detail = await maya.api.getChat(chat.id);
    expect(detail.branch).toMatchObject({ state: 'pushed', canOpen: true });
    expect(detail.ownerLook).toEqual({ paths: ['src/billing/price.txt'], state: 'waiting' });
    // The owner has a row for it, and nobody else reads that list.
    expect(await adam.api.ownerLooks()).toEqual([
      {
        ...{ chatId: chat.id, projectId: project, title: 'Change the price', ownerName: 'maya' },
        paths: ['src/billing/price.txt'],
      },
    ]);
    await expect(maya.api.ownerLooks()).rejects.toMatchObject({ status: 403 });
    await expect(maya.api.openPullRequest(chat.id, { as: maya.as })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('waits for the owner’s yes'),
    });
    expect(repo.pulls).toHaveLength(1);

    // Its person cannot say yes for the owner, under no name.
    await expect(maya.api.approveOwnerLook(chat.id, { as: maya.as })).rejects.toMatchObject({
      status: 403,
    });
    await expect(maya.api.approveOwnerLook(chat.id, { as: adam.as })).rejects.toMatchObject({
      status: 403,
    });
    expect((await maya.api.getChat(chat.id)).ownerLook!.state).toBe('waiting');

    const yes = await adam.api.approveOwnerLook(chat.id, { as: adam.as });
    expect(yes).toMatchObject({ state: 'approved', by: 'adam', paths: ['src/billing/price.txt'] });
    expect(
      s.app.db.all<{ by_id: string }>('SELECT by_id FROM owner_looks WHERE chat_id = ?', chat.id),
    ).toEqual([{ by_id: adam.id }]);
    expect(await adam.api.ownerLooks()).toEqual([]);
    await maya.api.openPullRequest(chat.id, { as: maya.as });
    expect(repo.pulls).toHaveLength(2);

    // What is changed there afterwards waits again: the yes was for what was there.
    await maya.api.sendToChat(chat.id, { as: maya.as, text: 'And the licence' });
    await maya.work(write('LICENSE', 'mine\n'));
    expect((await maya.api.getChat(chat.id)).ownerLook).toEqual({
      paths: ['LICENSE', 'src/billing/price.txt'],
      state: 'waiting',
    });
    expect(await adam.api.ownerLooks()).toHaveLength(1);

    // The owner's own chat waits for nobody.
    const own = await adam.changes('Fix the price', 'billing/fix.txt');
    expect((await adam.api.getChat(own.id)).ownerLook).toBeUndefined();
    await adam.api.openPullRequest(own.id, { as: adam.as });
    expect(repo.pulls).toHaveLength(3);
    await expect(adam.api.approveOwnerLook(own.id, { as: adam.as })).rejects.toMatchObject({
      status: 409,
    });
  }, 60_000);

  it('with the pull request open, later changes on the owner’s path stay off its branch until the yes', async () => {
    const { repo, project, adam, maya } = await world();
    await adam.api.setProjectRules(project, { as: adam.as, ownerPaths: ['billing/'] });
    const files = (ref: string) =>
      g(repo.dir!, 'ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean);

    // A pull request for changes that wait for nobody.
    const chat = await maya.changes('Add b', 'b.txt');
    const branch = (await maya.api.getChat(chat.id)).branch!.name;
    await maya.api.openPullRequest(chat.id, { as: maya.as });
    expect(repo.pulls).toHaveLength(1);
    expect(files(branch)).toEqual(['a.txt', 'b.txt']);

    // Then its AI changes a path of the owner's. That is not added to the open pull request.
    await maya.api.sendToChat(chat.id, { as: maya.as, text: 'And the price' });
    await maya.work(write('billing/price.txt', 'nine\n'));
    const held = await maya.api.getChat(chat.id);
    expect(held.ownerLook).toEqual({ paths: ['billing/price.txt'], state: 'waiting' });
    expect(held.branch).toMatchObject({ name: branch, state: 'waiting', canOpen: false });
    expect(held.branch).not.toHaveProperty('problem');
    expect(files(branch)).toEqual(['a.txt', 'b.txt']);
    // Its worker asks as often as it likes: it is handed nothing, and a token is refused in words.
    await maya.work();
    await maya.work();
    expect(files(branch)).toEqual(['a.txt', 'b.txt']);
    const [row] = s.app.db.all<{ run_id: string; tries: number; state: string }>(
      "SELECT run_id, tries, state FROM run_pushes WHERE chat_id = ? AND state = 'waiting'",
      chat.id,
    );
    expect(row).toMatchObject({ tries: 0, state: 'waiting' });
    const bot = new YcsClient({ baseUrl: s.url, token: maya.botToken });
    await expect(
      bot.pushToken(row!.run_id, { as: { kind: 'agent', id: maya.ai }, purpose: 'push' }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('wait for the owner’s yes'),
    });
    // "Push again" by its person changes nothing of that.
    await maya.api.pushChat(chat.id, { as: maya.as });
    await maya.work();
    expect(files(branch)).toEqual(['a.txt', 'b.txt']);
    expect((await maya.api.getChat(chat.id)).branch).toMatchObject({ state: 'waiting' });
    expect(await adam.api.ownerLooks()).toHaveLength(1);

    // The owner says yes to these changes: they were kept, and go out by themselves.
    await adam.api.approveOwnerLook(chat.id, { as: adam.as });
    await maya.work();
    expect(files(branch)).toEqual(['a.txt', 'b.txt', 'billing/price.txt']);
    const after = await maya.api.getChat(chat.id);
    expect(after.branch).toMatchObject({ name: branch, state: 'pushed' });
    expect(after.ownerLook).toMatchObject({ state: 'approved', by: 'adam' });
    expect(repo.pulls).toHaveLength(1);

    // A yes is for what was there: the next change there waits again, elsewhere does too while
    // the chat's changes as a whole have no yes.
    await maya.api.sendToChat(chat.id, { as: maya.as, text: 'Ten' });
    await maya.work(write('billing/price.txt', 'ten\n'));
    expect(g(repo.dir!, 'show', `${branch}:billing/price.txt`)).toBe('nine');
    await adam.api.approveOwnerLook(chat.id, { as: adam.as });
    await maya.work();
    expect(g(repo.dir!, 'show', `${branch}:billing/price.txt`)).toBe('ten');
  }, 60_000);

  it('the week names what was merged, what is stuck and who waits on whom, for the owner only', async () => {
    const { repo, project, adam, maya } = await world();
    const base = s.url.replace(/\/v1$/, '');
    await adam.api.setProjectRules(project, { as: adam.as, ownerPaths: ['billing/'] });

    // Merged, and open for too long.
    const merged = await maya.changes('Add b', 'b.txt');
    await maya.api.openPullRequest(merged.id, { as: maya.as });
    const stuck = await maya.changes('Add c', 'c.txt');
    await maya.api.openPullRequest(stuck.id, { as: maya.as });
    // Changes that never reached GitHub: she may not push any more when they are made.
    clock += 2 * 3_600_000;
    repo.pulls[0]!.state = 'merged';
    await maya.api.refreshPullRequest(merged.id);

    // Waits for the owner.
    const price = await maya.changes('Change the price', 'billing/price.txt');
    // A handover that nobody took, and a question between AIs without an answer.
    await maya.api.handOverChat(stuck.id, { as: maya.as, to: adam.id, note: 'Yours now' });
    const his = await adam.changes('Move the port', 'port.txt');
    const asking = await maya.api.startChat({
      ...{ as: maya.as, project, text: 'Set up the proxy', repository: 'shop', agentId: maya.ai },
    });
    await maya.work({
      ok: { reply: 'I wait.', questions: [{ chatId: his.id, text: 'Which port?' }] },
    });

    // Her AI is signed out: that chat waits for her.
    const out = await maya.api.startChat({
      ...{ as: maya.as, project, text: 'Tidy up', repository: 'shop', agentId: maya.ai },
    });
    await maya.work({ error: 'auth', message: 'not logged in' });
    expect((await maya.api.getChat(out.chat.id)).chat.status.state).toBe('unavailable');

    // Changes on one computer only: the push is refused, and nobody writes for days.
    const local = await adam.api.startChat({
      ...{ as: adam.as, project, text: 'Try it', repository: 'shop', agentId: adam.ai },
    });
    gh.install(repo.owner).rights = { metadata: 'read' };
    await adam.work(write('try.txt', 'x\n'));
    expect((await adam.api.getChat(local.chat.id)).branch!.state).toBe('failed');

    // A sign-in lasts half a day; these people stay signed in while days go by.
    s.app.db.run('UPDATE credentials SET expires_at = NULL');
    clock += 4 * DAY;
    const week = await adam.api.teamWeek();
    expect(week.repositories).toHaveLength(1);
    const r = week.repositories[0]!;
    expect(r).toMatchObject({ projectId: project });
    expect(r.merged).toEqual([
      {
        ...{ chatId: merged.id, title: 'Add b', person: 'maya', ai: 'Claude' },
        ...{ number: repo.pulls[0]!.number, url: expect.stringContaining('/pull/') },
        at: expect.any(String),
      },
    ]);
    expect(r.openLong).toMatchObject([{ chatId: stuck.id, person: 'maya', ai: 'Claude' }]);
    expect(r.waiting.map((x) => [x.chatId, x.why, x.on]).sort()).toEqual(
      [
        [price.id, 'owner', 'the owner'],
        [out.chat.id, 'sign_in', 'maya'],
      ].sort(),
    );
    expect(r.handovers).toMatchObject([
      { chatId: stuck.id, title: 'Add c', from: 'maya', to: 'adam' },
    ]);
    expect(r.questions).toMatchObject([{ chatId: asking.chat.id, from: 'maya', to: 'adam' }]);
    expect(r.local).toMatchObject([{ chatId: local.chat.id, title: 'Try it', person: 'adam' }]);
    // Of the repository as a whole: nobody is counted or ranked.
    expect(r.fourWeeks).toEqual({ opened: 2, merged: 1, medianHoursToMerge: 2 });
    expect(JSON.stringify(r.fourWeeks)).not.toMatch(/maya|adam/);

    // A week later the merged one is no news, and it still counts for the four weeks.
    clock += 5 * DAY;
    const later = (await adam.api.teamWeek()).repositories[0]!;
    expect(later.merged).toEqual([]);
    expect(later.fourWeeks).toMatchObject({ opened: 2, merged: 1 });

    // Only the owner: a member is refused, and so is whoever is not signed in.
    await expect(maya.api.teamWeek()).rejects.toMatchObject({ status: 403 });
    const nobody = await fetch(`${base}/v1/team/week`);
    expect(nobody.status).toBe(401);
  }, 90_000);
});
