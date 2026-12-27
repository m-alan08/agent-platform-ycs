/**
 * (1.19.0) Shows the chats of an AI's own app in Agentycs while they happen. Only once its person has
 * said so on this computer, only what was written after that, and only in folders of a connected
 * repository: of all others not even a name leaves the computer.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import {
  type EarlierChat,
  type Followable,
  MAX_ANSWER,
  type RunOutput,
  redactSecrets,
} from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../../index';
import { consentFile } from '../consent';
import { PartBook } from '../own/book';
import { Named, type NamedPlaces } from '../own/named';
import { git, loadAllowlist } from '../repo';
import type { AppReader, AppTurn } from './reader';

const LEASE_S = 60;
const LOOK_MS = 30_000;
/** Between two looks, however often something changes. */
const REST_MS = 700;
const FOLDER_MS = 60_000;
const PLACES_MS = 60_000;
/** Nothing new for so long, and it is asked whether the app is still there. */
const QUIET_MS = 60_000;
/** An answer that ended so long ago is not one that somebody is waiting for. */
const OLD_MS = 5 * 60_000;
/** The app cannot say: then it has ended after this. */
const GONE_MS = 30 * 60_000;

/** What is kept of a chat between two starts. */
interface Kept {
  /** Several organizations of one person: it belongs to the first that saw it. */
  agentId: string;
  from?: string;
  /** The last turn that is there. */
  last?: string;
  removed?: true;
  /** The person asked for all of it. */
  all?: true;
  /** We answered in it: where, for when its folder is one of ours. */
  place?: { project: string; repository: string | null };
  /** Where its person works in it. */
  folder?: string;
  /** Where its program finds it: there, or in a folder of ours. */
  at?: string;
  /** Nobody wrote in it in its app after our last answer. */
  mine?: boolean;
}

export const followFolder = (app: string) => join(dirname(consentFile()), 'followed', app);

const save = (file: string, what: unknown) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}`;
  writeFileSync(next, JSON.stringify(what), { mode: 0o600 });
  renameSync(next, file);
};
const load = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
const fileOf = (app: string, id: string) =>
  join(followFolder(app), `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`);

const askedFile = (app: string, agentId: string) =>
  join(followFolder(app), `asked-${agentId}.json`);
/** The person picked these from the earlier ones: all that is in them is shown. */
export function bringIn(app: string, agentId: string, ids: string[]): void {
  const file = askedFile(app, agentId);
  save(file, [...new Set([...(load<string[]>(file) ?? []), ...ids])]);
}
/** Where the app's own program finds a chat that is here. Undefined: it is not on this computer. */
export function folderOf(app: string, session: string): string | undefined {
  const k = load<Kept>(fileOf(app, session));
  const at = k?.at ?? k?.folder;
  return at && existsSync(at) ? at : undefined;
}

/** `git@github.com:a/b.git`, `https://x@github.com/a/b` and `ssh://git@github.com/a/b` are one. */
export function addressOf(url: string): string {
  const u = url.trim().replace(/\.git\/?$|\/$/, '');
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]+(.+)$/i.exec(u);
  return (m ? `${m[1]}/${m[2]}` : u).toLowerCase();
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

interface Answer {
  runId: string;
  token: string;
  book: PartBook;
  named: Named;
  told: Map<string, string>;
  lost: boolean;
  session: string;
  changed: number;
}

export interface FollowOptions {
  client: YcsClient;
  agentId: string;
  workerId: string;
  reader: AppReader;
  /** Folders of ours, which nobody has a private chat in. */
  ours: string[];
  /** Which file each name in an answer means. */
  places: NamedPlaces;
  /** The person wants it. Asked again all the time. */
  agreed: () => boolean;
  signal: AbortSignal;
  log: (line: string) => void;
  /** Whether nothing of what the app keeps is understood. */
  odd?: (yes: boolean) => void;
  lookMs?: number;
  restMs?: number;
  quietMs?: number;
}

export class Follower {
  private since: number | undefined;
  private stamps = new Map<string, string>();
  private open = new Map<string, Answer>();
  private folders = new Map<string, { at: number; place: Promise<Followable | null> }>();
  private places: { at: number; all: Promise<Followable[]> } | undefined;
  /** Where we answer ourselves: by session, and by folder while the session is not known. */
  private ours = new Map<string, number>();
  private wake = () => {};
  private poked = false;
  private wasOdd = false;
  private nameless = 0;

  constructor(private o: FollowOptions) {}

  private get app() {
    return this.o.reader.app;
  }
  private kept = (id: string) => load<Kept>(fileOf(this.app, id));
  /** Chats that nothing is shown of yet, and how far they were read. */
  private passed = new Map<string, string>();
  /** False: another organization of this person has it. */
  private claim(id: string): boolean {
    const file = fileOf(this.app, id);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      const mine: Kept = { agentId: this.o.agentId };
      writeFileSync(file, JSON.stringify(mine), { mode: 0o600, flag: 'wx' });
      return true;
    } catch {
      return this.kept(id)?.agentId === this.o.agentId;
    }
  }
  private keep(id: string, change: Partial<Kept>) {
    save(fileOf(this.app, id), { agentId: this.o.agentId, ...this.kept(id), ...change });
  }

  /** From when on. The moment at which the person said yes, not the one at which they read this. */
  private begins(): number | undefined {
    const file = join(followFolder(this.app), 'since.json');
    if (!this.o.agreed()) {
      if (load<{ at?: number }>(file)?.at) save(file, {});
      return (this.since = undefined);
    }
    if (this.since === undefined) {
      const at = load<{ at?: number }>(file)?.at ?? Date.now();
      save(file, { at });
      this.since = at;
      this.stamps.clear();
    }
    return this.since;
  }

  async run(): Promise<void> {
    const { signal, reader } = this.o;
    const poke = () => {
      this.poked = true;
      this.wake();
    };
    let unwatch: (() => void) | undefined;
    const beat = setInterval(() => void this.beat(), (LEASE_S * 1000) / 3);
    // Earlier chats that were picked: their person waits for them.
    const picked = setInterval(() => {
      if (load<string[]>(askedFile(this.app, this.o.agentId))?.length) poke();
    }, 1_000);
    let wait = 0;
    let looked = 0;
    signal.addEventListener('abort', () => this.wake(), { once: true });
    try {
      while (!signal.aborted) {
        this.poked = false;
        const since = this.begins();
        if (since === undefined) {
          await this.letGo();
          unwatch?.();
          unwatch = undefined;
        } else {
          unwatch ??= reader.watch?.(poke);
          try {
            looked = Date.now();
            await this.look(since);
            const odd = !!reader.odd?.();
            if (odd !== this.wasOdd) this.o.odd?.((this.wasOdd = odd));
            wait = 0;
          } catch (e) {
            if (signal.aborted) break;
            wait = Math.min(Math.max(wait * 2, 1_000), 60_000);
            this.o.log(`its own chats could not be shown (${(e as Error).message}); trying again`);
          }
        }
        const rest = this.o.restMs ?? REST_MS;
        // Without a folder to watch, as before their very first chat, it is looked for.
        const next =
          since === undefined ? 1_000 : wait || (unwatch ? (this.o.lookMs ?? LOOK_MS) : 1_000);
        await this.sleep(Math.max(wait, rest - (Date.now() - looked)), false);
        if (!this.poked) await this.sleep(next, true);
      }
    } finally {
      clearInterval(beat);
      clearInterval(picked);
      unwatch?.();
      await this.letGo();
      reader.close?.();
    }
  }

  private sleep(ms: number, wakes: boolean): Promise<void> {
    if (ms <= 0 || this.o.signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.wake = () => {};
        resolve();
      };
      const t = setTimeout(done, ms);
      this.wake = () => (wakes || this.o.signal.aborted ? done() : undefined);
    });
  }

  // --- what we do in the same chats ourselves

  /** We answer there now: what comes is not read, because it is reported already. */
  private hold(key: string, by: 1 | -1) {
    const n = (this.ours.get(key) ?? 0) + by;
    if (n > 0) this.ours.set(key, n);
    else this.ours.delete(key);
  }
  /** Around one answer of ours. Resolves with what to call once its session is known. */
  async during<T>(
    folder: string,
    place: NonNullable<Kept['place']>,
    answer: (session: (id: string) => void) => Promise<T>,
  ): Promise<T> {
    const at = `folder:${real(folder)}`;
    const sessions = new Set<string>();
    this.hold(at, 1);
    try {
      return await answer((id) => {
        if (sessions.has(id)) return;
        sessions.add(id);
        this.hold(id, 1);
        // Before their other organization sees it.
        this.claim(id);
      });
    } finally {
      for (const id of sessions)
        this.keep(id, {
          ...{ place, at: folder, mine: true },
          ...(this.isWorkFolder(folder) ? {} : { folder }),
        });
      // To know where it ended, a whole program may have to start. Nobody waits for that; until then
      // these chats are not read.
      const before = this.marking;
      this.marking = (async () => {
        await before;
        for (const id of sessions) {
          const from = await this.o.reader.end(id).catch(() => undefined);
          if (from) this.keep(id, { from });
          this.stamps.delete(id);
          this.hold(id, -1);
        }
        this.hold(at, -1);
      })().catch((e: unknown) => this.o.log(`a chat was not marked (${(e as Error).message})`));
    }
  }
  private marking: Promise<void> = Promise.resolve();
  /** Resolves when it is noted how far the answers from here went. */
  marked = () => this.marking;
  /** For going on with it here: where its person works in it, and whether its app may have it open. */
  async theirs(session: string): Promise<{ folder: string; beside: boolean } | undefined> {
    const k = this.kept(session);
    if (!k?.folder || k.agentId !== this.o.agentId) return undefined;
    return { folder: k.folder, beside: !k.mine && (await this.o.reader.open(session)) !== false };
  }
  private isOurs = (id: string, folder?: string) =>
    this.ours.has(id) || (!!folder && this.ours.has(`folder:${real(folder)}`) && !this.kept(id));

  // --- where a chat belongs

  private connected(): Promise<Followable[]> {
    if (!this.places || Date.now() - this.places.at > PLACES_MS) {
      const all = this.o.client.followable(this.o.agentId);
      all.catch(() => (this.places = undefined));
      this.places = { at: Date.now(), all };
    }
    return this.places.all;
  }

  private async placeOf(folder: string): Promise<Followable | null> {
    if (!folder) return null;
    const known = this.folders.get(folder);
    if (known && Date.now() - known.at < FOLDER_MS) return known.place;
    const all = this.connected();
    const place = (async () => {
      const connected = await all;
      if (!existsSync(folder)) return null;
      const ask = (...args: string[]) =>
        git(args, folder, { allowExit: [1, 2, 128], timeoutMs: 10_000 }).then((s) => s.trim());
      const origin = await ask('config', '--get', 'remote.origin.url');
      if (origin) {
        const mine = addressOf(origin);
        const found = connected.find((c) => c.address && addressOf(c.address) === mine);
        if (found) return found;
      }
      // One that is only on this computer, allowed by hand.
      const common = await ask('rev-parse', '--path-format=absolute', '--git-common-dir');
      if (!common) return null;
      const root = real(dirname(common));
      return (
        connected.find(
          (c) => !c.address && loadAllowlist().repositories[c.repository]?.path === root,
        ) ?? null
      );
    })();
    place.catch(() => this.folders.delete(folder));
    this.folders.set(folder, { at: Date.now(), place });
    return place;
  }

  // --- looking

  private async look(since: number): Promise<void> {
    const asked = this.asked();
    const all = await this.o.reader.list(asked.size ? 0 : since);
    const nameless = this.o.reader.unnamed?.() ?? 0;
    if (nameless > this.nameless)
      this.o.log(`its own app tells nothing about ${nameless} of its chats`);
    this.nameless = nameless;
    for (const c of all) {
      if (this.o.signal.aborted || !this.o.agreed()) return;
      if (this.stamps.get(c.id) === c.stamp) {
        await this.quiet(c.id);
        continue;
      }
      if (this.isOurs(c.id, c.folder)) continue;
      const kept = this.kept(c.id);
      if (kept && (kept.removed || kept.agentId !== this.o.agentId)) continue;
      // Of a private folder nothing more is read than that.
      const aside = this.isWorkFolder(c.folder ?? '');
      if (!kept?.place && (aside || (c.folder && !(await this.placeOf(c.folder))))) {
        this.stamps.set(c.id, c.stamp);
        continue;
      }
      if (await this.show(c.id, kept, since)) this.stamps.set(c.id, c.stamp);
    }
  }

  /** Those that are not here, for the person to pick from. Only of connected repositories. */
  async earlier(atMost = 200): Promise<EarlierChat[]> {
    const out: EarlierChat[] = [];
    const all = await this.o.reader.list(0);
    for (const c of all.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))) {
      if (out.length >= atMost || this.o.signal.aborted) break;
      if (!c.folder || c.program || this.isWorkFolder(c.folder) || this.kept(c.id)) continue;
      const place = await this.placeOf(c.folder);
      if (!place) continue;
      out.push({
        id: c.id,
        title:
          redactSecrets(c.title || ((await this.o.reader.titleOf?.(c.id)) ?? ''))
            .text.replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120) || 'Chat',
        ...(c.at ? { at: new Date(c.at).toISOString() } : {}),
        repository: place.repository,
      });
    }
    return out;
  }

  /** Earlier chats that the person picked. */
  private asked = () => {
    const file = askedFile(this.app, this.o.agentId);
    const ids = new Set(load<string[]>(file) ?? []);
    if (ids.size) {
      for (const id of ids) {
        this.keep(id, { all: true });
        this.passed.delete(id);
        this.stamps.delete(id);
      }
      save(file, []);
    }
    return ids;
  };

  /** False: there is more, and it is to be read again. */
  private async show(id: string, kept: Kept | undefined, since: number): Promise<boolean> {
    const turns = await this.o.reader.read(id, kept?.from ?? this.passed.get(id));
    for (const t of turns) {
      const key = `${id} ${t.id}`;
      const place = await this.placeOf(t.folder);
      const where = place
        ? { project: place.project, repository: place.repository }
        : this.isWorkFolder(t.folder)
          ? kept?.place
          : undefined;
      // It moved on to a private folder, or is from before.
      if (!where || (!kept?.all && Date.parse(t.at) < since)) {
        await this.finish(key, t, true);
        if (t.next && kept) this.keep(id, { from: t.next });
        else if (t.next) this.passed.set(id, t.next);
        continue;
      }
      if (!kept) {
        if (!this.claim(id)) return true;
        kept = this.kept(id);
      }
      if (kept?.folder !== t.folder || kept.mine)
        this.keep(id, { folder: t.folder, at: t.folder, mine: false });
      let a = this.open.get(key);
      if (a?.lost) {
        a.book.close();
        this.open.delete(key);
        a = undefined;
      }
      if (!a) {
        const begun = await this.o.client
          .followTurn(
            this.o.agentId,
            {
              as: { kind: 'agent', id: this.o.agentId },
              app: this.app,
              session: id,
              project: where.project,
              ...(where.repository ? { repository: where.repository } : {}),
              turn: {
                id: t.id,
                ...(t.after === undefined ? {} : { after: t.after }),
                text: redactSecrets(t.text).text.slice(0, 100_000),
                at: t.at,
                // It was over, and went on by itself.
                ...(kept?.last === t.id ? { more: true } : {}),
              },
              workerId: this.o.workerId,
              leaseSeconds: LEASE_S,
            },
            this.o.signal,
          )
          .catch((e: unknown) => {
            // It cannot be there: the rest still can.
            if (e instanceof YcsApiError && [400, 404, 409, 413].includes(e.status)) {
              this.o.log(`something in its own app cannot be shown (${e.message})`);
              return null;
            }
            throw e;
          });
        if (!begun) {
          if (t.next) this.keep(id, { from: t.next });
          continue;
        }
        if (begun.state === 'removed') {
          this.keep(id, { removed: true });
          return true;
        }
        if (begun.state === 'done') {
          if (t.next) this.keep(id, { from: t.next, last: t.id });
          continue;
        }
        a = this.begin(id, t, begun);
        this.open.set(key, a);
      }
      a.changed = Date.now();
      for (const p of t.parts) {
        const now = JSON.stringify(p);
        if (a.told.get(p.id) === now) continue;
        a.told.set(p.id, now);
        a.book.set(p);
      }
      if (!t.ended) continue;
      await this.finish(key, t, !!t.ended.stopped);
      this.keep(id, { ...(t.next ? { from: t.next } : {}), last: t.id });
      kept = this.kept(id);
    }
    return true;
  }

  private isWorkFolder = (folder: string) =>
    !!folder && this.o.ours.some((w) => (real(folder) + sep).startsWith(real(w) + sep));

  private begin(session: string, t: AppTurn, r: { runId: string; leaseToken: string }): Answer {
    let seq = 0;
    const as = { kind: 'agent' as const, id: this.o.agentId };
    // Of an answer from before, nothing goes by itself.
    const old = Date.now() - Date.parse(t.ended?.at ?? t.at) > (t.ended ? OLD_MS : 24 * 3_600_000);
    const named = new Named({
      ...{ runId: r.runId, workdir: t.folder, places: this.o.places },
      ...{ repository: true, theirs: true, since: old ? Infinity : Date.parse(t.at) },
      upload: (name, bytes, refs) =>
        this.o.client.keepMadeFile({ id: r.runId, agent: as }, name, bytes, r.leaseToken, refs),
      report: (refs) => this.o.client.reportRefs(r.runId, { as, leaseToken: r.leaseToken, refs }),
      again: (id) => a.book.again(id),
      log: this.o.log,
    });
    const a: Answer = {
      named,
      runId: r.runId,
      token: r.leaseToken,
      told: new Map(),
      lost: false,
      session,
      changed: Date.now(),
      book: new PartBook({
        names: named,
        places: [...new Set([t.folder, real(t.folder)])]
          .flatMap((d): Array<[string, string]> => [
            [d + sep, ''],
            [d, '.'],
          ])
          .concat([...new Set([homedir(), real(homedir())])].map((h) => [h, '~']))
          .sort((x, y) => y[0].length - x[0].length),
        send: (x) =>
          this.o.client.reportParts(r.runId, {
            as: { kind: 'agent', id: this.o.agentId },
            leaseToken: r.leaseToken,
            seq: ++seq,
            ...x,
          }),
        isOver: (e) => {
          const over =
            e instanceof YcsApiError && [400, 401, 403, 404, 409, 413].includes(e.status);
          if (over) a.lost = true;
          return over;
        },
      }),
    };
    return a;
  }

  private async finish(key: string, t: AppTurn, stopped: boolean): Promise<void> {
    const a = this.open.get(key);
    if (!a) return;
    const text = a.book.text();
    void a.named.end();
    await a.book.end();
    const reply = text.length > MAX_ANSWER ? `…${text.slice(1 - MAX_ANSWER)}` : text;
    const output: RunOutput = {
      acknowledged: true,
      outcome: 'completed',
      summary: reply.replace(/\s+/g, ' ').slice(0, 400).trim() || 'Done',
      ...(reply ? { reply } : {}),
    };
    if (!a.lost)
      await this.o.client
        .completeRun(a.runId, {
          as: { kind: 'agent', id: this.o.agentId },
          leaseToken: a.token,
          outcome: stopped ? 'cancelled' : 'succeeded',
          ...(stopped ? {} : { result: { output, provider: `${this.app}-app` } }),
          ...(t.model ? { trace: { model: t.model } } : {}),
          ...(t.ended ? { endedAt: t.ended.at } : {}),
        })
        .catch((e: unknown) => {
          // Its chat was removed meanwhile, or it was stopped from here.
          if (!(e instanceof YcsApiError) || ![403, 404, 409].includes(e.status)) throw e;
        });
    this.open.delete(key);
  }

  /** Nothing new in a chat with an answer under way: the app may be gone. */
  private async quiet(id: string): Promise<void> {
    for (const [key, a] of this.open) {
      if (a.session !== id) continue;
      const still = Date.now() - a.changed;
      if (still < (this.o.quietMs ?? QUIET_MS)) continue;
      const there = await this.o.reader.open(id);
      if (there || (there === null && still < GONE_MS)) continue;
      await this.finish(key, { id: '', folder: '', text: '', at: '', parts: [] }, true);
      // Should it go on after all, it is begun anew.
      this.stamps.set(id, this.stamps.get(id) ?? '');
    }
  }

  private async beat(): Promise<void> {
    await Promise.all(
      [...this.open.values()].map((a) =>
        this.o.client
          .runHeartbeat(a.runId, {
            as: { kind: 'agent', id: this.o.agentId },
            leaseToken: a.token,
            leaseSeconds: LEASE_S,
          })
          .catch((e: unknown) => {
            if (e instanceof YcsApiError && [403, 404, 409].includes(e.status)) {
              a.lost = true;
              this.stamps.delete(a.session);
            }
          }),
      ),
    );
  }

  /** What is there of the answers under way stays. They go on when somebody looks again. */
  private async letGo(): Promise<void> {
    await Promise.all(
      [...this.open.keys()].map((key) =>
        this.finish(key, { id: '', folder: '', text: '', at: '', parts: [] }, true).catch(() =>
          this.open.delete(key),
        ),
      ),
    );
    this.stamps.clear();
  }
}
