/** "@" and a part of a file's name, right before the cursor. */
export interface Mention {
  from: number;
  to: number;
  typed: string;
}

/** Not in an e-mail address, not in code, and not once a space came after it. */
export function mentionAt(text: string, cursor: number): Mention | null {
  const before = text.slice(0, cursor);
  const m = /(?:^|[\s([{"'])@([^\s@"'`]{0,200})$/.exec(before);
  if (!m) return null;
  const from = cursor - m[1]!.length - 1;
  const fences = before.slice(0, from).match(/^ {0,3}(?:```|~~~)/gm)?.length ?? 0;
  const line = before.slice(before.lastIndexOf('\n', from - 1) + 1, from);
  if (fences % 2 || (line.match(/`/g)?.length ?? 0) % 2) return null;
  return { from, to: cursor, typed: m[1]! };
}

/** The text with the file in it, and where the cursor stands then. */
export function withFile(text: string, m: Mention, path: string): { text: string; at: number } {
  const name = /\s/.test(path) ? `@"${path}"` : `@${path}`;
  const rest = text.slice(m.to);
  const head = `${text.slice(0, m.from)}${name}${/^\s/.test(rest) ? '' : ' '}`;
  return { text: head + rest, at: head.length + (/^\s/.test(rest) ? 1 : 0) };
}
