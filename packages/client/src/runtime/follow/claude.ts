/**
 * (1.19.0) Chats in Claude Code's own app, from the files in which it keeps them. Its maker says that
 * their format can change with any version: what is not understood is left out, and a file is only read.
 */
import { type FSWatcher, watch as watchFolder } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { ClaudeReader } from '../own/claude';
import { runProcess } from '../executor';
import { endOfLines, linesOf, parseLine } from './lines';
import { type AppChat, type AppReader, type AppTurn, PartList } from './reader';

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** So many chats stay in memory between two looks. */
const KEPT = 40;
/** So many lines without one that is known are no accident. */
const FEW = 20;
/** A name stands at the beginning or at the end of a file. */
const PEEK = 512 * 1024;

/** What a person wrote, as they wrote it. Null: a row of the app's own, or a result. */
function written(m: Json): { text: string; command: boolean } | null {
  if (m.isMeta || m.isCompactSummary || m.isVisibleInTranscriptOnly) return null;
  const kind = str(obj(m.origin).kind);
  if (kind && kind !== 'human') return null;
  const { content } = obj(m.message);
  if (list(content).some((b) => b.type === 'tool_result')) return null;
  const text =
    typeof content === 'string'
      ? content
      : list(content)
          .map((b) => (b.type === 'text' ? str(b.text) : b.type === 'image' ? '[Picture]' : ''))
          .filter(Boolean)
          .join('\n');
  const name = /<command-name>\s*(\/?[^<]+?)\s*<\/command-name>/.exec(text)?.[1];
  if (name) {
    const args = /<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1]?.trim();
    return {
      text: [name.startsWith('/') ? name : `/${name}`, args].filter(Boolean).join(' '),
      command: true,
    };
  }
  // What it says about a command that it did itself, and commands of the person's own shell.
  if (!text.trim() || /^\s*<(local-command|bash-|user-memory-|task-notification)/.test(text))
    return null;
  return { text, command: false };
}

const notified = (text: string): Json | null => {
  if (!text.includes('<task-notification>')) return null;
  const of = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim();
  const id = of('tool-use-id');
  return id
    ? {
        type: 'system',
        subtype: 'task_notification',
        tool_use_id: id,
        status: of('status') ?? 'completed',
        summary: of('result') ?? of('summary') ?? '',
      }
    : null;
};
const textOf = (m: Json) => {
  const { content } = obj(m.message);
  return typeof content === 'string'
    ? content
    : list(content)
        .map((b) => str(b.text))
        .join('\n');
};

interface Turn extends Omit<AppTurn, 'parts'> {
  list: PartList;
  reader: ClaudeReader;
  /** A command counts only once it is answered: many only change something in the app. */
  waits: boolean;
  /** It said its last word, but its helpers may still work. */
  said?: string;
  notes: number;
}

/** One file, read from where reading ended. */
class ChatFile {
  /** Up to here everything is known. */
  at: number;
  turns: Turn[] = [];
  private turnOf = new Map<string, string | null>();
  private last: string | null | undefined;
  private indexed: boolean;
  private helpers = new Map<string, { at: number; tool: string }>();

  constructor(
    readonly file: string,
    readonly from: number,
  ) {
    this.at = from;
    this.indexed = !from;
    this.last = from ? undefined : null;
  }

  /** Which turn a row from before `from` belongs to, for somebody who went back. */
  private async index() {
    if (this.indexed) return;
    this.indexed = true;
    let turn: string | null = null;
    for await (const { line } of linesOf(this.file, 0, this.from)) {
      // Most of a row is what a tool gave back.
      const m = parseLine(line);
      const id = str(m?.uuid);
      if (!m || !id || m.isSidechain) continue;
      const before = this.turnOf.get(str(m.parentUuid));
      turn = m.type === 'user' && written(m) ? id : before !== undefined ? before : turn;
      this.turnOf.set(id, turn);
    }
  }

  /** Lines, and those of them that somebody wrote or that answer one. */
  lines = 0;
  known = 0;

  async read(): Promise<void> {
    const { size } = await stat(this.file);
    if (size < this.at) throw new Error('the file became shorter');
    if (size > this.at)
      for await (const { line, end } of linesOf(this.file, this.at, size)) {
        const m = parseLine(line);
        this.at = end;
        this.lines++;
        if (m && str(m.uuid) && ['user', 'assistant', 'system'].includes(str(m.type))) this.known++;
        if (m && !m.isSidechain) await this.row(m, end);
      }
    await this.readHelpers();
    this.settle();
  }

  private get now(): Turn | undefined {
    const t = this.turns.at(-1);
    return t?.ended ? undefined : t;
  }

  private async row(m: Json, end: number) {
    const id = str(m.uuid);
    const at = str(m.timestamp);
    const parent = str(m.parentUuid);
    if (m.type === 'user') {
      const text = textOf(m);
      if (/^\s*\[Request interrupted by user/.test(text)) {
        if (this.now) this.over(this.now, at, end, true);
        return this.belongs(id, parent);
      }
      const w = written(m);
      if (w) {
        if (this.now) {
          // A command that only changed something in the app leaves no trace.
          if (this.now.waits) this.turns.pop();
          else this.over(this.now, this.now.said ?? at, end, !this.now.said);
        }
        // `end` of the one before is where this one begins: it is read again until it is over.
        if (parent && !this.turnOf.has(parent) && !this.indexed) await this.index();
        const after = parent ? this.turnOf.get(parent) : null;
        const parts = new PartList();
        parts.at = at;
        this.turns.push({
          id,
          ...(after === undefined ? {} : { after }),
          folder: str(m.cwd),
          text: w.text,
          at,
          list: parts,
          reader: new ClaudeReader(parts),
          waits: w.command,
          notes: 0,
        });
        this.turnOf.set(id, id);
        this.last = id;
        return undefined;
      }
      const done = notified(text);
      if (done) this.feed(done, at);
      else if (!m.isMeta) this.feed(m, at);
      return this.belongs(id, parent);
    }
    if (m.type === 'attachment') {
      const a = obj(m.attachment);
      if (a.type === 'queued_command') {
        const prompt =
          typeof a.prompt === 'string' ? a.prompt : textOf({ message: { content: a.prompt } });
        const done = notified(prompt);
        const t = this.now;
        if (done) this.feed(done, at);
        else if (t && a.humanTurn !== false && ['', 'human'].includes(str(obj(a.origin).kind)))
          t.list.set({
            id: `said:${t.id}:${++t.notes}`,
            kind: 'notice',
            level: 'info',
            text: `You wrote: ${prompt}`.slice(0, 4000),
            at,
          });
      }
      return this.belongs(id, parent);
    }
    if (m.type === 'assistant') {
      const t = this.now ?? this.again();
      if (t) {
        t.waits = false;
        delete t.said;
        this.feed(m, at);
        const msg = obj(m.message);
        const model = str(msg.model);
        if (model && !model.startsWith('<')) t.model = model;
        if (['end_turn', 'stop_sequence', 'max_tokens', 'refusal'].includes(str(msg.stop_reason)))
          t.said = at;
        t.next = String(end);
      }
      return this.belongs(id, parent);
    }
    if (m.type === 'system') {
      if (['compact_boundary', 'api_retry', 'informational'].includes(str(m.subtype)))
        this.feed(m, at);
      if (this.now?.said) this.now.next = String(end);
      return this.belongs(id, parent || str(m.logicalParentUuid));
    }
    return undefined;
  }

  /** It goes on by itself after its last word, because something in the background is done. */
  private again(): Turn | undefined {
    const t = this.turns.at(-1);
    if (t) delete t.ended;
    return t;
  }

  private belongs(id: string, parent: string) {
    if (id) this.turnOf.set(id, this.turnOf.get(parent) ?? this.last ?? null);
  }

  private feed(m: Json, at: string) {
    const t = this.now;
    if (!t) return;
    if (at) t.list.at = at;
    try {
      t.reader.read(m);
    } catch {
      // A row in a form that is not known.
    }
  }

  private over(t: Turn, at: string, end: number, stopped = false) {
    t.ended = { at: at || t.list.at, ...(stopped ? { stopped } : {}) };
    t.next ??= String(end);
    for (const p of t.list.parts.values())
      if (p.kind === 'tool' && p.state === 'running')
        t.list.update(p.id, 'tool', { state: 'stopped' });
  }

  private settle() {
    const t = this.now;
    const works =
      t && [...t.list.parts.values()].some((p) => p.kind === 'tool' && p.state === 'running');
    if (t?.said && !works) this.over(t, t.said, this.at);
  }

  /** What its helpers do is in files of their own. */
  private async readHelpers() {
    const t = this.now;
    if (!t || ![...t.list.parts.values()].some((p) => p.kind === 'tool' && p.act === 'helper'))
      return;
    const folder = join(this.file.replace(/\.jsonl$/, ''), 'subagents');
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      if (!name.endsWith('.jsonl')) continue;
      let h = this.helpers.get(name);
      if (!h) {
        const about = await readFile(join(folder, name.replace(/\.jsonl$/, '.meta.json')), 'utf8')
          .then((s) => obj(JSON.parse(s)))
          .catch(() => ({}) as Json);
        this.helpers.set(name, (h = { at: 0, tool: str(about.toolUseId) }));
      }
      if (!h.tool || !t.list.has(h.tool)) continue;
      const { size } = await stat(join(folder, name)).catch(() => ({ size: 0 }));
      if (size <= h.at) continue;
      for await (const { line, end } of linesOf(join(folder, name), h.at, size)) {
        h.at = end;
        const m = parseLine(line);
        if (m && (m.type === 'assistant' || m.type === 'user'))
          this.feed({ ...m, parent_tool_use_id: h.tool }, str(m.timestamp));
      }
    }
  }
}

export class ClaudeChats implements AppReader {
  readonly app = 'claude' as const;
  private files = new Map<string, ChatFile>();
  private known = new Map<
    string,
    { file: string; program?: boolean; folder?: string; at?: number; odd?: boolean }
  >();
  constructor(
    private bin: () => string,
    private home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
  ) {}

  private get projects() {
    return join(this.home, 'projects');
  }

  async list(since: number): Promise<AppChat[]> {
    const out: AppChat[] = [];
    for (const folder of await readdir(this.projects).catch(() => [] as string[])) {
      const names = await readdir(join(this.projects, folder)).catch(() => [] as string[]);
      for (const name of names) {
        const id = name.replace(/\.jsonl$/, '');
        if (id === name || !ID.test(id)) continue;
        const file = join(this.projects, folder, name);
        const s = await stat(file).catch(() => null);
        if (!s || s.mtimeMs < since) continue;
        const k = this.known.get(id);
        if (!k || k.file !== file) this.known.set(id, { file });
        const { folder: at, program } = await this.about(id);
        this.known.get(id)!.at = s.mtimeMs;
        // Nothing was written in it yet.
        if (at === undefined) continue;
        // Helpers write beside it.
        const h = await stat(join(this.projects, folder, id, 'subagents')).catch(() => null);
        out.push({
          id,
          folder: at,
          at: s.mtimeMs,
          ...(program ? { program } : {}),
          stamp: `${s.size}:${s.mtimeMs}:${h?.mtimeMs ?? ''}:${await this.helped(id)}`,
        });
      }
    }
    return out;
  }

  /** While helpers work, the chat's own file stays as it is. */
  private async helped(id: string): Promise<number> {
    const f = this.files.get(id);
    if (!f?.turns.at(-1) || f.turns.at(-1)!.ended) return 0;
    const folder = join(f.file.replace(/\.jsonl$/, ''), 'subagents');
    let size = 0;
    for (const n of await readdir(folder).catch(() => [] as string[]))
      size += (await stat(join(folder, n)).catch(() => ({ size: 0 }))).size;
    return size;
  }

  private async fileOf(id: string): Promise<string | undefined> {
    if (!this.known.has(id)) await this.list(0);
    return this.known.get(id)?.file;
  }

  /**
   * Where it works, and whether a program began it, not a person: those are not in Claude's own list
   * either. Of a chat in a private folder no more than this is read.
   */
  private async about(id: string): Promise<{ folder?: string; program?: boolean }> {
    const k = this.known.get(id)!;
    if (k.folder === undefined) {
      let lines = 0;
      for await (const { line } of linesOf(k.file, 0)) {
        const m = parseLine(line);
        lines++;
        if (!str(m?.cwd)) continue;
        k.folder = str(m!.cwd);
        k.program = str(m!.entrypoint).startsWith('sdk');
        break;
      }
      k.odd = k.folder === undefined && lines >= FEW;
    }
    return k;
  }

  /** The newest one says it: older versions wrote other things. */
  odd(): boolean {
    let newest: { at?: number; odd?: boolean } | undefined;
    for (const k of this.known.values()) if ((k.at ?? 0) > (newest?.at ?? 0)) newest = k;
    return !!newest?.odd;
  }

  /** The name that it was given, or the first words in it. */
  async titleOf(id: string): Promise<string> {
    const file = await this.fileOf(id);
    if (!file) return '';
    const { size } = await stat(file);
    let title = '';
    const named = async (from: number, to: number) => {
      for await (const { line } of linesOf(file, from, to)) {
        const m = parseLine(line);
        const name = str(m?.customTitle) || str(m?.aiTitle);
        if (name) title = name;
        else if (!title && m?.type === 'user' && !m.isSidechain) title = written(m)?.text ?? '';
      }
    };
    await named(0, Math.min(size, PEEK));
    if (size > PEEK) await named(Math.max(PEEK, size - PEEK), size);
    return title;
  }

  async read(id: string, from: string | undefined): Promise<AppTurn[]> {
    const file = await this.fileOf(id);
    if (!file || (!from && (await this.about(id)).program)) return [];
    let f = this.files.get(id);
    const start = Number(from ?? 0);
    if (!f || f.file !== file || start > f.at) f = new ChatFile(file, start);
    this.files.delete(id);
    this.files.set(id, f);
    for (const old of [...this.files.keys()].slice(0, -KEPT)) this.files.delete(old);
    try {
      await f.read();
      if (!start && f.lines >= FEW) this.known.get(id)!.odd = !f.known;
    } catch (e) {
      this.files.delete(id);
      throw e;
    }
    // What is known already need not be kept.
    f.turns = f.turns.filter((t, i) => i === f.turns.length - 1 || Number(t.next) > start);
    return f.turns
      .filter((t) => !t.waits && !(t.ended && Number(t.next) <= start))
      .map(({ list: l, reader: _r, waits: _w, said: _s, notes: _n, next, ...t }) => ({
        ...t,
        parts: [...l.parts.values()],
        ...(t.ended && next ? { next } : {}),
      }));
  }

  async end(id: string): Promise<string | undefined> {
    const file = await this.fileOf(id);
    this.files.delete(id);
    if (!file) return undefined;
    return String(await endOfLines(file));
  }

  private running: { at: number; ids: Promise<Set<string> | null> } | undefined;
  async open(id: string): Promise<boolean | null> {
    if (!this.running || Date.now() - this.running.at > 2_000)
      this.running = {
        at: Date.now(),
        ids: runProcess(this.bin(), ['agents', '--json'], {
          cwd: homedir(),
          signal: new AbortController().signal,
          timeoutMs: 10_000,
        })
          .then((r) =>
            r.code === 0 ? new Set(list(JSON.parse(r.stdout)).map((a) => str(a.sessionId))) : null,
          )
          .catch(() => null),
      };
    const ids = await this.running.ids;
    return ids ? ids.has(id) : null;
  }

  watch(changed: () => void): (() => void) | undefined {
    try {
      const w: FSWatcher = watchFolder(this.projects, { recursive: true }, (_, name) => {
        if (!name || /\.jsonl$/.test(basename(String(name)))) changed();
      });
      w.on('error', () => w.close());
      return () => w.close();
    } catch {
      return undefined; // there is none yet
    }
  }

  close() {
    this.files.clear();
  }
}
