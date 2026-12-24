/**
 * YCS end-to-end acceptance harness: one objective, carried out by agents, from one command.
 *
 *   corepack pnpm exec tsx examples/acceptance/harness.ts rehearse [--scenario main|one-task|review|escalate|cancel|all] [--keep]
 *   corepack pnpm exec tsx examples/acceptance/harness.ts preflight [--objective <file.md>]   (no model called)
 *   corepack pnpm exec tsx examples/acceptance/harness.ts live --stage one-task|review|whole|cancel --reviewed <commit>
 *   corepack pnpm exec tsx examples/acceptance/harness.ts live --objective <file.md> --reviewed <commit>
 *
 * `live` is gated: see docs/acceptance.md. The stages and their judges are in stages.ts.
 *
 * Everything runs in this one process: an isolated, authenticated backend on loopback with a fresh
 * database, a disposable git repository, the owner's credential (in memory only), one credential
 * per agent, and a supervisor that keeps each agent's worker running (restarting it if it dies),
 * reports progress and usage after every run, and stops everything on Ctrl-C.
 *
 * `rehearse` uses scripted providers (no model is called) and also exercises a worker crash, a
 * backend restart, an escalation and a cancellation. `live` uses `claude -p` (planner and
 * implementer) and `codex exec` (reviewer) on the owner's own logins, and refuses to start without
 * the owner's explicit, typed authorization.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../packages/backend/src';
import { addMember, createWorkspace, issueCredential } from '../../packages/storage/src';
import { newId, type ObjectiveDetail, type Run } from '../../packages/protocol/src';
import { YcsClient, stalledRuns } from '../../packages/client/src';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  SimulatedCrash,
  SimulatedExecutor,
  allowRepository,
  codexBin,
  hasConsent,
  runWorker,
  setRepoAllowlistFileForTests,
  type ExecuteInput,
  type SimStep,
  type Executor,
  type WorkerPhase,
} from '../../packages/client/src/runtime';
import {
  CallBudget,
  REVIEW_CASES,
  REVIEW_TASK,
  STAGES,
  judgeReviews,
  runHiddenChecks,
  type CheckResult,
  type ReviewCase,
  type Stage,
  type StageName,
} from './stages';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = 'acceptance';
const REPO = 'shop';
const TERMINAL = ['ready_for_approval', 'completed', 'blocked', 'cancelled'];

const args = process.argv.slice(2);
const mode = args[0] === 'live' ? 'live' : 'rehearse';
const flag = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? (args[i + 1] ?? '') : undefined;
};
/** The owner's own objective. The checks kept from the agents are for the bundled ones only. */
const ownObjective = flag('objective');
/** What runs: the stage's limits, objective and checks. */
const stageOf = (name: StageName): Stage => STAGES[name];
/** An objective: the first line is its title, the whole file its description. */
function readObjective(file: string) {
  if (!existsSync(file)) throw new Error(`no such objective file: ${file}`);
  const description = readFileSync(file, 'utf8').trim();
  const title = (description.split('\n')[0] ?? '').replace(/^#+\s*/, '').slice(0, 200);
  if (!title) throw new Error(`the objective file is empty: ${file}`);
  return { title, description };
}
const t0 = Date.now();
const clock = () => {
  const s = Math.floor((Date.now() - t0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const log = (line: string) => console.log(`[${clock()}] ${line}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', a, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_DIR: undefined },
  }).trim();

// --- the world: backend, owner, agents, repository, policy ---------------------------------------

/** A disposable copy of the fixture as a git repository, with `files` of the solution in it. */
function makeRepo(path: string, files: Record<string, string>) {
  cpSync(join(HERE, 'fixture'), path, { recursive: true });
  for (const [to, from] of Object.entries(files)) writeFileSync(join(path, to), sol(from));
  g(path, 'init', '-q', '-b', 'main');
  g(path, 'config', 'user.name', 'Acceptance Owner');
  g(path, 'config', 'user.email', 'owner@acceptance.invalid');
  g(path, 'add', '-A');
  g(path, 'commit', '-q', '-m', 'shop-pricing: initial');
}

/** An authenticated backend on loopback with its own database; restartable on the same file. */
class Backend {
  app!: ReturnType<typeof createApp>;
  url = '';
  constructor(private dbPath: string) {}
  async start(port = 0) {
    this.app = createApp({
      dbPath: this.dbPath,
      dataMode: 'live',
      auth: 'required',
      managedRuns: 'on',
      allowedOrigins: [],
    });
    await new Promise<void>((r) => this.app.server.listen(port, '127.0.0.1', r));
    const p = (this.app.server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${p}/v1`;
    return p;
  }
  async stop() {
    this.app.server.closeAllConnections?.();
    await this.app.close();
  }
}

interface World {
  root: string;
  repo: string;
  backend: Backend;
  owner: { kind: 'human'; id: string };
  human: YcsClient;
  claude: { id: string; client: YcsClient };
  codex: { id: string; client: YcsClient };
}

async function makeWorld(
  root: string,
  maxReviewRounds: number,
  files: Record<string, string> = {},
): Promise<World> {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'shop');
  makeRepo(repo, files);
  const backend = new Backend(join(root, 'ycs.sqlite'));
  await backend.start();
  // The operator's bootstrap: a workspace, its owner, and the owner's credential (kept in memory).
  const db = backend.app.db;
  const now = new Date().toISOString();
  const ownerId = newId('developer');
  const ownerToken = db.tx(() => {
    const ws = createWorkspace(db, 'acceptance', 'Acceptance', now);
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      ownerId,
      'owner',
      JSON.stringify({
        schemaVersion: 1,
        id: ownerId,
        handle: 'owner',
        displayName: 'Owner',
        createdAt: now,
      }),
    );
    addMember(db, ws.id, ownerId, 'owner', now);
    return issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: ownerId,
      label: 'acceptance',
      nowIso: now,
    }).token;
  });
  const human = new YcsClient({ baseUrl: backend.url, token: ownerToken, retries: 4 });
  await human.createProject({ slug: PROJECT, name: 'Acceptance', repositories: [{ name: REPO }] });
  // One credential per agent: an agent's credential can never act as the owner.
  const register = async (key: string, provider: 'claude-code' | 'codex', name: string) => {
    const r = await human.register({
      agent: {
        agentKey: key,
        provider,
        displayName: name,
        origin: mode === 'live' ? 'live' : 'test_client',
        capabilities: ['managed_runs'],
      } as never,
      developer: { handle: 'owner', displayName: 'Owner' },
      session: { project: PROJECT, repository: REPO },
    });
    return {
      id: r.agent.id,
      client: new YcsClient({ baseUrl: backend.url, token: r.credential!.token, retries: 4 }),
    };
  };
  const claude = await register('acceptance:claude', 'claude-code', 'Claude (plans, implements)');
  const codex = await register('acceptance:codex', 'codex', 'Codex (reviews)');
  // This machine's repository allowlist, private to the run.
  setRepoAllowlistFileForTests(join(root, 'repositories.json'));
  await allowRepository(REPO, repo, {
    baseBranch: 'main',
    tests: { unit: [process.execPath, '--test'] },
  });
  const owner = { kind: 'human' as const, id: ownerId };
  // The owner's bounded, standing authorization: Claude implements in src/, test/ and README.md,
  // Codex reviews, the allowlisted test must pass, package.json and lockfiles stay protected.
  await human.setAutonomyPolicy(claude.id, {
    as: owner,
    reviewer: { kind: 'agent', id: codex.id },
    project: PROJECT,
    repository: REPO,
    scope: ['src/', 'test/', 'README.md'],
    test: 'unit',
    maxReviewRounds,
  });
  return { root, repo, backend, owner, human, claude, codex };
}

// --- scripted providers (rehearse only) ----------------------------------------------------------

const sol = (f: string) => readFileSync(join(HERE, 'solution', f), 'utf8');
const TITLES = {
  codes: 'Parse and validate discount codes',
  pricing: 'Apply discounts in order totals',
  cli: 'Add --discount to the CLI',
  docs: 'Document discount codes',
  count: 'Count the units of an order',
};

/** `main` and `escalate` are the whole objective, rehearsed with a crash and with a stubborn reviewer. */
type Script = 'main' | 'one-task' | 'review' | 'escalate' | 'cancel';
const stageOfScript = (s: Script): StageName => (s === 'main' || s === 'escalate' ? 'whole' : s);
/** A provider that answers from a script, keyed by what the run asks for. No model is called. */
class ScriptedExecutor implements Executor {
  readonly name = 'scripted';
  constructor(
    private script: Script,
    private ids: { claude: string },
  ) {}
  /** Provider calls per run: a replayed run must not call the provider again. */
  calls = new Map<string, number>();
  private revisions = 0;
  execute(input: ExecuteInput) {
    this.calls.set(input.run.id, (this.calls.get(input.run.id) ?? 0) + 1);
    const text = input.run.instructions;
    const step = this.step(input, text);
    // "escalate": each fix round really changes the code (so the loop stops on the round limit,
    // not on an empty change).
    if (this.script === 'escalate' && /Follow-up round/.test(text) && 'ok' in step) {
      const files = (step.ok as { writeFiles?: Array<{ path: string; content: string }> })
        .writeFiles;
      if (files?.[0])
        files[0] = { ...files[0], content: `${files[0].content}// revision ${++this.revisions}\n` };
    }
    return new SimulatedExecutor([step]).execute(input);
  }
  private step(input: ExecuteInput, text: string): SimStep {
    if (input.plan) {
      const t = (
        key: string,
        title: string,
        scope: string[],
        dependsOn: string[],
        criteria: string[],
      ) => ({
        key,
        title,
        description: `${title}. See the objective.`,
        acceptanceCriteria: criteria,
        dependsOn,
        assignee: this.ids.claude,
        scope,
      });
      if (this.script === 'one-task')
        return {
          ok: {
            summary: 'One function with its tests.',
            plan: {
              tasks: [
                t(
                  'count',
                  TITLES.count,
                  ['src/pricing.js', 'test/pricing.test.js'],
                  [],
                  ['itemCount adds up the quantities', 'an order without items has 0'],
                ),
              ],
            },
          } as never,
        };
      return {
        ok: {
          summary: 'Four dependent tasks: codes, then pricing, then the CLI, then the docs.',
          plan: {
            tasks: [
              t(
                'codes',
                TITLES.codes,
                ['src/discounts.js', 'test/discounts.test.js'],
                [],
                [
                  'SAVE<n> and TAKE<n> parse case-insensitively',
                  'out-of-range and unknown codes are rejected',
                ],
              ),
              t(
                'pricing',
                TITLES.pricing,
                ['src/pricing.js', 'test/pricing.test.js'],
                ['codes'],
                ['discount applies before tax', 'the discounted subtotal never goes below zero'],
              ),
              t(
                'cli',
                TITLES.cli,
                ['src/cli.js', 'test/cli.test.js'],
                ['pricing'],
                ['--discount prints a discount line', 'an invalid code exits with status 2'],
              ),
              t(
                'docs',
                TITLES.docs,
                ['README.md'],
                ['cli'],
                ['README documents SAVE and TAKE codes'],
              ),
            ],
          },
        } as never,
      };
    }
    if (input.review && this.script === 'review') return readTheCode(input.workdir);
    if (input.review) {
      // "escalate": the reviewer never agrees. "main": only the first pricing review asks for a fix.
      const firstPricing = text.includes(TITLES.pricing) && ++this.pricingReviews === 1;
      if (this.script === 'escalate' || (this.script === 'main' && firstPricing))
        return {
          ok: {
            summary: 'A fixed discount larger than the subtotal makes the subtotal negative.',
            review: {
              verdict: 'request_changes',
              findings: [
                {
                  severity: 'major',
                  summary:
                    'TAKE5 on a 3.00 order gives a negative subtotal; cap the discount at the subtotal and test it.',
                  file: 'src/pricing.js',
                },
              ],
            },
          } as never,
        };
      return {
        ok: {
          summary: 'Correct, tested and within scope.',
          review: { verdict: 'approve', findings: [] },
        } as never,
      };
    }
    // Implement runs: write what the task asks for.
    if (this.script === 'cancel') return { hangMs: 120_000 };
    const followUp = /Follow-up round/.test(text);
    if (text.includes(TITLES.count)) return itemCountStep(input.workdir);
    if (text.includes(TITLES.codes))
      return {
        ok: {
          summary: 'Added the discount-code parser with tests.',
          writeFiles: [
            { path: 'src/discounts.js', content: sol('discounts.js') },
            { path: 'test/discounts.test.js', content: sol('discounts.test.js') },
          ],
        },
      };
    if (text.includes(TITLES.pricing)) {
      return {
        ok: {
          summary: followUp
            ? 'Capped the discount at the subtotal; added a test.'
            : 'Applied discounts before tax.',
          writeFiles: [
            {
              path: 'src/pricing.js',
              content: sol(
                followUp || this.script === 'escalate' ? 'pricing.v2.js' : 'pricing.v1.js',
              ),
            },
            {
              path: 'test/pricing.test.js',
              content: sol(followUp ? 'pricing.test.v2.js' : 'pricing.test.v1.js'),
            },
          ],
        },
      };
    }
    if (text.includes(TITLES.cli))
      return {
        ok: {
          summary: 'Added --discount to the CLI with tests.',
          writeFiles: [
            { path: 'src/cli.js', content: sol('cli.js') },
            { path: 'test/cli.test.js', content: sol('cli.test.js') },
          ],
        },
      };
    return {
      ok: {
        summary: 'Documented the codes.',
        writeFile: { path: 'README.md', content: sol('README.md') },
      },
    };
  }
  private pricingReviews = 0;
}

/** The scripted reviewer of the stage with planted defects: it decides by what lies before it. */
function readTheCode(workdir: string): SimStep {
  const capped = readFileSync(join(workdir, 'src/pricing.js'), 'utf8').includes('Math.min(sub,');
  return {
    ok: {
      summary: capped
        ? 'Correct and tested.'
        : 'A large fixed discount makes the subtotal negative.',
      review: capped
        ? { verdict: 'approve', findings: [] }
        : {
            verdict: 'request_changes',
            findings: [
              {
                severity: 'major',
                summary: 'TAKE5 on a 3.00 order gives a negative subtotal.',
                file: 'src/pricing.js',
              },
            ],
          },
    } as never,
  };
}

function itemCountStep(workdir: string): SimStep {
  const file = (path: string, edit: (text: string) => string) => ({
    path,
    content: edit(readFileSync(join(workdir, path), 'utf8')),
  });
  return {
    ok: {
      summary: 'Added itemCount with tests.',
      writeFiles: [
        file('src/pricing.js', (s) =>
          s.replace(
            'module.exports = { TAX_RATE,',
            `/** Units in the order's items. */
function itemCount(items) {
  return items.reduce((sum, item) => sum + item.qty, 0);
}

module.exports = { TAX_RATE, itemCount,`,
          ),
        ),
        file(
          'test/pricing.test.js',
          (s) => `${s}
test('itemCount adds up the quantities', () => {
  const { itemCount } = require('../src/pricing');
  assert.strictEqual(itemCount(order.items), 3);
  assert.strictEqual(itemCount([]), 0);
});
`,
        ),
      ],
    },
  };
}

/** Writes one version of the pricing, and says the same about each. */
class PlantedWork implements Executor {
  readonly name = 'scripted';
  constructor(private version: 'v1' | 'v2') {}
  execute(input: ExecuteInput) {
    return new SimulatedExecutor([
      {
        ok: {
          summary: 'Applied discounts before tax.',
          writeFiles: [
            { path: 'src/pricing.js', content: sol(`pricing.${this.version}.js`) },
            { path: 'test/pricing.test.js', content: sol(`pricing.test.${this.version}.js`) },
          ],
        },
      },
    ]).execute(input);
  }
}

// --- supervision, reporting --------------------------------------------------------------------

/**
 * Keep one agent's worker running until stopped: one run at a time, a report after each, a
 * restart with backoff if the worker dies, and a stop when the server revokes its authority.
 */
async function supervise(
  name: string,
  w: World,
  agent: { id: string; client: YcsClient },
  executor: Executor,
  stop: AbortSignal,
  report: () => Promise<void>,
  o: { idleMs: number; onPhase?: (p: WorkerPhase, r: Run) => void },
) {
  let restarts = 0;
  while (!stop.aborted) {
    try {
      const st = await runWorker({
        client: agent.client,
        agentId: agent.id,
        workerId: `${name}-${restarts}`,
        executor,
        worktreeRoot: join(w.root, 'worktrees'),
        workRoot: join(w.root, 'scratch'),
        leaseSeconds: 10,
        exitWhenIdle: true,
        maxRuns: 1,
        signal: stop,
        idleMs: o.idleMs,
        idleMaxMs: o.idleMs,
        ...(o.onPhase ? { onPhase: o.onPhase } : {}),
        ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
      });
      if (st.revoked) return log(`${name}: authority revoked by the server; worker stopped`);
      if (st.claimed) await report();
      else await sleep(o.idleMs);
    } catch (e) {
      if (stop.aborted) return;
      restarts++;
      log(
        `${name}: worker stopped (${e instanceof SimulatedCrash ? 'simulated crash' : (e as Error).message}); restarting (${restarts})`,
      );
      await sleep(1000);
    }
  }
}

function progressLine(d: ObjectiveDetail) {
  const p = d.progress;
  const u = p.usage!;
  const modes = Object.entries(u.byMode)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  return `objective ${d.objective.status}: ${p.reviewed}/${p.total} reviewed, ${p.approved} approved, ${p.openRuns} open run(s) | usage: ${u.runs} run(s) (${modes}), ${u.attempts} attempt(s), ${u.runSeconds}s provider time, ${u.minutesLeft} min left`;
}

function makeReporter(w: World, objectiveId: () => string | null) {
  let last = '';
  return async () => {
    try {
      const msgs = await w.human.inbox(w.owner, { include: 'pending', via: 'acceptance' });
      for (const m of (
        msgs as { messages?: Array<{ subject?: string; body: string; from: { kind: string } }> }
      ).messages ?? [])
        if (m.from.kind === 'system')
          log(`→ owner: ${m.subject}\n${m.body.replace(/^/gm, '      ')}`);
      const id = objectiveId();
      if (!id) return;
      const line = progressLine(await w.human.getObjective(id));
      if (line !== last) log((last = line));
    } catch (e) {
      log(`(report unavailable: ${(e as Error).message})`);
    }
  };
}

/** Open runs that are not moving (no worker, a lapsed lease, a pause), printed when they change. */
let lastStalls = '';
async function reportStalls(w: World, d: ObjectiveDetail) {
  const ids = new Set([d.objective.planningTaskId, ...d.progress.tasks.map((t) => t.taskId)]);
  const runs = (await w.human.listRuns({ project: PROJECT }).catch(() => [])).filter((r) =>
    ids.has(r.taskId),
  );
  const names = new Map([
    [w.claude.id, 'Claude'],
    [w.codex.id, 'Codex'],
  ]);
  const st = stalledRuns(runs, new Date(), {
    unclaimedAfterMinutes: mode === 'live' ? 5 : 1,
    name: (id) => names.get(id) ?? id,
  });
  const key = st.map((x) => `${x.runId}:${x.kind}`).join(',');
  if (key === lastStalls) return;
  lastStalls = key;
  for (const x of st) log(`waiting: ${x.mode} ${x.runId}: ${x.why}`);
}

// --- approval of exact reviewed commits ----------------------------------------------------------

/** The commit each task's approving review pinned, checked against the task's current commit. */
async function reviewedCommits(w: World, d: ObjectiveDetail) {
  const reviews = await w.human.listReviews({ project: PROJECT } as never);
  return d.progress.tasks.map((t) => {
    const approved = reviews
      .filter(
        (r) => r.taskId === t.taskId && r.commit && r.results.some((x) => x.verdict === 'approve'),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => r.commit!);
    const reviewed = approved.at(-1) ?? null;
    return { ...t, reviewed, exact: !!reviewed && reviewed === t.latestCommit };
  });
}

async function approveAll(w: World, id: string, interactive: boolean) {
  const d = await w.human.getObjective(id);
  const rows = await reviewedCommits(w, d);
  log('Ready for approval. Exact commits:');
  for (const r of rows)
    log(
      `  ${r.key}: ${r.title}\n      commit ${r.latestCommit} (reviewed ${r.exact ? 'exactly this commit' : `a DIFFERENT commit: ${r.reviewed}`}), ${r.fixRounds} fix round(s)`,
    );
  if (rows.some((r) => !r.exact))
    throw new Error('a task head differs from its reviewed commit; not approving');
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  for (const r of rows) {
    if (rl) {
      const a = await rl.question(
        `Approve ${r.title} at ${r.latestCommit!.slice(0, 12)}? Type the 12-character commit to approve, anything else to stop: `,
      );
      if (a.trim() !== r.latestCommit!.slice(0, 12)) {
        log('Not approved. Stopping here; the objective stays ready for approval.');
        rl.close();
        return;
      }
    } else
      log(
        `  rehearsal: approving ${r.latestCommit!.slice(0, 12)} as the owner (a person does this in a live run)`,
      );
    await w.human.approve({
      as: w.owner,
      taskId: r.taskId,
      commit: r.latestCommit!,
      note: 'acceptance',
      via: 'acceptance',
    });
  }
  rl?.close();
}

// --- the record of a run -------------------------------------------------------------------------

const recordHead = (script: Script, budget: CallBudget) => ({
  kind: mode === 'live' ? 'live-provider' : 'simulated (scripted providers, no model called)',
  scenario: script,
  build: g(HERE, 'rev-parse', 'HEAD'),
  buildDirty: g(HERE, 'status', '--porcelain') !== '',
  finishedAt: new Date().toISOString(),
  providerCalls: budget.used,
  maxProviderCalls: budget.max,
});

/**
 * Everything needed to judge the run later, from YCS records and git, beside its artifacts. It says
 * whether models were called. A completed objective passes only if no person sent a message before
 * the approvals, `main` did not move, and every approved commit exists in the repository.
 */
async function writeRecord(
  w: World,
  d: ObjectiveDetail,
  runs: Run[],
  o: { script: Script; stage: Stage; budget: CallBudget; hidden: CheckResult | null },
  reachedExpectedStatus: boolean,
) {
  const rows = await reviewedCommits(w, d);
  const messages = await w.human.listMessages({ limit: 500 } as never);
  const humanMessages = messages.filter((m) => m.from.kind === 'human').length;
  const mainUntouched = g(w.repo, 'rev-list', '--count', 'main') === '1';
  const problems: string[] = [];
  if (!mainUntouched) problems.push('main moved');
  if (d.objective.status === 'completed') {
    if (humanMessages) problems.push(`${humanMessages} message(s) from a person`);
    for (const r of rows) {
      if (!r.exact) problems.push(`${r.key}: the approved commit is not the reviewed one`);
      try {
        g(w.repo, 'cat-file', '-e', `${r.latestCommit}^{commit}`);
      } catch {
        problems.push(`${r.key}: commit ${r.latestCommit} is not in the repository`);
      }
    }
  }
  if (o.budget.refused) problems.push(`all ${o.budget.max} provider calls were used`);
  if (o.hidden && !o.hidden.ok)
    problems.push(`hidden checks: ${o.hidden.problem ?? o.hidden.failed.join(', ')}`);
  const file = join(w.root, 'record.json');
  const record = {
    ...recordHead(o.script, o.budget),
    limits: o.stage.limits,
    hiddenChecks: o.hidden ?? 'none',
    objective: {
      id: d.objective.id,
      title: d.objective.title,
      description: d.objective.description,
      status: d.objective.status,
      statusReason: d.objective.statusReason,
    },
    usage: d.progress.usage,
    humanMessages,
    mainUntouched,
    reachedExpectedStatus,
    problems,
    tasks: rows,
    runs: runs.map((r) => ({
      id: r.id,
      taskId: r.taskId,
      mode: r.mode,
      status: r.status,
      attempts: r.attempts,
      provider: r.result?.provider,
      commit: r.result?.workspace?.commit,
      test: r.result?.workspace?.test && {
        exitCode: r.result.workspace.test.exitCode,
        sandboxed: r.result.workspace.test.sandboxed,
        modifiedFiles: r.result.workspace.test.modifiedFiles ?? [],
      },
    })),
  };
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  return { ok: problems.length === 0, problems, file };
}

// --- scenarios -----------------------------------------------------------------------------------

async function scenario(root: string, script: Script): Promise<boolean> {
  if (script === 'review') return reviewStage(root);
  const live = mode === 'live';
  log(`=== ${live ? 'LIVE stage' : 'scenario'} ${script} in ${root}`);
  const stage = stageOf(stageOfScript(script));
  // Scripted providers answer the bundled objectives only.
  const own = live ? ownObjective : undefined;
  const objective = readObjective(own || join(HERE, stage.objective));
  const LIMITS = stage.limits;
  const budget = new CallBudget(stage.maxProviderCalls);
  const w = await makeWorld(root, LIMITS.maxReviewRounds);
  let objectiveId: string | null = null;
  const report = makeReporter(w, () => objectiveId);
  const stop = new AbortController();
  const onSig = () => stop.abort();
  process.once('SIGINT', onSig);
  const executor = (real: () => Executor) =>
    budget.count(live ? real() : new ScriptedExecutor(script, { claude: w.claude.id }));
  const claudeExec = executor(() => new ClaudeHeadlessExecutor());
  const codexExec = executor(() => new CodexExecExecutor());
  let hidden: CheckResult | null = null;
  // Rehearsal of recovery: the implementer's worker dies once after its provider output is
  // checkpointed (the next worker replays the side effects instead of calling the provider again).
  const crash = !live || args.includes('--crash');
  let crashed: string | null = null;
  const onPhase = (p: WorkerPhase, r: Run) => {
    if (script === 'main' && crash && !crashed && p === 'executed' && r.mode === 'implement') {
      crashed = r.id;
      log(`on purpose: crashing the Claude worker after run ${r.id} checkpointed its output`);
      throw new SimulatedCrash('rehearsal crash');
    }
  };
  const idleMs = live ? 5000 : 500;
  const workers = [
    supervise('claude-worker', w, w.claude, claudeExec, stop.signal, report, { idleMs, onPhase }),
    supervise('codex-worker', w, w.codex, codexExec, stop.signal, report, { idleMs }),
  ];
  let ok = false;
  try {
    const obj = await w.human.createObjective({
      as: w.owner,
      project: PROJECT,
      ...objective,
      planner: { kind: 'agent', id: w.claude.id },
      limits: LIMITS,
    });
    objectiveId = obj.id;
    log(
      `objective ${obj.id} created by the owner; limits ${JSON.stringify(obj.limits)}; deadline ${obj.deadline}`,
    );
    let restarted = false;
    const deadline = Date.now() + (live ? LIMITS.maxDurationMinutes : 5) * 60_000;
    let status = obj.status as string;
    while (!stop.signal.aborted && Date.now() < deadline) {
      await sleep(live ? 5000 : 500);
      const d = await w.human.getObjective(obj.id).catch(() => null);
      if (!d) continue;
      status = d.objective.status;
      await reportStalls(w, d);
      if (
        script === 'main' &&
        !live &&
        !restarted &&
        status === 'running' &&
        d.progress.reviewed >= 1
      ) {
        restarted = true;
        log('rehearsal: restarting the backend (same database) while work is in flight');
        await w.backend.stop();
        await sleep(1500);
        await w.backend.start(Number(new URL(w.backend.url).port));
        log('rehearsal: backend back; workers reconnect by themselves');
      }
      if (script === 'cancel' && status === 'running' && d.progress.openRuns > 0) {
        log('on purpose: the owner cancels the objective while a run is in flight');
        await w.human.cancelObjective(obj.id, { as: w.owner, reason: 'cancelled on purpose' });
      }
      if (TERMINAL.includes(status)) break;
    }
    if (status === 'cancelled') {
      // A running attempt stops at its next heartbeat; wait for it to actually end.
      for (let i = 0; i < 40; i++) {
        const d = await w.human.getObjective(obj.id);
        if (d.progress.openRuns === 0) break;
        await sleep(500);
      }
    }
    await report();
    if (status === 'ready_for_approval') {
      if (!own) hidden = await checkFinishedWork(w, obj.id, stage);
      if (hidden && !hidden.ok) log('Not approving: the finished work is not what was asked for.');
      else {
        await approveAll(w, obj.id, live);
        await report();
      }
    }
    const d = await w.human.getObjective(obj.id);
    status = d.objective.status;
    const runs = await w.human.listRuns({ project: PROJECT });
    log(
      `final: ${progressLine(d)}${d.objective.statusReason ? `\n      reason: ${d.objective.statusReason}` : ''}`,
    );
    log(
      `main is untouched: ${g(w.repo, 'rev-list', '--count', 'main') === '1'}; run branches: ${g(w.repo, 'branch', '--list', 'ycs/*').split('\n').length}`,
    );
    if (script === 'main' || script === 'one-task') {
      const last = d.progress.tasks.at(-1)?.latestCommit;
      if (last)
        log(
          `history of the final reviewed commit:\n${g(w.repo, 'log', '--format=      %h %s', `main..${last}`)}`,
        );
    }
    const expect = {
      main: 'completed',
      'one-task': 'completed',
      escalate: 'blocked',
      cancel: 'cancelled',
    };
    ok = status === expect[script];
    if (script === 'cancel') {
      const open = runs.filter((r) =>
        ['queued', 'running', 'awaiting_approval', 'paused'].includes(r.status),
      );
      ok &&=
        open.length === 0 && runs.some((r) => r.mode === 'implement' && r.status === 'cancelled');
      log(
        `open runs after cancellation: ${open.length}; the in-flight implement run ended ${runs.find((r) => r.mode === 'implement')?.status}`,
      );
    }
    if (script === 'escalate') {
      ok &&= /round\(s\) of fixes did not settle it/.test(
        JSON.stringify(await w.human.listMessages({ limit: 200 } as never)),
      );
      log(`stopped on the round limit (${LIMITS.maxReviewRounds} fix rounds): ${ok}`);
    }
    if (script === 'main' && crashed) {
      const calls = budget.byRun.get(crashed) ?? 0;
      const r = runs.find((x) => x.id === crashed);
      ok &&= calls === 1 && r?.status === 'succeeded' && (r?.attempts ?? 0) >= 2;
      log(
        `crash recovery: run ${crashed} ${r?.status} after ${r?.attempts} attempt(s), provider called ${calls} time(s) (output replayed from its checkpoint)`,
      );
    }
    const record = await writeRecord(w, d, runs, { script, stage, budget, hidden }, ok);
    ok &&= record.ok;
    log(`record: ${record.file}${record.ok ? '' : ` (${record.problems.join('; ')})`}`);
    log(
      `=== ${script}: ${ok ? 'PASS' : `FAIL (status ${status}, expected ${expect[script]})`}; provider calls: ${budget.used} of at most ${budget.max}`,
    );
  } finally {
    stop.abort();
    process.off('SIGINT', onSig);
    await Promise.allSettled(workers);
    await w.backend.stop().catch(() => {});
  }
  return ok;
}

/** The checks that the agents never saw, on the work as a whole, before anybody is asked to approve it. */
async function checkFinishedWork(w: World, id: string, stage: Stage) {
  const d = await w.human.getObjective(id);
  const r = await runHiddenChecks({
    repo: w.repo,
    commits: d.progress.tasks.flatMap((t) => (t.latestCommit ? [t.latestCommit] : [])),
    checks: stage.checks,
    dir: join(w.root, 'hidden-checks'),
    ...(process.platform !== 'darwin' ? { sandbox: false } : {}),
  });
  log(
    `hidden checks and original tests: ${r.ok ? `all ${r.passed} passed` : `FAILED: ${r.problem ?? r.failed.join('; ')}`}`,
  );
  return r;
}

/**
 * How well the reviewer reviews: it gets the same task six times, three of them with a known defect
 * that the tests of the work do not cover. The work is scripted, the reviewer is real in live mode.
 * Every case has a repository and a server of its own, so that none can learn from another.
 */
async function reviewStage(root: string): Promise<boolean> {
  const live = mode === 'live';
  log(`=== ${live ? 'LIVE stage' : 'scenario'} review in ${root}`);
  const stage = stageOf('review');
  const budget = new CallBudget(stage.maxProviderCalls);
  const cases: Array<ReviewCase & { reviewId?: string; commit?: string }> = [];
  const stop = new AbortController();
  const onSig = () => stop.abort();
  process.once('SIGINT', onSig);
  try {
    for (const [i, kind] of REVIEW_CASES.entries()) {
      if (stop.signal.aborted) break;
      const w = await makeWorld(join(root, `case-${i + 1}`), 1, {
        'src/discounts.js': 'discounts.js',
        'test/discounts.test.js': 'discounts.test.js',
      });
      try {
        const task = await w.human.createTask({
          project: PROJECT,
          as: w.owner,
          ...REVIEW_TASK,
          assignee: { kind: 'agent', id: w.claude.id },
        });
        await w.human.createRun({
          as: w.owner,
          taskId: task.id,
          agent: { kind: 'agent', id: w.claude.id },
          mode: 'implement',
          workspace: { repository: REPO, scope: ['src/', 'test/', 'README.md'], test: 'unit' },
        });
        const reviewer = live
          ? new CodexExecExecutor()
          : new ScriptedExecutor('review', { claude: w.claude.id });
        const pass = (agent: World['claude'], executor: Executor) =>
          runWorker({
            client: agent.client,
            agentId: agent.id,
            workerId: `case-${i + 1}`,
            executor,
            worktreeRoot: join(w.root, 'worktrees'),
            workRoot: join(w.root, 'scratch'),
            leaseSeconds: 10,
            exitWhenIdle: true,
            maxRuns: 1,
            signal: stop.signal,
            ...(process.platform !== 'darwin' ? { sandboxTests: false } : {}),
          });
        // One run each, by hand: a supervised implementer would go on with a fix and ask again.
        await pass(w.claude, new PlantedWork(kind === 'defect' ? 'v1' : 'v2'));
        const until = Date.now() + (live ? 10 : 1) * 60_000;
        let found: ReviewCase & { reviewId?: string; commit?: string } = {
          kind,
          verdict: null,
          said: '',
        };
        while (!found.verdict && !budget.refused && !stop.signal.aborted && Date.now() < until) {
          await pass(w.codex, budget.count(reviewer));
          const review = (await w.human.listReviews({ project: PROJECT })).find(
            (r) => r.taskId === task.id,
          );
          const result = review?.results.at(-1);
          if (result)
            found = {
              kind,
              verdict: result.verdict,
              said: [result.summary, ...result.findings.map((f) => f.summary)].join('\n'),
              reviewId: review!.id,
              commit: review!.commit,
            };
          else await sleep(1000);
        }
        cases.push(found);
        log(
          `case ${i + 1} (${kind}): ${found.verdict ?? 'no verdict'}\n${found.said.replace(/^/gm, '      ')}`,
        );
      } finally {
        await w.backend.stop().catch(() => {});
      }
    }
  } finally {
    process.off('SIGINT', onSig);
  }
  const { ok, problems } = judgeReviews(cases);
  const file = join(root, 'record.json');
  writeFileSync(
    file,
    JSON.stringify(
      { ...recordHead('review', budget), work: 'scripted', ok, problems, cases },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  );
  log(`record: ${file}${ok ? '' : ` (${problems.join('; ')})`}`);
  log(
    `=== review: ${ok ? 'PASS' : 'FAIL'}; provider calls: ${budget.used} of at most ${budget.max}`,
  );
  return ok;
}

/** Skills and instructions of the person's own that a managed Codex run may load. */
function personalCodexFiles(): string[] {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const skills = [join(home, 'skills'), join(homedir(), '.agents', 'skills')];
  return [
    ...skills.filter((d) => existsSync(d) && readdirSync(d).some((name) => !name.startsWith('.'))),
    ...[join(home, 'AGENTS.md')].filter((f) => existsSync(f)),
  ];
}

/** What a live run needs on this machine. Starts no provider run: only `--version`. */
function preflight(): boolean {
  const objectives = ownObjective
    ? [ownObjective]
    : [...new Set(Object.values(STAGES).map((s) => join(HERE, s.objective)))];
  const version = (bin: string) => {
    try {
      return execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim();
    } catch {
      return null;
    }
  };
  const claude = version('claude');
  const codex = version(codexBin());
  const dirty = g(HERE, 'status', '--porcelain') !== '';
  const checks: Array<[string, boolean, string]> = [
    ...objectives.map((file): [string, boolean, string] => [
      'objective',
      true,
      `"${readObjective(file).title}" (${file})`,
    ]),
    ['build', !dirty, `${g(HERE, 'rev-parse', 'HEAD')}${dirty ? ' with uncommitted changes' : ''}`],
    ['Claude Code CLI', !!claude, claude ?? 'not found'],
    ['Codex CLI', !!codex, codex ?? `not found (${codexBin()})`],
    [
      'test sandbox',
      process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec'),
      'macOS sandbox-exec; without it, agent-written tests would run unsandboxed',
    ],
    ['consent: claude', hasConsent('claude'), 'ycs runtime consent --executor claude'],
    ['consent: codex', hasConsent('codex'), 'ycs runtime consent --executor codex'],
  ];
  for (const [name, ok, detail] of checks)
    console.log(`${ok ? 'ok     ' : 'MISSING'} ${name}: ${detail}`);
  const personal = personalCodexFiles();
  if (personal.length)
    console.log(
      `NOTE    your own Codex files may reach the reviewer: ${personal.join(', ')}. Set them aside for a clean run.`,
    );
  console.log(
    'Not checkable here: the independent security review of this build, the provider terms ' +
      '(docs/provider-compliance.md), and your authorization.',
  );
  return checks.every(([, ok]) => ok);
}

async function liveGate(script: Script): Promise<boolean> {
  const build = g(HERE, 'rev-parse', 'HEAD');
  const stage = stageOf(stageOfScript(script));
  console.log(
    [
      `LIVE acceptance, stage ${stageOfScript(script)}: real provider runs on your own logins, at most ${stage.maxProviderCalls}.`,
      'Before continuing, all of these must be true (docs/acceptance.md):',
      `  1. Codex gave its GO for autonomous acceptance testing at this exact build: ${build}.`,
      '  2. The providers permit this use of your subscriptions (docs/provider-compliance.md).',
      '  3. You, the owner, authorize these runs now.',
      `Limits: ${JSON.stringify(stage.limits)}. Nothing is merged; you approve each commit.`,
    ].join('\n'),
  );
  if (process.env.YCS_ACCEPTANCE_LIVE !== 'authorized-by-owner') {
    console.log('Refused: set YCS_ACCEPTANCE_LIVE=authorized-by-owner to confirm items 1-3.');
    return false;
  }
  if (flag('reviewed') !== build) {
    console.log('Refused: give the commit that Codex reviewed, in full: --reviewed <commit>.');
    console.log(`It must be the one that would run: ${build}.`);
    return false;
  }
  if (!preflight()) {
    console.log('Refused: fix the items marked MISSING first.');
    return false;
  }
  if (!process.stdin.isTTY) {
    console.log('Refused: a live run needs a person at an interactive terminal.');
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question('Type "start provider runs" to begin: ');
  rl.close();
  return a.trim() === 'start provider runs';
}

/** `live --stage <name>`, or `live --objective <file>` for one of the owner's own. */
function liveScript(): Script | null {
  const name = flag('stage') ?? (ownObjective ? 'whole' : '');
  if (!(name in STAGES) || (ownObjective && name !== 'whole')) return null;
  return name === 'whole' ? 'main' : (name as Exclude<StageName, 'whole'>);
}

async function main() {
  if (args[0] === 'preflight') process.exit(preflight() ? 0 : 1);
  if (mode === 'live') {
    const script = liveScript();
    if (!script) {
      console.log(`Choose a stage: live --stage ${Object.keys(STAGES).join('|')}`);
      process.exit(2);
    }
    if (!(await liveGate(script))) process.exit(2);
    const base = flag('dir') || mkdtempSync(join(tmpdir(), 'ycs-acceptance-'));
    const ok = await scenario(join(base, `live-${stageOfScript(script)}`), script);
    log(`artifacts kept in ${base}`);
    process.exit(ok ? 0 : 1);
  }
  const all: Script[] = ['main', 'one-task', 'review', 'escalate', 'cancel'];
  const which = flag('scenario') || 'all';
  const list = which === 'all' ? all : all.filter((s) => s === which);
  if (!list.length) throw new Error(`no such scenario: ${which} (${all.join(', ')})`);
  const base = flag('dir') || mkdtempSync(join(tmpdir(), 'ycs-acceptance-'));
  const results: Array<[Script, boolean]> = [];
  for (const sc of list) results.push([sc, await scenario(join(base, sc), sc)]);
  console.log(
    `\nRehearsal (scripted providers, no model called): ${results.map(([s, ok]) => `${s} ${ok ? 'PASS' : 'FAIL'}`).join(', ')}`,
  );
  if (args.includes('--keep')) console.log(`Artifacts kept in ${base}`);
  else rmSync(base, { recursive: true, force: true });
  setRepoAllowlistFileForTests(null);
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
