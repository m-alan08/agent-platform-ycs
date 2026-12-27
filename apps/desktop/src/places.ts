/** Where the app keeps what is its own, apart from `ycs start` on the same computer. */
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { AppAi, OwnAiKey } from '@ycs/protocol';
import { setConsentFile, setRepoAllowlistFile } from '@ycs/client/runtime';

/** An AI of this computer in one organization, with its own key. */
export interface AppAiFile extends OwnAiKey {
  ai: AppAi;
  apiUrl: string;
  /** Whose it is: somebody else may sign in to the same window. */
  developerId: string;
}

/** What a worker prints when it begins to answer, and when it is done. */
export const AT_WORK = '@at-work';
export const IDLE = '@idle';
/** What it prints when it has been there for a while: starting it worked. */
export const UP = '@up';
/** What it prints, with an `OwnQuestion`, when its person has something to agree to. */
export const ASKS = '@asks ';
/** What it prints when the chats of its AI's own app are in a form that it does not know, or are again. */
export const ODD = '@odd';
export const NOT_ODD = '@not-odd';
/** What it prints, with a list, when it was only started to look for earlier chats. */
export const EARLIER = '@earlier ';
/** A worker's exit when starting it again is of no use: its key was ended. */
export const KEY_ENDED = 3;

/** What the person agreed to, and the copies of repositories. */
export function keepStateIn(folder: string): void {
  setConsentFile(join(folder, 'agreed.json'));
  setRepoAllowlistFile(join(folder, 'repositories.json'));
}

/** Files and not the keychain: the signature changes with each build, and macOS would ask each time. */
const writePrivate = (file: string, what: unknown) => {
  const next = `${file}.${process.pid}`;
  writeFileSync(next, JSON.stringify(what), { mode: 0o600 });
  renameSync(next, file);
};

export class AiFiles {
  private readonly folder: string;
  constructor(state: string) {
    this.folder = join(state, 'ais');
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
  }

  file = (f: Pick<AppAiFile, 'ai' | 'workspaceId' | 'developerId'>) =>
    join(
      this.folder,
      `${f.ai}-${createHash('sha256').update(`${f.workspaceId} ${f.developerId}`).digest('hex').slice(0, 16)}.json`,
    );

  /** A damaged one is left out: connecting again writes it anew. */
  all(apiUrl: string): AppAiFile[] {
    return readdirSync(this.folder).flatMap((name) => {
      if (!name.endsWith('.json')) return [];
      try {
        const f = JSON.parse(readFileSync(join(this.folder, name), 'utf8')) as AppAiFile;
        return f.apiUrl === apiUrl && f.agentId && f.token && f.ai && f.developerId ? [f] : [];
      } catch {
        return [];
      }
    });
  }

  save = (f: AppAiFile) => writePrivate(this.file(f), f);
  remove = (f: AppAiFile) => rmSync(this.file(f), { force: true });
}

/** Made up once, so that the same AI on this computer stays the same one. */
export function computerId(state: string): string {
  const file = join(state, 'computer.json');
  if (existsSync(file))
    try {
      const { id } = JSON.parse(readFileSync(file, 'utf8')) as { id: unknown };
      if (typeof id === 'string' && /^[a-z0-9]{16,40}$/.test(id)) return id;
    } catch {
      // Written anew.
    }
  const id = randomBytes(12).toString('hex');
  writePrivate(file, { id });
  return id;
}
