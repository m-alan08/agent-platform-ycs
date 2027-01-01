/**
 * The bounds of the providers in the acceptance experiment (examples/acceptance/calls.ts). The
 * executors are the real ones. In place of the providers' programs are stand-ins that write down each
 * time they are started: what counts is what started, not what the budget says.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { YcsClient } from '../packages/client/src';
import type { Run } from '../packages/protocol/src';
import {
  SimulatedExecutor,
  runWorker,
  type ExecuteInput,
  type ExecutorError,
} from '../packages/client/src/runtime';
import {
  CallBudget,
  liveExecutors,
  programPath,
  signInProblem,
} from '../examples/acceptance/calls';

let dir: string;
let work: string;
/** Where the stand-ins lie: outside the stage's folder, like real programs. */
let bins: string;
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "ycs calls' "));
  work = join(dir, 'work');
  mkdirSync(work);
  bins = mkdtempSync(join(realpathSync(tmpdir()), 'ycs-bins-'));
});
afterEach(() => {
  for (const d of [dir, bins]) rmSync(d, { recursive: true, force: true });
});

/** A program that notes its start and its arguments, in a file for each, and then does `body`. */
function standIn(name: string, body: string): string {
  const file = join(bins, name);
  writeFileSync(
    file,
    `#!/bin/sh\necho "start $$ $*" > "$(dirname "$0")/${name}.$$.log"\n${body}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
const started = (name: string): string[] =>
  readdirSync(bins)
    .filter((f) => f.startsWith(`${name}.`) && f.endsWith('.log'))
    .map((f) => join(bins, f))
    .sort((x, y) => statSync(x).mtimeMs - statSync(y).mtimeMs)
    .map((f) => readFileSync(f, 'utf8').trimEnd().replaceAll('\n', ' '))
    .filter(Boolean);

const TOO_OLD = `echo "error: unknown option '--effort'" >&2; exit 2`;
/** Codex tries its lock with a command of its own before a review. */
const codexThat = (body: string) => standIn('codex', `[ "$1" = sandbox ] && exit 0\n${body}`);
const answerOf = (output: object) =>
  JSON.stringify({ acknowledged: true, outcome: 'completed', summary: 'Done.', ...output });
const claudeAnswers = `cat <<'END'\n${JSON.stringify({
  type: 'result',
  session_id: 's1',
  structured_output: JSON.parse(answerOf({})),
})}\nEND`;

const input = (more: Partial<ExecuteInput> = {}, id = 'run_a') =>
  ({
    run: { id } as Run,
    prompt: 'do it',
    workdir: work,
    signal: new AbortController().signal,
    ...more,
  }) as ExecuteInput;
const review = (more: Partial<ExecuteInput> = {}) =>
  input({ review: true, readOnly: true, ...more });

let made = 0;
const budgetOf = (max: number, until?: Date) =>
  new CallBudget(max, join(dir, `calls-${++made}`), until);
const live = (b: CallBudget, at: { claude?: string; codex?: string } = {}) =>
  liveExecutors(
    b,
    { claude: at.claude ?? '/usr/bin/true', codex: at.codex ?? '/usr/bin/true' },
    { root: dir, repo: work },
  );
const kindOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e as ExecutorError).kind,
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the cap on starts of the providers', () => {
  it('holds when Claude is started again without the options it does not know', async () => {
    const claude = standIn('claude', TOO_OLD);
    const b = budgetOf(1);
    // The executor itself starts it a second time, inside one `execute`.
    expect(await kindOf(live(b, { claude }).claude.execute(input()))).toBe('forbidden');
    expect(started('claude')).toHaveLength(1);
    expect({ used: b.used, refused: b.refused }).toEqual({ used: 1, refused: 1 });
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'holds at %i for Codex, its trial of the lock and its second start',
    async (max) => {
      const codex = codexThat(TOO_OLD);
      const b = budgetOf(max);
      const { codex: reviewer } = live(b, { codex });
      const kinds = [];
      for (let i = 0; i < 5; i++) kinds.push(await kindOf(reviewer.execute(review())));
      expect(started('codex')).toHaveLength(max);
      expect(b.used).toBe(max);
      expect(kinds.at(-1)).toBe('forbidden');
    },
  );

  it('holds for both together, through every attempt that YCS makes', async () => {
    const claude = standIn('claude', TOO_OLD);
    const codex = codexThat('echo "stream error" >&2; exit 1');
    const b = budgetOf(7);
    const x = live(b, { claude, codex });
    await Promise.all(
      [1, 2, 3, 4].flatMap(() => [
        kindOf(x.claude.execute(input())),
        kindOf(x.codex.execute(review())),
      ]),
    );
    expect(started('claude').length + started('codex').length).toBe(7);
    expect(await kindOf(x.claude.execute(input()))).toBe('forbidden');
    expect(await kindOf(x.codex.execute(review()))).toBe('forbidden');
    expect(started('claude').length + started('codex').length).toBe(7);
  });

  it('counts a second start that worked, and does not hide other errors', async () => {
    const claude = standIn(
      'claude',
      `case "$*" in *--effort*) ${TOO_OLD};; esac\n${claudeAnswers}`,
    );
    const b = budgetOf(4);
    const x = live(b, { claude });
    const r = await x.claude.execute(input({ effort: 'high' }));
    expect(r).toMatchObject({ provider: 'claude-headless', output: { summary: 'Done.' } });
    expect({ used: b.used, refused: b.refused, run: b.byRun.get('run_a') }).toEqual({
      used: 2,
      refused: 0,
      run: 2,
    });
    writeFileSync(claude, '#!/bin/sh\necho "Not logged in" >&2\nexit 1\n');
    expect(await kindOf(x.claude.execute(input()))).toBe('auth');
  });

  it('holds between processes that start at the same moment', async () => {
    const program = standIn('claude', 'exit 0');
    const b = budgetOf(5);
    const guard = b.guard('claude', program);
    const codes = await Promise.all(
      Array.from(
        { length: 25 },
        () =>
          new Promise<number | null>((r) =>
            spawn(guard, [], { stdio: 'ignore', detached: true }).on('close', r),
          ),
      ),
    );
    expect(codes.filter((c) => c === 0)).toHaveLength(5);
    expect(codes.filter((c) => c === 77)).toHaveLength(20);
    expect(started('claude')).toHaveLength(5);
    expect({ used: b.used, refused: b.refused }).toEqual({ used: 5, refused: 20 });
  });

  it('holds where mkdir gives one folder to several at once, as in Ubuntu 26.04', async () => {
    const program = standIn('claude', 'exit 0');
    const b = budgetOf(3);
    const guard = b.guard('claude', program);
    writeFileSync(guard, readFileSync(guard, 'utf8').replace('/bin/mkdir ', '/bin/mkdir -p '));
    const start = () =>
      new Promise<number | null>((r) =>
        spawn(guard, [], { stdio: 'ignore', detached: true }).on('close', r),
      );
    const codes = await Promise.all(Array.from({ length: 12 }, start));
    expect(codes.filter((c) => c === 0)).toHaveLength(3);
    expect(started('claude')).toHaveLength(3);
    expect({ used: b.used, refused: b.refused }).toEqual({ used: 3, refused: 9 });
  });

  it('starts nothing for a worker that only looks for work', async () => {
    const [claude, codex] = [standIn('claude', 'exit 0'), codexThat('exit 0')];
    const b = budgetOf(5);
    const x = live(b, { claude, codex });
    const said: unknown[] = [];
    const client = {
      claimRun: () => Promise.resolve({ run: null }),
      reportSetup: (_: string, setup: unknown) => Promise.resolve(said.push(setup)),
    } as unknown as YcsClient;
    for (const executor of [x.claude, x.codex, x.claude, x.codex])
      await runWorker({ client, agentId: 'agt_a', workerId: 'w', executor, exitWhenIdle: true });
    await wait(300);
    // Nor does it offer the person's own setup, whose programs nothing here would count.
    expect(said).toEqual(Array(4).fill({ own: false, modes: [], commands: [] }));
    expect([...started('claude'), ...started('codex')]).toEqual([]);
    expect(b.used).toBe(0);
  });

  it('refuses when the record of the starts is gone', async () => {
    const claude = standIn('claude', 'exit 0');
    const b = budgetOf(3);
    const guard = b.guard('claude', claude);
    const copy = join(dir, 'guard');
    writeFileSync(copy, readFileSync(guard), { mode: 0o700 });
    rmSync(b.dir, { recursive: true });
    const code = await new Promise((r) => spawn(copy, [], { stdio: 'ignore' }).on('close', r));
    expect(code).toBe(77);
    expect(started('claude')).toEqual([]);
  });

  it.each([
    ['the first', [1]],
    ['one in between', [2]],
    ['the last', [3]],
    ['all', [1, 2, 3]],
  ])('starts nothing more once a start is missing from the record: %s', async (_, gone) => {
    const claude = standIn('claude', claudeAnswers);
    const b = budgetOf(5);
    const x = live(b, { claude });
    for (let i = 0; i < 3; i++) await x.claude.execute(input());
    expect(b.used).toBe(3);
    for (const n of gone) rmSync(join(b.dir, String(n)), { recursive: true });
    expect(await kindOf(x.claude.execute(input()))).toBe('forbidden');
    await expect(x.claude.execute(input())).rejects.toThrow(/record of its calls/);
    const scripted = new SimulatedExecutor();
    expect(await kindOf(b.count(scripted).execute(input()))).toBe('forbidden');
    expect(scripted.calls).toEqual([]);
    expect(started('claude')).toHaveLength(3);
  });

  it.each([1, 2])('nor does the program itself, inside one answer: start %i', async (n) => {
    const b = budgetOf(5);
    const guard = b.guard('claude', standIn('claude', 'exit 0'));
    const start = () =>
      new Promise((r) => spawn(guard, [], { stdio: 'ignore', detached: true }).on('close', r));
    for (let i = 0; i < 3; i++) expect(await start()).toBe(0);
    rmSync(join(b.dir, String(n)), { recursive: true });
    expect([await start(), await start()]).toEqual([77, 77]);
    expect(started('claude')).toHaveLength(3);
  });

  it('takes no answer that has no start on record', async () => {
    const b = budgetOf(5);
    const unseen = b.watch(new SimulatedExecutor(), 'claude', (i) => i);
    expect(await kindOf(unseen.execute(input()))).toBe('forbidden');
    // Nor is anything asked after that.
    const x = live(b, { claude: standIn('claude', claudeAnswers) });
    expect(await kindOf(x.claude.execute(input()))).toBe('forbidden');
    expect(started('claude')).toEqual([]);
  });

  it('starts nothing when it cannot tell the time, or was given none', async () => {
    expect(() => budgetOf(3, new Date(NaN))).toThrow(/not a time/);
    const b = budgetOf(3);
    const guard = b.guard('claude', standIn('claude', 'exit 0'));
    const program = readFileSync(guard, 'utf8');
    expect(program).toContain('/bin/date +%s');
    const broken = join(dir, 'guard');
    writeFileSync(broken, program.replaceAll('/bin/date +%s', '/nowhere/date'), { mode: 0o700 });
    const code = await new Promise((r) => spawn(broken, [], { stdio: 'ignore' }).on('close', r));
    expect(code).toBe(77);
    expect(started('claude')).toEqual([]);
  });

  it('counts scripted answers too, and one that failed', async () => {
    const b = budgetOf(3);
    const [one, two] = [
      new SimulatedExecutor([{ error: 'error' }, { ok: {} }]),
      new SimulatedExecutor(),
    ];
    const [x, y] = [b.count(one), b.count(two)];
    expect(await kindOf(x.execute(input({}, 'a')))).toBe('error');
    await Promise.all([y.execute(input({}, 'b')), x.execute(input({}, 'a'))]);
    expect(await kindOf(y.execute(input({}, 'c')))).toBe('forbidden');
    await expect(x.execute(input({}, 'a'))).rejects.toThrow(/may call its providers 3 times/);
    expect([one.calls.length, two.calls.length]).toEqual([2, 1]);
    expect({ used: b.used, refused: b.refused, a: b.byRun.get('a') }).toEqual({
      used: 3,
      refused: 2,
      a: 2,
    });
  });
});

describe('what a provider is started with', () => {
  it('gives Claude no commands, no web and a limit, and passes the rest on as it is', async () => {
    const claude = standIn('claude', claudeAnswers);
    const b = budgetOf(1);
    await live(b, { claude }).claude.execute(input({ prompt: `it's "$HOME" \`x\` ; exit 9` }));
    const [line] = started('claude');
    expect(line).toContain(`-p it's "$HOME" \`x\` ; exit 9 --output-format`);
    expect(line).toContain('--restricted --strict-mcp-config --tools Read,Write,Edit,Glob,Grep --');
    expect(line).toMatch(/--max-budget-usd 3 *$/);
  });

  it('closes the home folder and the web to the reviewer, and starts it for reviews only', async () => {
    writeFileSync(join(dir, 'ycs.sqlite'), 'credentials');
    const said = answerOf({ review: { verdict: 'approve', findings: [] } });
    const codex = codexThat(
      `while [ $# -gt 0 ]; do [ "$1" = -o ] && printf '%s' '${said}' > "$2"; shift; done`,
    );
    const b = budgetOf(4);
    const { codex: reviewer } = live(b, { codex });
    expect(await kindOf(reviewer.execute(input()))).toBe('forbidden');
    expect(started('codex')).toEqual([]);
    const r = await reviewer.execute(review());
    expect(r).toMatchObject({ provider: 'codex-exec', output: { review: { verdict: 'approve' } } });
    const [lock, run] = started('codex');
    expect(lock).toMatch(/^start \d+ sandbox /);
    expect(run).toMatch(/^start \d+ exec /);
    expect(run).toContain('web_search="disabled"');
    expect(run).toContain('permissions.ycs.extends=":read-only"');
    expect(run).toContain('approval_policy="never"');
    const denied = [...run!.matchAll(/"([^"]+)"="deny"/g)].map((m) => m[1]!);
    // Where a person keeps what is private: closed itself, or the whole home folder is.
    const home = realpathSync(homedir());
    for (const d of ['.ssh', '.aws', '.codex', '.claude', '.config'])
      if (existsSync(join(home, d)) && !lstatSync(join(home, d)).isSymbolicLink())
        expect(
          denied.some((p) => p === home || p === join(home, d) || p.startsWith(join(home, d))),
        ).toBe(true);
    expect(denied.some((p) => p.startsWith(home))).toBe(true);
    // Of the stage's own folder only the repository is open to it.
    expect(denied).toContain(join(dir, 'ycs.sqlite'));
    expect(denied.some((p) => p === work || p === dir)).toBe(false);
  });

  it('asks Codex for its review and not how much of the plan is used, which is a start too', async () => {
    const said = answerOf({ review: { verdict: 'approve', findings: [] } });
    const codex = codexThat(
      `[ "$1" = app-server ] && exit 0
while [ $# -gt 0 ]; do [ "$1" = -o ] && printf '%s' '${said}' > "$2"; shift; done; sleep 1`,
    );
    const b = budgetOf(4);
    await live(b, { codex }).codex.execute(review({ onUsage: () => {} }));
    expect(started('codex').map((l) => l.split(' ')[2])).toEqual(['sandbox', 'exec']);
    expect(b.used).toBe(2);
  });

  it('starts no review where the lock does not hold', async () => {
    const codex = standIn('codex', '[ "$1" = sandbox ] && exit 1\nexit 0');
    const b = budgetOf(4);
    expect(await kindOf(live(b, { codex }).codex.execute(review()))).toBe('unavailable');
    // The lock is tried three times before that is believed. Nothing but the lock was started.
    const tries = started('codex');
    expect(tries).toHaveLength(3);
    for (const t of tries) expect(t).toMatch(/^start \d+ sandbox /);
    expect(b.used).toBe(3);
  });

  it('takes only a program that is there', () => {
    expect(() => live(budgetOf(1), { claude: 'no-such-program' })).toThrow(/no such program/);
    expect(programPath('sh', `relative:${join(dir, 'none')}:/bin`)).toBe('/bin/sh');
    expect(programPath(dir)).toBe(null);
  });
});

describe('the end of the providers', () => {
  /** Runs on, does not listen to a polite end, and has a helper that does not either. */
  const STUBBORN = `trap '' TERM; (trap '' TERM; while :; do sleep 1; done) & while :; do sleep 1; done`;
  const pidOf = async (name: string) => {
    for (let i = 0; i < 100 && !started(name).length; i++) await wait(50);
    return Number(started(name)[0]!.split(' ')[1]);
  };

  it('comes when the stage is stopped, without the executor', async () => {
    const claude = standIn('claude', STUBBORN);
    const b = budgetOf(5);
    const x = live(b, { claude });
    const run = kindOf(x.claude.execute(input()));
    const pid = await pidOf('claude');
    expect(alive(pid)).toBe(true);
    expect(await b.ended(15_000)).toEqual([]);
    expect(alive(pid)).toBe(false);
    expect(await run).not.toBe('ok');
    // And nothing starts after it, though there are calls left.
    expect(await kindOf(x.claude.execute(input()))).toBe('forbidden');
    expect(started('claude')).toHaveLength(1);
  });

  it('comes with the cancellation of a run', async () => {
    const claude = standIn('claude', STUBBORN);
    const b = budgetOf(5);
    const ac = new AbortController();
    const run = kindOf(live(b, { claude }).claude.execute(input({ signal: ac.signal })));
    const pid = await pidOf('claude');
    ac.abort();
    expect(await run).toBe('cancelled');
    for (let i = 0; i < 40 && alive(pid); i++) await wait(50);
    expect(alive(pid)).toBe(false);
  });

  it('comes when the time is over', async () => {
    const claude = standIn('claude', STUBBORN);
    const b = budgetOf(5, new Date(Date.now() + 2500));
    const x = live(b, { claude });
    const run = kindOf(x.claude.execute(input()));
    const pid = await pidOf('claude');
    expect(await run).not.toBe('ok');
    for (let i = 0; i < 40 && alive(pid); i++) await wait(50);
    expect(alive(pid)).toBe(false);
    expect(await kindOf(x.claude.execute(input()))).toBe('forbidden');
    expect(started('claude')).toHaveLength(1);
  });

  it('comes when the harness was killed and could end nothing itself', async () => {
    const claude = standIn('claude', STUBBORN);
    const at = join(dir, 'killed');
    const harness = join(dir, 'harness.mts');
    const calls = pathToFileURL(join(__dirname, '..', 'examples', 'acceptance', 'calls.ts')).href;
    writeFileSync(
      harness,
      `import { spawn } from 'node:child_process';
import { CallBudget } from ${JSON.stringify(calls)};
const b = new CallBudget(3, ${JSON.stringify(at)});
spawn(b.guard('claude', ${JSON.stringify(claude)}), [], { stdio: 'ignore', detached: true });
setInterval(() => {}, 1000);
`,
    );
    const tsx = join(__dirname, '..', 'node_modules', '.bin', 'tsx');
    const child = spawn(tsx, [harness], { stdio: 'ignore', detached: true });
    try {
      const pid = await pidOf('claude');
      await wait(1500);
      expect(alive(pid)).toBe(true);
      process.kill(-child.pid!, 'SIGKILL');
      for (let i = 0; i < 150 && alive(pid); i++) await wait(100);
      expect(alive(pid)).toBe(false);
    } finally {
      if (alive(child.pid!)) process.kill(-child.pid!, 'SIGKILL');
    }
  });

  it('says which processes would not go', async () => {
    const b = budgetOf(2);
    const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore', detached: true });
    try {
      mkdirSync(join(b.dir, '1'));
      writeFileSync(join(b.dir, '1', 'start'), `${other.pid} claude\n`);
      expect(await b.ended(300)).toEqual([other.pid]);
    } finally {
      other.kill('SIGKILL');
    }
    expect(readdirSync(b.dir)).toContain('stopped');
  });
});

/** The whole harness as a process of its own, with stand-ins that never answer. */
describe('stopping the harness', () => {
  const repo = join(__dirname, '..');
  const start = (...more: string[]) =>
    spawn(
      process.execPath,
      [
        ...['--import', 'tsx', join(repo, 'examples', 'acceptance', 'harness.ts'), 'rehearse'],
        ...['--scenario', 'programs', '--keep', '--dir', join(dir, 'out'), ...more],
      ],
      { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    );
  const slots = () => join(dir, 'out', 'programs', 'provider-calls');
  const pids = () =>
    existsSync(slots())
      ? readdirSync(slots())
          .map((n) => join(slots(), n, 'start'))
          .filter((f) => existsSync(f) && readFileSync(f, 'utf8').includes(' '))
          .map((f) => Number(readFileSync(f, 'utf8').split(' ')[0]))
      : [];

  it('counts every start of the real executors, from objective to approval', async () => {
    const child = start();
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const code = await new Promise((r) => child.on('close', r));
    expect(out).toContain('programs: PASS; provider calls: 5 of at most 8');
    expect(code).toBe(0);
    const record = JSON.parse(
      readFileSync(join(dir, 'out', 'programs', 'record.json'), 'utf8'),
    ) as Record<string, unknown>;
    // Two for the plan, as the first one failed, one for the work, two for the review.
    expect(record).toMatchObject({
      kind: 'simulated (stand-in programs, no model called)',
      providerCalls: 5,
      refusedProviderCalls: 0,
      providerProcessesLeft: [],
      problems: [],
      roles: {
        implementer: { provider: 'claude-headless' },
        reviewer: { provider: 'codex-exec' },
      },
    });
  });

  it('fails wrong work whose own tests pass and whose reviewer approves it', async () => {
    const child = start('--defect');
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    expect(await new Promise((r) => child.on('close', r))).toBe(1);
    expect(out).toContain('Not approving: the finished work is not what was asked for.');
    expect(out).toContain('=== programs: FAIL');
    expect(out).not.toMatch(/PASS|approving [0-9a-f]{12} as the owner/);
    const record = JSON.parse(
      readFileSync(join(dir, 'out', 'programs', 'record.json'), 'utf8'),
    ) as { problems: string[] };
    expect(record).toMatchObject({
      objective: { status: 'ready_for_approval' },
      runs: expect.arrayContaining([
        expect.objectContaining({
          mode: 'implement',
          test: expect.objectContaining({ exitCode: 0 }),
        }),
      ]),
      reachedExpectedStatus: false,
    });
    expect(record.problems).toEqual([
      expect.stringContaining('hidden checks: itemCount adds up the quantities'),
    ]);
  });

  it.each<[string, NodeJS.Signals[]]>([
    ['Ctrl-C, pressed twice', ['SIGINT', 'SIGINT']],
    ['kill', ['SIGTERM']],
    ['a closed terminal', ['SIGHUP']],
    ['kill -9, which it cannot notice', ['SIGKILL']],
  ])('ends its providers after %s', async (_what, signals) => {
    const child = start('--hang');
    child.stdout.resume();
    child.stderr.resume();
    const closed = new Promise<number | null>((r) => child.on('close', r));
    try {
      for (let i = 0; i < 300 && !pids().length; i++) await wait(100);
      const [pid] = pids();
      await wait(1000);
      expect(alive(pid!)).toBe(true);
      for (const s of signals) {
        child.kill(s);
        await wait(200);
      }
      expect(await closed).not.toBe(0);
      for (let i = 0; i < 150 && alive(pid!); i++) await wait(100);
      expect(alive(pid!)).toBe(false);
      expect(pids()).toEqual([pid]);
      // Unless it was killed outright, it stays until the end and says how it ended.
      const file = join(dir, 'out', 'programs', 'record.json');
      expect(existsSync(file)).toBe(!signals.includes('SIGKILL'));
      if (existsSync(file))
        expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
          reachedExpectedStatus: false,
          providerCalls: 1,
          providerProcessesLeft: [],
        });
    } finally {
      child.kill('SIGKILL');
    }
  });
});

describe('the sign-in, before anything starts', () => {
  const claudeSays = (status: object) =>
    signInProblem('claude', standIn('claude', `echo '${JSON.stringify(status)}'`));
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

  it('is asked of the program itself', () => {
    expect(claudeSays({ loggedIn: true, loginExpiresAt: inHours(48) })).toBeNull();
    // Not every kind of sign-in has an end.
    expect(claudeSays({ loggedIn: true, loginExpiresAt: null })).toBeNull();
    expect(signInProblem('codex', standIn('codex', 'echo "Logged in using ChatGPT"'))).toBeNull();
    expect(started('claude').map((l) => l.trim())).toEqual(
      Array(2).fill(expect.stringMatching(/^start \d+ auth status$/)),
    );
    expect(started('codex').map((l) => l.trim())).toEqual([
      expect.stringMatching(/^start \d+ login status$/),
    ]);
  });

  it('is missing when the program says so, says nothing, or it ends too soon', () => {
    expect(claudeSays({ loggedIn: false, loginExpiresAt: null })).toBe('not signed in');
    expect(claudeSays({ loggedIn: true, loginExpiresAt: inHours(-1) })).toContain('ends at');
    expect(claudeSays({ loggedIn: true, loginExpiresAt: inHours(1) })).toContain('ends at');
    expect(claudeSays({})).toBe('not signed in');
    expect(signInProblem('claude', standIn('claude', 'echo hello'))).toContain('not understood');
    expect(signInProblem('claude', standIn('claude', 'exit 1'))).toBe('not signed in');
    expect(signInProblem('codex', standIn('codex', 'exit 1'))).toBe('not signed in');
  });

  it('fails closed when a reported expiry cannot be parsed', () => {
    expect(claudeSays({ loggedIn: true, loginExpiresAt: 'not-a-date' })).not.toBeNull();
  });

  it.each([
    ['is missing', {}],
    ['is empty', { loginExpiresAt: '' }],
    ['is a number', { loginExpiresAt: 4_000_000_000_000 }],
    ['is a list', { loginExpiresAt: ['2999-01-01T00:00:00Z'] }],
    ['is a day that does not exist', { loginExpiresAt: '2999-13-45T00:00:00Z' }],
    ['is the 30th of February', { loginExpiresAt: '2999-02-30T00:00:00Z' }],
    ['has no time zone', { loginExpiresAt: '2999-01-01T00:00:00' }],
    ['is in another form', { loginExpiresAt: '2999-01-01T00:00:00+00:00' }],
    ['has more behind it', { loginExpiresAt: '2999-01-01T00:00:00Z (or not)' }],
    ['has a second line', { loginExpiresAt: '2999-01-01T00:00:00Z\nx' }],
  ])('is not taken for granted when its end %s', (_, more) => {
    expect(claudeSays({ loggedIn: true, ...more })).toBe(
      'its answer about the sign-in was not understood',
    );
  });

  it('does not repeat arbitrary sign-in output in a preflight error', () => {
    const expiry = `${new Date(Date.now() + 3_600_000).toUTCString()} (PRIVATE_SENTINEL)`;
    expect(claudeSays({ loggedIn: true, loginExpiresAt: expiry })).not.toContain(
      'PRIVATE_SENTINEL',
    );
    const loud = 'echo PRIVATE_SENTINEL; echo PRIVATE_SENTINEL >&2; exit';
    for (const name of ['claude', 'codex'] as const)
      for (const code of [0, 1])
        expect(signInProblem(name, standIn(name, `${loud} ${code}`)) ?? '').not.toContain(
          'PRIVATE_SENTINEL',
        );
  });

  it('is that of a run: a token of this terminal does not count', () => {
    const body = 'printf \'{"loggedIn":%s}\' "${CLAUDE_CODE_OAUTH_TOKEN:-false}"';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'true';
    try {
      expect(signInProblem('claude', standIn('claude', body))).toBe('not signed in');
    } finally {
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    }
  });
});
