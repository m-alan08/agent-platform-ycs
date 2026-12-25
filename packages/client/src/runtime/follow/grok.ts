/**
 * (1.19.0) Chats in Grok's program, from the log that its manual describes: one line for each thing it
 * says over the Agent Client Protocol. It is only read.
 */
import { watch as watchFolder } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AcpReader, type Json, obj, str } from '../own/acp-parts';
import { endOfLines, linesOf, parseLine } from './lines';
import { type AppChat, type AppReader, type AppTurn, PartList } from './reader';

interface Turn {
  id: string;
  after?: string | null;
  index: number;
  text: string;
  at: string;
  list: PartList;
  reader: AcpReader;
  answered: boolean;
  ended?: AppTurn['ended'];
  next?: string;
  model?: string;
  notes: number;
}

const timeOf = (m: Json) => {
  const us = Number(m.timestamp_us) || Number(m.timestamp) * 1e6;
  return new Date(us / 1000).toISOString();
};
const written = (u: Json) => {
  const c = obj(u.content);
  return c.type === 'text' ? str(c.text) : c.type === 'image' ? '[Picture]' : '';
};
/** What the program tells the AI by itself. */
const OWN = /^\s*<(system-reminder|task-notification|background)/;

class Log {
  at: number;
  turns: Turn[] = [];
  private byIndex: Array<string | undefined> = [];
  private indexed: boolean;
  lines = 0;
  understood = false;

  constructor(
    readonly file: string,
    readonly from: number,
    private session: string,
    private folder: string,
  ) {
    this.at = from;
    this.indexed = !from;
  }

  async read(): Promise<void> {
    const { size } = await stat(this.file);
    if (size < this.at) throw new Error('the log became shorter');
    if (!this.indexed) {
      this.indexed = true;
      for await (const { line } of linesOf(this.file, 0, this.from)) {
        const m = line.includes('user_message_chunk') ? parseLine(line) : null;
        if (m) this.place(m);
      }
    }
    for await (const { line, end } of linesOf(this.file, this.at, size)) {
      this.at = end;
      const m = parseLine(line);
      this.lines++;
      if (str(obj(obj(m?.params).update).sessionUpdate)) this.understood = true;
      if (m) this.row(m, end);
    }
  }

  /** Its number among the messages. After going back, the same numbers come again. */
  private place(m: Json): { index: number; id: string } | null {
    const p = obj(m.params);
    if (str(p.sessionId) !== this.session) return null;
    const u = obj(p.update);
    if (u.sessionUpdate !== 'user_message_chunk' || OWN.test(written(u))) return null;
    const index = Number(obj(u._meta).promptIndex);
    const id = str(obj(p._meta).eventId) || `${timeOf(m)}`;
    if (!Number.isInteger(index) || index < 0 || index > 100_000) return null;
    this.byIndex.length = index;
    this.byIndex[index] = id;
    return { index, id };
  }

  private row(m: Json, end: number) {
    const p = obj(m.params);
    const u = obj(p.update);
    const at = timeOf(m);
    const now = this.turns.at(-1);
    if (now) now.list.at = at;
    const mine = str(p.sessionId) === this.session;
    if (mine && u.sessionUpdate === 'user_message_chunk') {
      const text = written(u);
      if (OWN.test(text)) return;
      const index = Number(obj(u._meta).promptIndex);
      if (now && !now.ended && (index === now.index || !Number.isInteger(index))) {
        if (!now.answered) now.text += text;
        else
          now.list.set({
            ...{ id: `said:${++now.notes}`, kind: 'notice', level: 'info', at },
            text: `You wrote: ${text}`.slice(0, 4000),
          });
        return;
      }
      if (now && !now.ended) this.over(now, at, end, true);
      const where = this.place(m);
      if (!where) return;
      const list = new PartList();
      list.at = at;
      this.turns.push({
        ...where,
        after: where.index ? (this.byIndex[where.index - 1] ?? null) : null,
        ...{ text, at, list, answered: false, notes: 0 },
        reader: new AcpReader(list, this.session),
        ...(str(obj(u._meta).modelId) ? { model: str(obj(u._meta).modelId) } : {}),
      });
      return;
    }
    if (!now) return;
    // It goes on by itself once something in the background is done.
    if (now.ended && /^agent_|^tool_call/.test(str(u.sessionUpdate))) delete now.ended;
    if (mine && /^agent_|^tool_call/.test(str(u.sessionUpdate))) now.answered = true;
    try {
      now.reader.read({ method: m.method, params: { ...p, _meta: undefined } });
    } catch {
      // A line in a form that is not known.
    }
    if (mine && u.sessionUpdate === 'turn_completed') {
      const why = str(u.stop_reason);
      const problem = str(u.error) || str(obj(u.error).message);
      if (problem) now.reader.notice(problem, 'error', 'error');
      if (/cancel/i.test(why)) this.over(now, at, end, true);
      else if (!now.reader.busy) this.over(now, at, end);
    }
  }

  private over(t: Turn, at: string, end: number, stopped = false) {
    t.ended = { at, ...(stopped ? { stopped } : {}) };
    t.next = String(end);
    for (const p of t.list.parts.values())
      if (p.kind === 'tool' && p.state === 'running')
        t.list.update(p.id, 'tool', { state: 'stopped' });
  }

  given = (from: number): AppTurn[] =>
    this.turns
      .filter((t) => !(t.ended && Number(t.next) <= from))
      .map((t) => ({
        ...{ id: t.id, folder: this.folder, text: t.text || '[Picture]', at: t.at },
        ...(t.after === undefined ? {} : { after: t.after }),
        parts: [...t.list.parts.values()],
        ...(t.model ? { model: t.model } : {}),
        ...(t.ended ? { ended: t.ended, ...(t.next ? { next: t.next } : {}) } : {}),
      }));
}

export class GrokChats implements AppReader {
  readonly app = 'grok' as const;
  private known = new Map<string, { dir: string; folder: string; title: string; child: boolean }>();
  private logs = new Map<string, Log>();
  private strange = false;
  constructor(private home = process.env.GROK_HOME || join(homedir(), '.grok')) {}

  private get sessions() {
    return join(this.home, 'sessions');
  }

  odd = () => this.strange;

  async list(since: number): Promise<AppChat[]> {
    const out: AppChat[] = [];
    for (const place of await readdir(this.sessions).catch(() => [] as string[]))
      for (const id of await readdir(join(this.sessions, place)).catch(() => [] as string[])) {
        const dir = join(this.sessions, place, id);
        const s = await stat(join(dir, 'updates.jsonl')).catch(() => null);
        if (!s || s.mtimeMs < since) continue;
        let k = this.known.get(id);
        if (!k || k.dir !== dir) {
          const about = await readFile(join(dir, 'summary.json'), 'utf8')
            .then((t) => parseLine(t) ?? {})
            .catch(() => ({}) as Json);
          const folder = str(obj(about.info).cwd);
          // Not written yet.
          if (!folder) continue;
          k = {
            ...{ dir, folder },
            title: str(about.generated_title) || str(about.session_summary),
            // A helper's shows in the chat that started it.
            child: /subagent|child/.test(str(about.session_kind ?? about.session_relationship)),
          };
          this.known.set(id, k);
        }
        if (k.child) continue;
        const { folder, title } = k;
        out.push({ id, folder, title, at: s.mtimeMs, stamp: `${s.size}:${s.mtimeMs}` });
      }
    return out;
  }

  async read(id: string, from: string | undefined): Promise<AppTurn[]> {
    const k = this.known.get(id);
    if (!k) return [];
    const file = join(k.dir, 'updates.jsonl');
    let start = Number(from ?? 0);
    const { size } = await stat(file);
    // It was written anew. What is here already is known by its ids.
    if (size < start) start = 0;
    let log = this.logs.get(id);
    if (!log || start > log.at || size < log.at || log.file !== file)
      log = new Log(file, start, id, k.folder);
    this.logs.delete(id);
    this.logs.set(id, log);
    for (const old of [...this.logs.keys()].slice(0, -40)) this.logs.delete(old);
    await log.read();
    if (!start && log.lines >= 20) this.strange = !log.understood;
    log.turns = log.turns.filter(
      (t, i) => i === log.turns.length - 1 || !t.next || Number(t.next) > start,
    );
    return log.given(start);
  }

  async end(id: string): Promise<string | undefined> {
    if (!this.known.has(id)) await this.list(0);
    this.logs.delete(id);
    const k = this.known.get(id);
    return k && String(await endOfLines(join(k.dir, 'updates.jsonl')));
  }
  open = () => Promise.resolve(null);

  watch(changed: () => void): (() => void) | undefined {
    try {
      const w = watchFolder(this.sessions, { recursive: true }, (_, name) => {
        if (!name || String(name).endsWith('updates.jsonl')) changed();
      });
      w.on('error', () => w.close());
      return () => w.close();
    } catch {
      return undefined;
    }
  }
}
