/** What an AI writes in a chat, made ready for the Markdown reader. No React here, so it is tested. */
import { type ChatRef, REF_SCHEME } from '@ycs/protocol';

/** Code keeps every character: these parts are never touched. An open block runs to the end. */
const CODE =
  /(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\2[`~]*[ \t]*$|$(?![\s\S]))|`+[^`\n]+`+)/m;

function outsideCode(text: string, change: (part: string, last: boolean) => string): string {
  let out = '';
  let rest = text;
  for (let m = CODE.exec(rest); m; m = CODE.exec(rest)) {
    out += change(rest.slice(0, m.index), false) + m[0];
    rest = rest.slice(m.index + m[0].length);
  }
  return out + change(rest, true);
}

/** What is left as it is, or `$x$`: nothing touches its signs from inside, and no word or digit from outside. */
const DOLLARS =
  /\$\$[\s\S]*?\$\$|https?:\/\/\S+|\]\([^)\s]{0,2000}\)|(?<![\\\w$])\$(?![\s$])([^$\n]*[^\s$\\])\$(?![\w$])/g;

/** Not "$5 a month or 10$", nor two names of a shell. */
function isFormula(x: string): boolean {
  const plain = x
    .replace(/\\(?:text|textbf|textit|mathrm|operatorname)\s*\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ');
  if (/^\d/.test(plain) && /\s/.test(plain) && /[a-z]{2}/i.test(plain)) return false;
  return !/[a-z]{2,}[,.;:]?\s+[a-z]{2,}/i.test(plain);
}

/** The only tags that count. Everything else in angle brackets is text. */
const FOLDS = String.raw`<\/?(?:details|summary)(?:\s+open(?:="[^"]*")?)?\s*>`;
const FOLD_LINE = new RegExp(`^(?:${FOLDS})|<\\/(?:details|summary)\\s*>\\s*$`, 'i');

/** A tag that folds stands by itself, so that what is inside is read like everything else. */
const foldsApart = (part: string) =>
  part.replace(/^([ \t]*(?:>[ \t]?)*)(.*)$/gm, (line, lead: string, rest: string) => {
    if (!FOLD_LINE.test(rest)) return line;
    const gap = `\n${lead.trimEnd()}\n${lead}`;
    const pieces = rest.split(new RegExp(`(${FOLDS})`, 'gi')).filter((x) => x.trim());
    return `${lead.trimEnd()}${gap}${pieces.map((x) => x.trim()).join(gap)}${gap}`;
  });

const HALF_TAG =
  /<\/?(?:d(?:e(?:t(?:a(?:i(?:ls?)?)?)?)?)?|s(?:u(?:m(?:m(?:a(?:ry?)?)?)?|[bp])?)?|br?\s*\/?|k(?:bd?)?)?$/i;
/** The start of a mark at the very end: what it will be is not known yet. */
const STARTS = [
  /^[ \t]*(?:>[ \t]*)+(?:\[(?:!\w*)?)?$/, // a note
  /(?<!\\)!?\[[^[\]\n]{0,300}(?:\](?:\([^()\s]*)?)?$/, // a link
  /\*{1,2}$/,
];

/** What folds, and has no name yet. */
const NAMELESS = /<details(?:\s+open(?:="[^"]*")?)?\s*>\s*(?:<summary>\s*)?$/i;

/** The last line while more of it comes: nothing in it changes its looks a moment later. */
function settled(text: string): string {
  const now = text.slice(text.lastIndexOf('\n') + 1);
  if ((now.match(/`/g)?.length ?? 0) % 2) return text; // in code
  const part = text.replace(HALF_TAG, '').replace(NAMELESS, '');
  const from = part.lastIndexOf('\n') + 1;
  let line = part.slice(from);
  for (const start of STARTS) line = line.replace(start, '');
  const open = /(?<![\\\w$])\$(?![\s\d$])([^$]{0,200})$/.exec(
    line.replace(/\$\$.*?\$\$/g, (m) => ' '.repeat(m.length)),
  );
  if (open && isFormula(open[1]!)) line = line.slice(0, open.index);
  if ((line.match(/\*\*/g)?.length ?? 0) % 2 && /\*\*[^\s*][^*]*$/.test(line))
    line = line.trimEnd() + '**';
  for (const tag of ['sub', 'sup', 'kbd'])
    if (line.lastIndexOf(`<${tag}>`) > line.lastIndexOf(`</${tag}>`)) line += `</${tag}>`;
  return part.slice(0, from) + line;
}

/**
 * Models write formulas as \(x\), \[x\] and $x$; the reader knows $$ only. Money stays money.
 * `live`: the text is still being written, so a formula without its end is shown as text.
 */
export function prepare(text: string, live = false): string {
  return outsideCode(text.replace(/\r\n?/g, '\n'), (part, last) => {
    const out = foldsApart(live && last ? settled(part) : part)
      .replace(/\\\[([\s\S]+?)\\\]/g, (_all, x: string) => `\n$$\n${x.trim()}\n$$\n`)
      .replace(/\\\(([^\n]+?)\\\)/g, (_all, x: string) => '$$' + x.trim() + '$$')
      .replace(DOLLARS, (all, x?: string) => (x && isFormula(x) ? '$$' + x + '$$' : all));
    if (!live) return out;
    const marks = [...out.matchAll(/\$\$/g)];
    const at = marks.length % 2 ? marks.at(-1)!.index : -1;
    return at < 0 ? out : `${out.slice(0, at)}\\$\\$${out.slice(at + 2)}`;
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

/** The id of what the AI named, in a link that leads nowhere. */
export const refOf = (url: string | undefined) =>
  url?.startsWith(REF_SCHEME) ? url.slice(REF_SCHEME.length) : undefined;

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

type Node = {
  type: string;
  value?: string;
  url?: string;
  data?: { hName?: string; hProperties?: Record<string, string | boolean> };
  children?: Node[];
};

const drawn = (hName: string, children: Node[] = [], hProperties = {}): Node => ({
  type: 'drawn',
  data: { hName, hProperties },
  children,
});

const TAG = /^<(\/?)(details|summary|sub|sup|kbd)(\s+open(?:="[^"]*")?)?\s*>$/i;
const BREAKS = /^(?:<br\s*\/?>\s*)+$/i;

/** Puts what stands between two tags inside of them. A tag without its other half stays text. */
function pair(all: Node[]): Node[] {
  const root: Node[] = [];
  const open: Array<{ name: string; tag: Node; node: Node; into: Node[] }> = [];
  let into = root;
  const close = (whole: boolean) => {
    const o = open.pop()!;
    const { children } = o.node;
    into = o.into;
    if (!whole) into.splice(-1, 1, o.tag, ...children!);
    else if (o.name === 'summary')
      o.node.children = children!.flatMap((c) => (c.type === 'paragraph' ? c.children! : [c]));
    else if (o.name === 'details' && children![0]?.data?.hName !== 'summary')
      children!.unshift(drawn('summary', [{ type: 'text', value: 'Details' }]));
  };
  const folds = (name: string) => name === 'details' || name === 'summary';
  for (const c of all) {
    const [, end, tag, isOpen] = (c.type === 'html' && TAG.exec(c.value!.trim())) || [];
    const name = tag?.toLowerCase();
    if (!name) into.push(c.type === 'html' && BREAKS.test(c.value!) ? { type: 'break' } : c);
    else if (end) {
      if (!open.some((o) => o.name === name)) into.push(c);
      else {
        while (open.at(-1)!.name !== name) close(folds(open.at(-1)!.name));
        close(true);
      }
    } else if (name === 'summary' && (open.at(-1)?.name !== 'details' || into.length)) into.push(c);
    else {
      const node = drawn(name, [], isOpen ? { open: true } : {});
      into.push(node);
      open.push({ name, tag: c, node, into });
      into = node.children!;
    }
  }
  // As in a browser, one that is not closed goes on to the end.
  while (open.length) close(folds(open.at(-1)!.name));
  return root;
}

export const NOTES = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

/** `> [!NOTE]` as GitHub draws it, and the few harmless tags of HTML. */
export function drawMarks() {
  const walk = (node: Node) => {
    if (!node.children) return;
    if (node.children.some((c) => c.type === 'html')) node.children = pair(node.children);
    // Other HTML is text, and where paragraphs stand it is one.
    if (['root', 'blockquote', 'listItem'].includes(node.type) || node.data?.hName === 'details')
      node.children = node.children.map((c) =>
        c.type === 'html' ? { type: 'paragraph', children: [{ ...c, type: 'text' }] } : c,
      );
    node.children.forEach(walk);
    const first = node.type === 'blockquote' ? node.children[0]?.children?.[0] : undefined;
    const m = /^\[!(\w+)\][ \t]*(?:\n|$)/.exec((first?.type === 'text' && first.value) || '');
    const kind = m?.[1]!.toLowerCase();
    if (!kind || !(kind in NOTES)) return;
    first!.value = first!.value!.slice(m![0].length);
    const p = node.children[0]!;
    if (!first!.value) p.children!.shift();
    if (p.children![0]?.type === 'break') p.children!.shift();
    if (!p.children!.length) node.children.shift();
    node.data = { hProperties: { dataNote: kind } };
  };
  return walk;
}

/**
 * Marks the links to files that are given to the person and stand alone in their paragraph: there is
 * room for the beginning of the file. The other files that are given come after the text, once each.
 */
export function placeFiles(refs: readonly ChatRef[] = []) {
  const given = new Map(refs.flatMap((r) => (r.kind === 'file' && r.given ? [[r.id, r]] : [])));
  return (tree: Node) => {
    if (!given.size) return;
    const alone = (p: Node, link: Node, id: string) => {
      given.delete(id);
      p.data = { hName: 'div' };
      link.data = { hProperties: { dataAlone: true } };
    };
    const walk = (node: Node) => {
      const seen = node.children?.filter((c) => c.type !== 'text' || c.value!.trim());
      const link = node.type === 'paragraph' && seen!.length === 1 ? seen![0]! : undefined;
      const id = refOf(link?.url);
      if (id && given.has(id)) alone(node, link!, id);
      else node.children?.forEach(walk);
    };
    walk(tree);
    for (const [id, { name }] of [...given]) {
      const link = {
        type: 'link',
        url: REF_SCHEME + id,
        children: [{ type: 'text', value: name }],
      };
      const p: Node = { type: 'paragraph', children: [link] };
      alone(p, link, id);
      tree.children!.push(p);
    }
  };
}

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

type Texts = { value?: string; children?: Texts[] };
/** The text inside a node of the finished tree: what "Copy" copies. */
export const textOf = (node: Texts | undefined): string =>
  node?.value ?? (node?.children ?? []).map(textOf).join('');
