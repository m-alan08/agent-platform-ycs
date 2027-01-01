/**
 * (1.16.0) A chat's branch on GitHub. Only this code pushes: the AI never sees the token, which goes
 * to git's own question for a password and is in no file, no address and no environment.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PushJob, PushProblem, PushToken } from '@ycs/protocol';
import { ExecutorError, proxyEnv } from './executor';
import { oneAtATime } from './one-at-a-time';
import {
  type AllowedRepository,
  allowRepository,
  discardCheckout,
  git,
  gitAlone,
  gitEnv,
  namedBranch,
  namedCommit,
} from './repo';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const TIMEOUT_MS = 120_000;
/** A large repository, the first time. */
const CLONE_MS = 10 * 60_000;

/** One git command that talks to GitHub. Its settings leave nothing of the token behind. */
function remote(
  t: Pick<PushToken, 'url' | 'token'>,
  cwd: string,
  args: (url: string) => string[],
  timeoutMs = TIMEOUT_MS,
): Promise<{ ok: boolean; text: string }> {
  const url = new URL(t.url);
  const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !local)
    throw new ExecutorError('forbidden', 'the server named an address that is not https');
  url.username = 'x-access-token';
  url.password = '';
  const dir = mkdtempSync(join(tmpdir(), 'ycs-ask-'));
  const ask = join(dir, 'ask');
  writeFileSync(ask, '#!/bin/sh\nread -r t <&3 && echo "$t"\n', { mode: 0o700 });
  const settings = [
    'core.hooksPath=/dev/null',
    'core.fsmonitor=false',
    // Otherwise the person's own helper would keep the token, or answer with their password.
    'credential.helper=',
    'http.extraHeader=',
    'http.followRedirects=false',
    'gc.auto=0',
    'maintenance.auto=false',
    'protocol.allow=never',
    `protocol.${local ? 'http' : 'https'}.allow=always`,
  ].flatMap((s) => ['-c', s]);
  return new Promise<{ ok: boolean; text: string }>((resolve) => {
    const child = spawn('git', [...settings, ...args(url.href)], {
      cwd,
      env: { ...gitEnv(), ...proxyEnv(), GIT_ASKPASS: ask, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    });
    let text = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const end = (ok: boolean) => {
      clearTimeout(timer);
      resolve({ ok, text });
    };
    for (const out of [child.stdout!, child.stderr!]) {
      out.setEncoding('utf8');
      out.on('data', (s: string) => (text = (text + s).slice(-20_000)));
    }
    const secret = child.stdio[3] as NodeJS.WritableStream;
    secret.on('error', () => {}); // git ended without asking
    secret.end(`${t.token}\n`);
    child.once('error', () => end(false));
    child.once('close', (code) => end(code === 0));
  }).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** What the server names of branches and commits, before any of it reaches git. */
function named(t: PushToken, job?: PushJob): void {
  namedBranch(t.branch);
  namedBranch(t.defaultBranch);
  if (t.commit !== undefined) namedCommit(t.commit);
  if (!job) return;
  namedBranch(job.local);
  namedCommit(job.commit);
  if (job.base !== undefined) namedCommit(job.base);
}

const commitOf = async (cwd: string, ref: string): Promise<string | null> =>
  (
    await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], cwd, {
      allowExit: [1, 128],
    })
  ).trim() || null;
const seen = (branch: string) => `refs/ycs/${branch}`;
const contains = (cwd: string, newer: string, older: string) =>
  git(['merge-base', '--is-ancestor', '--end-of-options', older, newer], cwd).then(
    () => true,
    () => false,
  );

/** GitHub's branch as `refs/ycs/…`. False: it is not there. */
async function fetchBranch(cwd: string, t: PushToken, branch: string): Promise<boolean> {
  const r = await remote(t, cwd, (url) => [
    ...['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head'],
    ...[url, `+refs/heads/${branch}:${seen(branch)}`],
  ]);
  if (r.ok) return true;
  if (/couldn't find remote ref/i.test(r.text)) return false;
  throw new ExecutorError('unavailable', 'GitHub did not answer');
}

/** Whether this folder is the repository that the server means. */
async function sameRepository(cwd: string, commit: string, t: PushToken): Promise<boolean> {
  const name = new URL(t.url).pathname.replace(/^\/|\.git$/g, '').toLowerCase();
  const urls = await git(['config', '--get-regexp', '^remote\\..*\\.url$'], cwd, {
    allowExit: [1],
  });
  const names = urls
    .toLowerCase()
    .split('\n')
    .map((l) => l.trim().replace(/\/$|\.git$/g, ''));
  if (names.some((n) => n.endsWith(`/${name}`) || n.endsWith(`:${name}`))) return true;
  // No such address, or an older name of it: then they have to share their history.
  if (!(await fetchBranch(cwd, t, t.defaultBranch))) return false;
  const base = await git(['merge-base', '--end-of-options', commit, seen(t.defaultBranch)], cwd, {
    allowExit: [1],
  });
  return !!base.trim();
}

/** Whether GitHub has this commit, so that pushing what follows shows nothing else. */
async function onGithub(entry: AllowedRepository, commit: string, t: PushToken): Promise<boolean> {
  const branches = [...new Set([t.defaultBranch, entry.baseBranch, t.branch])];
  for (const b of branches) if (await contains(entry.path, seen(b), commit)) return true;
  for (const b of branches)
    if ((await fetchBranch(entry.path, t, b)) && (await contains(entry.path, seen(b), commit)))
      return true;
  return false;
}

const problemIn = (text: string): PushProblem =>
  /workflows?[`'"]? (permission|scope)|refusing to allow .*workflow/i.test(text)
    ? 'workflows'
    : /\[remote rejected\]|protected branch|hook declined|rule violations|GH\d{3}/i.test(text)
      ? 'refused'
      : /authentication failed|returned error: 40[13]/i.test(text)
        ? 'access'
        : 'unreachable';

export type Pushed = { pushed: string } | { problem: PushProblem };

/** The commits are only on the computer that made them. */
export const hasCommit = async (entry: AllowedRepository, commit: string) =>
  !!(await commitOf(entry.path, commit));

/** A commit that another computer made and pushed: its branch from GitHub. True: it is here now. */
export async function fetchCommit(entry: AllowedRepository, t: PushToken): Promise<boolean> {
  named(t);
  return (await fetchBranch(entry.path, t, t.branch)) && !!t.commit && hasCommit(entry, t.commit);
}

/** Never forced. What others pushed to the branch meanwhile is merged when that goes by itself. */
export async function pushChat(
  entry: AllowedRepository,
  job: PushJob,
  t: PushToken,
): Promise<Pushed> {
  named(t, job);
  const cwd = entry.path;
  let commit = job.commit;
  try {
    if (!(await sameRepository(cwd, commit, t))) return { problem: 'other_repository' };
    if (job.base && !t.unpublished && !(await onGithub(entry, job.base, t)))
      return { problem: 'unpublished' };
    for (let i = 0; i < 3; i++) {
      const r = await remote(t, cwd, (url) => [
        ...['push', '--porcelain', '--no-verify', '--no-recurse-submodules'],
        ...[url, `${commit}:refs/heads/${t.branch}`],
      ]);
      if (r.ok) {
        if (commit !== job.commit) await moveTo(entry, job, commit);
        return { pushed: commit };
      }
      if (!/non-fast-forward|fetch first/i.test(r.text)) return { problem: problemIn(r.text) };
      if (!(await fetchBranch(cwd, t, t.branch))) continue;
      const theirs = (await commitOf(cwd, seen(t.branch)))!;
      if (await contains(cwd, theirs, commit)) {
        await moveTo(entry, job, theirs);
        return { pushed: theirs };
      }
      const tree = await git(['merge-tree', '--write-tree', commit, theirs], cwd, {
        plain: await gitAlone(cwd),
      }).catch(() => null);
      if (!tree) return { problem: 'conflict' };
      commit = (
        await git(
          [
            ...['commit-tree', tree.trim().split('\n')[0]!, '-p', commit, '-p', theirs],
            ...['-m', 'Merge what others pushed to this branch'],
          ],
          cwd,
        )
      ).trim();
    }
    return { problem: 'unreachable' };
  } catch (e) {
    if (e instanceof ExecutorError && e.kind === 'forbidden') throw e;
    return { problem: 'unreachable' };
  }
}

/** The next answer goes on from what is on GitHub now. */
async function moveTo(entry: AllowedRepository, job: PushJob, commit: string): Promise<void> {
  const ref = `refs/heads/${job.local}`;
  await git(['update-ref', ref, commit, job.commit], entry.path);
  // A checkout of it still has the files from before.
  const list = await git(['worktree', 'list', '--porcelain'], entry.path);
  for (const w of list.split('\n\n'))
    if (w.split('\n').includes(`branch ${ref}`))
      await discardCheckout(entry, /^worktree (.*)$/m.exec(w)![1]!);
}

/** Get the changes that another computer pushed, as the branch `baseRef`. False: they are gone. */
export async function fetchBase(
  entry: AllowedRepository,
  baseRef: string,
  t: PushToken,
): Promise<boolean> {
  named(t);
  namedBranch(baseRef);
  if (!(await fetchBranch(entry.path, t, t.branch))) return false;
  const tip = (await commitOf(entry.path, seen(t.branch)))!;
  // Later answers may have added to the branch. An earlier version of the chat leaves them out.
  const there = await contains(entry.path, tip, t.commit!);
  await git(
    ['branch', '--no-track', '--end-of-options', baseRef, there ? t.commit! : tip],
    entry.path,
  );
  return true;
}

/** Anybody can call a repository of their own project like one of another project. */
export const cloneName = (projectId: string, repository: string) => `${projectId}/${repository}`;

/**
 * The repository on a computer where nobody has cloned it: made on first use, then brought up to
 * date. Every commit of the default branch, because later ones are compared with old ones and nothing
 * can be asked for then. Without submodules, and large files (LFS) stay pointers. The AIs of one computer
 * are a program each and share it: one of them does it, and those that waited take what is there then.
 */
export async function cloneRepository(
  projectId: string,
  repository: string,
  t: PushToken,
  root: string,
): Promise<AllowedRepository> {
  named(t);
  const name = cloneName(projectId, repository);
  const path = join(root, name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '_'));
  const asked = Date.now();
  return oneAtATime(
    `${path}.lock`,
    async () => {
      if (changedAt(join(path, '.git', 'ycs-ready')) < asked) await bringUpToDate(path, t);
      return allowRepository(name, path, { baseBranch: t.defaultBranch });
    },
    CLONE_MS,
  );
}

/** 0: it is not there. */
const changedAt = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

async function bringUpToDate(path: string, t: PushToken): Promise<void> {
  // Left by a git that was ended in the middle. Nobody else changes these two for so long.
  for (const f of ['config.lock', 'index.lock'].map((f) => join(path, '.git', f)))
    if (Date.now() - changedAt(f) > CLONE_MS) rmSync(f, { force: true });
  const ready = existsSync(join(path, '.git', 'ycs-ready'));
  if (!ready) {
    rmSync(path, { recursive: true, force: true }); // half a clone, from before
    mkdirSync(path, { recursive: true, mode: 0o700 });
    await git(['init', '--quiet', '--template=', `--initial-branch=${t.defaultBranch}`], path);
  }
  const at = `refs/remotes/origin/${t.defaultBranch}`;
  const r = await remote(
    t,
    path,
    (url) => [
      ...['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head'],
      ...[url, `+refs/heads/${t.defaultBranch}:${at}`],
    ],
    CLONE_MS,
  );
  if (!r.ok) throw new ExecutorError('unavailable', 'GitHub did not answer');
  await git(['config', 'remote.origin.url', t.url], path);
  for (const [k, v] of Object.entries(t.author ?? {})) await git(['config', `user.${k}`, v], path);
  // Large files stay pointers, also where git knows a program that would get them: it has no token.
  for (const k of ['process', 'smudge', 'clean'])
    await git(['config', `filter.lfs.${k}`, ''], path);
  await git(['config', 'filter.lfs.required', 'false'], path);
  // Nobody works in this checkout: answers have worktrees of their own.
  await git(['checkout', '--quiet', '--force', '-B', t.defaultBranch, at], path, {
    plain: await gitAlone(path),
  });
  writeFileSync(join(path, '.git', 'ycs-ready'), '');
}
