/**
 * What runs in a person's cloud computer (1.16.0): the worker of their own Claude, and nothing else.
 * The computer has no network. Two sockets lead out of it, held open by the server: one to the
 * server itself, one to public addresses on the internet. Programs here only know how to talk to an
 * address, so each socket gets one on this computer.
 *
 * Started by deploy/computer/Dockerfile. See docs/cloud-computer.md.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { type AddressInfo, type Server, connect, createServer } from 'node:net';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JoinComputerResponse } from '@ycs/protocol';
import { YcsApiError, YcsClient } from './index';
import {
  type Executor,
  ClaudeHeadlessExecutor,
  loadAllowlist,
  removeWorktree,
  runWorker,
} from './runtime';

/**
 * Where the server puts its sockets. Under /mnt on purpose: code that an AI runs cannot read there
 * (`privatePlaces` in runtime/sandbox.ts), so it finds no way out through them.
 */
export const SOCKETS = '/mnt/agentycs';
/** Less than this is left on the disk: old worktrees go first. */
const ROOM = 1024 ** 3;

/** An address on this computer that leads to a socket. */
export function relay(port: number, socket: string): Promise<Server> {
  const server = createServer((here) => {
    const there = connect(socket);
    for (const [a, b] of [
      [here, there],
      [there, here],
    ] as const) {
      a.on('error', () => b.destroy());
      a.on('close', () => b.destroy());
      a.pipe(b);
    }
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(server));
  });
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const end = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', end);
      done();
    };
    const t = setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });

export interface ComputerOptions {
  /** The folder with the sockets, and with a one-time code when there is one. */
  sockets?: string;
  /** This person's own disk. */
  home?: string;
  apiPort?: number;
  webPort?: number;
  signal: AbortSignal;
  log?: (line: string) => void;
  executor?: Executor;
  idleMs?: number;
}

type Access = JoinComputerResponse;

/** This computer's own access, as it was given. A new code replaces it. */
async function access(o: Required<Pick<ComputerOptions, 'sockets' | 'home'>>, api: string) {
  const folder = join(o.home, '.local', 'state', 'ycs');
  const file = join(folder, 'computer.json');
  let code: string | undefined;
  try {
    code = readFileSync(join(o.sockets, 'code'), 'utf8').trim();
  } catch {
    // None waiting.
  }
  if (code)
    try {
      const mine = await new YcsClient({ baseUrl: api }).joinComputer({ code });
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify(mine), { mode: 0o600 });
      return mine;
    } catch (e) {
      // Used already, by this computer before it stopped: what it got then still counts.
      if (!(e instanceof YcsApiError && e.status === 401)) throw e;
    }
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Access) : undefined;
}

/** (E46) A full disk: worktrees of finished work go, the oldest first. Their branches stay. */
export async function makeRoom(
  client: Pick<YcsClient, 'getRun' | 'getChat'>,
  root: string,
  free: () => number = () => {
    const d = statfsSync(root);
    return d.bavail * d.bsize;
  },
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
    const done = w.run.startsWith('cht_')
      ? // One for the whole chat: the next message makes it again from its branch.
        await client.getChat(w.run.split('-')[0]!).then(
          ({ chat }) => !['queued', 'working'].includes(chat.status.state),
          () => false,
        )
      : await client.getRun(w.run.replace(/-test$/, '')).then(
          (run) => ['succeeded', 'failed', 'cancelled'].includes(run.status),
          () => false,
        );
    if (!done) continue;
    // Without force: a worktree with changes that are in no commit stays.
    const ok = await Promise.resolve()
      .then(() => {
        // Which clone it belongs to: `<clone>/.git/worktrees/<name>`.
        const at = /^gitdir: (.*)$/m.exec(readFileSync(join(w.dir, '.git'), 'utf8'))![1]!;
        const clone = dirname(dirname(dirname(at)));
        const entry = Object.values(loadAllowlist().repositories).find((r) => r.path === clone);
        return removeWorktree(entry!, w.dir);
      })
      .then(
        () => true,
        () => false,
      );
    if (ok) gone.push(w.dir);
  }
  return gone;
}

export async function runComputer(o: ComputerOptions): Promise<void> {
  const log = o.log ?? (() => {});
  const sockets = o.sockets ?? SOCKETS;
  const home = o.home ?? homedir();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const open = await Promise.all([
    relay(o.apiPort ?? 4317, join(sockets, 'server.sock')),
    relay(o.webPort ?? 4318, join(sockets, 'web.sock')),
  ]);
  const api = `http://127.0.0.1:${(open[0].address() as AddressInfo).port}/v1`;
  const worktreeRoot = join(home, '.local', 'share', 'ycs', 'worktrees');
  let wait = 1_000;
  try {
    while (!o.signal.aborted) {
      let mine: Access | undefined;
      try {
        // Also how the server learns that this computer is up.
        await new YcsClient({ baseUrl: api }).health();
        mine = await access({ sockets, home }, api);
      } catch (e) {
        log(`no access yet (${(e as Error).message})`);
      }
      if (!mine) {
        await pause(o.idleMs ?? 1_000, o.signal);
        continue;
      }
      const began = Date.now();
      const client = new YcsClient({ baseUrl: api, token: mine.token });
      try {
        await makeRoom(client, worktreeRoot);
        // Its person agreed by signing in here: this login is on this computer for nothing else.
        await runWorker({
          client,
          agentId: mine.agentId,
          workerId: `${hostname()}:${process.pid}`,
          executor: o.executor ?? new ClaudeHeadlessExecutor(),
          workRoot: join(home, '.local', 'share', 'ycs', 'runs'),
          worktreeRoot,
          cloneRoot: join(home, 'repositories'),
          signal: o.signal,
          log,
          ...(o.idleMs ? { idleMs: o.idleMs } : {}),
        });
      } catch (e) {
        log(`worker stopped (${(e as Error).message})`);
      }
      if (Date.now() - began > 60_000) wait = 1_000;
      await pause(wait, o.signal);
      wait = Math.min(wait * 2, 30_000);
    }
  } finally {
    for (const s of open) s.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ac = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
  // The last one is for tests: a stand-in, by its full path, so that no other program is found.
  const [sockets, apiPort, webPort, claude] = process.argv.slice(2);
  await runComputer({
    signal: ac.signal,
    log: (l) => console.log(`${new Date().toISOString()} ${l}`),
    ...(sockets ? { sockets } : {}),
    ...(apiPort ? { apiPort: Number(apiPort) } : {}),
    ...(webPort ? { webPort: Number(webPort) } : {}),
    ...(claude ? { executor: new ClaudeHeadlessExecutor({ bin: claude }) } : {}),
  });
  process.exit(0);
}
