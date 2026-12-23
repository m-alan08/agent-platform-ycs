/**
 * YCS end-to-end acceptance harness: one objective, carried out by agents, from one command.
 *
 *   corepack pnpm exec tsx examples/acceptance/harness.ts rehearse [--scenario main|escalate|cancel|all] [--keep]
 *   corepack pnpm exec tsx examples/acceptance/harness.ts preflight [--objective <file.md>]   (no model called)
 *   corepack pnpm exec tsx examples/acceptance/harness.ts live [--objective <file.md>]        (gated; see docs/acceptance.md)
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
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = 'acceptance';
const REPO = 'shop';
const TERMINAL = ['ready_for_approval', 'completed', 'blocked', 'cancelled'];
const LIMITS = { maxTasks: 4, maxConcurrentRuns: 2, maxDurationMinutes: 60, maxReviewRounds: 2 };

const args = process.argv.slice(2);
const mode = args[0] === 'live' ? 'live' : 'rehearse';
const flag = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? (args[i + 1] ?? '') : undefined;
};
/** The owner's objective: the first line is its title, the whole file its description. */
const objectiveFile = flag('objective') || join(HERE, 'objective.md');
function readObjective() {
  if (!existsSync(objectiveFile)) throw new Error(`no such objective file: ${objectiveFile}`);
  const description = readFileSync(objectiveFile, 'utf8').trim();
  const title = (description.split('\n')[0] ?? '').replace(/^#+\s*/, '').slice(0, 200);
  if (!title) throw new Error(`the objective file is empty: ${objectiveFile}`);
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

/** A disposable copy of the fixture as a git repository. */
function makeRepo(path: string) {
  cpSync(join(HERE, 'fixture'), path, { recursive: true });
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

async function makeWorld(root: string): Promise<World> {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'shop');
  makeRepo(repo);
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
    maxReviewRounds: LIMITS.maxReviewRounds,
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
};

type Script = 'main' | 'escalate' | 'cancel';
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

/**
 * Everything needed to judge the run later, from YCS records and git, beside its artifacts. It says
 * whether models were called. A completed objective passes only if no person sent a message before
 * the approvals, `main` did not move, and every approved commit exists in the repository.
 */
async function writeRecord(
  w: World,
  d: ObjectiveDetail,
  runs: Run[],
  script: Script | 'live',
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
  const file = join(w.root, 'record.json');
  const record = {
    kind: script === 'live' ? 'live-provider' : 'simulated (scripted providers, no model called)',
    scenario: script,
    build: g(HERE, 'rev-parse', 'HEAD'),
    buildDirty: g(HERE, 'status', '--porcelain') !== '',
    finishedAt: new Date().toISOString(),
    limits: LIMITS,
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

async function scenario(root: string, script: Script | 'live'): Promise<boolean> {
  log(`=== scenario ${script} in ${root}`);
  // Scripted providers answer the bundled objective only.
  const objective =
    script === 'live'
      ? readObjective()
      : {
          title: 'Discount codes',
          description: readFileSync(join(HERE, 'objective.md'), 'utf8'),
        };
  const w = await makeWorld(root);
  let objectiveId: string | null = null;
  const report = makeReporter(w, () => objectiveId);
  const stop = new AbortController();
  const onSig = () => stop.abort();
  process.once('SIGINT', onSig);
  const live = script === 'live';
  const claudeExec: Executor & { calls?: Map<string, number> } = live
    ? new ClaudeHeadlessExecutor()
    : new ScriptedExecutor(script as Script, { claude: w.claude.id });
  const codexExec: Executor = live
    ? new CodexExecExecutor()
    : new ScriptedExecutor(script as Script, { claude: w.claude.id });
  // Rehearsal of recovery: the implementer's worker dies once after its provider output is
  // checkpointed (the next worker replays the side effects instead of calling the provider again).
  let crashed: string | null = null;
  const onPhase = (p: WorkerPhase, r: Run) => {
    if (script === 'main' && !crashed && p === 'executed' && r.mode === 'implement') {
      crashed = r.id;
      log(`rehearsal: crashing the Claude worker after run ${r.id} checkpointed its output`);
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
      if (script === 'main' && !restarted && status === 'running' && d.progress.reviewed >= 1) {
        restarted = true;
        log('rehearsal: restarting the backend (same database) while work is in flight');
        await w.backend.stop();
        await sleep(1500);
        await w.backend.start(Number(new URL(w.backend.url).port));
        log('rehearsal: backend back; workers reconnect by themselves');
      }
      if (script === 'cancel' && status === 'running' && d.progress.openRuns > 0) {
        log('rehearsal: the owner cancels the objective while a run is in flight');
        await w.human.cancelObjective(obj.id, {
          as: w.owner,
          reason: 'rehearsal: owner cancelled',
        });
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
      await approveAll(w, obj.id, live);
      await report();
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
    if (script === 'main' || live) {
      const last = d.progress.tasks.at(-1)?.latestCommit;
      if (last)
        log(
          `history of the final reviewed commit:\n${g(w.repo, 'log', '--format=      %h %s', `main..${last}`)}`,
        );
    }
    const expect: Record<string, string> = {
      main: 'completed',
      escalate: 'blocked',
      cancel: 'cancelled',
      live: 'completed',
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
      const calls = claudeExec.calls?.get(crashed) ?? 0;
      const r = runs.find((x) => x.id === crashed);
      ok &&= calls === 1 && r?.status === 'succeeded' && (r?.attempts ?? 0) >= 2;
      log(
        `crash recovery: run ${crashed} ${r?.status} after ${r?.attempts} attempt(s), provider called ${calls} time(s) (output replayed from its checkpoint)`,
      );
    }
    const record = await writeRecord(w, d, runs, script, ok);
    ok &&= record.ok;
    log(`record: ${record.file}${record.ok ? '' : ` (${record.problems.join('; ')})`}`);
    log(
      `=== scenario ${script}: ${ok ? 'PASS' : `FAIL (status ${status}, expected ${expect[script]})`}`,
    );
  } finally {
    stop.abort();
    process.off('SIGINT', onSig);
    await Promise.allSettled(workers);
    await w.backend.stop().catch(() => {});
  }
  return ok;
}

/** What a live run needs on this machine. Starts no provider run: only `--version`. */
function preflight(): boolean {
  const { title } = readObjective();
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
    ['objective', true, `"${title}" (${objectiveFile})`],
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
  console.log(
    'Not checkable here: the independent security review of this build, the provider terms ' +
      '(docs/provider-compliance.md), and your authorization.',
  );
  return checks.every(([, ok]) => ok);
}

async function liveGate(): Promise<boolean> {
  console.log(
    [
      'LIVE acceptance: real `claude -p` and `codex exec` runs on your own logins.',
      'Before continuing, all of these must be true (docs/acceptance.md):',
      `  1. An independent reviewer (Codex) approved the security of this exact build: ${g(HERE, 'rev-parse', 'HEAD')}.`,
      '  2. The providers permit this use of your subscriptions (docs/provider-compliance.md).',
      '  3. You, the owner, authorize these runs now.',
      `Limits: ${JSON.stringify(LIMITS)}. Nothing is merged; you approve each commit.`,
    ].join('\n'),
  );
  if (process.env.YCS_ACCEPTANCE_LIVE !== 'authorized-by-owner') {
    console.log('Refused: set YCS_ACCEPTANCE_LIVE=authorized-by-owner to confirm items 1-3.');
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

async function main() {
  if (args[0] === 'preflight') process.exit(preflight() ? 0 : 1);
  const base = flag('dir') || mkdtempSync(join(tmpdir(), 'ycs-acceptance-'));
  if (mode === 'live') {
    if (!(await liveGate())) process.exit(2);
    const ok = await scenario(join(base, 'live'), 'live');
    log(`artifacts kept in ${base}`);
    process.exit(ok ? 0 : 1);
  }
  const which = (flag('scenario') || 'all') as Script | 'all';
  const list: Script[] = which === 'all' ? ['main', 'escalate', 'cancel'] : [which];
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
