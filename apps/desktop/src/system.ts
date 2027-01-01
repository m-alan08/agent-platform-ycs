/**
 * Where a Mac, Windows and Linux differ for the app itself. Each takes the platform as an argument,
 * so that all three are tested on one computer.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';

type Env = Record<string, string | undefined>;

/**
 * Where the AIs work: copies of repositories, and what they make. On a Mac and on Linux a folder
 * without a space in its name, over which much of what an AI builds would stumble. Windows keeps
 * such things in the person's local folder for applications.
 */
export function workFolder(platform: NodeJS.Platform, env: Env, home: string): string {
  if (platform === 'win32')
    return win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'agentycs');
  return posix.join(home, '.local', 'share', 'agentycs');
}

/** The Node that comes with the app, in its folder `run`. */
export const nodeIn = (run: string, platform: NodeJS.Platform) =>
  platform === 'win32'
    ? win32.join(run, 'node', 'bin', 'node.exe')
    : posix.join(run, 'node', 'bin', 'node');

/**
 * The link that started the app. A Mac hands it over by itself; Windows and Linux start the program
 * with it as its last word.
 */
export const linkIn = (argv: string[], scheme: string): string | undefined =>
  argv.slice(1).find((a) => a.startsWith(scheme));

/** Where Linux looks for what starts with the person's session. */
export const autostartFile = (env: Env, home: string) =>
  posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'autostart', 'agentycs.desktop');

/** One word for the line `Exec`: quoted, and nothing in it is taken for a field or a variable. */
const execWord = (s: string) => `"${s.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%')}"`;

export const autostartEntry = (program: string) =>
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Agentycs',
    `Exec=${execWord(program)}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');

/**
 * Starting with the session on Linux, which Electron leaves to the app: a file in the person's own
 * settings, and nothing outside of them. `program`: an AppImage is started by its own file, not by
 * what it unpacks each time.
 */
export class LinuxAutostart {
  constructor(
    private readonly file: string,
    private readonly program: string,
  ) {}
  get on(): boolean {
    try {
      return readFileSync(this.file, 'utf8').includes('\nExec=');
    } catch {
      return false;
    }
  }
  set(on: boolean): boolean {
    try {
      if (on) {
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, autostartEntry(this.program), { mode: 0o644 });
      } else rmSync(this.file, { force: true });
    } catch {
      // Said by what is there afterwards.
    }
    return this.on;
  }
}

/**
 * What the person is told, once, where this computer cannot lock a program in. It says what does
 * not work for that reason: nothing runs unlocked instead. Null: there is a lock.
 */
export function lockNotice(
  canLock: boolean,
  platform: NodeJS.Platform,
  how: string,
): { title: string; text: string } | null {
  if (canLock) return null;
  return {
    title: 'Some things are off on this computer',
    text:
      (platform === 'win32'
        ? 'Windows has no way for Agentycs to lock a program in.'
        : 'This computer cannot lock a program in yet.') +
      ' So Gemini and Grok do not answer here, and Claude runs no code for a chat. Nothing runs unlocked instead.' +
      (platform === 'linux' ? `\n\n${how}` : ''),
  };
}
