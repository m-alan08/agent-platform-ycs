/**
 * (1.19.0) What a worker needs to know of the chats that its person has in the AI's own app on this
 * computer. One reader for each app; none of them asks a model or changes a chat.
 */
import {
  type ChatPart,
  type PartChange,
  type PartOf,
  changePart,
  type FollowedApp,
} from '@ycs/protocol';
import type { PartBook } from '../own/book';

export interface AppChat {
  /** The app's own id. */
  id: string;
  /** Where it works. Absent: only its turns say it. */
  folder?: string;
  /** Another one whenever something in it changed. */
  stamp: string;
  /** For the person, who picks from earlier ones. */
  title?: string;
  /** Begun by a program, ours or another one. */
  program?: boolean;
  /** When something last changed. */
  at?: number;
}

export interface AppTurn {
  id: string;
  /** The turn it follows; null: none. Absent: not known. */
  after?: string | null;
  folder: string;
  text: string;
  at: string;
  parts: ChatPart[];
  /** Absent: it is still being answered. */
  ended?: { at: string; stopped?: boolean };
  model?: string;
  /** What to give `read` once everything up to here is known. */
  next?: string;
}

export interface AppReader {
  readonly app: FollowedApp;
  /** Those that changed since. */
  list(since: number): Promise<AppChat[]>;
  /** Its turns from there on, oldest first. The last one may not be over. */
  read(id: string, from: string | undefined): Promise<AppTurn[]>;
  /** Where a chat ends now: nothing before that is read again. */
  end(id: string): Promise<string | undefined>;
  /** Whether the app has it open. Null: nobody knows. */
  open(id: string): Promise<boolean | null>;
  /** Where the list does not say it. */
  titleOf?(id: string): Promise<string>;
  /** Its files are there, and nothing in them is understood: a newer version writes them otherwise. */
  odd?(): boolean;
  /** How many of the last list its app would say nothing about. */
  unnamed?(): number;
  /** Says when something may have changed. Undefined: not possible now. */
  watch?(changed: () => void): (() => void) | undefined;
  close?(): void;
}

/** Parts in memory, for what reads into a `PartBook` when it is live. */
export class PartList implements Pick<
  PartBook,
  'set' | 'append' | 'settle' | 'update' | 'get' | 'has'
> {
  readonly parts = new Map<string, ChatPart>();
  /** For what has no time of its own. */
  at = new Date(0).toISOString();

  get = (id: string) => this.parts.get(id);
  has = (id: string) => this.parts.has(id);
  settle = () => {};
  set = (p: Parameters<PartBook['set']>[0]) =>
    void this.parts.set(p.id, {
      ...p,
      at: p.at ?? this.parts.get(p.id)?.at ?? this.at,
    } as ChatPart);
  append = (id: string, field: 'text' | 'output', text: string) => {
    const c: PartChange = { append: { id, field, text } };
    const next = changePart(this.parts.get(id), c);
    if (next) this.parts.set(id, next);
  };
  update = <K extends ChatPart['kind']>(id: string, kind: K, change: Partial<PartOf<K>>) => {
    const p = this.parts.get(id);
    if (p?.kind === kind) this.parts.set(id, { ...p, ...change } as ChatPart);
  };
}
