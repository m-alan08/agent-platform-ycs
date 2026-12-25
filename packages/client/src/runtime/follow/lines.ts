/** (1.19.0) Files that a program writes line by line, read while it writes. */
import { open } from 'node:fs/promises';

const PIECE = 4 * 1024 * 1024;

/** The whole lines of a file from there on, and where each of them ends. */
export async function* linesOf(
  file: string,
  from: number,
  to = Infinity,
): AsyncGenerator<{ line: string; end: number }> {
  const f = await open(file, 'r');
  try {
    let at = from;
    let rest: Buffer[] = [];
    while (at < to) {
      // A new one each time: what is left of a line is kept.
      const piece = Buffer.allocUnsafe(Math.min(PIECE, to - at));
      const { bytesRead } = await f.read(piece, 0, piece.length, at);
      if (!bytesRead) return;
      const got = piece.subarray(0, bytesRead);
      let i = 0;
      for (let n = got.indexOf(10); n >= 0; n = got.indexOf(10, i)) {
        const bytes = Buffer.concat([...rest, got.subarray(i, n)]);
        rest = [];
        i = n + 1;
        yield { line: bytes.toString('utf8'), end: at + i };
      }
      if (i < bytesRead) rest.push(got.subarray(i));
      at += bytesRead;
    }
  } finally {
    await f.close();
  }
}

/** Where the last whole line ends. */
export async function endOfLines(file: string): Promise<number> {
  const f = await open(file, 'r');
  try {
    const { size } = await f.stat();
    for (let to = size; to > 0;) {
      const from = Math.max(0, to - PIECE);
      const tail = Buffer.alloc(to - from);
      await f.read(tail, 0, tail.length, from);
      const n = tail.lastIndexOf(10);
      if (n >= 0) return from + n + 1;
      to = from;
    }
    return 0;
  } finally {
    await f.close();
  }
}

export const parseLine = (line: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(line);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
