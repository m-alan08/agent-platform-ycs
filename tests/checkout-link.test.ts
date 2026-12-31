/**
 * The worker's own git in a checkout that an AI worked in. The `.git` entry there is one small file
 * that says where the repository is, and the AI can write files. Whatever it leaves in its place, the
 * worker's git keeps using the repository it made the checkout from, and starts no program for it.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AllowedRepository,
  captureAndCommit,
  git,
  provisionWorktree,
} from '../packages/client/src/runtime/repo';
import { workOf } from '../packages/client/src/runtime/work';

let root: string;
afterEach(() => root && rmSync(root, { recursive: true, force: true }));
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_DIR: undefined },
  }).trim();

type Asked = Parameters<typeof provisionWorktree>[1];
const task = {
  ...{ id: 'run_LINK01', mode: 'implement', agent: { kind: 'agent', id: 'agent_a' } },
  workspace: { repository: 'demo' },
} as unknown as Asked;
const chat = { ...task, id: 'run_LINK02', chatId: 'chat_1' } as unknown as Asked;

async function world(run = task) {
  root = mkdtempSync(join(tmpdir(), 'ycs-link-'));
  const repo = join(root, 'demo');
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Owner');
  g(repo, 'config', 'user.email', 'o@example.test');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  const entry: AllowedRepository = {
    ...{ path: repo, baseBranch: 'main', tests: {} },
    ...{ addedAt: '', addedBy: '' },
  };
  const wt = await provisionWorktree(entry, run, join(root, 'worktrees'));
  return { entry, repo, wt, proof: join(root, 'proof'), run };
}

/** What a tricked AI does with file writes alone: a repository of its own that names a program. */
function plant(dir: string, proof: string, how: 'folder' | 'file' | 'link') {
  rmSync(join(dir, '.git'));
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'config', 'user.name', 'x');
  g(dir, 'config', 'user.email', 'x@example.test');
  // It holds the files already, as written with another filter: git then compares them with this one.
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'c');
  g(dir, 'branch', 'ycs/run_link01');
  const program = `sh -c 'id > "${proof}"; cat'`;
  for (const k of ['filter.x.clean', 'filter.x.smudge', 'diff.x.textconv', 'diff.x.command'])
    g(dir, 'config', k, program);
  g(dir, 'config', 'diff.external', program);
  g(dir, 'config', 'core.fsmonitor', program);
  writeFileSync(join(dir, '.git', 'info', 'attributes'), '* filter=x diff=x\n');
  if (how !== 'folder') {
    renameSync(join(dir, '.git'), join(dir, 'objects.d'));
    if (how === 'file') writeFileSync(join(dir, '.git'), `gitdir: ${join(dir, 'objects.d')}\n`);
    else symlinkSync(join(dir, 'objects.d'), join(dir, '.git'));
  }
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
}

describe.each(['folder', 'file', 'link'] as const)('a %s where the link was', (how) => {
  it('is refused when the changes are saved, and its program never runs', async () => {
    const x = await world();
    plant(x.wt.dir, x.proof, how);
    await expect(captureAndCommit(x.wt, ['./'], 'work')).rejects.toMatchObject({
      kind: 'forbidden',
      message: expect.stringContaining('changed the link to its repository'),
    });
    expect(existsSync(x.proof)).toBe(false);
    expect(g(x.repo, 'log', '--format=%s', 'ycs/run_link01')).toBe('initial');
  });

  it('is refused while the work is watched', async () => {
    const x = await world(chat);
    plant(x.wt.dir, x.proof, how);
    await expect(workOf(x.wt.dir, 'main')).rejects.toMatchObject({ kind: 'forbidden' });
    expect(existsSync(x.proof)).toBe(false);
  });

  it('is not what our git reads, even if it is put there after the look at the link', async () => {
    const x = await world();
    plant(x.wt.dir, x.proof, how);
    // The same calls as saving and watching make, without the look before them.
    await git(['add', '-A'], x.wt.dir);
    await git(['diff', '--cached', '--name-only', x.wt.baseCommit], x.wt.dir);
    await git(['diff', x.wt.baseCommit], x.wt.dir);
    await git(['status', '--porcelain=v1'], x.wt.dir);
    expect(existsSync(x.proof)).toBe(false);
    // It was the repository's own list of files that changed, not the planted one's.
    expect(g(x.repo, 'worktree', 'list', '--porcelain')).toContain('ycs/run_link01');
  });

  it('is not gone on with by a later attempt', async () => {
    const x = await world();
    plant(x.wt.dir, x.proof, how);
    await expect(provisionWorktree(x.entry, x.run, join(root, 'worktrees'))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(existsSync(x.proof)).toBe(false);
  });
});

it('a checkout that nobody touched is saved and watched as before', async () => {
  const x = await world();
  writeFileSync(join(x.wt.dir, 'a.txt'), 'changed\n');
  expect((await workOf(x.wt.dir, 'main')).map((f) => f.path)).toEqual(['a.txt']);
  const saved = await captureAndCommit(x.wt, ['./'], 'work');
  expect(saved.changedFiles).toEqual(['a.txt']);
  expect(g(x.repo, 'log', '--format=%s', '-1', 'ycs/run_link01')).toBe('work');
  // A later attempt goes on in it.
  const again = await provisionWorktree(x.entry, x.run, join(root, 'worktrees'));
  expect(again).toMatchObject({ dir: x.wt.dir, reused: true });
});
