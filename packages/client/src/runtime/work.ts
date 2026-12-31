/**
 * (1.20.0) What an AI has changed so far in its copy of a repository, commands included: which files, and
 * which lines of them, not what is in them. Reads only.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RepoPath, type WorkFile } from '@ycs/protocol';
import { assertLinked, git, isAgentConfigPath } from './repo';

const MAX_FILES = 500;
const MAX_HUNKS = 200;
const MAX_NEW_FILE = 1_000_000;
/** Says whether two are the same, not what they are. */
const mark = (text: string | Buffer) => createHash('sha256').update(text).digest('hex').slice(0, 8);
const NOTHING = /^0+$/;

export async function workOf(dir: string, trunk: string): Promise<WorkFile[]> {
  assertLinked(dir);
  const base = (
    await git(['merge-base', '--end-of-options', trunk, 'HEAD'], dir, { allowExit: [1] })
  ).trim();
  if (!base) return [];
  const diff = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv'];
  const same = ['--no-renames', '--ignore-submodules=all'];
  const [raw, text, others] = await Promise.all([
    git([...diff, ...same, '--raw', '--no-abbrev', '-z', base], dir),
    git(
      [
        ...diff,
        ...same,
        ...['--diff-algorithm=histogram', '-U0', '--no-color'],
        ...['--src-prefix=a/', '--dst-prefix=b/', base],
      ],
      dir,
    ),
    git(['ls-files', '--others', '--exclude-standard', '-z'], dir),
  ]);
  const hunks = hunksIn(text);
  const files: WorkFile[] = [];
  const parts = raw.split('\0');
  for (let i = 0; parts[i]?.startsWith(':'); i += 2) {
    const [, , from, , how] = parts[i]!.split(' ');
    const path = parts[i + 1]!;
    if (NOTHING.test(from!)) files.push(newFile(dir, path));
    else {
      const h = hunks.get(path);
      files.push({
        ...{ path, from: from! },
        ...(how === 'D' ? { gone: true } : {}),
        ...(h && h.list.length <= MAX_HUNKS ? { hunks: h.list } : {}),
        lines: h?.lines ?? 0,
      });
    }
  }
  for (const path of others.split('\0')) if (path) files.push(newFile(dir, path));
  return files
    .filter((f) => RepoPath.safeParse(f.path).success && !isAgentConfigPath(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .slice(0, MAX_FILES);
}

function newFile(dir: string, path: string): WorkFile {
  try {
    const at = join(dir, path);
    const s = lstatSync(at);
    if (s.isFile() && s.size <= MAX_NEW_FILE) {
      const text = readFileSync(at);
      const lines = text.toString('latin1').split('\n').length - 1;
      return { path, from: null, hunks: [[0, 0, mark(text)]], lines };
    }
  } catch {
    // It is gone again.
  }
  return { path, from: null, lines: 0 };
}

function hunksIn(diff: string) {
  const out = new Map<string, { list: Array<[number, number, string]>; lines: number }>();
  let path = '';
  let left = 0;
  let head: { at: number; count: number; text: string[] } | undefined;
  const close = () => {
    if (!head) return;
    const f = out.get(path) ?? { list: [], lines: 0 };
    f.list.push([head.at, head.count, head.text.length ? mark(head.text.join('\n')) : '']);
    f.lines += head.count + head.text.length;
    out.set(path, f);
    head = undefined;
  };
  for (const line of diff.split('\n')) {
    if (left > 0) {
      if (line[0] === '+') head!.text.push(line.slice(1));
      if (line[0] === '+' || line[0] === '-') left -= 1;
      continue;
    }
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (m) {
      close();
      const count = Number(m[2] ?? 1);
      // git names the line before a place where nothing was. Counted from zero, both are alike.
      head = { at: count ? Number(m[1]) - 1 : Number(m[1]), count, text: [] };
      left = count + Number(m[3] ?? 1);
    } else if (line.startsWith('diff --git ')) close();
    // The name of a new file is not needed: it is looked at by itself.
    else if (line.startsWith('--- ')) path = line.slice(6).replace(/\t$/, '');
  }
  close();
  return out;
}

/** Looks again and again while an AI works, and says so when something is new. */
export function watchWork(o: {
  look: () => Promise<WorkFile[]>;
  /** False: nobody wants to hear it. */
  say: (files: WorkFile[]) => Promise<boolean>;
  everyMs: number;
}) {
  let said = '[]';
  let over = false;
  let unwanted = false;
  let timer: NodeJS.Timeout | undefined;
  let now: Promise<void> | undefined;
  const tell = async (files: WorkFile[]) => {
    const text = JSON.stringify(files);
    if (text === said) return;
    if (await o.say(files)) said = text;
    else over = unwanted = true;
  };
  const once = async () => tell(await o.look());
  const again = (ms: number) => {
    if (over) return;
    timer = setTimeout(() => {
      const began = Date.now();
      // In a very big repository looking takes long: then less often.
      now = once()
        .catch(() => {})
        .then(() => again(Math.max(o.everyMs, 10 * (Date.now() - began))));
    }, ms);
    timer.unref?.();
  };
  again(o.everyMs);
  return {
    /**
     * The AI has ended: what changed since the last look, and then no more. Resolves when it has looked,
     * and gives back when the server knows.
     */
    end: async (): Promise<{ told: Promise<void> }> => {
      over = true;
      clearTimeout(timer);
      const files = await (unwanted ? undefined : o.look().catch(() => undefined));
      const told = (async () => {
        await now;
        if (files && !unwanted) await tell(files).catch(() => {});
      })();
      return { told };
    },
  };
}
