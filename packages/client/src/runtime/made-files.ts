/** (1.15.0) What an AI made for the person: everything it put in the chat's folder for that. */
import { lstatSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MAX_FILE_BYTES, MAX_MADE_FILES, type Run } from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../index';
import { readInside } from './read-inside';

/** Real files only: a link could lead to anything on this computer. Hidden ones are the app's. */
function filesIn(dir: string, depth = 0): Array<{ path: string; name: string; size: number }> {
  if (depth > 3) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return filesIn(path, depth + 1);
      if (!e.isFile()) return [];
      return [{ path, name: e.name, size: lstatSync(path).size }];
    });
}

/** Gives each to the server. Returns what could not be kept, with the reason. Never throws. */
export async function sendMadeFiles(
  client: YcsClient,
  run: Run,
  dir: string,
  leaseToken: string,
  /** It goes another way. */
  skip: (path: string) => boolean = () => false,
): Promise<string[]> {
  const left: string[] = [];
  let all: ReturnType<typeof filesIn>;
  try {
    all = filesIn(dir).filter((f) => !skip(f.path));
  } catch {
    return left;
  }
  let sent = 0;
  for (const f of all) {
    if (!f.size) left.push(`${f.name} is empty.`);
    else if (f.size > MAX_FILE_BYTES)
      left.push(`${f.name} is larger than ${MAX_FILE_BYTES / 1e6} MB.`);
    else if (sent >= MAX_MADE_FILES) {
      left.push(`${all.length - all.indexOf(f)} more: an answer can have ${MAX_MADE_FILES} files.`);
      break;
    } else
      try {
        const bytes = readInside(dir, relative(dir, f.path), MAX_FILE_BYTES);
        if (!bytes) {
          left.push(`${f.name} could not be read.`);
          continue;
        }
        await client.keepMadeFile(run, f.name, bytes, leaseToken);
        sent++;
      } catch (e) {
        left.push(`${f.name}: ${e instanceof YcsApiError ? e.message : 'it could not be sent.'}`);
      }
  }
  return left.map((l) => l.slice(0, 300)).slice(-20);
}
