/**
 * Cloud computers as containers on this machine (1.16.0). Every call is the `docker` program with a
 * list of arguments: no shell, and nothing a person wrote is among them.
 *
 * A container lives only while its computer is awake. What stays is the person's volume. So a new
 * image, or a stricter setting below, applies from the next time it wakes.
 *
 * All of a team's computers share this machine's kernel. That is for people who trust each other, not
 * for strangers (master-plans/2026-12-24-works-like-a-normal-ai.md, "Stack Verdict").
 */
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import type { ComputerProvider, ComputerRef, SignInProgram } from './provider';

const SECCOMP = fileURLToPath(new URL('../../../../deploy/computer/seccomp.json', import.meta.url));
/** Where the sockets are in the computer. The client knows it as `SOCKETS`. */
const SOCKETS = '/mnt/agentycs';
const WEB = 'http://127.0.0.1:4318';

/** What `docker` itself needs. This server's own settings, with its secrets, are not passed on. */
const dockerEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH']
      .concat('DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR')
      .flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])),
  ) as NodeJS.ProcessEnv;

export interface DockerOptions {
  image: string;
  bin?: string;
}

const nameOf = (c: ComputerRef) => {
  if (!/^cmp_[0-9A-Z]{26}$/.test(c.id)) throw new Error('not a computer');
  return `agentycs-${c.id.slice(4).toLowerCase()}`;
};

/** Rights that hold for every container of ours. */
const LOCKED = [
  ...['--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
  ...['--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777'],
  ...['--memory', '2g', '--memory-swap', '2g', '--cpus', '1', '--pids-limit', '512'],
  ...['--ulimit', 'core=0', '--pull', 'never', '--rm'],
];
/**
 * bubblewrap, which locks in the code an AI runs, makes namespaces and mounts of its own. Docker's
 * usual filter refuses that, so ours is Docker's with exactly those calls (seccomp.json). They give no
 * right outside a namespace the program made itself. It also needs /proc without Docker's covers on
 * it: what is under them belongs to root, and nothing here is root.
 */
const FOR_LOCK = [
  ...['--security-opt', `seccomp=${SECCOMP}`, '--security-opt', 'systempaths=unconfined'],
];
const TRY_LOCK = [
  ...['bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--unshare-pid'],
  ...['--proc', '/proc', '--', 'unshare', '-Ur', 'true'],
];

export class DockerComputers implements ComputerProvider {
  private readonly bin: string;
  private lock: Promise<boolean> | undefined;
  constructor(private readonly o: DockerOptions) {
    this.bin = o.bin ?? 'docker';
  }

  private docker(args: string[], timeout = 60_000): Promise<string> {
    return new Promise((done, fail) => {
      execFile(this.bin, args, { timeout, env: dockerEnv() }, (e, out, err) =>
        e
          ? fail(new Error(`docker ${args[0]}: ${err.trim().slice(-300) || e.message}`))
          : done(out),
      );
    });
  }

  private works = (args: string[], timeout?: number) =>
    this.docker(args, timeout).then(
      () => true,
      () => false,
    );

  available = () => this.works(['image', 'inspect', '--format', '{{.Id}}', this.o.image], 10_000);

  /** Does bubblewrap work here with the rights above? If not, no computer gets them. */
  private locks = () =>
    (this.lock ??= this.works([
      ...['run', ...LOCKED, ...FOR_LOCK, '--user', '20000:20000', '--entrypoint', TRY_LOCK[0]!],
      ...[this.o.image, ...TRY_LOCK.slice(1)],
    ]));

  /** Until it is really gone: a container that stopped removes itself, and that takes a moment. */
  private async end(name: string): Promise<void> {
    for (let i = 0; ; i++) {
      const tried = await this.docker(['rm', '--force', name]).catch((e: Error) => e);
      const all = ['ps', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'];
      if ((await this.docker(all)).trim() !== name) return;
      if (i === 50) throw tried instanceof Error ? tried : new Error(`${name} does not end`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  async create(c: ComputerRef) {
    await this.docker(['volume', 'create', '--label', `dev.agentycs.computer=${c.id}`, nameOf(c)]);
  }

  async wake(c: ComputerRef) {
    const name = nameOf(c);
    // One that hangs, or was left behind, is in the way.
    await this.end(name);
    // Named one by one, because Docker adds this machine's own proxy settings to those left out.
    const env = {
      HTTPS_PROXY: WEB,
      https_proxy: WEB,
      HTTP_PROXY: '',
      http_proxy: '',
      ALL_PROXY: '',
      all_proxy: '',
      FTP_PROXY: '',
      ftp_proxy: '',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    };
    if (/[,"\n]/.test(c.folder)) throw new Error(`not a folder Docker can be given: ${c.folder}`);
    await this.docker([
      ...['run', '--detach', '--init', '--name', name, '--hostname', 'computer'],
      ...['--label', `dev.agentycs.computer=${c.id}`, '--user', `${c.uid}:${c.uid}`],
      ...[...LOCKED, ...((await this.locks()) ? FOR_LOCK : [])],
      ...['--log-driver', 'json-file', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1'],
      ...['--mount', `type=volume,src=${name},dst=/home/person`],
      ...['--mount', `type=bind,src=${c.folder},dst=${SOCKETS},readonly`],
      ...Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
      this.o.image,
    ]);
  }

  async sleep(c: ComputerRef) {
    const name = nameOf(c);
    // Time to put away what it is writing; then it goes in any case.
    if ((await this.status(c)) === 'awake') await this.works(['stop', '--time', '5', name], 30_000);
    await this.end(name);
  }

  async remove(c: ComputerRef) {
    await this.end(nameOf(c));
    await this.docker(['volume', 'rm', '--force', nameOf(c)]);
  }

  async status(c: ComputerRef) {
    const name = nameOf(c);
    const by = ['--filter', `name=^/${name}$`, '--filter', 'status=running'];
    if ((await this.docker(['ps', ...by, '--format', '{{.Names}}'])).trim() === name)
      return 'awake' as const;
    const has = await this.docker(['volume', 'ls', '--quiet', '--filter', `name=^${name}$`]);
    return has.trim() === name ? ('asleep' as const) : ('none' as const);
  }

  signIn(c: ComputerRef): SignInProgram {
    const name = nameOf(c);
    const child = spawn(
      this.bin,
      ['exec', '--interactive', name, 'claude', 'auth', 'login', '--claudeai'],
      { env: dockerEnv(), stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let all = '';
    const listeners: Array<(s: string) => void> = [];
    for (const out of [child.stdout, child.stderr]) {
      const text = new StringDecoder('utf8');
      out.on('data', (b: Buffer) => {
        all = (all + text.write(b)).slice(-20_000);
        for (const l of listeners) l(all);
      });
    }
    child.stdin.on('error', () => {}); // it ended before it was answered
    const ended = new Promise<void>((done) => {
      child.once('error', () => done());
      child.once('close', () => done());
    });
    return {
      onText: (l) => {
        listeners.push(l);
        if (all) l(all);
      },
      answer: (line) => void child.stdin.write(`${line}\n`),
      ended,
      stop: () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill('SIGKILL');
        // Ending `docker exec` does not end what it started.
        void this.works(['exec', name, 'pkill', '-KILL', '-f', 'claude auth login'], 10_000);
      },
    };
  }

  async account(c: ComputerRef) {
    const out = await this.docker(
      ['exec', nameOf(c), 'claude', 'auth', 'status', '--json'],
      30_000,
    ).catch(() => '');
    let s: { loggedIn?: unknown; subscriptionType?: unknown } = {};
    try {
      s = JSON.parse(out) as typeof s;
    } catch {
      // It says so in words when nobody is signed in.
    }
    // Only a clear "none": a version that does not say is no reason to refuse somebody who pays.
    const none = s.subscriptionType === null || s.subscriptionType === 'free';
    return { signedIn: s.loggedIn === true, plan: !none };
  }
}
