/**
 * Repository-aware runs (protocol 1.6.0). Everything here happens on the owner's machine:
 *
 * - The allowlist (~/.config/ycs/repositories.json, per OS account) maps a project repository name
 *   to a local path, a base branch and the test commands that may run in it. Only a person at a
 *   terminal edits it (`ycs repo allow`); the backend never learns paths or commands.
 * - Each implement run gets its own worktree and branch, so the owner's checkout (and any
 *   uncommitted work in it) is never touched. Review runs get a detached worktree of one commit.
 * - The worker, not the agent, stages, checks scope, commits (never pushes), runs tests in an OS
 *   sandbox, and detects merge conflicts with the current base.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { Run, RunTestResult, RunWorkspaceResult } from '@ycs/protocol';
import { normalizeClaimPath } from '@ycs/protocol';
import { ExecutorError, providerEnv } from './executor';

export interface AllowedRepository {
  path: string;
  baseBranch: string;
  /** name -> argv (no shell). */
  tests: Record<string, string[]>;
  addedAt: string;
  addedBy: string;
}
interface AllowlistFile {
  version: 1;
  repositories: Record<string, AllowedRepository>;
}

let allowlistOverride: string | null = null;
export function setRepoAllowlistFileForTests(path: string | null): void {
  allowlistOverride = path;
}
export function repoAllowlistFile(): string {
  return allowlistOverride ?? join(userInfo().homedir, '.config', 'ycs', 'repositories.json');
}
export function defaultWorktreeRoot(): string {
  return join(userInfo().homedir, '.local', 'share', 'ycs', 'worktrees');
}

export function loadAllowlist(): AllowlistFile {
  try {
    const f = repoAllowlistFile();
    if (!existsSync(f)) return { version: 1, repositories: {} };
    const d = JSON.parse(readFileSync(f, 'utf8')) as AllowlistFile;
    return { version: 1, repositories: d.repositories ?? {} };
  } catch {
    return { version: 1, repositories: {} };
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
  o: { baseBranch?: string; tests?: Record<string, string[]> } = {},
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
  const baseBranch = o.baseBranch ?? 'main';
  await git(['rev-parse', '--verify', `${baseBranch}^{commit}`], real);
  const d = loadAllowlist();
  const entry: AllowedRepository = {
    path: real,
    baseBranch,
    tests: o.tests ?? {},
    addedAt: new Date().toISOString(),
    addedBy: userInfo().username,
  };
  d.repositories[name] = entry;
  saveAllowlist(d);
  return entry;
}

export function revokeRepository(name: string): boolean {
  const d = loadAllowlist();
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

function gitEnv(): NodeJS.ProcessEnv {
  const env = providerEnv();
  // Never let an inherited GIT_DIR or index redirect commands to another repository.
  for (const k of Object.keys(env)) if (/^GIT_/.test(k)) delete env[k];
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
}

/** Git with repository hooks, external diff and textconv disabled: content under review is untrusted. */
export function git(
  args: string[],
  cwd: string,
  o: { allowExit?: number[]; timeoutMs?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd,
        env: gitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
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

export const runBranch = (run: Pick<Run, 'id'>) => `ycs/${run.id.toLowerCase()}`;

export interface Worktree {
  dir: string;
  branch?: string;
  baseCommit: string;
  /** The base ref (branch) the run started from. */
  baseRef: string;
  reused: boolean;
}

/** Idempotent: a reclaimed attempt finds and reuses its worktree. */
export async function provisionWorktree(
  entry: AllowedRepository,
  run: Run,
  root: string,
): Promise<Worktree> {
  const ws = run.workspace;
  if (!ws) throw new ExecutorError('forbidden', 'run has no workspace');
  const dir = join(root, ws.repository.replace(/[^a-zA-Z0-9._-]/g, '_'), run.id);
  mkdirSync(dirname(dir), { recursive: true });
  const baseRef = ws.baseRef ?? entry.baseBranch;
  if (run.mode === 'review') {
    const commit = (
      await git(['rev-parse', '--verify', `${ws.commit}^{commit}`], entry.path)
    ).trim();
    if (existsSync(dir)) {
      const head = (await git(['rev-parse', 'HEAD'], dir)).trim();
      if (head !== commit) throw new ExecutorError('error', `worktree ${dir} is at another commit`);
      return { dir, baseCommit: commit, baseRef, reused: true };
    }
    await git(['worktree', 'add', '--detach', dir, commit], entry.path);
    return { dir, baseCommit: commit, baseRef, reused: false };
  }
  const branch = runBranch(run);
  if (existsSync(dir)) {
    const head = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim();
    if (head !== branch)
      throw new ExecutorError('error', `worktree ${dir} is on ${head}, not ${branch}`);
    const baseCommit = (await git(['merge-base', branch, baseRef], entry.path)).trim();
    return { dir, branch, baseCommit, baseRef, reused: true };
  }
  const exists = await git(
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    entry.path,
    {
      allowExit: [1],
    },
  );
  if (exists.trim()) await git(['worktree', 'add', dir, branch], entry.path);
  else {
    await git(['rev-parse', '--verify', `${baseRef}^{commit}`], entry.path);
    await git(['worktree', 'add', '-b', branch, dir, baseRef], entry.path);
  }
  const baseCommit = (await git(['merge-base', branch, baseRef], entry.path)).trim();
  return { dir, branch, baseCommit, baseRef, reused: !!exists.trim() };
}

export async function removeWorktree(entry: AllowedRepository, dir: string, force = false) {
  await git(['worktree', 'remove', ...(force ? ['--force'] : []), dir], entry.path);
}

/** A file is in scope when it equals a declared file or lies under a declared directory ("dir/"). */
export function inScope(file: string, scope: readonly string[]): boolean {
  const f = normalizeClaimPath(file);
  return scope.some((s) => {
    const p = normalizeClaimPath(s);
    return p.endsWith('/') ? f.startsWith(p) : f === p;
  });
}

export async function checkoutStatus(repoPath: string): Promise<string> {
  return git(['status', '--porcelain=v1', '--untracked-files=normal'], repoPath);
}

const DIFF_MAX = 100_000;

/**
 * Stage everything in the worktree, check the scope, and commit if (and only if) every changed file
 * is in scope. Safe to repeat: a replay finds the commit already made.
 */
export async function captureAndCommit(
  wt: Worktree,
  scope: readonly string[],
  message: string,
): Promise<Omit<RunWorkspaceResult, 'test' | 'conflicts' | 'mainCheckoutChanged' | 'evidenceIds'>> {
  await git(['add', '-A'], wt.dir);
  const changedFiles = (
    await git(['diff', '--cached', '--name-only', '--no-renames', wt.baseCommit], wt.dir)
  )
    .split('\n')
    .filter(Boolean)
    .slice(0, 500);
  const scopeViolations = changedFiles.filter((f) => !inScope(f, scope));
  let commit: string | undefined;
  const head = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  if (changedFiles.length && !scopeViolations.length) {
    const staged =
      (await git(['diff', '--cached', '--name-only', 'HEAD'], wt.dir)).trim().length > 0;
    if (staged) await git(['commit', '-q', '--no-verify', '-m', message], wt.dir);
    commit = (await git(['rev-parse', 'HEAD'], wt.dir)).trim();
  } else if (head !== wt.baseCommit) commit = head;
  const target = commit ?? null;
  const diffArgs = target ? [wt.baseCommit, target] : ['--cached', wt.baseCommit];
  const diffStat = (
    await git(['diff', '--no-ext-diff', '--no-textconv', '--stat', ...diffArgs], wt.dir)
  ).slice(0, 8000);
  const full = await git(['diff', '--no-ext-diff', '--no-textconv', ...diffArgs], wt.dir);
  return {
    ...(wt.branch ? { branch: wt.branch } : {}),
    baseCommit: wt.baseCommit,
    ...(commit ? { commit } : {}),
    changedFiles,
    diffStat,
    ...(full ? { diff: full.slice(0, DIFF_MAX) } : {}),
    ...(full.length > DIFF_MAX ? { diffTruncated: true } : {}),
    scopeViolations,
  };
}

/** Would merging the commit into the current tip of the base ref conflict? (git merge-tree) */
export async function detectConflicts(
  entry: AllowedRepository,
  wt: Worktree,
  commit: string,
): Promise<RunWorkspaceResult['conflicts']> {
  const tip = (await git(['rev-parse', `${wt.baseRef}^{commit}`], entry.path)).trim();
  if (tip === wt.baseCommit) return undefined;
  const out = await git(
    ['merge-tree', '--write-tree', '--name-only', '--no-messages', tip, commit],
    entry.path,
    { allowExit: [1] },
  );
  const lines = out.split('\n').filter(Boolean);
  const files = lines.slice(1);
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

/** macOS seatbelt profile: no network, writes only to the worktree and a private temp dir. */
export function sandboxProfile(worktree: string, tmp: string): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(allow network* (local unix))',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(worktree)}) (subpath ${q(tmp)}) (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    `(deny file-read* ${secretPaths()
      .map((p) => `(subpath ${q(p)})`)
      .join(' ')} ${secretFiles()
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
export const redact = (s: string) => s.replace(SECRETISH, '[redacted]');

function parseCounts(out: string): { passed?: number; failed?: number } {
  const node = { p: /^# pass (\d+)/m.exec(out), f: /^# fail (\d+)/m.exec(out) };
  if (node.p || node.f)
    return { passed: Number(node.p?.[1] ?? 0), failed: Number(node.f?.[1] ?? 0) };
  const vt = /Tests\s+(?:(\d+) failed\s*\|\s*)?(\d+) passed/.exec(out);
  if (vt) return { passed: Number(vt[2]), failed: Number(vt[1] ?? 0) };
  const jest = /Tests:\s+(?:(\d+) failed,\s*)?(\d+) passed/.exec(out);
  if (jest) return { passed: Number(jest[2]), failed: Number(jest[1] ?? 0) };
  return {};
}

export async function runTests(
  name: string,
  argv: string[],
  wt: Worktree,
  o: { signal?: AbortSignal; timeoutMs?: number; sandbox?: boolean } = {},
): Promise<RunTestResult> {
  const tmp = realpathSync(tmpdir());
  const privateTmp = join(tmp, `ycs-test-${Date.now()}-${process.pid}`);
  mkdirSync(privateTmp, { recursive: true });
  const dir = realpathSync(wt.dir);
  const useSandbox =
    (o.sandbox ?? true) && process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  const [cmd, args] = useSandbox
    ? ['/usr/bin/sandbox-exec', ['-p', sandboxProfile(dir, privateTmp), ...argv]]
    : [argv[0]!, argv.slice(1)];
  const started = Date.now();
  const env = { ...providerEnv(), CI: '1', TMPDIR: privateTmp, NO_COLOR: '1', FORCE_COLOR: '0' };
  const res = await new Promise<{ code: number; out: string; timedOut: boolean }>((resolve) => {
    const child = spawn(cmd, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (d: Buffer) => {
      out += d.toString();
      if (out.length > 64_000) out = out.slice(-32_000);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const kill = () => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    };
    const t = setTimeout(
      () => {
        timedOut = true;
        kill();
      },
      o.timeoutMs ?? 10 * 60_000,
    );
    o.signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => {
      clearTimeout(t);
      resolve({ code: 127, out: `${out}\n${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out, timedOut });
    });
  });
  rmSync(privateTmp, { recursive: true, force: true });
  if (o.signal?.aborted) throw new ExecutorError('cancelled', 'cancelled during tests');
  return {
    name,
    command: argv.join(' ').slice(0, 300),
    exitCode: res.code,
    ...(res.timedOut ? { timedOut: true } : {}),
    sandboxed: useSandbox,
    durationMs: Date.now() - started,
    ...parseCounts(res.out),
    outputTail: redact(res.out).slice(-8000),
  };
}
