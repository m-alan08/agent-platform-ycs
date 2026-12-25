/**
 * One question to a provider's CLI over its own line protocol, with the person's saved login. The
 * program is started for it and stopped. Null on any problem.
 */
import { LineProgram, type Send } from './warm';

export interface AskOptions {
  cwd?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  /** Added to what the program sees of the environment. */
  env?: Record<string, string>;
  /** Answer only when the program is gone, with all that it was doing. */
  untilClosed?: boolean;
  /** One that runs already is asked. */
  program?: LineProgram;
  /** Takes the program over after an answer, instead of ending it. */
  keep?: (program: LineProgram) => Promise<boolean>;
}
type Message = Record<string, unknown>;

export async function askCli<T>(
  bin: string,
  args: string[],
  o: AskOptions,
  start: (send: Send) => void,
  /** Undefined: not the answer yet. */
  read: (m: Message, send: Send) => T | null | undefined,
): Promise<T | null> {
  if (o.signal.aborted) return null;
  const program = o.program ?? new LineProgram(bin, args, o);
  const r = await program.talk<T | null>(
    { signal: o.signal, timeoutMs: o.timeoutMs ?? 15_000 },
    start,
    read,
  );
  const value = 'value' in r ? r.value : null;
  if (value !== null && (await o.keep?.(program))) return value;
  const gone = program.stop();
  if (o.untilClosed) await gone;
  return value;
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
