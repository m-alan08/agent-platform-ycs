/**
 * A chat's work handed to a teammate, with real AIs: does the teammate's AI fetch the branch and go on
 * from it, as its first message asks? Two people, each with a computer of their own (a clone and a
 * worker), one practice repository, and a stand-in for GitHub with a real git server. Everything is
 * thrown away at the end. It uses the plan of whoever runs it, so only an AI that this person agreed
 * to (`ycs add`) takes part, and only a person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-handover.ts [claude|codex]
 *
 * What is looked at: the taker's branch on GitHub holds the giver's commit and the giver's function,
 * and what was left to do.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signIn, startFakeGithub } from '../packages/backend/test/fake-github';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  allowRepository,
  hasConsent,
  runWorker,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { make } from './practice-repo.mjs';

const KINDS = {
  claude: { provider: 'claude-code', make: () => new ClaudeHeadlessExecutor({ model: 'sonnet' }) },
  codex: { provider: 'codex', make: () => new CodexExecExecutor() },
} as const;
const kind = (process.argv[2] ?? 'claude') as keyof typeof KINDS;
if (!KINDS[kind] || !hasConsent(kind)) {
  console.log(`without ${kind}: ycs add ${kind}`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'ycs-handover-'));
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gh = await startFakeGithub();
const s = await startServer(join(work, 'team.sqlite'), undefined, {
  ...gh.options(),
  managedRuns: 'on',
});
const stop = new AbortController();
const workers: Array<Promise<unknown>> = [];
let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};

try {
  const repo = gh.repo('acme/shop', { ann: 'admin' });
  gh.serve(repo, join(work, 'github.git'));
  const seed = join(work, 'seed');
  make(seed);
  g(seed, 'push', '-q', repo.dir!, 'HEAD:refs/heads/main');

  const server = s.url.replace(/\/v1$/, '');
  const first = await signIn(server, 'ann');
  const { token } = await new YcsClient({ baseUrl: s.url, token: first.setupToken! }).connectRepo({
    repoId: repo.id,
  });
  gh.allow(repo, 'bob', 'push');
  const second = await signIn(server, 'bob');

  const person = async (name: string, key: string) => {
    const api = new YcsClient({ baseUrl: s.url, token: key });
    const developer = (await api.me()).developer!;
    const [project] = await api.listProjects();
    // Their own clone, with GitHub as its origin: what `git fetch origin` reaches.
    const clone = join(work, `${name}-clone`);
    execFileSync('git', ['clone', '-q', repo.dir!, clone], { stdio: 'ignore' });
    g(clone, 'config', 'user.name', name);
    g(clone, 'config', 'user.email', `${name}@example.test`);
    const r = await api.register({
      agent: {
        ...{ agentKey: `${name}:${kind}`, displayName: `${name}-${kind}`, origin: 'test_client' },
        ...{ provider: KINDS[kind].provider, capabilities: ['managed_runs'] },
      },
      developer: { handle: developer.handle, displayName: developer.displayName },
      session: { project: project!.id, repository: 'shop' },
    } as Parameters<typeof api.register>[0]);
    return { name, api, clone, project: project!.id, agent: r.agent.id, bot: r.credential!.token };
  };
  const ann = await person('ann', token!);
  const bob = await person('bob', second.token!);
  const as = async (p: typeof ann) => ({
    kind: 'human' as const,
    id: (await p.api.me()).developer!.id,
  });

  // One list of repositories for this process: each computer is started with its own clone in it,
  // one after the other, as two Macs would have it.
  const computer = async (p: typeof ann) => {
    setRepoAllowlistFile(join(work, `${p.name}-repositories.json`));
    await allowRepository('shop', p.clone, { baseBranch: 'main', tests: {} });
    const ac = new AbortController();
    stop.signal.addEventListener('abort', () => ac.abort());
    const done = runWorker({
      client: new YcsClient({ baseUrl: s.url, token: p.bot }),
      ...{ agentId: p.agent, workerId: p.name, executor: KINDS[kind].make(), signal: ac.signal },
      workRoot: join(work, `${p.name}-runs`),
      worktreeRoot: join(work, `${p.name}-trees`),
      log: (l) => /error|failed|limit|push/i.test(l) && console.log(`     [${p.name}] ${l}`),
    });
    workers.push(done);
    return { off: () => (ac.abort(), done) };
  };

  const answered = async (p: typeof ann, chatId: string) => {
    const from = Date.now();
    for (const end = from + 600_000; Date.now() < end;) {
      const d = await p.api.getChat(chatId);
      const { state, reason } = d.chat.status;
      if (['failed', 'unavailable', 'limited'].includes(state))
        throw new Error(`${p.name}: ${state} ${reason ?? ''}`);
      const last = d.entries.filter((e) => e.type === 'answer' && !e.unfinished).at(-1);
      if (last?.type === 'answer' && state === 'done' && d.branch?.state === 'pushed') {
        console.log(`  ${p.name}'s AI answered after ${((Date.now() - from) / 1000).toFixed(0)} s`);
        console.log(`  > ${last.text.replace(/\s+/g, ' ').slice(0, 500)}`);
        return { text: last.text, branch: d.branch.name };
      }
      if (last?.type === 'answer' && state === 'done' && Date.now() - from > 60_000 && !d.branch)
        throw new Error(`${p.name}: answered, and nothing was pushed`);
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`${p.name} waited too long`);
  };

  console.log(`\n1. Ann's ${kind} does half of the work`);
  const hers = await computer(ann);
  const { chat } = await ann.api.startChat({
    ...{ as: await as(ann), project: ann.project, repository: 'shop', agentId: ann.agent },
    text: 'In src/price.js add and export a function discountOf(cart, percent): the price of the cart after that percentage is taken off, rounded to two decimals. Only that function. Do not write tests and do not change anything else.',
  });
  const one = await answered(ann, chat.id);
  const annTip = g(repo.dir!, 'rev-parse', one.branch);
  check(
    /discountOf/.test(g(repo.dir!, 'show', `${one.branch}:src/price.js`)),
    `her branch on GitHub has the function (${one.branch})`,
  );
  // Her computer is off from here on: nothing of hers is on his but what GitHub has.
  await hers.off();

  console.log('\n2. Ann hands it over, Bob takes it');
  const given = await ann.api.handOverChat(chat.id, {
    ...{ as: await as(ann), to: (await as(bob)).id },
    note: 'The function is done. Left to do: a test file test/price.test.js for discountOf, with node:test.',
  });
  check(given.branch === one.branch, 'the handover names her branch');
  await computer(bob);
  const taken = await bob.api.takeHandover(given.id, { as: await as(bob) });
  const two = await answered(bob, taken.chatId!);

  console.log('\n3. What Bob’s branch on GitHub holds');
  const files = g(repo.dir!, 'ls-tree', '-r', '--name-only', two.branch).split('\n');
  const isIn = (() => {
    try {
      g(repo.dir!, 'merge-base', '--is-ancestor', annTip, two.branch);
      return true;
    } catch {
      return false;
    }
  })();
  check(two.branch !== one.branch, `it is a branch of his own (${two.branch})`);
  check(isIn, 'her commit is in it: his AI went on from her branch');
  check(
    /discountOf/.test(g(repo.dir!, 'show', `${two.branch}:src/price.js`)),
    'her function is in it',
  );
  check(
    files.some((f) => /price\.test\.(m?js)$/.test(f)),
    `what was left is done (${files.filter((f) => /test/.test(f)).join(' ') || 'no test file'})`,
  );
  console.log(`  commits on his branch since main:`);
  console.log(
    g(repo.dir!, 'log', '--format=    %h %an: %s', `main..${two.branch}`) || '    (none)',
  );
  const denied = await bob.api.getChat(chat.id).then(
    () => false,
    () => true,
  );
  check(denied, 'Bob cannot read Ann’s chat');
} catch (e) {
  failed++;
  console.log(`NOT DONE ${(e as Error).message}`);
}

console.log(`\n${failed} not as expected`);
stop.abort();
await Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, 8_000))]);
setRepoAllowlistFile(null);
await s.close();
await gh.close();
rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
