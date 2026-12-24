/** What an AI writes in a chat, made ready for the Markdown reader. No React here, so it is tested. */

/** Code keeps every character: these parts are never touched. An open block runs to the end. */
const CODE =
  /(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\2[`~]*[ \t]*$|$(?![\s\S]))|`+[^`\n]+`+)/m;

function outsideCode(text: string, change: (part: string) => string): string {
  let out = '';
  let rest = text;
  for (let m = CODE.exec(rest); m; m = CODE.exec(rest)) {
    out += change(rest.slice(0, m.index)) + m[0];
    rest = rest.slice(m.index + m[0].length);
  }
  return out + change(rest);
}

/**
 * Models write formulas as \(x\) and \[x\]; the reader knows $$ only. A single $ stays money.
 * `live`: the text is still being written, so a formula without its end is shown as text.
 */
export function prepare(text: string, live = false): string {
  return outsideCode(text.replace(/\r\n?/g, '\n'), (part) => {
    const out = part
      .replace(/\\\[([\s\S]+?)\\\]/g, (_all, x: string) => `\n$$\n${x.trim()}\n$$\n`)
      .replace(/\\\(([^\n]+?)\\\)/g, (_all, x: string) => '$$' + x.trim() + '$$');
    if (!live) return out;
    const marks = [...out.matchAll(/\$\$/g)];
    const last = marks.length % 2 ? marks.at(-1)!.index : -1;
    return last < 0 ? out : `${out.slice(0, last)}\\$\\$${out.slice(last + 2)}`;
  });
}

/** Only addresses that open a page or a mail. Everything else stays text. */
export function safeUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The real host, when the text of a link names another address than the one it opens. */
export function disguised(label: string, url: string): string | null {
  const u = new URL(url);
  const real = u.protocol === 'mailto:' ? u.pathname.split('@').at(-1)! : u.hostname;
  // In a label a dot can be written with a look-alike, so any "word.word" counts as an address.
  const named = label
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu);
  const plain = (h: string) => h.toLowerCase().replace(/^www\./, '');
  return named?.some((n) => /\.\p{L}{2,}$/u.test(n) && plain(n) !== plain(real)) ? real : null;
}

/** Longer than this, a diagram stays code. */
export const MAX_DIAGRAM = 20_000;

type Node = { type: string; value?: string; children?: Node[] };

/** A single line break in an answer is a line break on the screen. */
export function keepLineBreaks() {
  const walk = (node: Node) => {
    node.children = node.children?.flatMap((c) => {
      if (c.type !== 'text' || !c.value?.includes('\n')) {
        walk(c);
        return [c];
      }
      return c.value
        .split('\n')
        .flatMap((value, i) => [
          ...(i ? [{ type: 'break' }] : []),
          ...(value ? [{ type: 'text', value }] : []),
        ]);
    });
    if (!node.children) delete node.children;
  };
  return walk;
}

/** The text inside a node of the finished tree: what "Copy" copies. */
export const textOf = (node: Node | undefined): string =>
  node?.value ?? (node?.children ?? []).map(textOf).join('');
