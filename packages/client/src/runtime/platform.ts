/**
 * Where Windows differs from macOS and Linux in finding and starting an AI's program. Everything
 * here takes the platform as an argument, so that it is tested on any computer. On macOS and Linux
 * nothing changes: a program is the file of that name, and it is started as it is.
 */
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

const pathOf = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix);

/** ";" on Windows, whose folders have a ":" in them. */
export const delimiterOf = (platform: NodeJS.Platform) => pathOf(platform).delimiter;

/** The folders of several PATHs, each once, the first ones first. */
export function mergePaths(paths: (string | null | undefined)[], platform: NodeJS.Platform) {
  const d = delimiterOf(platform);
  const seen = new Set<string>();
  return paths
    .flatMap((p) => (p ?? '').split(d))
    .filter((dir) => {
      // Windows does not tell "C:\Tools" from "c:\tools".
      const key = platform === 'win32' ? dir.toLowerCase() : dir;
      if (!dir || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(d);
}

/** What Windows starts by name alone, where it does not say so itself. */
const PATHEXT = '.COM;.EXE;.BAT;.CMD';

/**
 * The file names that `bin` may have. On Windows a program is `claude.exe`, or `claude.cmd` where
 * npm installed it. A real program comes before npm's small file of the same name.
 */
export function namesOf(
  bin: string,
  platform: NodeJS.Platform,
  pathext = process.env.PATHEXT,
): string[] {
  if (platform !== 'win32') return [bin];
  const exts = (pathext || PATHEXT)
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^\.\w+$/.test(e));
  if (exts.includes(win32.extname(bin).toLowerCase())) return [bin];
  const first = ['.exe', '.com', '.cmd', '.bat'];
  const order = [
    ...first.filter((e) => exts.includes(e)),
    ...exts.filter((e) => !first.includes(e)),
  ];
  // Never the name alone: npm puts a shell script there, which Windows cannot start.
  return order.map((e) => bin + e);
}

const runnable = (file: string, platform: NodeJS.Platform) => {
  try {
    // Windows has no such bit: there it is the name that says so.
    accessSync(file, platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

export interface Finding {
  platform?: NodeJS.Platform;
  pathext?: string | undefined;
  /** Whether that file is there and can be started. */
  there?: (file: string) => boolean;
}

/** The file of a program: by its path, or in the folders of `path`. Null: it is not there. */
export function findOnPath(bin: string, path: string, o: Finding = {}): string | null {
  const platform = o.platform ?? process.platform;
  const p = pathOf(platform);
  const there = o.there ?? ((file: string) => runnable(file, platform));
  const names = namesOf(bin, platform, o.pathext);
  const named =
    p.isAbsolute(bin) || bin.includes('/') || (platform === 'win32' && bin.includes('\\'));
  const folders = named ? [''] : path.split(p.delimiter).filter(Boolean);
  for (const dir of folders)
    for (const name of names) {
      const file = dir ? p.join(dir, name) : name;
      if (there(file)) return file;
    }
  return null;
}

/**
 * What npm's small file on Windows (`claude.cmd`) starts: a script for Node, or a program beside
 * it. Null when it is not such a file. It is read and not run: through `cmd.exe` a `%NAME%` or a
 * `"` in what somebody wrote in a chat would be taken for a command.
 */
export function shimTarget(file: string, text: string): { node: boolean; target: string } | null {
  const m = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(text);
  if (!m) return null;
  const target = win32.join(win32.dirname(file), m[1]!);
  const ext = win32.extname(target).toLowerCase();
  if (['.js', '.cjs', '.mjs'].includes(ext)) return { node: true, target };
  return ext === '.exe' ? { node: false, target } : null;
}

export interface Starting extends Finding {
  path?: string;
  /** The Node that runs a script of npm's. */
  node?: string;
  read?: (file: string) => string;
}

/**
 * How `bin` is started with `args`, never through a shell. Elsewhere than on Windows: as it is.
 * On Windows its file is looked up, since only an `.exe` is found by name, and npm's `.cmd` is
 * replaced by what it would start. Throws for a `.cmd` or `.bat` that is not npm's: starting it
 * needs `cmd.exe`, which is not safe with words that other people wrote.
 *
 * On Windows a name alone is never handed on: Windows looks for it in the folder the program is
 * started in before the folders of PATH, and that folder is a working copy with files that other
 * people committed. A name that is in none of PATH's folders throws (`ENOENT`) instead.
 */
export function startable(
  bin: string,
  args: string[],
  o: Starting = {},
): { bin: string; args: string[] } {
  const platform = o.platform ?? process.platform;
  if (platform !== 'win32') return { bin, args };
  const file = findOnPath(bin, o.path ?? process.env.PATH ?? process.env.Path ?? '', {
    ...o,
    platform,
  });
  if (!file) {
    // A path that was given is started as it is: starting it says that it is not there.
    if (win32.isAbsolute(bin) || /[\\/]/.test(bin)) return { bin, args };
    const [folder = 'C:\\'] = (o.path ?? process.env.PATH ?? process.env.Path ?? '')
      .split(win32.delimiter)
      .filter((dir) => win32.isAbsolute(dir));
    throw Object.assign(new Error(`${bin} is not in any folder of PATH.`), {
      code: 'ENOENT',
      absent: win32.join(folder, `${bin}.exe`),
    });
  }
  if (!/\.(cmd|bat)$/i.test(file)) return { bin: file, args };
  let text = '';
  try {
    text = (o.read ?? ((f: string) => readFileSync(f, 'utf8')))(file);
  } catch {
    // Said below.
  }
  const to = shimTarget(file, text);
  if (!to)
    throw Object.assign(
      new Error(
        `${file} is a command file that cannot be started safely. Install the program itself (an .exe), or with npm.`,
      ),
      // Were there a program of that name in its folder, it would have been found before it.
      {
        code: 'ENOENT',
        absent: win32.join(win32.dirname(file), `${win32.basename(bin)}.exe`),
      },
    );
  return to.node
    ? { bin: o.node ?? process.execPath, args: [to.target, ...args] }
    : { bin: to.target, args };
}

/**
 * The same, where starting has its own way to say that it did not work. What cannot be started is
 * handed on as the full path of a program that is not there, so that starting fails as it does for
 * any missing program: never as the name alone, which Windows would look for in the working copy.
 */
export function startableOrAsIs(bin: string, args: string[], o: Starting = {}) {
  try {
    return startable(bin, args, o);
  } catch (e) {
    return { bin: (e as { absent?: string }).absent ?? bin, args };
  }
}

/**
 * Ends a program on Windows together with all that it started. There are no process groups to
 * signal there, so Windows' own tool goes through the tree.
 */
export const treeKill = (pid: number): { bin: string; args: string[] } => ({
  bin: 'taskkill',
  args: ['/pid', String(pid), '/T', '/F'],
});
