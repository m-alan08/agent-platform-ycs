/**
 * (1.17.0) The working folder of a chat without a repository goes along to whichever AI answers next,
 * on this computer or another one, through the server. What was there is noted beside the folder, where
 * the AI's code cannot write: a folder that is the newest already stays as it is.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type FolderFile,
  type FolderHead,
  MAX_FOLDER_BYTES,
  MAX_FOLDER_FILES,
  type Run,
  type RunBrief,
  isFolderPath,
  packFolder,
  unpackFolder,
} from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../index';
import { ExecutorError } from './executor';
import { readInside } from './read-inside';
import { dropEmptyAgentDirs, findAgentConfig, isAgentConfigPath } from './repo';

/** What a package manager puts there again, and too large to take along. */
const INSTALLED = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.git']);

const noteOf = (dir: string) => `${dir}.from`;
/** The run that worked in it last. */
const lastIn = (dir: string): string | undefined => {
  try {
    return existsSync(dir) ? readFileSync(noteOf(dir), 'utf8') : undefined;
  } catch {
    return undefined;
  }
};

export interface ChatFolder {
  /** It is as the answer before left it here, so a program that waits in it can go on. */
  stays: boolean;
  /** As the server has it. Absent: the server is older, or was not asked. */
  known?: Pick<FolderHead, 'files' | 'leftBehind'>;
}

/** Puts the files of the answer before in `dir`, unless they are there. */
export async function bringFolder(
  client: YcsClient,
  run: Run,
  dir: string,
  told?: RunBrief['folder'],
): Promise<ChatFolder> {
  const last = lastIn(dir);
  let folder: ChatFolder = { stays: true };
  // Its own from an attempt before this one stays in any case.
  if (last !== run.id) {
    const got =
      told && last && told.from.includes(last)
        ? { head: { ...told, current: true }, contents: [] }
        : told && !told.files.length
          ? { head: { ...told, current: false }, contents: [] }
          : await fetchFolder(client, run, last);
    if (got?.head.current) folder = { stays: true, known: got.head };
    else {
      // A server from before 1.17.0 knows only that the same AI answered just before.
      const same =
        !got && existsSync(dir) && (!!run.followUp || !!run.checkpoint?.providerSessionId);
      if (!same) {
        rmSync(noteOf(dir), { force: true });
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        got?.head.files.forEach((f, i) => put(dir, f, got.contents[i]!));
      }
      folder = { stays: same, ...(got ? { known: got.head } : {}) };
    }
  }
  mkdirSync(dir, { recursive: true });
  // The AI's own app would take these as orders, whoever wrote them.
  for (const path of findAgentConfig(dir))
    rmSync(join(dir, path), { recursive: true, force: true });
  writeFileSync(noteOf(dir), run.id, { mode: 0o600 });
  return folder;
}

async function fetchFolder(client: YcsClient, run: Run, have: string | undefined) {
  let body: Uint8Array;
  try {
    body = new Uint8Array(await (await client.runFolder(run.id, have)).arrayBuffer());
  } catch (e) {
    if (e instanceof YcsApiError && e.status === 404) return null;
    throw e;
  }
  const got = unpackFolder(body);
  if (!got)
    throw new ExecutorError('error', 'The files of this chat could not be fetched. Try again.');
  return got;
}

function put(dir: string, f: FolderFile, bytes: Uint8Array) {
  if (!isFolderPath(f.path) || isAgentConfigPath(f.path)) return;
  const path = join(dir, f.path);
  try {
    mkdirSync(dirname(path), { recursive: true });
    // Never over another one: on some disks "A" and "a" are the same.
    writeFileSync(path, bytes, { flag: 'wx' });
  } catch (e) {
    if (!['EEXIST', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
}

/** What can go along, the small files first, and the names of what cannot. */
export function readFolder(dir: string): { head: FolderHead; contents: Uint8Array[] } {
  dropEmptyAgentDirs(dir);
  const found: Array<{ path: string; size: number }> = [];
  const left: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
      const path = at ? `${at}/${e.name}` : e.name;
      if (INSTALLED.has(e.name.toLowerCase()) || isAgentConfigPath(path) || !isFolderPath(path))
        left.push(path);
      else if (e.isDirectory()) walk(path);
      else if (e.isFile() && path.length <= 400)
        found.push({ path, size: lstatSync(join(dir, path)).size });
      else left.push(path);
    }
  };
  walk('');
  found.sort((a, b) => a.size - b.size || (a.path < b.path ? -1 : 1));
  const files: FolderFile[] = [];
  const contents: Uint8Array[] = [];
  let room = MAX_FOLDER_BYTES;
  for (const { path } of found) {
    const bytes = files.length < MAX_FOLDER_FILES ? readInside(dir, path, room) : null;
    if (!bytes) {
      left.push(path);
      continue;
    }
    room -= bytes.length;
    files.push({
      path,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    contents.push(bytes);
  }
  // In a list for people: nothing invisible, not too long, not too many.
  const leftBehind = left
    .sort()
    .slice(0, 20)
    .map((n) => n.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, '').slice(0, 200) || '?');
  return { head: { files, leftBehind }, contents };
}

const sameAs = (a: Pick<FolderHead, 'files' | 'leftBehind'>, b: typeof a) => {
  const text = (h: typeof a) =>
    JSON.stringify([h.files.map((f) => `${f.sha256} ${f.path}`).sort(), h.leftBehind]);
  return text(a) === text(b);
};

/** Gives the server the folder as this answer left it, also one that was cut off. */
export async function keepFolder(
  client: YcsClient,
  run: Run,
  dir: string,
  leaseToken: string,
  known: ChatFolder['known'],
): Promise<void> {
  // Another computer worked on this run, or the answer never began.
  if (lastIn(dir) !== run.id) return;
  const now = readFolder(dir);
  if (known && sameAs(now.head, known)) return;
  try {
    await client.keepFolder(run, packFolder(now.head, now.contents), leaseToken);
  } catch (e) {
    // A server from before 1.17.0 has no such address.
    if (!(e instanceof YcsApiError && e.status === 404 && /\broute\b/.test(e.message))) throw e;
  }
}
