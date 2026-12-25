/**
 * (1.19.0) Chats in Google's program, Antigravity's `agy`. It tells what is in a chat only once it has
 * opened it, and opening one that is being answered would disturb that answer. So it opens copies, in a
 * home of ours with its person's sign-in, and the chat itself is only copied, never opened.
 */
import { watch as watchFolder } from 'node:fs';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { ChatPart } from '@ycs/protocol';
import { ACP_KINDS, acpHome } from '../acp-kinds';
import { AcpReader, type Json, list as rows, obj, str } from '../own/acp-parts';
import { AskedProgram } from './ask';
import { type AppChat, type AppReader, type AppTurn, PartList } from './reader';

/** Nothing new for so long after its last words, and the answer is over: it does not say so itself. */
const SETTLED_MS = 4_000;
/** So many are copied at a time. */
const AT_ONCE = 20;

interface Known {
  folder: string;
  title: string;
}
interface Memory {
  /** When each turn and each part was first seen: it gives no times. */
  times: Map<string, string>;
  /** Its turns, as they were last. */
  turns: string[];
}

const stampOf = (s: { size: number; at: number }) => `${s.size}:${s.at}`;

/** The folder in a copy of a chat, as the program notes it there. Null: a helper's chat, or unknown. */
function folderIn(file: string): string | null {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('SELECT 1 FROM parent_references LIMIT 1').get()) return null;
    const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
    const at = textIn(Buffer.from((row?.data as Uint8Array | undefined) ?? []), 7);
    return at?.startsWith('file://') ? fileURLToPath(at) : null;
  } catch {
    // A version that writes them otherwise.
    return null;
  } finally {
    db.close();
  }
}

/** One text of a protocol buffer, by its number. */
function textIn(b: Buffer, wanted: number): string | undefined {
  let i = 0;
  const next = () => {
    let n = 0;
    for (let by = 1; ; by *= 128) {
      const x = b.readUInt8(i++);
      n += (x & 127) * by;
      if (x < 128) return n;
    }
  };
  while (i < b.length) {
    const key = next();
    const kind = key % 8;
    if (kind === 0) next();
    else if (kind === 1) i += 8;
    else if (kind === 5) i += 4;
    else if (kind === 2) {
      const size = next();
      if (Math.floor(key / 8) === wanted) return b.toString('utf8', i, i + size);
      i += size;
    } else return undefined;
  }
  return undefined;
}

export class GeminiChats implements AppReader {
  readonly app = 'gemini' as const;
  private chats = new Map<string, Known>();
  private asides = new Map<string, string>();
  private nameless = 0;
  unnamed = () => this.nameless;
  private memory = new Map<string, Memory>();
  private since = 0;
  private changed: (() => void) | undefined;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private one: Promise<unknown> = Promise.resolve();
  constructor(
    private bin: () => string | null,
    private home = homedir(),
    private o: {
      env?: Record<string, string>;
      auth?: string;
      settledMs?: number;
      /** Where its person signed in for Agentycs. */
      ours?: string;
    } = {},
  ) {}

  private get data() {
    return join(this.home, '.gemini', 'antigravity-cli');
  }
  private file = (id: string) => join('conversations', `${id}.db`);

  private async state(id: string) {
    const all = await Promise.all(
      ['', '-wal'].map((x) => stat(join(this.data, this.file(id) + x)).catch(() => null)),
    );
    if (!all[0]) return null;
    const at = Math.max(...all.map((s) => s?.mtimeMs ?? 0));
    return { at, size: all.reduce((n, s) => n + (s?.size ?? 0), 0), born: all[0].birthtimeMs };
  }

  /** One after the other, in an own home, which is gone afterwards. */
  private asked<T>(
    files: string[],
    what: (p: AskedProgram, said: Json[], home: string) => Promise<T>,
  ) {
    const go = async () => {
      const bin = this.bin();
      if (!bin) throw new Error('its program is not installed here');
      const home = await mkdtemp(join(tmpdir(), 'ycs-agy-'));
      const away = join(home, 'antigravity-cli');
      let program: AskedProgram | undefined;
      try {
        await mkdir(join(away, 'conversations'), { recursive: true, mode: 0o700 });
        for (const f of files) {
          // With what is not in the main file yet, and without a lock on it.
          const db = new DatabaseSync(join(this.data, f), { readOnly: true });
          try {
            db.prepare('VACUUM INTO ?').run(join(away, f));
          } finally {
            db.close();
          }
        }
        // As for answers that are locked in: with its sign-in, and none of its settings or servers.
        const kind = ACP_KINDS.gemini.closed!(home, home);
        const ours = this.o.ours ?? acpHome('gemini');
        const signedIn = await stat(join(ours, kind.copies![0]!)).catch(() => null);
        for (const f of kind.copies!) {
          await mkdir(dirname(join(home, f)), { recursive: true });
          const real = signedIn ? ours : join(this.home, '.gemini');
          await copyFile(join(real, f), join(home, f)).catch(() => {});
        }
        const said: Json[] = [];
        program = new AskedProgram(
          bin,
          kind.args,
          {
            ...{ cwd: home, own: true, noCommands: true },
            env: {
              ...(signedIn ? kind.env : { AGY_CLI_DISABLE_AUTO_UPDATE: '1' }),
              GEMINI_API_KEY: undefined,
              ...this.o.env,
            },
          },
          { jsonrpc: '2.0' },
          (m) => said.push(m),
        );
        await program.call('initialize', {
          ...{ protocolVersion: 1, clientCapabilities: {} },
          clientInfo: { name: 'agentycs', version: '1' },
        });
        if (this.o.auth) await program.call('authenticate', { methodId: this.o.auth });
        return await what(program, said, home);
      } finally {
        await program?.stop();
        await rm(home, { recursive: true, force: true });
      }
    };
    const mine = this.one.then(go);
    this.one = mine.catch(() => {});
    return mine;
  }

  /** Where these work and what they are called. It tells that only of those that it has. */
  private async names(ids: string[]): Promise<void> {
    await this.asked(ids.map(this.file), async (p, said, home) => {
      for (let cursor: string | undefined; ;) {
        const r = await p.call('session/list', cursor ? { cursor } : {});
        for (const s of rows(r.sessions))
          this.chats.set(str(s.sessionId), { folder: str(s.cwd), title: str(s.title) });
        cursor = str(r.nextCursor) || undefined;
        if (!cursor) break;
      }
      // Its list has only those that began over this protocol, though it opens the others too.
      for (const id of ids) {
        const folder =
          !this.chats.has(id) && folderIn(join(home, 'antigravity-cli', this.file(id)));
        if (!folder) continue;
        const from = said.length;
        const opened = await p
          .call('session/load', { sessionId: id, cwd: home, mcpServers: [] })
          .catch(() => null);
        const first = said
          .slice(from)
          .map((m) => obj(obj(m.params).update))
          .find((u) => u.sessionUpdate === 'user_message_chunk');
        if (opened && first)
          this.chats.set(id, { folder, title: str(obj(first.content).text).slice(0, 200) });
      }
    });
  }

  async list(since: number): Promise<AppChat[]> {
    if (since) this.since = since;
    const out: Array<AppChat & { id: string }> = [];
    const ids = (await readdir(join(this.data, 'conversations')).catch(() => [] as string[]))
      .filter((f) => f.endsWith('.db'))
      .map((f) => f.slice(0, -3));
    const found: Array<{ id: string; s: NonNullable<Awaited<ReturnType<GeminiChats['state']>>> }> =
      [];
    for (const id of ids) {
      const s = await this.state(id);
      if (s && s.at >= since) found.push({ id, s });
    }
    // Some it does not name, such as one without a message: those are asked for when they have
    // changed. What it writes may fit into the files as they are, so their size does not tell.
    const unknown = found.filter(
      (f) => !this.chats.has(f.id) && this.asides.get(f.id) !== stampOf(f.s),
    );
    for (let n = 0; n < unknown.length; n += AT_ONCE) {
      const some = unknown.slice(n, n + AT_ONCE);
      await this.names(some.map((f) => f.id));
      for (const f of some) this.asides.set(f.id, stampOf(f.s));
    }
    this.nameless = found.filter((f) => !this.chats.has(f.id)).length;
    let wait = Infinity;
    for (const { id, s } of found) {
      const k = this.chats.get(id);
      if (!k) continue;
      const left = s.at + this.settledMs - Date.now();
      if (left > 0) wait = Math.min(wait, left);
      out.push({
        id,
        folder: k.folder,
        title: k.title,
        at: s.at,
        stamp: `${stampOf(s)}:${left <= 0}`,
      });
    }
    clearTimeout(this.soon);
    if (wait < Infinity) {
      this.soon = setTimeout(() => this.changed?.(), wait + 50);
      this.soon.unref?.();
    }
    return out;
  }
  private get settledMs() {
    return this.o.settledMs ?? SETTLED_MS;
  }

  private opened = (id: string) =>
    this.asked([this.file(id)], async (p, said, home) => {
      const r = await p.call('session/load', { sessionId: id, cwd: home, mcpServers: [] });
      // What it says of the chat comes before its reply, and the rest is of no use here.
      return {
        said: said.filter((m) => m.method === 'session/update'),
        model: str(obj(r.models).currentModelId),
      };
    });

  async read(id: string, from: string | undefined): Promise<AppTurn[]> {
    const k = this.chats.get(id);
    const s = await this.state(id);
    if (!k || !s) return [];
    const { said, model } = await this.opened(id);
    const over = Date.now() - s.at >= this.settledMs;
    const first = !this.memory.has(id);
    const memory = this.memory.get(id) ?? { times: new Map<string, string>(), turns: [] };
    this.memory.set(id, memory);
    const seen = new Date(s.at).toISOString();
    const timeOf = (key: string) => {
      if (!memory.times.has(key)) memory.times.set(key, seen);
      return memory.times.get(key)!;
    };

    const all: Array<{
      id: string;
      text: string;
      list: PartList;
      reader: AcpReader;
      last: string;
    }> = [];
    let before = '';
    for (const m of said) {
      const u = obj(obj(m.params).update);
      const what = str(u.sessionUpdate);
      if (what === 'user_message_chunk') {
        const c = obj(u.content);
        const text = c.type === 'text' ? str(c.text) : '[Picture]';
        const now = all.at(-1);
        if (now && !now.last) {
          now.text += `\n${text}`;
          continue;
        }
        const list = new PartList();
        all.push({ id: '', text, list, reader: new AcpReader(list, id), last: '' });
      } else if (all.length && /^agent_|^tool_call|^plan/.test(what)) {
        const now = all.at(-1)!;
        now.last = what === 'tool_call' ? `${what} ${str(u.status)}` : what;
        try {
          now.reader.read(m);
        } catch {
          // Something in a form that is not known.
        }
      }
    }
    // It has no ids for them. The same words after the same words are the same turn.
    for (const [n, t] of all.entries())
      t.id = before = createHash('sha256')
        .update(`${id}\n${n}\n${before}\n${t.text}`)
        .digest('hex')
        .slice(0, 32);
    const known = from ? all.findIndex((t) => t.id === from) : -1;
    const old = new Set(memory.turns);
    memory.turns = all.map((t) => t.id);
    return all.flatMap((t, n): AppTurn[] => {
      if (n <= known) return [];
      const last = n === all.length - 1;
      // Which of them came after the switch is known of a new chat, or once it was read before.
      const fresh = last || known >= 0 || (first ? s.born >= this.since : !old.has(t.id));
      const at = fresh ? timeOf(t.id) : new Date(0).toISOString();
      const running = last && !over;
      const parts = [...t.list.parts.values()].map((p): ChatPart => ({
        ...p,
        at: fresh ? timeOf(`${t.id} ${p.id}`) : at,
        // The copy of a chat that is being answered says so of what still runs.
      }));
      // The copy of a chat that is being answered says that what still runs has failed.
      const tail = parts.at(-1);
      if (running && t.last === 'tool_call failed' && tail?.kind === 'tool') tail.state = 'running';
      return [
        {
          ...{
            id: t.id,
            after: n ? all[n - 1]!.id : null,
            folder: k.folder,
            text: t.text,
            at,
            parts,
          },
          ...(model ? { model } : {}),
          ...(running ? {} : { ended: { at: seen }, next: t.id }),
        },
      ];
    });
  }

  async end(id: string): Promise<string | undefined> {
    if (!this.chats.has(id)) await this.names([id]);
    if (!this.chats.has(id)) return undefined;
    const turns = await this.read(id, undefined);
    return turns.at(-1)?.id;
  }
  open = () => Promise.resolve(null);

  watch(changed: () => void): (() => void) | undefined {
    this.changed = changed;
    try {
      const w = watchFolder(join(this.data, 'conversations'), (_, name) => {
        // Reading it touches the third of its files.
        if (!String(name).endsWith('-shm')) changed();
      });
      w.on('error', () => w.close());
      return () => {
        this.changed = undefined;
        clearTimeout(this.soon);
        w.close();
      };
    } catch {
      return undefined;
    }
  }
}
