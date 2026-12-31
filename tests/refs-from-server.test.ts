/**
 * Branches and commits that the server names go to git on a person's computer. The worker takes none
 * that git could read as an option or as anything else than one branch or commit, whoever the server is.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PushJob, PushToken } from '../packages/protocol/src';
import { cloneRepository, fetchBase, pushChat } from '../packages/client/src/runtime/push';
import { type AllowedRepository, provisionWorktree } from '../packages/client/src/runtime/repo';

let root: string;
afterEach(() => root && rmSync(root, { recursive: true, force: true }));
const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function world() {
  root = mkdtempSync(join(tmpdir(), 'ycs-refs-'));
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
  return { entry, repo, head: g(repo, 'rev-parse', 'HEAD'), worktrees: join(root, 'worktrees') };
}
type Asked = Parameters<typeof provisionWorktree>[1];
const run = (workspace: object, more: object = {}) =>
  ({
    ...{ id: 'run_REF01', mode: 'implement', agent: { kind: 'agent', id: 'agent_a' } },
    ...{ workspace: { repository: 'demo', ...workspace }, ...more },
  }) as unknown as Asked;
const BAD = ['--help', '-b', '--orphan=x', 'a..b', '@{-1}', 'main@{1}', 'main^', 'a b'];
const token = (o: Partial<PushToken>): PushToken => ({
  ...{ url: 'https://github.invalid/acme/shop.git', token: 't' },
  ...{ branch: 'ycs/chat', defaultBranch: 'main', ...o },
});

describe.each(BAD)('the name %j', (bad) => {
  it('is no branch for a run to start from', async () => {
    const x = world();
    await expect(
      provisionWorktree(x.entry, run({ baseRef: bad }), x.worktrees),
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      provisionWorktree(x.entry, run({ baseRef: bad }, { chatId: 'chat_1' }), x.worktrees),
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(g(x.repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
    expect(g(x.repo, 'branch', '--format=%(refname:short)')).toBe('main');
  });

  it('is no commit to review', async () => {
    const x = world();
    await expect(
      provisionWorktree(x.entry, run({ commit: bad }, { mode: 'review' }), x.worktrees),
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('is no branch to fetch, push or clone', async () => {
    const x = world();
    const job = { runId: 'run_REF01', chatId: 'chat_1', repository: 'demo', projectId: 'p' };
    const good = { ...job, commit: x.head, local: 'ycs/run_ref01' } as unknown as PushJob;
    for (const t of [token({ branch: bad }), token({ defaultBranch: bad })]) {
      await expect(fetchBase(x.entry, 'ycs/base', t)).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(pushChat(x.entry, good, t)).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(cloneRepository('p', 'demo', t, join(root, 'clones'))).rejects.toMatchObject({
        kind: 'forbidden',
      });
    }
    await expect(fetchBase(x.entry, bad, token({}))).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(fetchBase(x.entry, 'ycs/base', token({ commit: bad }))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    for (const j of [
      { ...good, local: bad },
      { ...good, commit: bad },
      { ...good, base: bad },
    ])
      await expect(pushChat(x.entry, j, token({}))).rejects.toMatchObject({ kind: 'forbidden' });
    expect(existsSync(join(root, 'clones'))).toBe(false);
    expect(g(x.repo, 'branch', '--format=%(refname:short)')).toBe('main');
  });
});

it('a branch or a commit is taken as before', async () => {
  const x = world();
  g(x.repo, 'branch', 'feat/one');
  const wt = await provisionWorktree(x.entry, run({ baseRef: 'feat/one' }), x.worktrees);
  expect(wt).toMatchObject({ baseRef: 'feat/one', baseCommit: x.head });
  const review = await provisionWorktree(
    x.entry,
    run({ commit: x.head }, { id: 'run_REF02', mode: 'review' }),
    x.worktrees,
  );
  expect(review.baseCommit).toBe(x.head);
});
