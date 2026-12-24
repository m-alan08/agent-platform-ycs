/**
 * One question to a provider's CLI over its own line protocol, with the person's saved login. The
 * program is started for it and stopped. Null on any problem.
 */
import { spawn } from 'node:child_process';
import { providerEnv } from './executor';
import { superviseTree } from './process-tree';

export interface AskOptions {
  cwd?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  /** Added to what the program sees of the environment. */
  env?: Record<string, string>;
  /** Answer only when the program is gone, with all that it was doing. */
  untilClosed?: boolean;
}
type Message = Record<string, unknown>;
type Send = (m: object) => void;

export function askCli<T>(
  bin: string,
  args: string[],
  o: AskOptions,
  start: (send: Send) => void,
  /** Undefined: not the answer yet. */
  read: (m: Message, send: Send) => T | null | undefined,
): Promise<T | null> {
  return new Promise((resolve) => {
    if (o.signal.aborted) return resolve(null);
    const child = spawn(bin, args, {
      ...(o.cwd ? { cwd: o.cwd } : {}),
      env: { ...providerEnv(), ...o.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: true,
    });
    const tree = superviseTree(child, 1000);
    let settled = false;
    let gone = false;
    const done = (r: T | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal.removeEventListener('abort', none);
      tree.stop();
      if (gone || !o.untilClosed) resolve(r);
      else child.once('close', () => resolve(r));
    };
    const none = () => done(null);
    const timer = setTimeout(none, o.timeoutMs ?? 15_000);
    o.signal.addEventListener('abort', none, { once: true });
    const ended = () => {
      gone = true;
      none();
    };
    child.on('error', ended);
    child.on('close', ended);
    child.stdin.on('error', none);
    const send: Send = (m) => void child.stdin.write(`${JSON.stringify(m)}\n`);
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s: string) => {
      const lines = (pending + s).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (settled) return;
        let m: Message;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        const r = m && typeof m === 'object' ? read(m, send) : undefined;
        if (r !== undefined) return done(r);
      }
    });
    start(send);
  });
}

type Question = { method: string; params?: object };

/** Codex's app server: introduce ourselves, then ask. `ask` puts a further question. */
export function askCodex<T>(
  bin: string,
  o: AskOptions,
  question: Question,
  read: (result: unknown, ask: (q: Question) => void) => T | null | undefined,
): Promise<T | null> {
  let id = 1;
  return askCli<T>(
    bin,
    ['app-server'],
    o,
    (send) =>
      send({
        id,
        method: 'initialize',
        params: { clientInfo: { name: 'agentycs', title: null, version: '1' }, capabilities: null },
      }),
    (m, send) => {
      if (m.id !== id) return undefined;
      const ask = (q: Question) => send({ id: ++id, ...q });
      if (id > 1) return read(m.result, ask);
      if (!m.result) return null;
      send({ method: 'initialized' });
      ask(question);
      return undefined;
    },
  );
}
