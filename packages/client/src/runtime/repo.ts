/**
 * Repository-aware runs (protocol 1.6.0). Everything here happens on the owner's machine:
 *
 * - The allowlist (~/.config/ycs/repositories.json, per OS account) maps a project repository name
 *   to a local path, a base branch and the test commands that may run in it. Only a person at a
 *   terminal edits it (`ycs repo allow`); the backend never learns paths or commands.
 * - Each implement run gets its own worktree and branch, so the owner's checkout (and any
 *   uncommitted work in it) is never touched. Review runs get a detached worktree of one commit.
 *   (1.16.0) An AI keeps its worktree through a chat, with a new branch for each answer.
 * - The worker, not the agent, stages, checks scope, commits, runs tests in an OS sandbox, and
 *   detects merge conflicts with the current base. Only a chat's changes are pushed (push.ts).
 */
import { superviseTree } from './process-tree';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve as from, sep } from 'node:path';
import type { Run, RunTestResult, RunWorkspaceResult } from '@ycs/protocol';
import {
  BranchName,
  GitSha,
  WHOLE_REPOSITORY,
  normalizeClaimPath,
  protectedMatches,
  redactSecrets,
  redactedHead,
  redactedTail,
} from '@ycs/protocol';
import { testCounts } from '../cli-parse';
import { userFolder } from '../user-folder';
import { AGENT_CONFIG } from './agent-config';
import { ExecutorError, baseEnv } from './executor';
import type { ProjectRules } from './own/program';

export interface AllowedRepository {
  path: string;
  baseBranch: string;
  /** name -> argv (no shell). */
  tests: Record<string, string[]>;
  /** Extra absolute paths sandboxed tests may read (e.g. a package store), granted by the owner. */
  sandboxReadPaths?: string[];
  addedAt: string;
  addedBy: string;
}
interface AllowlistFile {
  version: 1;
  repositories: Record<string, AllowedRepository>;
}

let allowlistOverride: string | null = null;
/** The Agentycs app keeps its own; tests do too. */
export function setRepoAllowlistFile(path: string | null): void {
  allowlistOverride = path;
}
export function repoAllowlistFile(): string {
  return allowlistOverride ?? join(userFolder(), 'repositories.json');
}
export function defaultWorktreeRoot(): string {
  return join(userInfo().homedir, '.local', 'share', 'ycs', 'worktrees');
}

function readAllowlist(): AllowlistFile {
  const f = repoAllowlistFile();
  if (!existsSync(f)) return { version: 1, repositories: {} };
  const d = JSON.parse(readFileSync(f, 'utf8')) as AllowlistFile;
  return { version: 1, repositories: d.repositories ?? {} };
}

/** For using repositories: an unreadable list allows nothing. */
export function loadAllowlist(): AllowlistFile {
  try {
    return readAllowlist();
  } catch {
    return { version: 1, repositories: {} };
  }
}

/** For changing the list: treating an unreadable one as empty would erase what it holds. */
function editAllowlist(): AllowlistFile {
  try {
    return readAllowlist();
  } catch (e) {
    throw new Error(
      `${repoAllowlistFile()} cannot be read (${(e as Error).message}); fix or remove it first`,
    );
  }
}

function saveAllowlist(d: AllowlistFile) {
  const f = repoAllowlistFile();
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify(d, null, 2) + '\n', { mode: 0o600 });
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;

/** Human action (the CLI requires an interactive terminal). Validates that the path is a repo root. */
export async function allowRepository(
  name: string,
  path: string,
  o: { baseBranch?: string; tests?: Record<string, string[]>; sandboxReadPaths?: string[] } = {},
): Promise<AllowedRepository> {
  if (!name || name.length > 120) throw new Error('repository name required');
  if (!isAbsolute(path)) throw new Error('give an absolute path');
  const real = realpathSync(path);
  const top = (await git(['rev-parse', '--show-toplevel'], real)).trim();
  if (realpathSync(top) !== real) throw new Error(`${path} is not the root of a git repository`);
  for (const [t, argv] of Object.entries(o.tests ?? {})) {
    if (!NAME.test(t)) throw new Error(`test name "${t}": use a short lowercase name`);
    if (!argv.length) throw new Error(`test "${t}" has no command`);
  }
  const home = userInfo().homedir;
  for (const r of o.sandboxReadPaths ?? []) {
    if (!isAbsolute(r)) throw new Error(`--read ${r}: give an absolute path`);
    if (r === '/' || r === home || home.startsWith(`${r.replace(/\/$/, '')}/`))
      throw new Error(`--read ${r}: too broad (it would expose your home directory)`);
  }
  const baseBranch = o.baseBranch ?? 'main';
  await git(['rev-parse', '--verify', '--end-of-options', `${baseBranch}^{commit}`], real);
  const d = editAllowlist();
  const entry: AllowedRepository = {
    path: real,
    baseBranch,
    tests: o.tests ?? {},
    ...(o.sandboxReadPaths?.length ? { sandboxReadPaths: o.sandboxReadPaths } : {}),
    addedAt: new Date().toISOString(),
    addedBy: userInfo().username,
  };
  d.repositories[name] = entry;
  saveAllowlist(d);
  return entry;
}

export function revokeRepository(name: string): boolean {
  const d = editAllowlist();
  if (!d.repositories[name]) return false;
  delete d.repositories[name];
  saveAllowlist(d);
  return true;
}

export function allowedRepository(name: string): AllowedRepository {
  const e = loadAllowlist().repositories[name];
  if (!e)
    throw new ExecutorError(
      'forbidden',
      `repository "${name}" is not on this machine's allowlist (the owner runs: ycs repo allow ${name} <path>)`,
    );
  if (!existsSync(e.path))
    throw new ExecutorError('forbidden', `allowlisted path for "${name}" no longer exists`);
  return e;
}

// --- git -----------------------------------------------------------------------------------------

export function gitEnv(): NodeJS.ProcessEnv {
  const env = baseEnv();
  // Never let an inherited GIT_DIR or index redirect commands to another repository.
  for (const k of Object.keys(env)) if (/^GIT_/.test(k)) delete env[k];
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
}

/**
 * Where git keeps each checkout that an AI works in, and what the link to it says: asked of the
 * repository when the checkout is made or taken up, never of the checkout. An AI writes files in its
 * checkout, and `.git` there is one of them: left to itself, git would read whatever repository that
 * names, with the programs its settings name (filters, a diff or a signing program, a monitor).
 */
const checkouts = new Map<string, { gitDir: string; link: string }>();

/** The repository's own record of a checkout at `dir`, if it has one. */
async function recordOf(entry: AllowedRepository, dir: string): Promise<string | null> {
  try {
    const at = realpathSync(dir);
    const common = await git(
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      entry.path,
    );
    const records = join(realpathSync(common.trim()), 'worktrees');
    for (const id of readdirSync(records)) {
      const record = join(records, id);
      try {
        const link = from(record, readFileSync(join(record, 'gitdir'), 'utf8').trim());
        if (basename(link) === '.git' && realpathSync(dirname(link)) === at) return record;
      } catch {
        // Its checkout is gone.
      }
    }
  } catch {
    // No checkout, or none yet.
  }
  return null;
}

/**
 * From here on our git reads this checkout's files and the repository's own record of it, whatever is
 * at `.git` there. False, and nothing is known of it: it is not the repository's, or its link is not
 * the file that git wrote.
 */
async function knowCheckout(entry: AllowedRepository, dir: string): Promise<boolean> {
  checkouts.delete(dir);
  const gitDir = await recordOf(entry, dir);
  if (!gitDir) return false;
  try {
    const file = join(dir, '.git');
    if (!lstatSync(file).isFile()) return false;
    const link = readFileSync(file, 'utf8');
    const to = /^gitdir: (.*)$/m.exec(link)?.[1];
    if (!to || realpathSync(from(dir, to)) !== gitDir) return false;
    checkouts.set(dir, { gitDir, link });
    return true;
  } catch {
    return false;
  }
}

const MOVED = 'the code changed the link to its repository';
/**
 * The alarm, not the lock: our git does not read the link (see `checkouts`), but code that replaced
 * it tried to steer us, and nothing of it is kept.
 */
export function assertLinked(dir: string): void {
  const known = checkouts.get(dir);
  if (!known) return;
  const file = join(dir, '.git');
  let same = false;
  try {
    same = lstatSync(file).isFile() && readFileSync(file, 'utf8') === known.link;
  } catch {
    // Gone, or not to be read.
  }
  if (!same) throw new ExecutorError('forbidden', MOVED);
}

/** Git with repository hooks, external diff and textconv disabled: content under review is untrusted. */
export function git(
  args: string[],
  cwd: string,
  o: { allowExit?: number[]; timeoutMs?: number; plain?: string[] } = {},
): Promise<string> {
  // With these two set, git does not look for a `.git` at all.
  const known = checkouts.get(cwd);
  return new Promise((resolve, reject) => {
    const child = spawn(
      'git',
      [
        ...['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...(o.plain ?? [])],
        ...args,
      ],
      {
        cwd,
        env: known ? { ...gitEnv(), GIT_DIR: known.gitDir, GIT_WORK_TREE: cwd } : gitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    let err = '';
    // Decoded as a stream: a character (in a file name, say) may be split across two chunks.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (out += d));
    child.stderr.on('data', (d: string) => (err += d));
    const t = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? 60_000);
    child.on('error', (e) => {
      clearTimeout(t);
      reject(new ExecutorError('unavailable', `git: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code === 0 || o.allowExit?.includes(code ?? -1)) resolve(out);
      else
        reject(
          new ExecutorError('error', `git ${args[0]} failed: ${(err || out).trim().slice(0, 300)}`),
        );
    });
  });
}

/**
 * Git's settings with such names that are not empty. Their person made them, and each names a program.
 * But the repository says for which files, and anybody who wrote a commit may have said so.
 */
async function programsOfGit(cwd: string, names: string): Promise<string[]> {
  const known = await git(['config', '-z', '--get-regexp', names], cwd, { allowExit: [1] });
  // Of the same name the last one counts.
  const last = new Map<string, string>();
  for (const l of known.split('\0').filter(Boolean)) {
    const [key, ...value] = l.split('\n');
    last.set(key!, value.join('\n'));
  }
  const some = [...last].flatMap(([key, value]) => (value ? [key] : []));
  const odd = some.find((key) => key.includes('='));
  if (odd)
    throw new ExecutorError('forbidden', `git cannot be told to leave out ${odd.slice(0, 80)}`);
  return some;
}
/** What it runs on files as it writes or compares them. */
const FILTERS = 'filter\\..*\\.(clean|smudge|process)';
/** What it merges files with. */
const DRIVERS = 'merge\\..*\\.driver';

/**
 * For wherever nobody was asked: with this as `plain` git starts none of these. It writes files as they
 * are in the commit, and merges them as it does by itself, and as GitHub does. (A program that shows a
 * difference is left out by `--no-ext-diff --no-textconv`.)
 */
export async function gitAlone(cwd: string): Promise<string[]> {
  const off = (await programsOfGit(cwd, `^(${FILTERS}|${DRIVERS})$`)).flatMap((key) =>
    key.startsWith('merge.')
      ? [`${key}=git merge-file -q --marker-size=%L %A %O %B || exit 1`]
      : [`${key}=`, `${key.slice(0, key.lastIndexOf('.'))}.required=false`],
  );
  // Else a merge puts every version of a file through the filters first.
  return ['merge.renormalize=false', ...off].flatMap((o) => ['-c', o]);
}

/**
 * A branch that the server names, before git is given it. Git reads "-x" as an option and "a..b" or
 * "@{-1}" as something else than one branch, and the server may be anybody's.
 */
export function namedBranch(name: string): string {
  if (!BranchName.safeParse(name).success)
    throw new ExecutorError('forbidden', `not a branch name: ${String(name).slice(0, 80)}`);
  return name;
}
/** Likewise a commit. */
export function namedCommit(sha: string): string {
  if (!GitSha.safeParse(sha).success)
    throw new ExecutorError('forbidden', `not a commit: ${String(sha).slice(0, 80)}`);
  return sha;
}

export const runBranch = (run: Pick<Run, 'id'>) => `ycs/${run.id.toLowerCase()}`;

export interface Worktree {
  dir: string;
  branch?: string;
  baseCommit: string;
  /** The base ref (branch) the run started from. */
  baseRef: string;
  reused: boolean;
  /** The checkout of the answer before, as that left it. */
  stays?: boolean;
  /** The branch it was to go on from is gone. */
  startedOver?: boolean;
  /** It was made before anybody asked. */
  ready?: boolean;
  /** Nobody was asked about it: git starts no program for it (`gitAlone`). */
  unasked?: boolean;
}

export async function discardCheckout(entry: AllowedRepository, dir: string) {
  checkouts.delete(dir);
  await git(['worktree', 'remove', '--force', dir], entry.path, { allowExit: [128] });
  rmSync(dir, { recursive: true, force: true });
  await git(['worktree', 'prune'], entry.path);
}

/** A new detached checkout at `dir` that holds exactly `commit`; whatever was there is discarded. */
async function freshCheckout(
  entry: AllowedRepository,
  dir: string,
  commit: string,
  baseRef: string,
  unasked = false,
): Promise<Worktree> {
  if (existsSync(dir)) await discardCheckout(entry, dir);
  await git(['worktree', 'add', '--detach', dir, commit], entry.path, {
    plain: unasked ? await gitAlone(entry.path) : [],
  });
  const wt = { dir, baseCommit: commit, baseRef, reused: false, unasked };
  if (!(await knowCheckout(entry, dir))) throw new ExecutorError('error', `no checkout at ${dir}`);
  await isolateAgentConfig(wt);
  await assertPristine(wt, commit);
  return wt;
}

/** Whether the checkout is still one of this repository, before git is asked anything in it. */
async function linkedTo(entry: AllowedRepository, dir: string): Promise<boolean> {
  const plain = join(entry.path, '.git');
  const common = lstatSync(plain, { throwIfNoEntry: false })?.isDirectory()
    ? plain
    : await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], entry.path);
  try {
    const at = /^gitdir: (.*)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))![1]!;
    return dirname(realpathSync(at)) === join(realpathSync(common.trim()), 'worktrees');
  } catch {
    return false;
  }
}

const placeOf = (root: string, repository: string) =>
  join(root, repository.replace(/[^a-zA-Z0-9._-]/g, '_'));

/** Its folder's name begins with this. */
export const SPARE = 'spare-';

/**
 * Writing all files of a repository takes a second or more, and somebody waits for a new chat's first
 * answer. So where this AI works, a checkout that nobody has used yet lies ready for the next chat.
 */
export async function keepSpare(
  entry: AllowedRepository,
  repository: string,
  root: string,
  agentId: string,
  /** It just read this repository for somebody, also without a chat of its own there. */
  worked = false,
): Promise<void> {
  const place = placeOf(root, repository);
  const spare = join(place, `${SPARE}${agentId}`);
  if (!existsSync(place)) return;
  if (!worked && !readdirSync(place).some((d) => d.endsWith(`-${agentId}`))) return;
  if (existsSync(spare)) {
    if (await linkedTo(entry, spare)) return;
    await discardCheckout(entry, spare);
  }
  // Nobody was asked yet, so nothing may run for it. Here that is rare: then each chat makes its own.
  if ((await programsOfGit(entry.path, `^${FILTERS}$`)).length) return;
  // Under another name until it is whole: a chat may ask for it at any time.
  const making = `${spare}-new`;
  if (existsSync(making)) await discardCheckout(entry, making);
  await git(['worktree', 'add', '--detach', making, entry.baseBranch], entry.path, {
    plain: await gitAlone(entry.path),
  });
  // Git reads every file again that is as new as its list of them. A moment later it need not.
  await new Promise((r) => setTimeout(r, 1100));
  await git(['update-index', '-q', '--refresh'], making, {
    ...{ allowExit: [1], plain: await gitAlone(making) },
  });
  await git(['worktree', 'move', making, spare], entry.path);
}

/** The one that lies ready becomes `dir`, at `ref`. Any doubt, and a new one is made. */
async function takeSpare(
  entry: AllowedRepository,
  spare: string,
  dir: string,
  ref: string,
  branch?: string,
  /** `gitAlone`, where nobody was asked. */
  plain: string[] = [],
): Promise<boolean> {
  if (!existsSync(spare) || !(await linkedTo(entry, spare))) return false;
  try {
    await git(['worktree', 'move', spare, dir], entry.path);
    if (!(await knowCheckout(entry, dir))) throw new Error('not ours');
    const all = ['status', '--porcelain=v1', '--untracked-files=all', '--ignored'];
    if ((await git(all, dir, { plain })).trim()) throw new Error('somebody used it');
    // Only what changed since it was made is written.
    await git(['checkout', '-q', ...(branch ? ['-b', branch] : ['--detach']), ref], dir, { plain });
    return true;
  } catch {
    await discardCheckout(entry, dir);
    if (branch) await git(['branch', '-q', '-D', branch], entry.path, { allowExit: [1] });
    return false;
  }
}

/** Idempotent: a reclaimed attempt finds and reuses its worktree. */
export async function provisionWorktree(
  entry: AllowedRepository,
  run: Run,
  root: string,
  /** Gets a chat's earlier changes from GitHub when they were made on another computer. */
  getBase: () => Promise<'here' | 'gone' | 'elsewhere'> = () => Promise.resolve('elsewhere'),
  /**
   * (1.19.0) Its person trusts what the repository tells and brings its agents: they find it. Known
   * before, as git may run programs on the files that it writes.
   */
  trusted = false,
): Promise<Worktree> {
  const ws = run.workspace;
  if (!ws) throw new ExecutorError('forbidden', 'run has no workspace');
  if (ws.baseRef) namedBranch(ws.baseRef);
  // A commit, or for a teammate's question the branch that everybody has.
  if (run.mode === 'review') namedBranch(ws.commit ?? '');
  const place = placeOf(root, ws.repository);
  // Runs from before 1.16.0 have one each.
  const own = join(place, run.id);
  const dir = run.chatId && !existsSync(own) ? join(place, `${run.chatId}-${run.agent.id}`) : own;
  mkdirSync(place, { recursive: true });
  const spare = run.agent ? join(place, `${SPARE}${run.agent.id}`) : '';
  let baseRef = ws.baseRef ?? entry.baseBranch;
  // Before our git is asked anything in it: the AI of an earlier attempt or answer worked there.
  const ours = existsSync(dir) && (await knowCheckout(entry, dir));
  if (run.mode === 'review') {
    const commit = (
      await git(['rev-parse', '--verify', '--end-of-options', `${ws.commit}^{commit}`], entry.path)
    ).trim();
    // Never reuse a review checkout (1.7.0): whatever a crashed attempt left in it, modified,
    // staged, untracked or ignored, is discarded with it. Each attempt reviews a fresh tree, so
    // it does not take the one that lies ready either. Nobody is asked about it, so git runs nothing.
    // A teammate's question only reads and is no judgement, and somebody waits: that one takes it.
    if (run.question && !existsSync(dir)) {
      const plain = await gitAlone(entry.path);
      if (await takeSpare(entry, spare, dir, commit, undefined, plain)) {
        const wt = { dir, baseCommit: commit, baseRef, reused: false, unasked: true, ready: true };
        try {
          await isolateAgentConfig(wt);
          await assertPristine(wt, commit);
          return wt;
        } catch {
          // Any doubt, and a new one is made.
        }
      }
    }
    return freshCheckout(entry, dir, commit, baseRef, true);
  }
  const branch = runBranch(run);
  const isBase = async (ref: string) =>
    (
      await git(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
        entry.path,
        {
          allowExit: [1],
        },
      )
    ).trim();
  let stays = false;
  if (run.chatId && existsSync(dir)) {
    // Somebody waits for each of these, so all are asked at once.
    const [head, at, base, taken, changed] = await Promise.all([
      ours ? git(['rev-parse', '--abbrev-ref', 'HEAD'], dir) : '',
      ours ? git(['rev-parse', 'HEAD'], dir) : '',
      isBase(baseRef),
      isBase(`refs/heads/${branch}`),
      ours ? checkoutStatus(dir) : '',
    ]);
    if (head.trim() !== branch) {
      stays = ours && !taken && at.trim() === base && !changed.trim();
      if (stays) {
        await git(['checkout', '-q', '-b', branch], dir);
        const wt = { ...{ dir, branch, baseCommit: base, baseRef }, ...{ reused: true, stays } };
        await (trusted ? showAgentConfig(wt) : isolateAgentConfig(wt));
        return wt;
      }
      await discardCheckout(entry, dir);
    }
  }
  if (existsSync(dir)) {
    if (!ours) throw new ExecutorError('forbidden', MOVED);
    const head = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim();
    if (head !== branch)
      throw new ExecutorError('error', `worktree ${dir} is on ${head}, not ${branch}`);
    // An attempt before this one started over, because its base was gone.
    const startedOver = !!run.chatId && !(await isBase(baseRef));
    if (startedOver) baseRef = entry.baseBranch;
    const baseCommit = (
      await git(['merge-base', '--end-of-options', branch, baseRef], entry.path)
    ).trim();
    const wt = {
      ...{ dir, branch, baseCommit, baseRef, reused: true, stays },
      ...(startedOver ? { startedOver } : {}),
    };
    await (trusted ? showAgentConfig(wt) : isolateAgentConfig(wt));
    return wt;
  }
  const [exists, there] = await Promise.all([isBase(`refs/heads/${branch}`), isBase(baseRef)]);
  let startedOver = false;
  if (!there) {
    if (!run.chatId) throw new ExecutorError('error', `no such branch or commit: ${baseRef}`);
    const got = await getBase();
    if (got === 'elsewhere')
      throw new ExecutorError(
        'forbidden',
        'The changes so far are on another computer. Choose the AI that made them.',
      );
    if (got === 'gone') {
      startedOver = true;
      baseRef = entry.baseBranch;
    }
  }
  let ready = false;
  if (exists) await git(['worktree', 'add', dir, branch], entry.path);
  else {
    ready = !!run.chatId && (await takeSpare(entry, spare, dir, baseRef, branch));
    if (!ready)
      await git(['worktree', 'add', '-b', branch, '--end-of-options', dir, baseRef], entry.path);
  }
  if (!(await knowCheckout(entry, dir))) throw new ExecutorError('error', `no checkout at ${dir}`);
  const baseCommit = (
    await git(['merge-base', '--end-of-options', branch, baseRef], entry.path)
  ).trim();
  const wt = {
    ...{ dir, branch, baseCommit, baseRef, reused: !!exists },
    ...(startedOver ? { startedOver } : {}),
    ...(ready ? { ready } : {}),
  };
  await (trusted ? showAgentConfig(wt) : isolateAgentConfig(wt));
  return wt;
}

// --- repository instructions and agent configuration ----------------------------------------------

/**
 * Version of the isolation below. A provider session started under another version (or none) is
 * never resumed for a repository run.
 */
export const INSTRUCTION_ISOLATION = 1;
/** Files that coding agents read as instructions or configuration, at any depth (case-insensitive). */
const AGENT_FILES = new Set(AGENT_CONFIG.files.map((f) => f.toLowerCase()));
/** Directories of agent settings, hooks, skills, commands and MCP configuration, at any depth. */
const AGENT_DIRS = new Set(AGENT_CONFIG.dirs);

/** Is this repository path an agent instruction or configuration file? */
export function isAgentConfigPath(path: string): boolean {
  const parts = normalizeClaimPath(path)
    .split('/')
    .filter(Boolean)
    .map((p) => p.toLowerCase());
  return (
    parts.some((p, i) => i < parts.length - 1 && AGENT_DIRS.has(p)) ||
    AGENT_FILES.has(parts.at(-1) ?? '') ||
    AGENT_DIRS.has(parts.at(-1) ?? '')
  );
}

/** Every agent instruction or configuration path present in a worktree (not following links). */
export function findAgentConfig(dir: string): string[] {
  /** Of the folders above it, none is one of these. */
  const isOne = (name: string, rel: string) =>
    name.includes('\\')
      ? isAgentConfigPath(rel)
      : AGENT_FILES.has(name.toLowerCase()) || AGENT_DIRS.has(name.toLowerCase());
  const found: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (d === dir && e.name === '.git') continue;
      const full = join(d, e.name);
      const rel = relative(dir, full).split(sep).join('/');
      // (1.15.0) A repository inside this one brings its own settings, and git runs programs named
      // there as soon as it looks at the files. Nothing we do needs one.
      if (isOne(e.name, rel) || e.name.toLowerCase() === '.git') found.push(rel);
      else if (e.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * Repository instructions and agent configuration are untrusted (1.7.0): a repository must not
 * steer the agent working in it (Codex loads AGENTS.md from its working directory into the
 * model's context). The worker hides every such file from the run's worktree before the provider
 * starts: tracked ones are marked skip-worktree in this worktree's own index (so the run never
 * commits their removal) and deleted from disk. It then fails closed if any remain, or if an
 * ancestor directory the providers search holds instructions.
 *
 * The originals stay in git: a review sees changes to them in the diff, as data.
 */
export async function isolateAgentConfig(wt: Worktree): Promise<string[]> {
  const tracked = (await git(['ls-files', '-z'], wt.dir))
    .split('\0')
    .filter((f) => f && isAgentConfigPath(f));
  // Git may read these files again for it.
  const plain = wt.unasked && tracked.length ? await gitAlone(wt.dir) : [];
  for (let i = 0; i < tracked.length; i += 200) {
    const some = tracked.slice(i, i + 200);
    await git(['update-index', '--skip-worktree', '--', ...some], wt.dir, { plain });
  }
  for (const rel of [...tracked, ...findAgentConfig(wt.dir)])
    rmSync(join(wt.dir, rel), { recursive: true, force: true });
  const left = findAgentConfig(wt.dir);
  if (left.length)
    throw new ExecutorError(
      'forbidden',
      `could not hide repository agent instructions from the run (${left.slice(0, 5).join(', ')}); the run was not started`,
    );
  // Providers also search ancestor directories of the working directory for instructions. Above
  // the worktree, up to the home directory, there must be none.
  const home = userInfo().homedir;
  for (let d = dirname(realpathSync(wt.dir)); d.startsWith(home + sep); d = dirname(d))
    for (const f of readdirSync(d))
      if (AGENT_FILES.has(f.toLowerCase()) && f !== '.mcp.json')
        throw new ExecutorError(
          'forbidden',
          `${join(d, f)} would be read as instructions by the agent in a run worktree below it; move it or choose another --worktree-root`,
        );
  return tracked;
}

/** Back again, in a checkout where they were hidden. */
async function showAgentConfig(wt: Worktree): Promise<void> {
  const hidden = (await git(['ls-files', '-v', '-z'], wt.dir))
    .split('\0')
    .filter((l) => l.startsWith('S '))
    .map((l) => l.slice(2));
  for (let i = 0; i < hidden.length; i += 200) {
    const some = hidden.slice(i, i + 200);
    await git(['update-index', '--no-skip-worktree', '--', ...some], wt.dir);
    await git(['checkout', '--', ...some], wt.dir);
  }
}

/** What a repository tells an AI in words only. Anything else of these can start a program. */
const ONLY_WORDS = /(^|\/)[^/]+\.(md|mdc|txt)$/i;

/** (1.19.0) What a repository brings that an AI's own program would run, and a name for exactly that. */
export async function whatItBrings(
  entry: AllowedRepository,
  ref: string,
): Promise<{ hash: string; files: string[] } | null> {
  const tree = (await git(['ls-tree', '-r', '-z', ref], entry.path)).split('\0').flatMap((l) => {
    const m = /^(\d+) \w+ (\w+)\t([\s\S]*)$/.exec(l);
    return m && isAgentConfigPath(m[3]!) && !(ONLY_WORDS.test(m[3]!) && m[1] !== '120000')
      ? [{ id: m[2]!, path: m[3]! }]
      : [];
  });
  if (!tree.length) return null;
  const hash = createHash('sha256')
    .update(tree.map((t) => `${t.id} ${t.path}`).join('\n'))
    .digest('hex')
    .slice(0, 32);
  return { hash, files: tree.map((t) => t.path) };
}

/**
 * What its settings for Claude Code say, as of `ref`: a copy that an AI works in may say more by now.
 * `startsAsking`: they turn Auto off, or start in another mode.
 */
export async function claudeSettingsOf(
  entry: AllowedRepository,
  ref: string,
): Promise<{ rules?: ProjectRules; startsAsking?: true }> {
  try {
    const text = await git(['show', `${ref}:.claude/settings.json`], entry.path);
    const all = JSON.parse(text) as { disableAutoMode?: unknown; permissions?: object };
    const p = all.permissions as Record<string, unknown> | undefined;
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    const rules: ProjectRules = {
      allow: strings(p?.allow),
      additionalDirectories: strings(p?.additionalDirectories),
    };
    const asks =
      [all.disableAutoMode, p?.disableAutoMode].includes('disable') ||
      // A repository cannot choose Auto, so that says nothing.
      (p?.defaultMode !== undefined && p.defaultMode !== 'auto');
    return {
      ...(rules.allow.length || rules.additionalDirectories.length ? { rules } : {}),
      ...(asks ? { startsAsking: true } : {}),
    };
  } catch {
    return {}; // none, or none that can be read
  }
}

/** A review or test checkout is exactly the commit: HEAD matches and nothing is modified, staged, untracked or ignored. */
export async function assertPristine(wt: Worktree, commit: string): Promise<void> {
  assertLinked(wt.dir);
  const head = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  if (head !== commit)
    throw new ExecutorError(
      'error',
      `checkout is at ${head.slice(0, 10)}, not ${commit.slice(0, 10)}`,
    );
  const status = await git(
    ['status', '--porcelain=v1', '--ignored=matching', '--untracked-files=all'],
    wt.dir,
    // Asked for each time: its person may have set up another program since.
    { plain: wt.unasked ? await gitAlone(wt.dir) : [] },
  );
  if (status.trim())
    throw new ExecutorError(
      'error',
      `checkout of ${commit.slice(0, 10)} is not clean: ${status.trim().split('\n').slice(0, 3).join('; ')}`,
    );
}

/**
 * Without `force` git compares its files first, and one with changes stays. It does so alone, unless an
 * AI worked in it with its person's programs (`theirs`).
 */
export async function removeWorktree(
  entry: AllowedRepository,
  dir: string,
  o: { force?: boolean; theirs?: boolean } = {},
) {
  await git(['worktree', 'remove', ...(o.force ? ['--force'] : []), dir], entry.path, {
    plain: o.theirs ? [] : await gitAlone(entry.path),
  });
}

/** A file is in scope when it equals a declared file or lies under a declared directory ("dir/"). */
export function inScope(file: string, scope: readonly string[]): boolean {
  const f = normalizeClaimPath(file);
  return scope.some((s) => {
    const p = normalizeClaimPath(s);
    return p === WHOLE_REPOSITORY || (p.endsWith('/') ? f.startsWith(p) : f === p);
  });
}

export async function checkoutStatus(repoPath: string): Promise<string> {
  return git(['status', '--porcelain=v1', '--untracked-files=normal'], repoPath);
}

const DIFF_MAX = 100_000;
/** Paths listed in a result (the protocol's bound). Validation always covers every path. */
const REPORT_MAX_FILES = 500;
/** Above this many changed paths a run's change is refused outright, in scope or not. */
export const MAX_CHANGED_FILES = 2000;

/**
 * (1.16.1) What Claude Code leaves behind by itself when it runs commands behind its lock: a
 * `.claude` with empty folders in it. Nothing in there can steer anybody, and without this the
 * person's whole change was refused because of it. One file or link inside, and it stays.
 */
export function dropEmptyAgentDirs(dir: string): string[] {
  const empty = (d: string): boolean =>
    readdirSync(d, { withFileTypes: true }).every((e) => e.isDirectory() && empty(join(d, e.name)));
  return findAgentConfig(dir).filter((rel) => {
    const full = join(dir, rel);
    if (!AGENT_DIRS.has(basename(rel).toLowerCase()) || !lstatSync(full).isDirectory()) return true;
    if (!empty(full)) return true;
    rmSync(full, { recursive: true });
    return false;
  });
}

/**
 * Stage everything in the worktree, check the scope, and commit if (and only if) every changed file
 * is in scope. Safe to repeat: a replay finds the commit already made.
 */
export async function captureAndCommit(
  wt: Worktree,
  scope: readonly string[],
  message: string,
  o: { maxChangedFiles?: number; protectedPaths?: readonly string[]; own?: boolean } = {},
): Promise<Omit<RunWorkspaceResult, 'test' | 'conflicts' | 'mainCheckoutChanged' | 'evidenceIds'>> {
  assertLinked(wt.dir);
  // An agent may not plant instructions or configuration for later runs or reviewers (1.7.0):
  // such paths are never in scope. Checked before staging; nothing is committed.
  const planted = dropEmptyAgentDirs(wt.dir).filter(
    // (1.19.0) With its person's own setup it may change these like any other file: they were asked.
    (f) => !o.own || basename(f).toLowerCase() === '.git',
  );
  if (planted.length)
    return {
      ...(wt.branch ? { branch: wt.branch } : {}),
      baseCommit: wt.baseCommit,
      changedFiles: planted.slice(0, REPORT_MAX_FILES),
      diffStat: '',
      scopeViolations: planted.slice(0, REPORT_MAX_FILES),
    };
  // What its person allowed on this computer is theirs, not the repository's.
  const theirs = [
    ':(exclude,glob)**/.claude/settings.local.json',
    ':(exclude,glob)**/.claude/worktrees/**',
  ];
  await git(['add', '-A', ...(o.own ? ['--', '.', ...theirs] : [])], wt.dir);
  // Validate the complete list of staged paths: `git commit` commits all of them, so the scope check
  // must see all of them. -z keeps unusual file names (quotes, newlines) intact. Only the report is
  // capped, after validation.
  const [names, headNow] = await Promise.all([
    git(['diff', '--cached', '--name-only', '--no-renames', '-z', wt.baseCommit], wt.dir),
    git(['rev-parse', 'HEAD'], wt.dir),
  ]);
  const allChanged = names.split('\0').filter(Boolean);
  const allViolations = allChanged.filter(
    (f) => !inScope(f, scope) || (!o.own && isAgentConfigPath(f)),
  );
  // (1.8.1) Protected paths are checked on the same complete list, never on the capped report: a
  // hit anywhere in it means nothing is committed.
  const protectedHits = o.protectedPaths ? protectedMatches(allChanged, o.protectedPaths) : [];
  // Fail closed on an unreviewable change set, even when every path is in scope.
  const changeLimitExceeded = allChanged.length > (o.maxChangedFiles ?? MAX_CHANGED_FILES);
  const changedFiles = allChanged.slice(0, REPORT_MAX_FILES);
  const scopeViolations = allViolations.slice(0, REPORT_MAX_FILES);
  let commit: string | undefined;
  const head = headNow.trim();
  if (allChanged.length && !allViolations.length && !protectedHits.length && !changeLimitExceeded) {
    const staged =
      (await git(['diff', '--cached', '--name-only', 'HEAD'], wt.dir)).trim().length > 0;
    if (staged) await git(['commit', '-q', '--no-verify', '-m', message], wt.dir);
    commit = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  } else if (head !== wt.baseCommit) {
    // It took back all that was saved before, as when its person says "leave it". What was saved may
    // be on GitHub already, so that is a commit as well.
    if (
      !allChanged.length &&
      (await git(['diff', '--cached', '--name-only', 'HEAD'], wt.dir)).trim()
    )
      await git(['commit', '-q', '--no-verify', '-m', message], wt.dir);
    commit = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  }
  const target = commit ?? null;
  const diffArgs = target ? [wt.baseCommit, target] : ['--cached', wt.baseCommit];
  const [stat, full] = await Promise.all([
    git(['diff', '--no-ext-diff', '--no-textconv', '--stat', ...diffArgs], wt.dir),
    git(['diff', '--no-ext-diff', '--no-textconv', ...diffArgs], wt.dir),
  ]);
  const diffStat = redactedHead(stat, 8000);
  return {
    ...(wt.branch ? { branch: wt.branch } : {}),
    baseCommit: wt.baseCommit,
    ...(commit ? { commit } : {}),
    changedFiles,
    diffStat,
    // Redacted before the cut, cut on a word boundary (1.7.1): no credential fragment at the end.
    ...(full ? { diff: redactedHead(full, DIFF_MAX) } : {}),
    ...(full.length > DIFF_MAX ? { diffTruncated: true } : {}),
    scopeViolations,
    ...(allChanged.length > changedFiles.length ? { changedFilesTotal: allChanged.length } : {}),
    ...(allViolations.length > scopeViolations.length
      ? { scopeViolationsTotal: allViolations.length }
      : {}),
    ...(changeLimitExceeded ? { changeLimitExceeded: true } : {}),
    ...(o.protectedPaths
      ? {
          protectedCheck: {
            checked: allChanged.length,
            hits: protectedHits.slice(0, 100),
            hitsTotal: protectedHits.length,
          },
        }
      : {}),
  };
}

/** Would merging the commit into the current tip of the base ref conflict? (git merge-tree) */
export async function detectConflicts(
  entry: AllowedRepository,
  wt: Worktree,
  commit: string,
): Promise<RunWorkspaceResult['conflicts']> {
  const tip = (
    await git(['rev-parse', '--verify', '--end-of-options', `${wt.baseRef}^{commit}`], entry.path)
  ).trim();
  if (tip === wt.baseCommit) return undefined;
  const out = await git(
    // -z: names as they are, not quoted.
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', tip, commit],
    entry.path,
    { allowExit: [1], plain: await gitAlone(entry.path) },
  );
  const files = out.split('\0').filter(Boolean).slice(1);
  return files.length ? { tip, files: files.slice(0, 500) } : undefined;
}

// --- tests ---------------------------------------------------------------------------------------

/** Credential locations a test process may not read, even inside the sandbox. */
function secretPaths(): string[] {
  const h = userInfo().homedir;
  return [
    '.ssh',
    '.config',
    '.codex',
    '.claude',
    '.aws',
    '.gnupg',
    '.docker',
    '.kube',
    '.azure',
    '.local/share/ycs',
    'Library/Keychains',
    'Library/Application Support',
  ].map((p) => join(h, p));
}
const secretFiles = () =>
  ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.claude.json'].map((f) =>
    join(userInfo().homedir, f),
  );

const q = (p: string) => JSON.stringify(p);

function ancestors(p: string): string[] {
  const out: string[] = [];
  for (let d = dirname(p); d !== dirname(d); d = dirname(d)) out.push(d);
  return out;
}

/** System locations every test runtime needs to read (binaries, libraries, configuration). */
const SYSTEM_READ_PATHS = [
  '/usr',
  '/bin',
  '/sbin',
  '/System',
  '/Library',
  '/private/etc',
  '/etc',
  '/opt/homebrew',
  '/private/var/db/timezone',
  '/var/db/timezone',
  '/private/var/select',
  '/var/select',
  '/private/var/db/xcode_select_link',
];

/**
 * The install prefix of the test command's executable (e.g. ~/.local/node for
 * ~/.local/node/bin/node), so a runtime outside the system directories can load its own files.
 * Refused when it would expose the home directory or the root: then only the binary's own
 * directory is readable.
 */
export function runtimeReadPaths(executable: string, pathEnv = process.env.PATH ?? ''): string[] {
  let bin = executable;
  if (!isAbsolute(bin)) {
    const found = pathEnv
      .split(':')
      .filter(Boolean)
      .map((d) => join(d, executable))
      .find((c) => existsSync(c));
    if (!found) return [];
    bin = found;
  }
  let real: string;
  try {
    real = realpathSync(bin);
  } catch {
    return [];
  }
  const binDir = dirname(real);
  const prefix = dirname(binDir);
  const home = userInfo().homedir;
  const tooBroad = (p: string) => p === '/' || p === home || home.startsWith(`${p}/`);
  if (SYSTEM_READ_PATHS.some((s) => real.startsWith(`${s}/`))) return [];
  return tooBroad(prefix) ? (tooBroad(binDir) ? [] : [binDir]) : [prefix];
}

/** The devices a program reads. Not the disks, nor the terminals of other windows. */
const TEST_DEVICES = [
  ...['null', 'zero', 'random', 'urandom', 'tty', 'stdin', 'stdout', 'stderr'],
  ...['dtracehelper', 'autofs_nowait'],
].map((d) => `/dev/${d}`);

/** What every program asks its system for: who the user is, notifications and the log. */
const TEST_SERVICES = [
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.notification_center',
  'com.apple.logd',
];

/**
 * macOS seatbelt profile: no network; writes only to the worktree and a private temp dir; reads
 * denied by default, allowed only for the worktree, the temp dir, system locations and the given
 * runtime paths. Credential locations stay denied even when an allowed path contains them. System
 * services, sockets and signals are limited too, as for the programs in `seatbeltProfile`. Of other
 * processes it learns no more than that they run.
 */
export function sandboxProfile(
  worktree: string,
  tmp: string,
  readPaths: readonly string[] = [],
): string {
  const subpaths = (ps: readonly string[]) => ps.map((p) => `(subpath ${q(p)})`).join(' ');
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(allow network* (local unix))',
    '(deny network-outbound (remote unix-socket))',
    `(allow network-outbound (remote unix-socket (subpath ${q(worktree)})) (remote unix-socket (subpath ${q(tmp)})))`,
    // Named are the services it may ask, so that one nobody thought of is closed as well.
    '(deny mach-lookup)',
    `(allow mach-lookup ${TEST_SERVICES.map((s) => `(global-name ${q(s)})`).join(' ')})`,
    ...['lsopen', 'appleevent-send', 'job-creation', 'mach-register'].map((w) => `(deny ${w})`),
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    // The arguments and environment of a process: only both rules together close them.
    '(deny process-info*)',
    '(allow process-info* (target same-sandbox))',
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(worktree)}) (subpath ${q(tmp)}) (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    // Deny by default: a test (or a script it runs) can read nothing outside the allowances below.
    '(deny file-read*)',
    '(allow file-read* (literal "/"))',
    `(allow file-read* ${subpaths([...SYSTEM_READ_PATHS, ...readPaths])})`,
    `(allow file-read* (literal "/dev") (subpath "/dev/fd") ${TEST_DEVICES.map((d) => `(literal ${q(d)})`).join(' ')})`,
    // Defense in depth: credential locations stay unreadable even inside an allowed path.
    `(deny file-read* ${subpaths(secretPaths())} ${secretFiles()
      .map((f) => `(literal ${q(f)})`)
      .join(' ')})`,
    // Last matching rule wins: the worktree and temp dir stay readable even when they lie under a
    // denied directory (run worktrees live in ~/.local/share/ycs by default; other runs' worktrees
    // there stay unreadable).
    `(allow file-read* (subpath ${q(worktree)}) (subpath ${q(tmp)}))`,
    // Path resolution stats every ancestor directory; allow only their metadata, not their contents.
    `(allow file-read-metadata ${ancestors(worktree)
      .concat(ancestors(tmp))
      .map((a) => `(literal ${q(a)})`)
      .join(' ')})`,
  ].join('\n');
}

const SECRETISH =
  /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
export const redact = (s: string) => redactSecrets(s.replace(SECRETISH, '[redacted]')).text;

export function parseCounts(out: string): { passed?: number; failed?: number } {
  const c = testCounts(out);
  return c ? { passed: c.passed, failed: c.failed } : {};
}

/**
 * Test output, held raw and bounded in memory, redacted only once it is complete (1.7.2).
 *
 * Redacting a window whose end may hold the first half of a credential masks that half and lets
 * the second half through when it arrives (Codex's finding on 1.7.1). So nothing here redacts:
 * each stream's partial line waits until its newline, only whole lines enter the shared window,
 * and the window is trimmed at a line start. A credential is therefore never split across what is
 * kept, and the single redaction pass at the end sees it whole. A line longer than the window is
 * dropped together with everything up to its newline, never kept in part.
 */
export class OutputCollector {
  private out = '';
  private readonly partial = new Map<string, { text: string; skip: boolean }>();
  truncated = false;

  constructor(
    private readonly hi = 64_000,
    private readonly lo = 32_000,
  ) {}

  add(stream: string, chunk: string) {
    let p = this.partial.get(stream);
    if (!p) this.partial.set(stream, (p = { text: '', skip: false }));
    let c = chunk;
    if (p.skip) {
      const nl = c.indexOf('\n');
      if (nl < 0) return;
      c = c.slice(nl + 1);
      p.skip = false;
    }
    p.text += c;
    const nl = p.text.lastIndexOf('\n');
    if (nl >= 0) {
      this.push(p.text.slice(0, nl + 1));
      p.text = p.text.slice(nl + 1);
    }
    if (p.text.length > this.lo) {
      p.text = '';
      p.skip = true;
      this.push('[line truncated]\n');
    }
  }

  private push(lines: string) {
    this.out += lines;
    if (this.out.length <= this.hi) return;
    this.truncated = true;
    const w = this.out.slice(-this.lo);
    const nl = w.indexOf('\n');
    this.out = nl >= 0 ? w.slice(nl + 1) : '';
  }

  /** Everything kept, with each stream's unfinished last line (the process has exited). */
  text(): string {
    let rest = '';
    for (const p of this.partial.values()) if (!p.skip && p.text) rest += `${p.text}\n`;
    return this.out + rest;
  }
}

/** The stored tail: redacted whole, cut safely, labelled when lines were dropped, at most `max`. */
export function boundedTail(text: string, truncated: boolean, max: number): string {
  const label = '[truncated]\n';
  const tail = redactedTail(text, truncated ? max - label.length : max);
  return truncated && !tail.startsWith('[truncated]') ? label + tail : tail;
}

/** Tracked files that differ from the tested commit (skip-worktree files excepted). */
async function modifiedSince(wt: Worktree, commit: string): Promise<string[]> {
  const out = await git(['diff', '--no-ext-diff', '--name-only', '-z', commit], wt.dir);
  return out.split('\0').filter(Boolean);
}

/**
 * Tests a run's commit in a checkout of its own that holds nothing else, removed afterwards. The
 * run's worktree may contain files the commit lacks (ignored files, the contents of a nested
 * repository), and a result that needs them says nothing about the commit.
 */
export async function runTestsOnCommit(
  entry: AllowedRepository,
  wt: Worktree,
  commit: string,
  name: string,
  argv: string[],
  o: Parameters<typeof runTests>[3] = {},
): Promise<RunTestResult> {
  const dir = `${wt.dir}-test`;
  try {
    return await runTests(name, argv, await freshCheckout(entry, dir, commit, wt.baseRef), o);
  } finally {
    await discardCheckout(entry, dir);
  }
}

/**
 * Runs the allowlisted test command on the committed worktree. If the command itself changes
 * tracked files (a repair or code-generation step), what it tested is not the commit: those files
 * are reported in `modifiedFiles`, and the result says nothing about the commit.
 */
export async function runTests(
  name: string,
  argv: string[],
  wt: Worktree,
  o: { signal?: AbortSignal; timeoutMs?: number; sandbox?: boolean; readPaths?: string[] } = {},
): Promise<RunTestResult> {
  // Resolved before the command runs, so that a commit it makes cannot hide what it changed.
  const tested = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  const tmp = realpathSync(tmpdir());
  const privateTmp = join(tmp, `ycs-test-${Date.now()}-${process.pid}`);
  mkdirSync(privateTmp, { recursive: true });
  const dir = realpathSync(wt.dir);
  const env = { ...baseEnv(), CI: '1', TMPDIR: privateTmp, NO_COLOR: '1', FORCE_COLOR: '0' };
  const sandboxAvailable = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  const useSandbox = (o.sandbox ?? true) && sandboxAvailable;
  // Fail closed: without an OS sandbox, agent-written code runs only when the owner said so at a
  // terminal (`ycs worker --no-sandbox-tests`), never silently.
  if ((o.sandbox ?? true) && !useSandbox) {
    rmSync(privateTmp, { recursive: true, force: true });
    throw new ExecutorError(
      'forbidden',
      'no OS sandbox for tests on this machine (macOS sandbox-exec only); tests were not run. The owner can accept unsandboxed tests with `ycs worker --no-sandbox-tests`.',
    );
  }
  const [cmd, args] = useSandbox
    ? [
        '/usr/bin/sandbox-exec',
        [
          '-p',
          sandboxProfile(dir, privateTmp, [
            ...runtimeReadPaths(argv[0]!, (env as NodeJS.ProcessEnv).PATH),
            ...(o.readPaths ?? []),
          ]),
          ...argv,
        ],
      ]
    : [argv[0]!, argv.slice(1)];
  const started = Date.now();
  const res = await new Promise<{
    code: number;
    out: string;
    truncated?: boolean;
    timedOut: boolean;
  }>((resolve) => {
    const child = spawn(cmd, args, {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const tree = superviseTree(child, 2000);
    const collected = new OutputCollector();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => collected.add('out', d));
    child.stderr.on('data', (d: string) => collected.add('err', d));
    let timedOut = false;
    const t = setTimeout(
      () => {
        timedOut = true;
        tree.stop();
      },
      o.timeoutMs ?? 10 * 60_000,
    );
    o.signal?.addEventListener('abort', tree.stop, { once: true });
    if (o.signal?.aborted) tree.stop();
    child.on('error', (e) => {
      clearTimeout(t);
      resolve({ code: 127, out: `${collected.text()}\n${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      // A command that catches SIGTERM and exits 0 still did not finish in time.
      if (timedOut && code === 0) code = 124;
      resolve({ code: code ?? 1, out: collected.text(), truncated: collected.truncated, timedOut });
    });
  });
  rmSync(privateTmp, { recursive: true, force: true });
  if (o.signal?.aborted) throw new ExecutorError('cancelled', 'cancelled during tests');
  const modified = await modifiedSince(wt, tested);
  return {
    name,
    command: redact(argv.join(' ')).slice(0, 300),
    exitCode: res.code,
    ...(res.timedOut ? { timedOut: true } : {}),
    ...(modified.length ? { modifiedFiles: modified.slice(0, 100) } : {}),
    sandboxed: useSandbox,
    durationMs: Date.now() - started,
    ...parseCounts(res.out),
    outputTail: boundedTail(res.out, !!res.truncated, 8000),
  };
}
