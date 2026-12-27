/**
 * Reading what an AI's code left in a folder. That code could put a link in place of a file, or of a
 * folder above it, between looking and reading, and so hand over a key of this person. So the file is
 * opened first, and what was opened is checked, never the name alone.
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';

/** Null: not a regular file of its own inside `root`, larger than `max`, or not readable. */
export function readInside(root: string, path: string, max: number): Uint8Array | null {
  let fd: number | undefined;
  try {
    // Not blocking: a pipe that nobody writes to would hold the worker for ever.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(join(root, path), flags);
    const opened = fstatSync(fd);
    // A second name for the same file can be one outside.
    if (!opened.isFile() || opened.nlink !== 1 || opened.size > max) return null;
    const here = join(realpathSync(root), path);
    const named = lstatSync(here);
    if (realpathSync(here) !== here || named.ino !== opened.ino || named.dev !== opened.dev)
      return null;
    const bytes = new Uint8Array(opened.size);
    let at = 0;
    while (at < bytes.length) {
      const n = readSync(fd, bytes, at, bytes.length - at, at);
      if (!n) return bytes.subarray(0, at);
      at += n;
    }
    return bytes;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
