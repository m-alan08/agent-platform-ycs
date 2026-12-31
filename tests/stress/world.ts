/** What the stress test stands on: the server's process, requests that are timed and read, and the report. */
import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { StreamEvent } from '../../packages/protocol/src/index';
import { YcsApiError } from '../../packages/client/src/index';
import { Browser } from '../../packages/backend/test/fake-github';
import type { AppOptions } from '../../packages/backend/src/app';
import type { FromServer, Size, Told } from './server';

export const DASHBOARD = 'http://localhost:3317';
export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const range = (n: number) => Array.from({ length: n }, (_, i) => i);
export const pick = <T>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;
/** Whether it came true in time. */
export async function until(what: () => unknown, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100))
    if (await what()) return true;
  return !!(await what());
}
/** So many at a time. */
export async function each<T>(all: readonly T[], atOnce: number, what: (x: T) => Promise<unknown>) {
  const left = [...all];
  const next = async () => {
    for (let x = left.shift(); x !== undefined; x = left.shift()) await what(x);
  };
  await Promise.all(range(atOnce).map(next));
}

// --- what is checked

const checks = new Map<string, { times: number; wrong: string[] }>();
export function check(what: string, ok: boolean, why: string | (() => string) = '') {
  const c = checks.get(what) ?? { times: 0, wrong: [] };
  checks.set(what, c);
  c.times++;
  if (!ok) c.wrong.push(typeof why === 'string' ? why : why());
}
/** It has to be refused, with one of these. */
export async function refused(what: string, statuses: number[], send: () => Promise<unknown>) {
  let status = 200;
  try {
    await send();
  } catch (e) {
    if (!(e instanceof YcsApiError)) throw e;
    status = e.status;
  }
  // The key and the ids are in the function; its text says which request it was.
  check(what, statuses.includes(status), () => `answered ${status}: ${String(send)}`);
}

const times = new Map<string, number[]>();
const statuses = new Map<number, number>();
let requests = 0;
/** Whether times count. */
export const clock = { on: true };
export function took(kind: string, ms: number) {
  if (!clock.on) return;
  const all = times.get(kind) ?? [];
  if (!all.length) times.set(kind, all);
  all.push(ms);
}

/** Prints everything. Whether all is well. */
export function report(limitMs: number): boolean {
  const at = (all: number[], q: number) =>
    all[Math.min(all.length - 1, Math.floor(all.length * q))]!;
  const row = (kind: string, ...cells: Array<string | number>) =>
    console.log(kind.padEnd(46) + cells.map((c) => String(c).padStart(8)).join(''));
  row('\nms', '', 'count', 'p50', 'p95', 'p99', 'max');
  for (const [kind, all] of [...times].sort(([a], [b]) => a.localeCompare(b))) {
    all.sort((a, b) => a - b);
    row(kind, all.length, ...[0.5, 0.95, 0.99, 1].map((q) => Math.round(at(all, q))));
    // Of a few, one decides alone.
    if (all.length >= 20)
      check(`p95 is at most ${limitMs} ms`, at(all, 0.95) <= limitMs, () => kind);
  }
  console.log(
    `\n${requests} requests: ${[...statuses]
      .sort(([a], [b]) => a - b)
      .map(([s, n]) => `${n} × ${s}`)
      .join(', ')}\n`,
  );
  let well = true;
  for (const [what, { times: n, wrong }] of checks) {
    console.log(`${wrong.length ? 'FAIL' : 'PASS'} ${what} (${n - wrong.length}/${n})`);
    // One of each: what stands before the colon says where.
    const different = [...new Map(wrong.map((x) => [x.split(': ')[0], x])).values()];
    for (const w of different.slice(0, 8)) console.log(`       ${w.slice(0, 400)}`);
    if (different.length > 8) console.log(`       and ${different.length - 8} more`);
    well &&= !wrong.length;
  }
  return well;
}

// --- whose words are where

/**
 * Stands in every text that somebody writes, so that a text that is where it should not be is found:
 * the organization, the person, and a number. `chat`, `slow` (an answer that never ends by itself) and
 * `file` are of a chat, `post` is of a channel.
 */
export type Mark = 'chat' | 'slow' | 'file' | 'post';
const MARK = /zq-(chat|slow|file|post)-(\d+)-(\d+)-(\d+)-qz/g;
let marks = 0;
export const mark = (kind: Mark, who: Reader) => `zq-${kind}-${who.org}-${who.n}-${++marks}-qz`;
export const marksIn = (text: string) => text.match(MARK) ?? [];

export interface Reader {
  n: number;
  org: number;
  /** They read all chats of their organization. */
  founder: boolean;
}
export const mayRead = (who: Reader, org: number, owner: number) =>
  who.org === org && (who.founder || who.n === owner);
function look(who: Reader, text: string, where: string) {
  for (const m of text.matchAll(MARK)) {
    const [found, kind, org, owner] = m;
    const ok = kind === 'post' ? who.org === Number(org) : mayRead(who, Number(org), Number(owner));
    check(
      'nobody is shown what is not theirs to read',
      ok,
      () =>
        `${where}: person ${who.n} got ${text.slice(Math.max(0, m.index - 150), m.index)}${found}`,
    );
  }
}

// --- requests

const ID = /[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}/g;
/** Who sends nonsense. */
export const NOBODY = 99_999;
const HELD = /"waitSeconds":[1-9]/;
/** `fetch` for one person or AI: timed, and all that comes back is read. */
export const reads =
  (who: Reader, headers: () => Record<string, string>): typeof fetch =>
  async (input, init) => {
    const { pathname } = new URL(String(input));
    const kind = `${init?.method ?? 'GET'} ${pathname.slice(3).replace(ID, ':id')}`;
    const h = new Headers(init?.headers);
    for (const [k, v] of Object.entries(headers())) h.set(k, v);
    const begun = performance.now();
    const res = await fetch(input, { ...init, headers: h });
    const bytes = await res.arrayBuffer();
    // A refusal is quick, and would make the ordinary ones look better than they are.
    if (res.ok && who.n !== NOBODY && !(typeof init?.body === 'string' && HELD.test(init.body)))
      took(kind, performance.now() - begun);
    requests++;
    statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
    const text = Buffer.from(bytes).toString('latin1');
    check('no request ends in an error of the server', res.status < 500, () => `${kind}: ${text}`);
    look(who, text, kind);
    return new Response(bytes, { status: res.status, headers: res.headers });
  };

/** Somebody at an address of their own: the server limits what comes from one. */
export class Visitor extends Browser {
  constructor(
    login: string,
    readonly address: string,
  ) {
    super(login);
  }
  override open(url: string, init: RequestInit = {}) {
    const headers = { ...(init.headers as object), 'X-Forwarded-For': this.address };
    return super.open(url, { ...init, headers });
  }
  /** Signs in with GitHub as far as the dashboard. */
  async enter(origin: string) {
    const begun = performance.now();
    const end = await this.follow(`${origin}/auth/github/start?return=/`, (u) =>
      u.startsWith(DASHBOARD),
    );
    took('sign in with GitHub, as a whole', performance.now() - begun);
    if (end.res) throw new Error(`sign-in ended at ${end.res.status}: ${await end.res.text()}`);
  }
  headers = () => ({ Cookie: this.cookie, Origin: DASHBOARD, 'X-Forwarded-For': this.address });
}

// --- the server

export class ServerProcess {
  /** All that it has told, since it began. */
  events: Told[] = [];
  readonly errors: string[] = [];
  private child!: ChildProcess;
  private asked = 0;
  private readonly answers = new Map<number, (size: Size | undefined) => void>();
  private ending = false;
  constructor(private options: Omit<AppOptions, 'publicUrl'> & { port: number }) {}

  get origin() {
    return `http://127.0.0.1:${this.options.port}`;
  }
  async start() {
    this.events = [];
    this.ending = false;
    const child = fork(
      fileURLToPath(new URL('./server.ts', import.meta.url)),
      [JSON.stringify(this.options)],
      {
        execArgv: [...process.execArgv, '--expose-gc'],
        env: { ...process.env, YCS_ISOLATED: '1' },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      },
    );
    this.child = child;
    child.stderr!.on('data', (d: Buffer) => this.errors.push(d.toString()));
    await new Promise<void>((resolve, reject) => {
      child.on('message', (m: FromServer) => {
        if (m.events) for (const e of m.events) this.events.push(e);
        if (m.answer !== undefined) {
          this.answers.get(m.answer)?.(m.size);
          this.answers.delete(m.answer);
        }
        if (m.port === undefined) return;
        this.options.port = m.port;
        resolve();
      });
      child.once('exit', (code, signal) => {
        check('the server never ends by itself', this.ending, `${code ?? signal}`);
        reject(new Error(`the server ended: ${this.errors.join('').slice(-2_000)}`));
      });
    });
  }
  private ask(size: boolean) {
    const ask = ++this.asked;
    return new Promise<Size | undefined>((r) => {
      this.answers.set(ask, r);
      this.child.send({ ask, size });
    });
  }
  /** The number of the last event so far. */
  async last(): Promise<number> {
    await this.ask(false);
    return this.events.at(-1)?.seq ?? 0;
  }
  size = async () => (await this.ask(true))!;
  async end(signal: 'SIGTERM' | 'SIGKILL') {
    this.ending = true;
    const gone = new Promise((r) => this.child.once('exit', r));
    this.child.kill(signal);
    await gone;
  }
}

// --- live updates

/** One dashboard's event stream. It remembers what came, over all its connections. */
export class Live {
  readonly got: Array<{ seq: number; type: string }> = [];
  /** Text in progress is not repeated after a reconnect: between these it may be missing. */
  private readonly away: Array<[number, number]> = [];
  private from = 0;
  private stop = new AbortController();
  /** When the server ended it. */
  ended: number | undefined;
  constructor(
    private server: ServerProcess,
    readonly who: Reader,
    /** What a stream is opened with: a cookie, or a ticket in the address. */
    private way: () => Promise<{ query: string; headers: Record<string, string> }>,
  ) {}

  async open() {
    this.stop = new AbortController();
    const last = this.got.at(-1)?.seq ?? this.from;
    const { query, headers } = await this.way();
    const res = await fetch(`${this.server.origin}/v1/stream${query}`, {
      headers: { ...headers, ...(last ? { 'Last-Event-ID': String(last) } : {}) },
      signal: this.stop.signal,
    });
    if (!res.ok || !res.body) throw new Error(`no stream: ${res.status} ${await res.text()}`);
    let hello!: () => void;
    const greeted = new Promise<void>((r) => (hello = r));
    const opened = Date.now();
    void this.read(res.body as unknown as AsyncIterable<Uint8Array>, opened, hello).catch(() => {});
    await greeted;
    const now = await this.server.last();
    if (last) this.away.push([last, now]);
    else this.from = now;
  }
  private async read(body: AsyncIterable<Uint8Array>, opened: number, hello: () => void) {
    const words = new TextDecoder();
    let text = '';
    for await (const bytes of body) {
      text += words.decode(bytes, { stream: true });
      const all = text.split('\n\n');
      text = all.pop()!;
      for (const one of all) {
        const data = /^data: (.*)$/m.exec(one)?.[1];
        if (!data) continue;
        const e = JSON.parse(data) as StreamEvent;
        if (e.type === 'hello') {
          hello();
          continue;
        }
        look(this.who, data, `event ${e.type}`);
        this.got.push({ seq: e.seq, type: e.type });
        if (Date.parse(e.at) > opened)
          took('event to an open stream', Date.now() - Date.parse(e.at));
      }
    }
    this.ended = Date.now();
  }
  close = () => this.stop.abort();

  /** The most that happened during one absence, of what the server repeats. */
  private missed = () =>
    Math.max(
      0,
      ...this.away.map(
        ([a, b]) =>
          this.server.events.filter(
            (e) => e.seq > a && e.seq <= b && !['chat.live', 'chat.parts'].includes(e.type),
          ).length,
      ),
    );

  /** Holds what came against what the server told. `sees`: whether it is for this person. */
  verify(sees: (e: Told) => boolean) {
    const about = `person ${this.who.n}`;
    const seqs = this.got.map((e) => e.seq);
    check(
      'streams: in order, and nothing twice',
      seqs.every((s, i) => !i || s > seqs[i - 1]!),
      about,
    );
    const got = new Set(seqs);
    const theirs = this.server.events.filter(sees);
    const lost = theirs.filter(
      ({ seq, type }) =>
        seq > this.from &&
        !got.has(seq) &&
        !(type.startsWith('chat.') && this.away.some(([a, b]) => seq > a && seq <= b)),
    );
    check(
      'streams: nothing is lost, also over a reconnect',
      !lost.length,
      () =>
        `${about}: ${lost.length} of ${theirs.length}, first ${JSON.stringify(lost[0])}; while it was away, at most ${this.missed()} (the server keeps 1000)`,
    );
    const known = new Set(theirs.map((e) => e.seq));
    const strange = this.got.filter((e) => !known.has(e.seq));
    check(
      'streams: only what is for this person',
      !strange.length,
      () => `${about}: ${strange.length}, first ${JSON.stringify(strange[0])}`,
    );
  }
}
