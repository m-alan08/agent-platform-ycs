/**
 * How long Agentycs itself takes before an AI begins and after it is done, in a repository as large as a
 * real one. No AI, no account and no server.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Run } from '../packages/protocol/src';
import {
  type AllowedRepository,
  captureAndCommit,
  keepSpare,
  provisionWorktree,
  whatItBrings,
} from '../packages/client/src/runtime/repo';

const dir = mkdtempSync(join(tmpdir(), 'agentycs-time-'));
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'ignore' });
const took: Record<string, number[]> = {};
const time = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
  const at = performance.now();
  const r = await f();
  (took[what] ??= []).push(Math.round(performance.now() - at));
  return r;
};
try {
  const repo = join(dir, 'repo');
  for (let d = 0; d < 280; d++) {
    mkdirSync(join(repo, `d${d}`), { recursive: true });
    for (let i = 0; i < 20; i++)
      writeFileSync(join(repo, `d${d}`, `${i}.ts`), `${d} ${i}\n`.repeat(300));
  }
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'o');
  g(repo, 'config', 'user.email', 'o@example.test');
  // As in the app's own copies: with a filter that could run, no checkout lies ready.
  for (const k of ['process', 'smudge', 'clean']) g(repo, 'config', `filter.lfs.${k}`, '');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'a');
  const entry = { path: repo, baseBranch: 'main', tests: {} } as unknown as AllowedRepository;
  const trees = join(dir, 'trees');
  for (let chat = 0; chat < 4; chat++) {
    let baseRef: string | undefined;
    for (let n = 0; n < 4; n++) {
      const run = {
        id: `run_${chat}${n}`,
        chatId: `cht_${chat}`,
        agent: { id: 'agt_1' },
        mode: 'implement',
        workspace: { repository: 'repo', ...(baseRef ? { baseRef } : {}) },
      } as unknown as Run;
      const what = n ? 'next message' : chat ? 'new chat' : 'first chat there';
      const wt = await time(what, () =>
        whatItBrings(entry, baseRef ?? 'main').then(() =>
          provisionWorktree(entry, run, trees, undefined, true),
        ),
      );
      writeFileSync(join(wt.dir, 'd1', '1.ts'), `${chat} ${n}\n`);
      await time('its change kept', () => captureAndCommit(wt, ['./'], 'a change', { own: true }));
      if (!!n !== !!wt.stays) console.log('not as in the app: the checkout did not stay');
      baseRef = wt.branch;
    }
    await keepSpare(entry, 'repo', trees, 'agt_1');
  }
  for (const [what, ms] of Object.entries(took)) console.log(`${what}: ${ms.join(', ')} ms`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
