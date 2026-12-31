/**
 * Two people and their real AIs in one practice repository, round by round (scripts/practice-repo.mjs):
 * what do the AIs write, and does the clash check find what there is to find? Server, database and
 * repository are thrown away at the end. It uses the plans of whoever runs it, so only AIs that this
 * person agreed to (`ycs add`) take part, and only a person starts it:
 *
 *   node_modules/.bin/tsx scripts/live-overlap.ts [claude,codex] [round,round] [go_on|leave|split]
 *
 * The last one is what the person says when an AI waits because the other one changed the same lines.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  allowRepository,
  clashLine,
  clashesBetween,
  hasConsent,
  runWorker,
  setConsentFile,
  setRepoAllowlistFile,
} from '../packages/client/src/runtime';
import { OverlapChoice, newId } from '../packages/protocol/src/index';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src/index';
import { ROUNDS, make } from './practice-repo.mjs';

// The Agentycs app keeps what its person agreed to in a file of its own.
if (process.env.YCS_LIVE_CONSENT) setConsentFile(process.env.YCS_LIVE_CONSENT);
const KINDS = {
  claude: { provider: 'claude-code', make: () => new ClaudeHeadlessExecutor({ model: 'sonnet' }) },
  codex: { provider: 'codex', make: () => new CodexExecExecutor() },
} as const;
type Kind = keyof typeof KINDS;
const [first, second = first] = (process.argv[2] ?? 'claude').split(',') as Kind[];
for (const ai of [first!, second!])
  if (!KINDS[ai] || !hasConsent(ai)) {
    console.log(`without ${ai}: ycs add ${ai}`);
    process.exit(1);
  }
const only = process.argv[3]?.split(',').filter(Boolean);
const choice = OverlapChoice.parse(process.argv[4] ?? 'leave');

const work = mkdtempSync(join(tmpdir(), 'ycs-overlap-'));
const s = await startServer(join(work, 'team.sqlite'), undefined, {
  auth: 'required',
  managedRuns: 'on',
});
const db = s.app.db;
const now = new Date().toISOString();
const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
const stop = new AbortController();
const repo = join(work, 'repo');
make(repo);
setRepoAllowlistFile(join(work, 'repositories.json'));
await allowRepository('corner-shop', repo, { baseBranch: 'main', tests: {} });

const person = (handle: string, role: 'owner' | 'member') => {
  const id = newId('developer');
  db.run(
    'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
    ...[id, handle],
    JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
  );
  addMember(db, ws.id, id, role, now);
  const api = (agentId?: string) =>
    new YcsClient({
      baseUrl: s.url,
      token: issueCredential(db, {
        ...{ kind: agentId ? 'agent' : 'human', workspaceId: ws.id, developerId: id },
        ...(agentId ? { agentId } : {}),
        ...{ label: 'live test', nowIso: now },
      }).token,
    });
  return { id, handle, as: { kind: 'human' as const, id }, api: api(), agent: api };
};
const [ann, bob] = [person('ann', 'owner'), person('bob', 'member')];
const { project } = await ann.api.createProject({
  ...{ slug: 'shop', name: 'Shop', repositories: [{ name: 'corner-shop' }] },
});
db.run(
  'INSERT INTO project_access (project_id, developer_id, created_at) VALUES (?, ?, ?)',
  ...[project.id, bob.id, now],
);
const workers: Array<Promise<unknown>> = [];
const bot = async (x: typeof ann, ai: Kind) => {
  const { make: executor, provider } = KINDS[ai];
  const name = `${x.handle}-${ai}`;
  const { agent } = await x.api.register({
    agent: {
      ...{ agentKey: `${x.handle}:${ai}`, displayName: name, origin: 'test_client', provider },
      capabilities: ['managed_runs'],
    },
    developer: { handle: x.handle },
    session: { project: 'shop', repository: 'corner-shop' },
  });
  workers.push(
    runWorker({
      ...{ client: x.agent(agent.id), agentId: agent.id, workerId: name, executor: executor() },
      ...{ signal: stop.signal, workRoot: join(work, `runs-${name}`) },
      worktreeRoot: join(work, `trees-${name}`),
      log: (l) => /error|failed|limit/i.test(l) && console.log(`     [${name}] ${l}`),
    }),
  );
  return agent.id;
};
const people = [
  { x: ann, ai: await bot(ann, first!) },
  { x: bob, ai: await bot(bob, second!) },
];

const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
const ask = async (n: number, text: string) => {
  const { x, ai } = people[n]!;
  const from = Date.now();
  const { chat } = await x.api.startChat({
    ...{ as: x.as, project: 'shop', repository: 'corner-shop', agentId: ai, text },
  });
  let warned = false;
  let waited = false;
  for (const end = Date.now() + 240_000; Date.now() < end;) {
    const d = await x.api.getChat(chat.id);
    const after = () => `${((Date.now() - from) / 1000).toFixed(0)} s`;
    const seen = d.overlaps?.find((o) => o.files.length);
    if (seen && !warned)
      console.log(`  ${x.handle} warned after ${after()}: ${seen.files.join(' ')}`);
    warned ||= !!seen;
    if (d.pause) {
      console.log(`  ${x.handle} waits after ${after()}: ${d.pause.files.join(' ')}; ${choice}`);
      await x.api.answerOverlap(chat.id, { as: x.as, choice });
      waited = true;
    }
    const { state, reason } = d.chat.status;
    if (['failed', 'unavailable', 'limited'].includes(state))
      throw new Error(`${x.handle}: ${state} ${reason ?? ''}`);
    const last = d.entries.filter((e) => e.type === 'answer' && !e.unfinished).at(-1);
    if (last?.type === 'answer')
      return { last, branch: last.changes?.branch, ms: Date.now() - from, waited };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${x.handle} waited too long`);
};
const short = (t: string) => t.replace(/\s+/g, ' ').slice(0, 220);

let wrong = 0;
for (const r of ROUNDS.filter((x) => !only || only.includes(x.id))) {
  console.log(`\n${r.name}`);
  try {
    const a = ask(0, r.a);
    if ('after' in r) await a;
    const [one, two] = await Promise.all([a, ask(1, r.b)]);
    for (const [who, y] of [
      ['A', one],
      ['B', two],
    ] as const)
      console.log(
        `  ${who} ${(y.ms / 1000).toFixed(0)} s, ${
          y.branch
            ? git('diff', '--name-only', `main...${y.branch}`).split('\n').join(' ')
            : 'no changes'
        }: ${short(y.last.text)}`,
      );
    const all =
      one.branch && two.branch
        ? await clashesBetween(repo, { trunk: 'main', a: one.branch, b: two.branch })
        : [];
    for (const c of all) console.log(`  ${c.sure ? 'clash' : 'look '} ${clashLine(c)}`);
    if (!all.length) console.log('  quiet');
    // Who left it to the other one, or split it, has ended the clash.
    const ended = choice !== 'go_on' && (one.waited || two.waited);
    const good = all.length > 0 === (r.clash && !ended);
    if (!good) wrong++;
    console.log(
      good ? '  as expected' : !all.length ? '  MISSED' : ended ? '  STILL THERE' : '  FALSE ALARM',
    );
  } catch (e) {
    wrong++;
    console.log(`  NOT DONE ${(e as Error).message}`);
  }
}
console.log(`\n${wrong} not as expected`);
stop.abort();
await Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, 8_000))]);
await s.close();
rmSync(work, { recursive: true, force: true });
process.exit(wrong ? 1 : 0);
