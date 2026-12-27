/**
 * A command as its AI wrote it: without the shell around it, a program by its name and not by its
 * path, and without what a hook of the person put before it. For the one line of a step only.
 */
interface Word {
  from: number;
  to: number;
  /** Without its quotes. */
  text: string;
}

const SHELL = /^(?:ba|da|fi|k|z)?sh$/;
/** The program comes after these. */
const BEFORE = new Set(
  'env sudo time nohup exec command then do else elif if while until ! {'.split(' '),
);
const nameOf = (path: string) => path.split('/').at(-1)!;
const isPath = (s: string) => /^(?:\/|~\/|\$HOME\/|\$\{HOME\}\/)/.test(s) && !!nameOf(s);

/** The words of a command, by the simple command that they are in. Null: it cannot be read. */
function read(s: string): Word[][] | null {
  const all: Word[][] = [[]];
  let target = false;
  for (let i = 0; i < s.length;) {
    const c = s[i]!;
    if (/[ \t]/.test(c) || (c === '\\' && s[i + 1] === '\n')) i += c === '\\' ? 2 : 1;
    else if (c === '#') while (i < s.length && s[i] !== '\n') i++;
    else if (/^(?:\d*|&)[<>]/.test(s.slice(i, i + 12))) {
      const redirect = /^(?:\d*|&)(?:<<<|<<-?|[<>][&|>]?)(?:\d|-)?/.exec(s.slice(i))![0];
      if (/<<-?$/.test(redirect)) break; // what follows is text
      i += redirect.length;
      target = !/[\d-]$/.test(redirect);
    } else if (/[\n;&|()]/.test(c)) {
      all.push([]);
      i++;
    } else {
      const from = i;
      let text = '';
      for (; i < s.length && !/[\s;&|()<>]/.test(s[i]!); i++) {
        const q = s[i]!;
        if (q === '\\') text += s[++i] ?? '';
        else if (q === "'" || q === '"') {
          for (i++; s[i] !== q; i++) {
            if (i >= s.length) return null;
            if (q === '"' && s[i] === '\\' && /["\\$`\n]/.test(s[i + 1] ?? '')) i++;
            text += s[i];
          }
        } else text += q;
      }
      if (!target) all.at(-1)!.push({ from, to: i, text });
      target = false;
    }
  }
  return all.filter((w) => w.length);
}

/** The words that name a program, or are written before one. */
const programs = (all: Word[][]) =>
  all.flatMap((words) => {
    const out: Word[] = [];
    for (const w of words) {
      if (/^\w+=/.test(w.text) || (out.length && w.text.startsWith('-'))) continue;
      out.push(w);
      if (!BEFORE.has(nameOf(w.text))) break;
    }
    return out;
  });

/** Without the shell around it. */
export function bare(command: string): string {
  const [words, ...more] = read(command) ?? [];
  if (!words || more.length || !SHELL.test(nameOf(words[0]!.text))) return command;
  const flags = words.slice(1, -1).map((w) => w.text);
  const runs = flags.length > 0 && flags.every((f) => /^-[a-z]+$/.test(f));
  return runs && flags.at(-1)!.endsWith('c') ? words.at(-1)!.text : command;
}

const inside = (command: string) => {
  let s = command.trim();
  for (let i = 0; i < 3; i++) s = bare(s).trim();
  return s;
};

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ');

/** The program that stands before others, and the command without it. */
function unwrapped(command: string): { wrapper: string; rest: string } | null {
  const all = programs(read(command) ?? []);
  const wrapper = all[0]?.text;
  if (!wrapper) return null;
  let rest = command;
  for (const w of all.filter((w) => w.text === wrapper).reverse())
    rest = rest.slice(0, w.from) + rest.slice(w.to).trimStart();
  return { wrapper, rest };
}

export interface Hooked {
  /** What the AI wrote, where its program says so. */
  written?: string | undefined;
  /** A hook ran before this command. */
  ran?: boolean;
  /** What hooks were seen to put before commands. */
  wrappers?: Set<string>;
}

export function commandTitle(command: string, h: Hooked = {}): string {
  let s = inside(command);
  const written = h.written && inside(h.written);
  if (written && written !== s) {
    const u = unwrapped(s);
    if (u && same(u.rest, written)) h.wrappers?.add(u.wrapper);
    if ((u && same(u.rest, written)) || s.endsWith(` ${written}`)) s = written;
  } else if (!written && h.ran && h.wrappers?.size) {
    const u = unwrapped(s);
    // By its whole path, as no AI writes it.
    if (u && u.wrapper.includes('/') && h.wrappers.has(u.wrapper)) s = u.rest;
  }
  for (const w of programs(read(s) ?? []).reverse())
    if (isPath(w.text)) s = s.slice(0, w.from) + nameOf(w.text) + s.slice(w.to);
  return s || command;
}
