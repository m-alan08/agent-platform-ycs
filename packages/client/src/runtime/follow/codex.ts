/**
 * (1.19.0) Chats in ChatGPT's app for code and in Codex's program: all of them keep their threads in
 * one place, and `codex app-server` tells what is in them, also while another one works on it.
 */
import { watch as watchFolder } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexReader } from '../own/codex';
import { AskedProgram } from './ask';
import { type AppChat, type AppReader, type AppTurn, PartList } from './reader';

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
const time = (seconds: unknown) =>
  typeof seconds === 'number' ? new Date(seconds * 1000).toISOString() : undefined;

const PAGE = 100;
const AT_MOST = 2_000;
/** The one that ours is known by. */
const US = 'agentycs';

/** What the person typed, without what an editor puts before it. */
export function writtenToCodex(item: Json): string {
  return list(item.content)
    .map((c) =>
      c.type === 'text'
        ? str(c.text).replace(/^[\s\S]*\n## My request for Codex:\s*\n/, '')
        : /image/i.test(str(c.type))
          ? '[Picture]'
          : c.type === 'skill' || c.type === 'mention'
            ? ''
            : str(c.name),
    )
    .filter((s) => s.trim())
    .join('\n');
}

export function turnsOfCodex(thread: Json, from: string | undefined): AppTurn[] {
  const all = list(thread.turns);
  const id = str(thread.id);
  return all.flatMap((t, n): AppTurn[] => {
    // Its ids grow with time, so this holds also when the person went back.
    if (from && str(t.id) <= from) return [];
    const items = list(t.items);
    const mine = items.filter((i) => i.type === 'userMessage');
    const parts = new PartList();
    const at =
      typeof mine[0]?.startedAtMs === 'number'
        ? new Date(mine[0].startedAtMs).toISOString()
        : (time(t.startedAt) ?? time(thread.createdAt) ?? new Date(0).toISOString());
    parts.at = at;
    const reader = new CodexReader(parts, { threadId: id });
    for (const i of items) {
      if (typeof i.startedAtMs === 'number') parts.at = new Date(i.startedAtMs).toISOString();
      if (i.type === 'userMessage') {
        const more = i !== mine[0] && writtenToCodex(i);
        if (more) reader.notice(`You wrote: ${more}`, 'info', `said:${str(i.id)}`);
        continue;
      }
      try {
        reader.item(i, id, i.status !== 'inProgress');
      } catch {
        // An item in a form that is not known.
      }
    }
    // One that another program works on is given as interrupted, but without an end.
    const last = n === all.length - 1;
    const over = t.status !== 'inProgress' && typeof t.completedAt === 'number';
    // It has only just begun: what the person wrote comes in a moment.
    if (last && !over && !items.length) return [];
    const problem = str(obj(t.error).message);
    if (over && t.status === 'failed' && problem) reader.notice(problem, 'error', 'error');
    const text = mine[0]
      ? writtenToCodex(mine[0])
      : items.some((i) => i.type === 'contextCompaction')
        ? '/compact'
        : items.some((i) => i.type === 'enteredReviewMode')
          ? '/review'
          : 'Continue';
    return [
      {
        id: str(t.id),
        after: n ? str(all[n - 1]!.id) : null,
        folder: str(thread.cwd),
        text: text || '[Picture]',
        at,
        parts: [...parts.parts.values()],
        ...(str(thread.model) ? { model: str(thread.model) } : {}),
        ...(over || !last
          ? {
              ended: {
                at: time(t.completedAt) ?? parts.at,
                ...(over && t.status === 'completed' ? {} : { stopped: true }),
              },
              next: str(t.id),
            }
          : {}),
      },
    ];
  });
}

export class CodexChats implements AppReader {
  readonly app = 'codex' as const;
  private program: AskedProgram | undefined;
  private known = new Map<string, Json>();
  constructor(
    private bin: () => string,
    private settings: string[] = [],
    private home = process.env.CODEX_HOME || join(homedir(), '.codex'),
  ) {}

  private async ask(method: string, params: object): Promise<Json> {
    if (!this.program || this.program.gone) {
      const p = new AskedProgram(this.bin(), ['app-server', ...this.settings], {
        cwd: tmpdir(),
        own: true,
        noCommands: true,
      });
      this.program = p;
      await p.call('initialize', {
        clientInfo: { name: US, title: null, version: '1' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      p.tell('initialized');
    }
    return this.program.call(method, params);
  }

  async list(since: number): Promise<AppChat[]> {
    const out: AppChat[] = [];
    for (let cursor: string | undefined; out.length < AT_MOST;) {
      const r = await this.ask('thread/list', {
        ...{ limit: PAGE, sortKey: 'updated_at', modelProviders: [] },
        ...(cursor ? { cursor } : {}),
      });
      const page = list(r.data);
      for (const t of page) {
        const s = str(t.path) ? await stat(str(t.path)).catch(() => null) : null;
        // Its own time says when somebody last wrote, not when it last answered.
        const at = Math.max(s?.mtimeMs ?? 0, Number(t.updatedAt) * 1000 + 999);
        if (at < since) continue;
        this.known.set(str(t.id), t);
        out.push({
          id: str(t.id),
          folder: str(t.cwd),
          stamp: s ? `${s.size}:${s.mtimeMs}` : String(t.updatedAt),
          title: (str(t.name) || str(t.preview)).slice(0, 200),
          at,
          ...(str(t.originator) === US ? { program: true } : {}),
        });
      }
      cursor = str(r.nextCursor) || undefined;
      const oldest = page.at(-1);
      if (!cursor || !oldest || Number(oldest.updatedAt) * 1000 + DAY < since) break;
    }
    return out;
  }

  private read1 = async (id: string) =>
    obj((await this.ask('thread/read', { threadId: id, includeTurns: true })).thread);

  async read(id: string, from: string | undefined): Promise<AppTurn[]> {
    if (!from && str(this.known.get(id)?.originator) === US) return [];
    return turnsOfCodex(await this.read1(id), from);
  }
  end = async (id: string) => str(list((await this.read1(id)).turns).at(-1)?.id) || undefined;
  open = () => Promise.resolve(null);

  watch(changed: () => void): (() => void) | undefined {
    try {
      const w = watchFolder(join(this.home, 'sessions'), { recursive: true }, changed);
      w.on('error', () => w.close());
      return () => w.close();
    } catch {
      return undefined;
    }
  }
  close() {
    void this.program?.stop();
    this.program = undefined;
  }
}
/** An answer can go on for so long after the last message to it. */
const DAY = 24 * 3_600_000;
