/**
 * (1.17.0) A provider's whole program, locked in by the operating system: of the person's own files
 * it sees only what it is given. For programs whose own limits are not enough, because they read
 * any file without asking. They keep the internet, since their model is there, so they run no
 * commands at all.
 */
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';

export interface ProgramLock {
  /** The program and its parts. */
  program: string;
  read: string[];
  write: string[];
  /** Never written, also inside a folder that may be. */
  keep: string[];
  /** Closed, but for what is above. The home folder and the shared temporary one always are. */
  hide: string[];
}

export const realPath = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    // Not there yet: what it is in may still be a link.
    const up = dirname(resolve(p));
    return up === resolve(p) ? up : resolve(realPath(up), resolve(p).slice(up.length + 1));
  }
};
export const within = (dir: string, p: string) =>
  p === dir || p.startsWith(dir.replace(/\/$/, '') + sep);
const there = (list: string[]) => [...new Set(list.map(realPath))].filter((p) => existsSync(p));
/** The outer folder first: what comes later counts, so the inner one wins. */
const outerFirst = (list: string[]) => [...list].sort((a, b) => a.length - b.length);

const TMP = ['/tmp', '/var/tmp'];

export function bwrapArgs(l: ProgramLock, cwd: string): string[] {
  return [
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc'],
    ...['--die-with-parent', '--new-session'],
    ...outerFirst(there([homedir(), ...TMP, ...l.hide])).flatMap((p) => ['--tmpfs', p]),
    ...outerFirst(there([l.program, ...l.read])).flatMap((p) => ['--ro-bind', p, p]),
    ...outerFirst(there(l.write)).flatMap((p) => ['--bind', p, p]),
    ...outerFirst(there(l.keep)).flatMap((p) => ['--ro-bind', p, p]),
    ...['--chdir', realPath(cwd), '--'],
  ];
}

const q = (p: string) => `(subpath ${JSON.stringify(p)})`;

export function seatbeltProfile(l: ProgramLock): string {
  const rule = (what: string, paths: string[]) =>
    paths.length ? [`(${what} ${paths.map(q).join(' ')})`] : [];
  return [
    '(version 1)',
    '(allow default)',
    // The later rule counts.
    '(deny file-write*)',
    ...rule('deny file-read*', outerFirst(there([homedir(), ...TMP, ...l.hide]))),
    // Whether something is there, which finding a path needs. Not what is in it.
    '(allow file-read-metadata)',
    ...rule('allow file-read*', there([l.program, ...l.read, ...l.write])),
    ...rule('allow file-write*', [...there(l.write), '/dev']),
    ...rule('deny file-write*', there(l.keep)),
  ].join('\n');
}

/** Null: this computer has no lock. Whether the lock holds is found out by `canLockIn`. */
export function lockedIn(
  args: string[],
  l: ProgramLock,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): { bin: string; args: string[] } | null {
  if (platform === 'darwin')
    return {
      bin: '/usr/bin/sandbox-exec',
      args: ['-p', seatbeltProfile(l), realPath(l.program), ...args],
    };
  if (platform === 'linux')
    return { bin: 'bwrap', args: [...bwrapArgs(l, cwd), realPath(l.program), ...args] };
  return null;
}
