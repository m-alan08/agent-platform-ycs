/**
 * (1.19.0) Everything that an AI's own program reports about one answer, as parts, and on its way to
 * the server: soon, in order, without credentials, and all of it again when something was missed.
 */
import {
  type AskAnswer,
  type ChatPart,
  MAX_PART_TEXT,
  type PartChange,
  type PartOf,
  type RunOrder,
  changePart,
  cleanPart,
  lastPart,
  plainRefs,
  redactSecrets,
} from '@ycs/protocol';

import type { Named } from './named';

/** Terminal colors and movements, and characters that no text needs. */
// eslint-disable-next-line no-control-regex
const TERMINAL = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
export const plainOutput = (s: string) =>
  s.replace(TERMINAL, '').replace(/\r\n/g, '\n').replace(CONTROL, '');

export interface BookOptions {
  send: (r: { whole?: boolean; changes: PartChange[] }) => Promise<{ took: boolean }>;
  /** Places on this computer, and what stands for them: longest first. */
  places?: Array<[path: string, instead: string]>;
  /** What it names in its text, such as files. */
  names?: Pick<Named, 'read' | 'tool'>;
  everyMs?: number;
  /** The server does not take any more, for good. */
  isOver?: (e: unknown) => boolean;
  log?: (line: string) => void;
}

const EVERY_MS = 40;
/** So much goes in one request. The server takes 1 MB. */
const IN_ONE = 300_000;
const MAX_FILES_TEXT = 200_000;

type Draft = ChatPart extends infer P
  ? P extends ChatPart
    ? Omit<P, 'at'> & { at?: string }
    : never
  : never;

export class PartBook {
  private parts = new Map<string, ChatPart>();
  /** As the server has them. */
  private sent = new Map<string, ChatPart>();
  /** More may come at the end of these, so their last word may be half of something. */
  private growing = new Set<string>();
  private dirty = new Set<string>();
  private waiting = new Map<string, (a: AskAnswer | null) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<void> | undefined;
  private whole = false;
  private over = false;
  private wait = 0;

  constructor(private o: BookOptions) {}

  get = (id: string) => this.parts.get(id);
  has = (id: string) => this.parts.has(id);

  set(p: Draft): void {
    const at = p.at ?? this.parts.get(p.id)?.at ?? new Date().toISOString();
    let part = { ...p, at } as ChatPart;
    if (part.kind === 'tool') {
      const { text, cut } = lastPart(plainOutput(part.output ?? ''));
      let room = MAX_FILES_TEXT;
      part = {
        ...part,
        title: part.title.replace(/\s+/g, ' ').trim().slice(0, 1000),
        ...(part.input === undefined ? {} : { input: part.input.slice(0, MAX_PART_TEXT / 2) }),
        ...(text ? { output: text } : {}),
        ...(cut ? { cut } : {}),
        ...(part.files
          ? {
              files: part.files.slice(0, 100).map((f) => {
                const diff = f.diff.slice(0, Math.min(room, MAX_PART_TEXT));
                room -= diff.length;
                return { ...f, diff };
              }),
            }
          : {}),
      };
    } else if (part.kind === 'text' || part.kind === 'thinking')
      part = { ...part, text: part.text.slice(0, MAX_PART_TEXT) };
    this.parts.set(p.id, part);
    this.growing.delete(p.id);
    this.changed(p.id);
    if (part.kind === 'tool' && this.o.names) {
      if (part.state === 'running') this.atWork.add(p.id);
      else this.atWork.delete(p.id);
      this.o.names.tool(this.atWork.size);
    }
  }
  private atWork = new Set<string>();
  /** What was said of this part has changed. */
  again(id: string): void {
    if (this.parts.has(id)) this.changed(id);
  }

  /** Changes what is there. Nothing when it is not, or is another kind. */
  update<K extends ChatPart['kind']>(id: string, kind: K, change: Partial<PartOf<K>>): void {
    const p = this.parts.get(id);
    if (p?.kind === kind) this.set({ ...p, ...change } as Draft);
  }

  append(id: string, field: 'text' | 'output', text: string): void {
    const more = field === 'output' ? plainOutput(text) : text;
    const next = more && changePart(this.parts.get(id), { append: { id, field, text: more } });
    if (!next) return;
    this.parts.set(id, next);
    this.growing.add(id);
    this.changed(id);
  }

  /** Nothing more comes at its end. */
  settle(id: string): void {
    if (this.growing.delete(id)) this.changed(id);
  }

  /** Asks the person. Null: nobody can answer any more. */
  ask(p: Omit<PartOf<'ask'>, 'kind' | 'state' | 'at'>): Promise<AskAnswer | null> {
    this.set({ ...p, kind: 'ask', state: 'open' });
    this.o.log?.(`asks its person (${p.about})`);
    return new Promise((resolve) => this.waiting.set(p.id, resolve));
  }
  answer({ askId, answer }: Extract<RunOrder, { kind: 'answer' }>): void {
    this.update(askId, 'ask', { state: 'answered', answer });
    const f = this.waiting.get(askId);
    this.waiting.delete(askId);
    f?.(answer);
  }
  /** The program does not want to know it any more. */
  withdraw(askId: string): void {
    if (this.parts.get(askId)?.kind !== 'ask' || !this.waiting.has(askId)) return;
    this.update(askId, 'ask', { state: 'closed' });
    const f = this.waiting.get(askId);
    this.waiting.delete(askId);
    f?.(null);
  }
  get asks() {
    return this.waiting.size;
  }

  /** What it said to the person, without its helpers. As others may see it, like the parts. */
  text(): string {
    return this.elsewhere(
      [...this.parts.values()]
        .flatMap((p) => {
          if (p.kind !== 'text' || p.parent) return [];
          const done = !this.growing.has(p.id);
          const text = plainRefs(this.o.names?.read(p.id, p.text, done).text ?? p.text).trim();
          return text ? [text] : [];
        })
        .join('\n\n'),
    );
  }
  private elsewhere = (text: string) =>
    (this.o.places ?? []).reduce((s, [a, b]) => s.replaceAll(a, b), text);

  /** It is over: nothing runs or waits any more. Resolves when the server has everything. */
  async end(timeoutMs = 20_000): Promise<void> {
    for (const id of [...this.waiting.keys()]) this.withdraw(id);
    for (const p of [...this.parts.values()])
      if (p.kind === 'tool' && p.state === 'running')
        this.update(p.id, 'tool', { state: 'stopped' });
    for (const id of [...this.growing]) this.settle(id);
    const until = Date.now() + timeoutMs;
    while (!this.over && (this.dirty.size || this.sending) && Date.now() < until) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (this.sending) await this.sending;
      else await this.flush();
      if (this.wait) await new Promise((r) => setTimeout(r, this.wait));
    }
    this.close();
  }
  close(): void {
    this.over = true;
    clearTimeout(this.timer);
    for (const f of this.waiting.values()) f(null);
    this.waiting.clear();
  }

  private changed(id: string) {
    this.dirty.add(id);
    this.arm();
  }
  private arm() {
    if (this.over || this.sending) return;
    this.timer ??= setTimeout(
      () => void this.flush(),
      Math.max(this.wait, this.o.everyMs ?? EVERY_MS),
    );
  }

  /** As others may see it. */
  private clean(whole: ChatPart): ChatPart {
    let p = whole;
    if (p.kind === 'text' && this.o.names) {
      const grows = this.growing.has(p.id);
      const { refs, text } = this.o.names.read(
        p.id,
        grows ? p.text.replace(/\S+$/, '') : p.text,
        !grows,
      );
      p = { ...p, text, ...(refs.length ? { refs } : {}) };
    }
    const there = <T>(v: T): T => {
      if (typeof v === 'string') return this.elsewhere(v) as T;
      if (Array.isArray(v)) return v.map(there) as T;
      if (v && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, there(x)])) as T;
      return v;
    };
    const { id, parent, ...rest } = p;
    const c = cleanPart({ ...there(rest), id, ...(parent ? { parent } : {}) } as ChatPart);
    if (!this.growing.has(id)) return c;
    if (c.kind === 'text' && this.o.names) return c;
    const settled = (s: string) => redactSecrets(s).text.replace(/\S+$/, '');
    return c.kind === 'text' || c.kind === 'thinking'
      ? { ...c, text: settled(c.text) }
      : c.kind === 'tool' && c.output
        ? { ...c, output: settled(c.output) }
        : c;
  }

  private changeOf(before: ChatPart | undefined, now: ChatPart): PartChange | null {
    const field = now.kind === 'tool' ? 'output' : 'text';
    if (before?.kind === now.kind && ['tool', 'text', 'thinking'].includes(now.kind)) {
      const { [field]: a = '', ...x } = before as Record<string, unknown>;
      const { [field]: b = '', ...y } = now as Record<string, unknown>;
      if (JSON.stringify(x) === JSON.stringify(y) && (b as string).startsWith(a as string)) {
        const text = (b as string).slice((a as string).length);
        return text ? { append: { id: now.id, field, text } } : null;
      }
    }
    return JSON.stringify(before) === JSON.stringify(now) ? null : { set: now };
  }

  private flush(): Promise<void> {
    this.timer = undefined;
    if (this.over || this.sending) return this.sending ?? Promise.resolve();
    const { whole } = this;
    const from = whole ? new Map<string, ChatPart>() : this.sent;
    const changes: PartChange[] = [];
    const now = new Map<string, ChatPart>();
    let size = 0;
    // In the order in which they began.
    for (const id of whole
      ? this.parts.keys()
      : [...this.dirty].sort((a, b) => this.at(a) - this.at(b))) {
      const c = this.clean(this.parts.get(id)!);
      const change = this.changeOf(from.get(id), c);
      if (change) size += JSON.stringify(change).length;
      if (changes.length && size > IN_ONE) break;
      now.set(id, c);
      if (change) changes.push(change);
    }
    for (const id of now.keys()) this.dirty.delete(id);
    if (whole) for (const id of this.parts.keys()) if (!now.has(id)) this.dirty.add(id);
    if (!changes.length) {
      if (this.dirty.size) this.arm();
      return Promise.resolve();
    }
    this.sending = (async () => {
      const again = () => {
        for (const id of now.keys()) this.dirty.add(id);
      };
      try {
        const { took } = await this.o.send({ ...(whole ? { whole } : {}), changes });
        this.wait = 0;
        if (took) {
          if (whole) this.sent.clear();
          for (const [id, p] of now) this.sent.set(id, p);
          this.whole = false;
        } else {
          again();
          this.whole = true;
        }
      } catch (e) {
        again();
        // Whether it came is not known.
        this.whole = true;
        this.wait = Math.min(Math.max(this.wait * 2, 500), 5_000);
        if (this.o.isOver?.(e)) {
          this.o.log?.(`parts refused (${(e as Error).message.slice(0, 500)})`);
          this.close();
        } else this.o.log?.(`parts not sent (${(e as Error).message}); trying again`);
      } finally {
        this.sending = undefined;
      }
      if (this.dirty.size) this.arm();
    })();
    return this.sending;
  }

  private order: Map<string, number> = new Map();
  private at(id: string): number {
    if (!this.order.has(id))
      for (const k of this.parts.keys()) if (!this.order.has(k)) this.order.set(k, this.order.size);
    return this.order.get(id)!;
  }
}
