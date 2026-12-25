/**
 * (1.17.0) Running code for programs that have the internet themselves (locked-program.ts), so that
 * nothing they start may be trusted with it. They get one tool from us instead, over the Model
 * Context Protocol on this computer: the worker runs the command, in a lock of its own without any
 * connection. A key per program says whose folders a call means.
 */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockedIn } from './locked-program';
import { superviseTree } from './process-tree';
import { type CodeLock, codeEnv, codeNeeds, privatePlaces } from './sandbox';

export const CODE_SERVER = 'agentycs';
export const CODE_TOOL = 'run_command';

export interface CodePlace {
  lock: CodeLock;
  cwd: string;
  /** The folder with the files of all chats. */
  root: string;
}

const LONGEST_OUTPUT = 30_000;
const SECONDS = 120;
const SECONDS_MAX = 600;

/** One shell command, locked in, without a connection. What it printed, and how it ended. */
export function runLocked(
  command: string,
  p: CodePlace,
  o: { seconds?: number | undefined; signal?: AbortSignal; platform?: NodeJS.Platform } = {},
): Promise<{ code: number | null; output: string }> {
  const own = mkdtempSync(join(tmpdir(), 'ycs-code-'));
  const locked = lockedIn(
    ['-c', command],
    {
      program: '/bin/sh',
      read: [...p.lock.read, ...codeNeeds(), ...(p.lock.reading ? p.lock.write : [])],
      write: [own, ...(p.lock.reading ? [] : p.lock.write)],
      keep: p.lock.keep,
      hide: privatePlaces(p.root),
      offline: true,
    },
    p.cwd,
    o.platform,
  );
  if (!locked) return Promise.resolve({ code: null, output: 'This computer cannot lock code in.' });
  const seconds = Math.min(Math.max(1, o.seconds ?? SECONDS), SECONDS_MAX);
  return new Promise((resolve) => {
    const child = spawn(locked.bin, locked.args, {
      cwd: p.cwd,
      env: { LANG: 'C.UTF-8', ...codeEnv(), HOME: own, TMPDIR: own },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const tree = superviseTree(child, 1000);
    let output = '';
    let why = '';
    const more = (s: string) => {
      if (output.length < LONGEST_OUTPUT) output += s;
    };
    for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', more);
    const stop = (because: string) => {
      why ||= because;
      tree.stop();
    };
    const stopped = () => stop('stopped');
    const timer = setTimeout(() => stop(`stopped after ${seconds} s`), seconds * 1000);
    o.signal?.addEventListener('abort', stopped, { once: true });
    if (o.signal?.aborted) stopped();
    const end = (code: number | null, error = '') => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', stopped);
      rmSync(own, { recursive: true, force: true });
      const cut = output.length >= LONGEST_OUTPUT ? '\n[cut]' : '';
      const said = output.slice(0, LONGEST_OUTPUT) + cut;
      resolve({ code, output: [said, why || error].filter(Boolean).join('\n') });
    };
    child.once('error', (e) => end(null, e.message));
    child.once('close', (code) => end(code));
  });
}

const TOOL = {
  name: CODE_TOOL,
  description:
    'Run a shell command in the folder of this chat. It has no internet and cannot install anything.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'For /bin/sh' },
      seconds: { type: 'integer', description: `At most ${SECONDS_MAX}. Default ${SECONDS}` },
    },
    required: ['command'],
  },
};

interface Caller {
  place: CodePlace;
  key: Buffer;
  /** Of the answer that runs now. Without one nothing is run. */
  now?: { signal: AbortSignal; onRun: (command: string) => void };
  over: AbortController;
  running: Set<Promise<unknown>>;
}
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** The server of one worker. It listens on this computer only, and starts with the first program. */
export class CodeTool {
  private server: Promise<Server> | undefined;
  private callers = new Set<Caller>();

  /** What a program is told, and how to say that an answer begins or has ended. */
  async for(place: CodePlace) {
    this.server ??= new Promise((resolve, reject) => {
      const s = createServer((req, res) => void this.handle(req, res));
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => resolve(s));
      s.unref();
    });
    const { port } = (await this.server).address() as AddressInfo;
    const key = randomBytes(32).toString('hex');
    const caller: Caller = {
      ...{ place, key: Buffer.from(`Bearer ${key}`) },
      ...{ over: new AbortController(), running: new Set() },
    };
    this.callers.add(caller);
    return {
      port,
      mcp: {
        type: 'http',
        name: CODE_SERVER,
        url: `http://127.0.0.1:${port}/mcp`,
        headers: [{ name: 'Authorization', value: `Bearer ${key}` }],
      },
      during: (now: NonNullable<Caller['now']>) => {
        caller.over = new AbortController();
        caller.now = now;
      },
      /** The answer has ended, however: what still runs is stopped, and gone when this returns. */
      after: async () => {
        delete caller.now;
        caller.over.abort();
        await Promise.allSettled(caller.running);
      },
      end: () => {
        caller.over.abort();
        this.callers.delete(caller);
      },
    };
  }

  async close(): Promise<void> {
    const s = await this.server?.catch(() => undefined);
    this.server = undefined;
    this.callers.clear();
    s?.closeAllConnections();
    if (s) await new Promise((done) => s.close(done));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, body?: object) => {
      res.writeHead(status, body ? { 'content-type': 'application/json' } : {});
      res.end(body && JSON.stringify(body));
    };
    const given = Buffer.from(req.headers.authorization ?? '');
    const caller = [...this.callers].find(
      (c) => c.key.length === given.length && timingSafeEqual(c.key, given),
    );
    // A page in a browser on this computer always names itself.
    if (!caller || req.headers.origin) return reply(401);
    if (req.method === 'DELETE') return reply(200);
    if (req.method !== 'POST') return reply(405);
    let text = '';
    try {
      for await (const part of req.setEncoding('utf8')) {
        text += part as string;
        if (text.length > 1_000_000) return reply(413);
      }
      const m = obj(JSON.parse(text));
      // Nothing is said by itself, so nothing is answered to what needs no answer.
      if (m.id === undefined) return reply(202);
      reply(200, { jsonrpc: '2.0', id: m.id, ...(await this.answer(m, caller)) });
    } catch {
      if (!res.headersSent) reply(400);
    }
  }

  private async answer(m: Json, caller: Caller): Promise<object> {
    const params = obj(m.params);
    switch (m.method) {
      case 'initialize':
        return {
          result: {
            protocolVersion:
              typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: CODE_SERVER, version: '1' },
          },
        };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return { result: { tools: [TOOL] } };
      case 'tools/call': {
        const { command, seconds } = obj(params.arguments);
        const { now } = caller;
        if (params.name !== CODE_TOOL || typeof command !== 'string' || !command.trim() || !now)
          return { error: { code: -32602, message: `only ${CODE_TOOL} with a command` } };
        now.onRun(command);
        const run = runLocked(command, caller.place, {
          signal: AbortSignal.any([now.signal, caller.over.signal]),
          ...(typeof seconds === 'number' ? { seconds } : {}),
        });
        caller.running.add(run);
        const r = await run.finally(() => caller.running.delete(run));
        const text = `${r.output}\n[exit ${r.code ?? 'none'}]`.trim();
        return { result: { content: [{ type: 'text', text }], isError: r.code !== 0 } };
      }
      default:
        return { error: { code: -32601, message: 'not known here' } };
    }
  }
}
