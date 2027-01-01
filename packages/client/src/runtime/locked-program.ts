/**
 * (1.17.0) A provider's whole program, locked in by the operating system: of the person's own files
 * it sees only what it is given. For programs whose own limits are not enough, because they read
 * any file without asking. They keep the internet, since their model is there, so they run no
 * commands at all.
 */
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export interface ProgramLock {
  program: string;
  /** Folders of the program's own, with programs that it may start also when `alone`. */
  parts?: string[];
  read: string[];
  write: string[];
  /** Never written, also inside a folder that may be. */
  keep: string[];
  /** Closed, but for what is above. The home folder and the shared temporary one always are. */
  hide: string[];
  /** No connection of any kind. */
  offline?: boolean;
  /**
   * No connection but to these ports of this computer (only-hosts.ts). Linux closes the network as a
   * whole, so there `doors` has a socket to each, and `program` must be a Node: it starts the bridge.
   */
  only?: { ports: number[]; doors: string };
  /** Of what listens on this computer, only these ports. Only a Mac can tell them from the internet. */
  here?: number[];
  /**
   * It starts no other program: one that a file of the project or of a chat names would have its
   * internet. A Mac refuses it outright; elsewhere the shells and tools are not there.
   */
  alone?: boolean;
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

/** Runs inside the lock: the ports are there again, and lead to the sockets beside this file. */
export const BRIDGE = `
const net = require('node:net');
const [ports, bin, ...args] = process.argv.slice(2);
const open = (port) => new Promise((ok, no) => {
  net.createServer((c) => {
    const s = net.connect(require('node:path').join(__dirname, port + '.sock'));
    for (const [a, b] of [[c, s], [s, c]]) {
      a.on('error', () => b.destroy());
      a.on('close', () => a.readableEnded || b.destroy());
      a.pipe(b);
    }
  }).once('error', no).listen(Number(port), '127.0.0.1', ok);
});
Promise.all(ports.split(',').map(open)).then(() => {
  const child = require('node:child_process').spawn(bin, args, { stdio: 'inherit' });
  child.once('error', (e) => { console.error(e.message); process.exit(1); });
  child.once('exit', (code) => process.exit(code ?? 1));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => child.kill(s));
}, (e) => { console.error(e.message); process.exit(1); });
`;

const TMP = ['/tmp', '/var/tmp', tmpdir()];
/** Sockets of programs that run outside, such as Docker's: with one, code could start others there. */
const SOCKETS = '/run';
/**
 * The only services of a Mac that a locked program may ask: users and groups, certificates, network
 * settings, logs. Through others (`open`, launchd) it could start a program outside the lock.
 */
const SERVICES = [
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.system.notification_center',
  'com.apple.system.logger',
  'com.apple.logd',
  'com.apple.trustd',
  'com.apple.trustd.agent',
  'com.apple.SystemConfiguration.configd',
  'com.apple.SystemConfiguration.DNSConfiguration',
];
/**
 * What of a Mac's `/dev` is open. Not the disks, nor the terminals of other windows: with those a
 * program could read what the person types there, and write to it.
 */
const DEVICES = [
  ...['null', 'zero', 'random', 'urandom', 'tty', 'stdin', 'stdout', 'stderr', 'ptmx'],
  ...['dtracehelper', 'autofs_nowait'],
].map((d) => `/dev/${d}`);
const TOOLS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/local', '/opt', '/snap'];

export function bwrapArgs(l: ProgramLock, cwd: string): string[] {
  return [
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc'],
    ...['--die-with-parent', '--new-session'],
    ...(l.offline || l.only ? ['--unshare-net', '--unshare-ipc'] : []),
    ...outerFirst(
      there([homedir(), ...TMP, SOCKETS, ...(l.alone ? TOOLS : []), ...l.hide]),
    ).flatMap((p) => ['--tmpfs', p]),
    // Where NixOS has its programs.
    ...there(['/run/current-system']).flatMap((p) =>
      within(SOCKETS, p) ? ['--ro-bind', p, p] : ['--symlink', p, '/run/current-system'],
    ),
    // How names are found, which often lies there.
    ...(l.offline || l.only
      ? []
      : there(['/etc/resolv.conf'])
          .filter((p) => within(SOCKETS, p))
          .flatMap((p) => ['--ro-bind', p, p])),
    ...outerFirst(
      there([l.program, ...(l.parts ?? []), ...l.read, ...(l.only ? [l.only.doors] : [])]),
    ).flatMap((p) => ['--ro-bind', p, p]),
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
    ...rule('deny file-read*', outerFirst(there([homedir(), ...TMP, '/dev', ...l.hide]))),
    // Whether something is there, which finding a path needs. Not what is in it.
    '(allow file-read-metadata)',
    ...rule('allow file-read*', there([l.program, ...(l.parts ?? []), ...l.read, ...l.write])),
    ...rule('allow file-write*', there(l.write)),
    '(allow file-read* (literal "/dev"))',
    `(allow file-read* file-write* ${q('/dev/fd')} ${DEVICES.map((d) => `(literal "${d}")`).join(' ')})`,
    // A terminal that it made itself: the system marks it as its own.
    '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    ...rule('deny file-write*', there(l.keep)),
    ...(l.offline || l.only ? ['(deny network*)'] : []),
    ...(l.here ? ['(deny network-outbound (remote ip "localhost:*"))'] : []),
    ...(l.only?.ports ?? l.here ?? []).map(
      (p) => `(allow network-outbound (remote ip "localhost:${p}"))`,
    ),
    ...['lsopen', 'appleevent-send', 'job-creation', 'mach-register'].map((w) => `(deny ${w})`),
    '(deny mach-lookup)',
    `(allow mach-lookup ${SERVICES.map((s) => `(global-name "${s}")`).join(' ')})`,
    // Of other processes only that they run. Their arguments and environment take both rules.
    ...['signal', 'process-info*'].flatMap((w) => [
      `(deny ${w})`,
      `(allow ${w} (target same-sandbox))`,
    ]),
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    ...(l.alone
      ? [
          '(deny process-exec*)',
          `(allow process-exec (literal ${JSON.stringify(realPath(l.program))}))`,
          ...rule('allow process-exec', there(l.parts ?? [])),
        ]
      : []),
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
  if (platform === 'linux') {
    const program = realPath(l.program);
    const by = l.only
      ? [program, join(realPath(l.only.doors), 'bridge.cjs'), l.only.ports.join(',')]
      : [];
    return { bin: 'bwrap', args: [...bwrapArgs(l, cwd), ...by, program, ...args] };
  }
  return null;
}
