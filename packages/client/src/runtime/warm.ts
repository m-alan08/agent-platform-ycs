/**
 * (1.16.0) A provider's program that is talked to over its own lines, once or again and again. A
 * chat's stays for a while after its answer and takes the next message: it knows the chat already
 * and need not start.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { providerEnv } from './executor';
import { superviseTree } from './process-tree';

type Message = Record<string, unknown>;
export type Send = (m: object) => void;
export type Told<T> = { value: T } | { why: 'cancelled' | 'timeout' | 'gone' };

export class LineProgram {
  stderr = '';
  code: number | null = null;
  /** It could not be started. */
  error: NodeJS.ErrnoException | undefined;
  gone = false;
  private child: ChildProcess;
  private tree: { stop: () => void };
  private closed: Promise<void>;
  private onLine: ((m: Message) => void) | undefined;
  private onGone: (() => void) | undefined;

  constructor(
    bin: string,
    args: string[],
    o: { cwd?: string; env?: Record<string, string> } = {},
    graceMs = 1000,
  ) {
    const child = spawn(bin, args, {
      ...(o.cwd ? { cwd: o.cwd } : {}),
      env: { ...providerEnv(), ...o.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    this.child = child;
    this.tree = superviseTree(child, graceMs);
    this.closed = new Promise((resolve) => {
      const end = (code: number | null) => {
        if (this.gone) return;
        this.gone = true;
        this.code = code;
        read('\n'); // the last line may come without a line break
        this.onGone?.();
        resolve();
      };
      child.once('error', (e) => {
        this.error = e;
        end(null);
      });
      child.once('close', end);
    });
    child.stdin.on('error', () => {}); // it is gone, which is noticed anyway
    let pending = '';
    const read = (s: string) => {
      const lines = (pending + s).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m && typeof m === 'object') this.onLine?.(m as Message);
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', read);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (s: string) => (this.stderr = (this.stderr + s).slice(-20_000)));
  }

  send: Send = (m) => void this.child.stdin!.write(`${JSON.stringify(m)}\n`);

  /** One conversation. `read` answers undefined until it has what it waits for. */
  talk<T>(
    o: { signal: AbortSignal; timeoutMs: number },
    start: (send: Send) => void,
    read: (m: Message, send: Send) => T | undefined,
  ): Promise<Told<T>> {
    return new Promise((resolve) => {
      const done = (r: Told<T>) => {
        clearTimeout(timer);
        o.signal.removeEventListener('abort', cancelled);
        this.onLine = this.onGone = undefined;
        resolve(r);
      };
      const cancelled = () => done({ why: 'cancelled' });
      const timer = setTimeout(() => done({ why: 'timeout' }), o.timeoutMs);
      if (o.signal.aborted) return cancelled();
      if (this.gone) return done({ why: 'gone' });
      o.signal.addEventListener('abort', cancelled, { once: true });
      this.onGone = () => done({ why: 'gone' });
      this.onLine = (m) => {
        const value = read(m, this.send);
        if (value !== undefined) done({ value });
      };
      start(this.send);
    });
  }

  /** Ends it with everything it started, and waits until it is gone. */
  stop(): Promise<void> {
    if (!this.gone) this.tree.stop();
    return this.closed;
  }

  /** Whether something that the AI started still runs. Not known counts as yes. */
  busy(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile('ps', ['-A', '-o', 'pid=,ppid=,comm='], { timeout: 5000 }, (e, out) => {
        if (e) return resolve(true);
        const all = out.split('\n').flatMap((l) => {
          const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
          return m ? [{ pid: Number(m[1]), parent: Number(m[2]), name: m[3]! }] : [];
        });
        const family = new Set([this.child.pid]);
        for (let before = 0; before !== family.size;) {
          before = family.size;
          for (const p of all) if (family.has(p.parent)) family.add(p.pid);
        }
        resolve(
          all.some((p) => p.pid !== this.child.pid && family.has(p.pid) && !OWN.test(p.name)),
        );
      });
    });
  }
}
/** Parts of the providers' own apps: the program itself, its lock, and what keeps a Mac awake. */
const OWN = /(^|\/)(codex[\w.-]*|claude|caffeinate|socat|ps|\(ps\))$/;

/** What makes a chat's program fit for its next message. */
export interface Warm {
  chatId: string;
  /** The answer that the message follows. Absent: it needs the whole chat. */
  after?: string;
  /** The message alone, for a program that knows what came before. */
  prompt: string;
  /** Everything else it was told. When that changes, a new one starts. */
  context: string;
}

const STAYS_MS = 10 * 60_000;
const AT_MOST = 2;

interface Kept<P> {
  program: P;
  key: string;
  after: string;
  timer: ReturnType<typeof setTimeout>;
}

/** The programs that wait for the next message of their chat. */
export class WarmPrograms<P extends Pick<LineProgram, 'stop' | 'busy' | 'gone'> = LineProgram> {
  private kept = new Map<string, Kept<P>>();
  /** Those of which it is still looked at whether they are done. */
  private coming = new Map<string, Promise<void>>();
  private closed = false;
  constructor(
    private staysMs = STAYS_MS,
    private atMost = AT_MOST,
  ) {}

  /** The chat's own, if it has seen exactly what comes before this message. Any doubt ends it. */
  async take(warm: Warm, key: string): Promise<P | null> {
    // One that came too late would stay for ever: nobody asks for it again.
    await this.coming.get(warm.chatId);
    const k = this.kept.get(warm.chatId);
    if (!k) return null;
    this.kept.delete(warm.chatId);
    clearTimeout(k.timer);
    if (!k.program.gone && k.key === key && warm.after && k.after === warm.after) return k.program;
    await k.program.stop();
    return null;
  }

  /** After its answer `runId`. Code that still runs must not go on unseen, so then it ends. */
  keep(chatId: string, key: string, runId: string, program: P): Promise<void> {
    const coming = this.putAside(chatId, key, runId, program).finally(() => {
      if (this.coming.get(chatId) === coming) this.coming.delete(chatId);
    });
    this.coming.set(chatId, coming);
    return coming;
  }

  private async putAside(chatId: string, key: string, runId: string, program: P): Promise<void> {
    if (this.closed || program.gone || (await program.busy()) || this.closed) {
      await program.stop();
      return;
    }
    const timer = setTimeout(() => void this.end(chatId), this.staysMs);
    timer.unref();
    this.kept.set(chatId, { program, key, after: runId, timer });
    // In the order they were kept, so the first is the one that waits longest.
    if (this.kept.size > this.atMost) await this.end([...this.kept.keys()][0]!);
  }

  private async end(chatId: string): Promise<void> {
    const k = this.kept.get(chatId);
    if (!k) return;
    this.kept.delete(chatId);
    clearTimeout(k.timer);
    await k.program.stop();
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([
      ...this.coming.values(),
      ...[...this.kept.keys()].map((id) => this.end(id)),
    ]);
  }
}
