/**
 * Fails the run when real user configuration changed while it ran. The in-process isolation cannot
 * reach processes that tests start (the CLI, workers), so this checks the result instead.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';

const home = userInfo().homedir;
const repo = resolve(import.meta.dirname, '../..');
const WATCHED = [
  join(home, '.config', 'ycs'),
  join(home, '.local', 'share', 'ycs', 'worktrees'),
  join(home, '.codex', 'config.toml'),
  join(home, '.codex', 'hooks.json'),
  join(home, '.claude', 'settings.json'),
  join(repo, '.ycs'),
  join(repo, 'data'),
];

/** Files by content and write time; directories by their entries, one level deep. */
export function snapshot(paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const add = (p: string, descend: boolean) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (!st.isDirectory()) {
      const hash = createHash('sha256').update(readFileSync(p)).digest('hex');
      out.set(p, `${st.mtimeMs} ${st.mode} ${hash}`);
    } else {
      out.set(p, 'directory');
      if (descend) for (const f of readdirSync(p)) add(join(p, f), false);
    }
  };
  for (const p of paths) add(p, true);
  return out;
}

export function changedPaths(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (p) => before.get(p) !== after.get(p),
  );
}

export default function setup() {
  const before = snapshot(WATCHED);
  return () => {
    const changed = changedPaths(before, snapshot(WATCHED));
    if (changed.length)
      throw new Error(
        `Real user state changed during the test run: ${changed.join(', ')}. ` +
          'If you did not change it yourself meanwhile, a test is not isolated.',
      );
  };
}
