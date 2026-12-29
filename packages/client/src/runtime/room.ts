/** Room on the disk for the work of the next answer. */
import { existsSync, readFileSync, readdirSync, statSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { YcsClient } from '../index';
import { SPARE, loadAllowlist, removeWorktree } from './repo';

/** Less than this is left on the disk: old worktrees go first. */
const ROOM = 1024 ** 3;
const freeAt = (root: string) => {
  const d = statfsSync(root);
  return d.bavail * d.bsize;
};
/** Whether there is enough for something that only saves time. */
export const hasRoom = (root: string) => existsSync(root) && freeAt(root) >= 4 * ROOM;

/** (E46) A full disk: worktrees of finished work go, the oldest first. Their branches stay. */
export async function makeRoom(
  client: Pick<YcsClient, 'getRun' | 'getChat'>,
  root: string,
  free: () => number = () => freeAt(root),
): Promise<string[]> {
  if (!existsSync(root) || free() >= ROOM) return [];
  const folders = (d: string) =>
    readdirSync(d, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  const all = folders(root)
    .flatMap((repo) => folders(join(root, repo)).map((run) => ({ repo, run })))
    .map((w) => ({ ...w, dir: join(root, w.repo, w.run) }))
    .sort((a, b) => statSync(a.dir).mtimeMs - statSync(b.dir).mtimeMs);
  const gone: string[] = [];
  for (const w of all) {
    if (free() >= ROOM) break;
    /** An AI worked in it. Nobody was asked about any other: one of a review, or one that lies ready. */
    let theirs = w.run.startsWith('cht_');
    const done = w.run.startsWith(SPARE)
      ? true // nobody's yet
      : w.run.startsWith('cht_')
        ? // One for the whole chat: the next message makes it again from its branch.
          await client.getChat(w.run.split('-')[0]!).then(
            ({ chat }) => !['queued', 'working'].includes(chat.status.state),
            () => false,
          )
        : await client.getRun(w.run.replace(/-test$/, '')).then(
            (run) => {
              theirs = run.mode === 'implement';
              return ['succeeded', 'failed', 'cancelled'].includes(run.status);
            },
            () => false,
          );
    if (!done) continue;
    // Without force: a worktree with changes that are in no commit stays.
    const ok = await Promise.resolve()
      .then(async () => {
        // Which clone it belongs to: `<clone>/.git/worktrees/<name>`.
        const at = /^gitdir: (.*)$/m.exec(readFileSync(join(w.dir, '.git'), 'utf8'))![1]!;
        const clone = dirname(dirname(dirname(at)));
        const entry = Object.values(loadAllowlist().repositories).find((r) => r.path === clone);
        await removeWorktree(entry!, w.dir, { theirs });
      })
      .then(
        () => true,
        () => false,
      );
    if (ok) gone.push(w.dir);
  }
  return gone;
}
