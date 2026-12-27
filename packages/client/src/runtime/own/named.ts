/**
 * (1.21.0) The files that an AI names in an answer. One that it has just made goes to the chat by
 * itself. Naming is not enough for that, because a web page can make an AI name anything: the file has to
 * be new, of its own, and in a place where an AI puts what it makes. Any other one stays a name, and its
 * person can ask for it. Where files are never leaves this computer.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  type ChatRef,
  MAX_FILE_BYTES,
  MAX_REFS,
  detectMade,
  type Mention,
  type RefKey,
  type ReportRefsRequest,
  nameOfPath,
  redactSecrets,
  refKey,
  rewriteRefs,
} from '@ycs/protocol';
import { YcsApiError } from '../../index';
import { unzipped } from '../../office';
import { sha256 } from '../chat-files';
import { readInside } from '../read-inside';

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
/** The way from `root` to `path`. Null: it is not inside. */
const inside = (root: string | null, path: string) => {
  if (!root) return null;
  const way = relative(root, path);
  return way && !way.startsWith('..') && !isAbsolute(way) ? way : null;
};
const hidden = (way: string) => way.split(sep).some((s) => s.startsWith('.'));
const KEYS =
  /\.(?:pem|key|p12|pfx|jks|kdbx?|keychain(?:-db)?|ppk|gpg|asc|ovpn)$|^id_(?:rsa|dsa|ecdsa|ed25519)|^(?:credentials?|secrets?|auth|tokens?)(?:\.\w+)?$|^known_hosts$|^authorized_keys$/i;
/** What a person looks at. All else that is in a repository is code, and its changes are shown. */
const SEEN = /\.(?:pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp)$/i;

/** Where the programs of the makers keep the pictures that they draw. */
const drawings = () => [
  join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'generated_images'),
  join(homedir(), '.gemini', 'antigravity-cli', 'brain'),
];

/** The clock of a disk goes in steps. */
const SLACK_MS = 10;

export interface Places {
  /** Where its commands run. */
  workdir: string;
  /** Its folder for what the person gets. */
  out?: string;
  /** The working folder is a checkout of a repository. */
  repository?: boolean;
  /** Its person's own folder: what changes there is not shown as changes. */
  theirs?: boolean;
  /** When the answer began: what is older is not of its making. */
  since: number;
}

export type Verdict =
  /** It is new and goes by itself. */
  | { state: 'coming'; path: string }
  /** `path`: only when its person asks. */
  | { state: 'ask'; path: string }
  | { state: 'changed'; path: string; way: string }
  | { state: 'refused'; why: string }
  /** There is none. */
  | { state: 'gone' }
  /** A folder, or something that is not even offered. */
  | { state: 'none' };

/** Decided on what is there after every link was followed, never on the name alone. */
export function judge(named: string, at: Places): Verdict {
  const full = named.startsWith('~/')
    ? join(homedir(), named.slice(2))
    : resolve(at.workdir, named);
  let path = real(full);
  if (!path && at.out && !isAbsolute(named) && !named.startsWith('~'))
    path = real(resolve(at.out, named));
  if (!path) return { state: 'gone' };
  let st;
  try {
    st = statSync(path);
  } catch {
    return { state: 'gone' };
  }
  if (!st.isFile() || st.nlink !== 1) return { state: 'none' };
  const name = basename(path);
  if (KEYS.test(name)) return { state: 'none' };
  const born = st.birthtimeMs || st.ctimeMs;
  const isNew = Math.max(born, st.mtimeMs) >= at.since - SLACK_MS;

  const work = inside(real(at.workdir), path);
  const own = [real(at.workdir), at.out ? real(at.out) : null];
  const temporary = [...new Set([tmpdir(), '/tmp', '/var/tmp'].map(real))];
  const mine = ['Desktop', 'Documents', 'Downloads'].map((d) => real(join(homedir(), d)));
  const ways = (roots: Array<string | null>) =>
    roots.map((r) => inside(r, path)).filter((w): w is string => w !== null);
  const open = ways([...own, ...temporary]).some((w) => !hidden(w));
  const drawn = ways(drawings().map(real)).some((w) => !hidden(w));
  const home = ways([...mine, real(homedir())]).some((w) => !hidden(w));
  if (!open && !drawn && !home) return { state: 'none' };
  if (!st.size) return { state: 'refused', why: 'It is empty.' };
  if (st.size > MAX_FILE_BYTES)
    return { state: 'refused', why: `It is larger than ${MAX_FILE_BYTES / 1e6} MB.` };
  if (at.repository && work && !hidden(work) && isNew && !SEEN.test(name))
    return at.theirs
      ? { state: 'ask', path }
      : { state: 'changed', path, way: work.split(sep).join('/') };
  const there =
    open || drawn || (ways(mine).some((w) => !hidden(w)) && born >= at.since - SLACK_MS);
  return isNew && there ? { state: 'coming', path } : { state: 'ask', path };
}

/** What a file is worth keeping from others for. Only text can be looked through. */
export function hasSecret(bytes: Uint8Array): boolean {
  // An archive is looked through as well. One that is too large for that does not go.
  if (detectMade(bytes, 'a.zip')?.type === 'application/zip')
    try {
      const { files, names, whole } = unzipped(bytes);
      return (
        !whole ||
        [...names].some((n) =>
          n.split('/').some((s) => KEYS.test(s) || /^\.(?:env|ssh|aws)/.test(s)),
        ) ||
        [...files.values()].some(hasSecretText)
      );
    } catch {
      return true;
    }
  return hasSecretText(bytes);
}
function hasSecretText(bytes: Uint8Array): boolean {
  if (bytes.subarray(0, 8000).includes(0)) return false;
  return redactSecrets(new TextDecoder().decode(bytes)).redacted;
}

export const readFileOf = (path: string) =>
  readInside(dirname(path), basename(path), MAX_FILE_BYTES);

/** For "Show", also after a restart: which file each name means. */
export class NamedPlaces {
  constructor(private root: string) {}
  private at = (runId: string) => join(this.root, `${runId.replace(/[^\w-]/g, '_')}.json`);
  read(runId: string): Record<RefKey, string> {
    try {
      return JSON.parse(readFileSync(this.at(runId), 'utf8')) as Record<RefKey, string>;
    } catch {
      return {};
    }
  }
  write(runId: string, places: Record<RefKey, string>): void {
    if (!existsSync(this.root)) {
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      chmodSync(this.root, 0o700);
    }
    writeFileSync(this.at(runId), JSON.stringify(places), { mode: 0o600 });
  }
  /** Nobody clicks "Show" in an answer that old. */
  tidy(days = 90): void {
    try {
      for (const f of readdirSync(this.root)) {
        const path = join(this.root, f);
        if (Date.now() - statSync(path).mtimeMs > days * 24 * 3_600_000) rmSync(path);
      }
    } catch {
      // There are none.
    }
  }
}

interface Going {
  path: string;
  keys: Set<RefKey>;
  /** Size and time, as it was read. */
  sent?: string;
  work?: Promise<void>;
}

export interface NamedOptions extends Places {
  runId: string;
  places: NamedPlaces;
  /** What AIs made in this chat before, by its contents: everyone here has it already. */
  made?: Set<string>;
  /** `refs`: where it is named. Resolves when the server has it. */
  upload: (name: string, bytes: Uint8Array, refs: RefKey[]) => Promise<unknown>;
  report: (refs: ReportRefsRequest['refs']) => Promise<unknown>;
  /** What was said of this part is to be looked at again. */
  again: (partId: string) => void;
  log: (line: string) => void;
  /** So long a file has to stay as it is before it goes, while the AI is at work. */
  stillMs?: number;
}

const stamp = (path: string) => {
  try {
    const s = statSync(path);
    return `${s.ino} ${s.size} ${s.mtimeMs}`;
  } catch {
    return '';
  }
};

export class Named {
  /** The ids in each part, in the order in which they were named. */
  private parts = new Map<string, Map<string, ChatRef>>();
  /** What each reference leads to, as it was written. */
  private links = new Map<RefKey, string>();
  private files = new Map<string, Going>();
  private known: Record<RefKey, string> = {};
  private timer: NodeJS.Timeout | undefined;
  private over = false;
  /** So many of its tools run now: they may still write. */
  private atWork = 0;

  constructor(private o: NamedOptions) {}

  /** `done`: nothing more comes at the end of this text. */
  read(partId: string, text: string, done: boolean): { text: string; refs: ChatRef[] } {
    const refs = this.parts.get(partId) ?? new Map<string, ChatRef>();
    this.parts.set(partId, refs);
    const used = new Set<string>();
    const out = rewriteRefs(
      text,
      (m) => {
        const key = JSON.stringify([m.kind, m.path ?? m.text ?? m.url ?? m.name, m.line ?? 0]);
        let ref = refs.get(key);
        // A name before the file was made may be one that is there now.
        if (!ref || ref.state === 'gone') ref = this.refOf(partId, m, ref);
        if (!ref) return null;
        if (!refs.has(key) && refs.size >= MAX_REFS) return null;
        refs.set(key, ref);
        used.add(ref.id);
        return ref.id;
      },
      done,
    );
    return { text: out, refs: [...refs.values()].filter((r) => used.has(r.id)) };
  }

  private refOf(partId: string, m: Mention, before?: ChatRef): ChatRef | undefined {
    const id = before?.id ?? String((this.parts.get(partId)?.size ?? 0) + 1);
    const base: ChatRef = {
      ...{ id, kind: m.kind, name: m.name.slice(0, 300) },
      ...(m.kind === 'comment' && m.path ? { about: nameOfPath(m.path).slice(0, 300) } : {}),
      ...(m.line ? { line: m.line } : {}),
      ...(m.text ? { text: m.text.slice(0, 10_000) } : {}),
      ...(m.url && URL.canParse(m.url) ? { url: m.url.slice(0, 2000) } : {}),
    };
    if (m.kind !== 'file') return base;
    const key = refKey(partId, id);
    let v = judge(m.path!, this.o);
    if (v.state === 'ask' && m.output !== false && this.isHere(v.path))
      v = { state: 'coming', path: v.path };
    if (m.loose && v.state !== 'coming') return undefined;
    if (v.state === 'none') return undefined;
    if (v.state === 'gone') return { ...base, state: this.over ? 'gone' : 'coming' };
    if (v.state === 'refused') return { ...base, state: 'refused', why: v.why };
    if (v.state === 'changed') return { ...base, text: v.way.slice(0, 10_000), state: 'changed' };
    this.remember(key, v.path);
    if (v.state === 'ask') return { ...base, state: 'ask' };
    this.links.set(key, m.path!);
    this.goes(v.path, key);
    // Where something came from is not what was asked for.
    return { ...base, state: 'coming', ...(m.output === false ? {} : { given: true }) };
  }

  private isHere(path: string): boolean {
    if (!this.o.made?.size) return false;
    const bytes = readFileOf(path);
    return !!bytes?.length && this.o.made.has(sha256(bytes));
  }

  private remember(key: RefKey, path: string) {
    if (this.known[key] === path) return;
    this.known[key] = path;
    try {
      this.o.places.write(this.o.runId, this.known);
    } catch (e) {
      this.o.log(`where its files are was not noted (${(e as Error).message})`);
    }
  }

  private goes(path: string, key: RefKey) {
    const f = this.files.get(path) ?? { path, keys: new Set<RefKey>() };
    // One that is there already is told of the new place, too.
    if (!f.keys.has(key)) delete f.sent;
    f.keys.add(key);
    this.files.set(path, f);
    if (this.over) this.send(f);
    else this.soon();
  }

  /** One of its tools began or ended. */
  tool(running: number): void {
    const ended = running < this.atWork;
    this.atWork = running;
    if (ended) {
      // Something named before may be there now.
      for (const [partId, refs] of this.parts)
        if ([...refs.values()].some((r) => this.isMissing(partId, r))) {
          for (const [k, r] of refs)
            if (this.isMissing(partId, r)) refs.set(k, { ...r, state: 'gone' });
          this.o.again(partId);
        }
      this.soon();
    }
  }
  private isMissing = (partId: string, r: ChatRef) =>
    r.kind === 'file' && r.state === 'coming' && !this.known[refKey(partId, r.id)];

  private soon() {
    if (this.over || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.over || this.atWork) return;
      let wait = false;
      for (const f of this.files.values()) {
        const now = stamp(f.path);
        if (f.work || now === f.sent) continue;
        const last = this.seen.get(f.path);
        this.seen.set(f.path, now);
        if (last === now) this.send(f);
        else wait = true;
      }
      if (wait) this.soon();
    }, this.o.stillMs ?? 200);
    this.timer.unref?.();
  }
  private seen = new Map<string, string>();

  private send(f: Going): void {
    const keys = [...f.keys];
    const at = stamp(f.path);
    f.sent = at;
    const places = keys.map((k) => {
      const i = k.lastIndexOf(':');
      return { partId: k.slice(0, i), refId: k.slice(i + 1) };
    });
    const say = (state: 'ask' | 'gone' | 'refused', why?: string) =>
      this.o.report(places.map((p) => ({ ...p, state, ...(why ? { why } : {}) })));
    // Read now: another answer may clear the folder as soon as this one is over.
    const bytes = readFileOf(f.path);
    const before = f.work;
    f.work = (async () => {
      await before;
      try {
        if (!bytes?.length) await say(existsSync(f.path) ? 'ask' : 'gone');
        else if (hasSecret(bytes)) await say('refused', 'It has a password or key in it.');
        else await this.o.upload(nameOfPath(f.path), bytes, keys);
      } catch (e) {
        const refused = e instanceof YcsApiError && e.status >= 400 && e.status < 500;
        this.o.log(`${nameOfPath(f.path)} was not brought (${(e as Error).message})`);
        await say(
          refused ? 'refused' : 'ask',
          refused ? (e as Error).message.slice(0, 300) : undefined,
        ).catch(() => {});
      }
    })().finally(() => (f.work = undefined));
  }

  /** The files that it takes care of. */
  has = (path: string) => this.files.has(real(path) ?? path);

  /**
   * The answer is over: what is not there will not come, and all else is read now and goes. Resolves
   * when the server has it; the end of the answer need not wait for that.
   */
  end(): Promise<void> {
    if (!this.over) {
      this.over = true;
      clearTimeout(this.timer);
      for (const [partId, refs] of this.parts)
        for (const [k, r] of refs)
          if (this.isMissing(partId, r)) {
            refs.set(k, { ...r, state: 'gone' });
            this.o.again(partId);
          }
      for (const f of this.files.values()) if (stamp(f.path) !== f.sent) this.send(f);
    }
    return Promise.all([...this.files.values()].map((f) => f.work)).then(() => {});
  }
}
