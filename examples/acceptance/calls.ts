/**
 * The bounds of a stage's providers (docs/acceptance.md): how often their programs may start, for how
 * long, and how they are stopped. They hold where a program starts, not where YCS asks for an answer.
 * An executor starts its program again by itself, for example without an option that an older version
 * does not know, and nothing around `execute` can see that.
 */
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import {
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  ExecutorError,
  codexPlaces,
  providerEnv,
  type ExecuteInput,
  type Executor,
} from '../../packages/client/src/runtime';

/** As one word for `sh`, whatever is in it. */
export const shellWord = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Starts of the providers' programs in one stage, all of them together. Each one takes a numbered
 * folder that nobody else can take, so there are never more than `max`, whoever asks, how often and
 * from which process. The folder is the only record: nothing gives a start back, and once one is
 * missing from it nobody can say how many there were, so nothing starts any more.
 */
export class CallBudget {
  /** Starts per run: one that is replayed from its checkpoint must not start its provider again. */
  readonly byRun = new Map<string, number>();
  private readonly stopFile: string;
  private readonly refusals: string;
  /** The most starts that were ever on record here. */
  private seen = 0;

  constructor(
    readonly max: number,
    /** Belongs to this stage alone. */
    readonly dir: string,
    /** No program starts after this, and none goes on. */
    readonly until: Date = new Date(Date.now() + 60 * 60_000),
  ) {
    if (!Number.isInteger(max) || max < 0) throw new Error(`not a number of calls: ${max}`);
    if (Number.isNaN(until.getTime())) throw new Error('not a time for the stage to end');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.stopFile = join(dir, 'stopped');
    this.refusals = join(dir, 'refused');
  }

  private slots = () => readdirSync(this.dir).filter((n) => /^\d+$/.test(n));
  /** Never fewer than were seen before, also when the record has lost some. */
  get used() {
    return Math.max(this.seen, this.slots().length);
  }
  /** Why the numbers here do not say how often the providers were started, or null. */
  get problem() {
    return this.intact() ? null : 'the record of the provider calls is incomplete';
  }
  get refused() {
    return this.refusedOf().length;
  }
  private refusedOf = (name?: string) =>
    (existsSync(this.refusals) ? readFileSync(this.refusals, 'utf8') : '')
      .split('\n')
      .filter((l) => l && (!name || l === name));
  /** Who started, and as which process. Empty while a program is only just starting. */
  private starts = () =>
    this.slots().flatMap((n) => {
      const file = join(this.dir, n, 'start');
      if (!existsSync(file)) return [];
      const [pid, name] = readFileSync(file, 'utf8').trim().split(' ');
      return [{ pid: Number(pid), name: name! }];
    });

  /**
   * Are all starts still on record? They are taken in order, so each one below the highest is there,
   * and there are never fewer than before.
   */
  private intact(): boolean {
    const taken = new Set(this.slots().map(Number));
    const [highest, before] = [Math.max(0, ...taken), this.seen];
    this.seen = Math.max(before, highest);
    // Asked again one by one: a listing can miss a folder that was made while it was read.
    for (let n = 1; n <= this.seen; n++)
      if (!taken.has(n) && !existsSync(join(this.dir, String(n)))) return false;
    return true;
  }

  private refuse(name: string): ExecutorError {
    appendFileSync(this.refusals, `${name}\n`);
    return this.refusal();
  }
  /** Not retried by YCS: the owner is told and the work stops. */
  private refusal = () =>
    new ExecutorError(
      'forbidden',
      !this.intact()
        ? 'the record of its calls is incomplete, so this stage calls no provider any more'
        : existsSync(this.stopFile)
          ? 'this stage was stopped, so it calls no provider any more'
          : `this stage may call its providers ${this.max} times, and has done so`,
    );
  private closed = () =>
    !this.intact() || existsSync(this.stopFile) || !(Date.now() < this.until.getTime());

  /** An executor without a program of its own: every answer takes a start. */
  count(executor: Executor): Executor {
    return this.only(executor, async (input) => {
      if (this.closed() || !this.take('scripted')) throw this.refuse('scripted');
      this.add(input, 1);
      return executor.execute(input);
    });
  }
  private add({ run }: ExecuteInput, starts: number) {
    this.byRun.set(run.id, (this.byRun.get(run.id) ?? 0) + starts);
  }

  private take(name: string): boolean {
    for (let n = 1; n <= this.max; n++)
      try {
        mkdirSync(join(this.dir, String(n)));
        writeFileSync(join(this.dir, String(n), 'start'), `0 ${name}\n`, { flag: 'wx' });
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    return false;
  }

  /**
   * The executor of a real provider, whose program is the one that `guard` made. That one counts, so
   * here is only what the worker is told when it refused. One answer at a time under each `name`.
   */
  watch(executor: Executor, name: string, change: (input: ExecuteInput) => ExecuteInput): Executor {
    const startsOf = () => this.starts().filter((s) => s.name === name).length;
    return this.only(executor, async (input) => {
      if (this.closed() || this.used >= this.max) throw this.refuse(name);
      const [started, refused] = [startsOf(), this.refusedOf(name).length];
      try {
        const answer = await executor.execute(change(input));
        if (startsOf() > started && this.intact()) return answer;
        // It came from a program that nothing counted.
        this.stop();
        throw new ExecutorError('forbidden', 'an answer without a call on record is not taken');
      } catch (e) {
        // Whatever the executor made of it. Its own word for a cancelled run stays.
        if (input.signal.aborted || this.refusedOf(name).length === refused) throw e;
        throw this.refusal();
      } finally {
        this.add(input, startsOf() - started);
      }
    });
  }

  /**
   * Nothing but answers. A worker also asks an executor for its models, its limits and whether it
   * draws, each time it starts, and each question starts the provider's program.
   */
  private only(executor: Executor, execute: Executor['execute']): Executor {
    return {
      name: executor.name,
      // It answers no questions of other people's AIs.
      closes: () => Promise.resolve(false),
      execute,
      ...(executor.close ? { close: () => executor.close!() } : {}),
    };
  }

  /**
   * A program to start in place of `bin`. It takes a start or refuses, and then becomes `bin`, as the
   * same process. Beside it a guard ends it, with all that it started, when the stage is stopped or
   * out of time, or when the harness is gone, even if that was killed and could not clean up.
   * `more`: arguments that every start gets.
   */
  guard(name: string, bin: string, more: string[] = []): string {
    if (!/^\w+$/.test(name) || !isAbsolute(bin)) throw new Error(`cannot guard ${name}: ${bin}`);
    mkdirSync(join(this.dir, 'bin'), { recursive: true, mode: 0o700 });
    const file = join(this.dir, 'bin', name);
    const program = `#!/bin/sh
dir=${shellWord(resolve(this.dir))}
over() {
  [ -e "$dir/stopped" ] || [ ! -d "$dir" ] || ! kill -0 ${process.pid} 2>/dev/null ||
    ! [ "$(/bin/date +%s)" -lt ${Math.floor(this.until.getTime() / 1000)} ] 2>/dev/null
}
# A later start is on record and this one is not: it was removed, so the count is wrong.
missing() {
  m=$n
  while [ "$m" -lt ${this.max} ]; do
    m=$((m + 1))
    [ -e "$dir/$m" ] && [ ! -e "$dir/$n" ] && return 0
  done
  return 1
}
n=1
over && n=${this.max + 1}
while [ "$n" -le ${this.max} ]; do
  if missing; then
    : > "$dir/stopped"
    break
  fi
  # The file decides, not the folder: the mkdir of Ubuntu 26.04 gives one folder to two at once.
  if /bin/mkdir "$dir/$n" 2>/dev/null && (set -C; echo "$$ ${name}" > "$dir/$n/start") 2>/dev/null; then
    (
      trap '' TERM
      while /bin/sleep 1; do
        kill -0 $$ 2>/dev/null || exit 0
        over || continue
        kill -TERM -$$ 2>/dev/null || kill -TERM $$
        /bin/sleep 5
        kill -KILL -$$ 2>/dev/null || kill -KILL $$
        exit 0
      done
    ) </dev/null >/dev/null 2>&1 &
    exec ${shellWord(bin)} "$@" ${more.map(shellWord).join(' ')}
  fi
  n=$((n + 1))
done
echo ${name} >> "$dir/refused"
echo 'not started: the acceptance stage is over, or has no provider call left' >&2
exit 77
`;
    // The review stage has a new executor for each case, under the same bounds.
    if (!existsSync(file)) writeFileSync(file, program, { mode: 0o700, flag: 'wx' });
    else if (readFileSync(file, 'utf8') !== program) throw new Error(`${file} guards another one`);
    return file;
  }

  /** From here on nothing starts, and what runs is ended by its guard. A person can make the file too. */
  stop() {
    writeFileSync(this.stopFile, '');
  }

  /** Stops, and waits until all that was started is gone. Returns the processes that are not. */
  async ended(waitMs = 10_000): Promise<number[]> {
    this.stop();
    const alive = () =>
      this.starts().flatMap(({ pid }) => {
        if (!pid) return [];
        try {
          process.kill(-pid, 0); // the whole group, which outlives its first process
          return [pid];
        } catch (e) {
          return (e as NodeJS.ErrnoException).code === 'ESRCH' ? [] : [pid];
        }
      });
    for (const end = Date.now() + waitMs; alive().length && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 200));
    return alive();
  }
}

/** The program's full path, or null. The guard starts exactly this one. */
export function programPath(bin: string, path = process.env.PATH ?? ''): string | null {
  const places = bin.includes('/')
    ? [resolve(bin)]
    : path.split(delimiter).flatMap((d) => (isAbsolute(d) ? [join(d, bin)] : []));
  const found = places.find((p) => {
    try {
      accessSync(p, constants.X_OK);
      return statSync(p).isFile();
    } catch {
      return false;
    }
  });
  return found ?? null;
}

/** Longest for one start of a provider's program. */
export const CALL_MINUTES = 10;
/** Claude Code stops one start by itself past this, by its own estimate of what it would cost. */
export const CALL_USD = 3;

/**
 * The real providers of a live stage, and the only place that makes them. Claude plans and
 * implements, without commands or the web. Codex reviews: its commands read the checkout, not the
 * person's home folder, and it has no web. Where that lock does not hold, Codex does not start.
 */
export function liveExecutors(
  budget: CallBudget,
  bins: { claude: string; codex: string },
  /** The stage's folder, closed to the reviewer's commands but for the repository under review. */
  at: { root: string; repo: string },
): { claude: Executor; codex: Executor } {
  const find = (bin: string) => {
    const path = programPath(bin);
    if (!path) throw new Error(`no such program: ${bin}`);
    return path;
  };
  const [claude, codex] = [find(bins.claude), find(bins.codex)];
  const timeoutMs = CALL_MINUTES * 60_000;
  return {
    claude: budget.watch(
      new ClaudeHeadlessExecutor({
        bin: budget.guard('claude', claude, ['--max-budget-usd', String(CALL_USD)]),
        timeoutMs,
      }),
      'claude',
      (input) => input,
    ),
    codex: budget.watch(
      new CodexExecExecutor({ bin: budget.guard('codex', codex), timeoutMs }),
      'codex',
      (input) => {
        if (!input.review || !input.readOnly)
          throw new ExecutorError('forbidden', 'in this experiment Codex only reviews');
        // Claude says by the way how much of the plan is used. Codex is asked, every minute, and each
        // question is a start of its program: it would use up the starts that are for answers.
        const { onUsage: _asked, ...rest } = input;
        return {
          ...rest,
          closed: { root: at.root },
          // Where Codex lies: its lock looks beside the program it is given, which is the guard.
          readDirs: [at.repo, ...codexPlaces(codex)],
        };
      },
    ),
  };
}

/** A stage takes up to an hour, and a sign-in that ends in it would end the stage too. */
const SIGNED_IN_FOR_MS = 2 * 3_600_000;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
const NOT_UNDERSTOOD = 'its answer about the sign-in was not understood';

/**
 * Whether a run could use its person's sign-in, by what the program itself says in a run's
 * environment. It calls no model. Null: yes. Otherwise why not.
 */
export function signInProblem(name: 'claude' | 'codex', program: string): string | null {
  const args = name === 'claude' ? ['auth', 'status'] : ['login', 'status'];
  let said: string;
  try {
    said = execFileSync(program, args, {
      ...{ encoding: 'utf8', timeout: 20_000, env: providerEnv() },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return 'not signed in';
  }
  if (name === 'codex') return null;
  try {
    const s = JSON.parse(said) as { loggedIn?: unknown; loginExpiresAt?: unknown };
    if (s.loggedIn !== true) return 'not signed in';
    // It says so itself where a sign-in has no end.
    if (s.loginExpiresAt === null) return null;
    const until = typeof s.loginExpiresAt === 'string' ? s.loginExpiresAt : '';
    const end = UTC.test(until) ? Date.parse(until) : NaN;
    // In our words: nothing that the program wrote is repeated.
    const at = Number.isNaN(end) ? '' : new Date(end).toISOString();
    // The second: a day that does not exist, such as the 30th of February.
    if (!at || at.slice(0, 19) !== until.slice(0, 19)) return NOT_UNDERSTOOD;
    return end < Date.now() + SIGNED_IN_FOR_MS ? `the sign-in ends at ${at}` : null;
  } catch {
    return NOT_UNDERSTOOD;
  }
}
